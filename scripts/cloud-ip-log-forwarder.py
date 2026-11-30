#!/usr/bin/env python3
"""Opt-in spool for NORMALIZED source batches only; not a syslog/IPFIX decoder.
No router commands, credentials in files, or source-file deletion."""
import argparse
from contextlib import nullcontext
import datetime as dt
import hashlib
import http.client
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

UTC = dt.timezone.utc
MAX_BYTES = 8192
MAX_PENDING = 10000
MAX_ROWS = 100000
ORIGIN = "https://erp.jupiterbd.net"
FLOW = {"source_ip", "source_port", "destination_ip", "destination_port", "protocol", "bytes", "packets", "first_seen_at", "last_seen_at", "translated_source_ip", "translated_source_port", "flow_direction"}
NAT = {"private_ip", "private_port", "public_ip", "public_port", "destination_ip", "destination_port", "protocol", "mapping_started_at", "mapping_ended_at"}

def timestamp(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})", value):
        raise ValueError("Explicit offset timestamp required")
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")

def integer(v, maximum):
    if type(v) is not int or not 0 <= v <= maximum:
        raise ValueError("Invalid integer")
    return v

def normalize(batch, source):
    if not isinstance(batch, dict) or set(batch) != {"source_id", "event_type", "timestamp", "records"}:
        raise ValueError("Unexpected batch fields")
    sid = batch["source_id"]
    if not isinstance(sid, str) or not 1 <= len(sid) <= 256 or any(ord(c)<32 for c in sid):
        raise ValueError("Stable source event ID required")
    kind = batch["event_type"]
    if kind not in ("flow_batch", "nat_mapping_batch"):
        raise ValueError("Only Flow/NAT metadata is accepted")
    at = timestamp(batch["timestamp"])
    rows = batch["records"]
    if not isinstance(rows,list) or not 1<=len(rows)<=50:
        raise ValueError("Batch size must be 1–50")
    result=[]
    for row in rows:
        flow=kind=="flow_batch"
        if not isinstance(row,dict) or set(row)-(FLOW if flow else NAT):
            raise ValueError("Unexpected record fields; do not supply unverified identity or packet content")
        required={"source_ip","destination_ip","protocol","bytes","packets","first_seen_at","last_seen_at"} if flow else {"private_ip","private_port","public_ip","public_port","protocol","mapping_started_at"}
        if not required.issubset(row) or any(row[k] is None for k in required):
            raise ValueError("Missing required fields")
        out={}
        for k,v in row.items():
            if v is None:
                out[k]=None
            elif k.endswith("_ip"):
                if not isinstance(v,str) or "%" in v: raise ValueError("Invalid address")
                out[k]=str(ipaddress.ip_address(v))
            elif k.endswith("_port"):
                out[k]=integer(v,65535)
            elif k in ("bytes","packets"):
                out[k]=integer(v,9007199254740991)
            elif k.endswith("_at"):
                out[k]=timestamp(v)
            elif k=="protocol":
                protocols=("tcp","udp","icmp","icmpv6","other","gre","esp") if flow else ("tcp","udp","icmp","icmpv6","other")
                if not isinstance(v,str) or v.lower() not in protocols: raise ValueError("Unsupported protocol")
                out[k]=v.lower()
            elif k=="flow_direction":
                if v not in ("inbound","outbound","unknown"): raise ValueError("Invalid direction")
                out[k]=v
        start=out["first_seen_at" if flow else "mapping_started_at"]
        end=out.get("last_seen_at" if flow else "mapping_ended_at")
        if end and end<start: raise ValueError("Reversed observation interval")
        result.append(out)
    event_id="cloudlog:"+hashlib.sha256((source+"\0"+sid).encode()).hexdigest()
    payload=json.dumps({"event_id":event_id,"event_type":kind,"timestamp":at,"records":result},ensure_ascii=True,separators=(",",":"),sort_keys=True)
    if len(payload.encode())>MAX_BYTES: raise ValueError("Batch exceeds 8 KiB")
    return event_id,payload,len(result)

def configured_origin(value=None):
    # Custom destinations are explicit local configuration, never URLs
    # supplied by an HTTP response. Preserve the existing legacy default.
    value=ORIGIN if value is None else value
    if not isinstance(value,str) or len(value)>512 or any(ord(c)<=32 or ord(c)>=127 for c in value) or any(c in value for c in ("\\","%","?","#")):
        raise ValueError("Invalid ERP HTTPS origin")
    try:
        u=urlsplit(value)
        host=u.hostname
        port=u.port
        if u.scheme!="https" or not host or u.username is not None or u.password is not None or u.path not in ("","/") or u.query or u.fragment or u.netloc.endswith(":"):
            raise ValueError("Invalid ERP HTTPS origin")
        if port is not None and not 1<=port<=65535:
            raise ValueError("Invalid ERP HTTPS port")
        try:
            address=ipaddress.ip_address(host)
            authority=f"[{address}]" if address.version==6 else str(address)
        except ValueError:
            if len(host)>253 or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?",p) for p in host.split(".")) or all(c in "0123456789." for c in host):
                raise ValueError("Invalid ERP HTTPS hostname")
            authority=host
        expected="["+host+"]" if ":" in host else host
        if u.netloc.lower() not in (expected,expected+":"+str(port)):
            raise ValueError("Invalid ERP authority")
        return "https://"+authority+(":"+str(port) if port not in (None,443) else "")
    except (ValueError,UnicodeError) as e:
        raise ValueError("Invalid ERP HTTPS origin") from e

def binding_source(source,origin=None):
    if not isinstance(source,str) or not re.fullmatch(r"[A-Za-z0-9._-]{1,80}",source):
        raise ValueError("Invalid spool source")
    # Omitted origin is legacy. Any explicit origin requires exact receipts,
    # even if it resolves to the historical ERP hostname. Old binaries
    # cannot open a strict spool under the original source namespace.
    explicit=origin is not None
    origin=configured_origin(origin)
    return "!origin:"+hashlib.sha256((origin+"\0"+source).encode()).hexdigest() if explicit else source

def require_binding(db,router,source,origin=None):
    if db.execute("SELECT router_id,source FROM binding WHERE id=1").fetchone()!=(router,binding_source(source,origin)):
        raise ValueError("Spool destination/router/source binding mismatch")

def open_spool(path,router_id,source,origin=None):
    bound_source=binding_source(source,origin)
    # Run under a dedicated account in a private directory. Never accept a
    # symbolic link or relax the permissions of an existing operator file.
    path=Path(path).absolute()
    parent=path.parent
    if not parent.is_dir() or parent.is_symlink() or stat.S_IMODE(parent.stat().st_mode)&0o077 or parent.stat().st_uid!=os.getuid():
        raise ValueError("Spool parent must be an owned private directory (0700)")
    if path.exists() or path.is_symlink():
        info=path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.getuid() or stat.S_IMODE(info.st_mode)&0o077:
            raise ValueError("Spool file must be an owned private regular file")
    else:
        fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600);os.close(fd)
    db=sqlite3.connect(path,timeout=10)
    db.execute("PRAGMA synchronous=FULL")
    db.executescript("""CREATE TABLE IF NOT EXISTS binding(id INTEGER PRIMARY KEY CHECK(id=1),router_id INTEGER NOT NULL,source TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS spool(event_id TEXT PRIMARY KEY,payload TEXT NOT NULL,digest TEXT NOT NULL,record_count INTEGER NOT NULL,state TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,last_status TEXT NOT NULL DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP,acked_at TEXT);
""")
    try:
        with db:
            db.execute("BEGIN IMMEDIATE")
            prior=db.execute("SELECT router_id,source FROM binding WHERE id=1").fetchone()
            if prior is None:
                if db.execute("SELECT EXISTS(SELECT 1 FROM spool)").fetchone()[0]:
                    raise ValueError("Unbound spool requires reconciliation")
                db.execute("INSERT INTO binding VALUES(1,?,?)",(router_id,bound_source))
            require_binding(db,router_id,source,origin)
        return db
    except BaseException:
        db.close()
        raise

def enqueue(db,batch,source,origin=None,checkpoint=None):
    bound_source=binding_source(source,origin)
    eid,payload,count=normalize(batch,source)
    digest=hashlib.sha256(payload.encode()).hexdigest()
    # The receiver owns one transaction for its staging window and cursor.
    # A manual enqueue retains its original independent transaction.
    if checkpoint is not None and not db.in_transaction:
        raise ValueError("Checkpoint-owned spool requires matching staging checkpoint transaction")
    with (nullcontext() if checkpoint is not None else db):
        if checkpoint is None: db.execute("BEGIN IMMEDIATE")
        binding=db.execute("SELECT source FROM binding WHERE id=1").fetchone()
        if binding!=(bound_source,): raise ValueError("Spool source binding mismatch")
        # Manual enqueue must not inject rows into a checkpoint-owned spool,
        # even if ownership changed after the caller's CLI preflight.
        owned=db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='oracle_sync_checkpoint'").fetchone()
        if owned:
            current=db.execute("SELECT source_key,last_rowid,anchor FROM oracle_sync_checkpoint WHERE id=1").fetchone()
            if checkpoint is None or current!=checkpoint:
                raise ValueError("Checkpoint-owned spool requires matching staging checkpoint")
        elif checkpoint is not None:
            raise ValueError("Staging checkpoint missing")
        prior=db.execute("SELECT digest FROM spool WHERE event_id=?",(eid,)).fetchone()
        if prior:
            if prior[0]!=digest: raise ValueError("Source event ID reused with changed data")
            return False
        pending,total=db.execute("SELECT SUM(state!='acked'),COUNT(*) FROM spool").fetchone()
        if (pending or 0)>=MAX_PENDING or total>=MAX_ROWS: raise ValueError("Spool limit reached; stop producer and review capacity")
        db.execute("INSERT INTO spool(event_id,payload,digest,record_count) VALUES(?,?,?,?)",(eid,payload,digest,count))
    return True

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None

def unique_ack_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Ambiguous ACK field")
        result[key] = value
    return result

def reject_ack_constant(_):
    raise ValueError("Non-finite ACK number")

def finite_ack_float(value):
    result=float(value)
    if not math.isfinite(result):
        raise ValueError("Non-finite ACK number")
    return result

def post(router,token,payload,origin=None):
    exact=origin is not None
    origin=configured_origin(origin)
    headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"}
    # Newly configured destinations must implement the exact receipt
    # contract. Keep existing installations on their legacy protocol.
    if exact: headers["X-Jupiter-Accounting-Receipt"]="sha256-v1"
    req=urllib.request.Request(origin+"/api/network-accounting-ingest/"+str(router),data=payload.encode(),headers=headers,method="POST")
    status=0
    try:
        with urllib.request.build_opener(NoRedirect()).open(req,timeout=20) as response:
            status=response.status
            raw=response.read(16385)
            # A bounded HTTPResponse.read() can return a short body without
            # raising IncompleteRead. Check remaining declared bytes too.
            remaining=getattr(response,"length",None)
            if len(raw)>16384 or (type(remaining) is int and remaining>0):
                return status,{}
            # The HTTP response code must survive malformed/ambiguous ACKs.
            # A 2xx without a valid JSON receipt is NOT a transport outage
            # and must never clear a durable queue record.
            return status,json.loads(raw.decode("utf-8"),object_pairs_hook=unique_ack_object,
                                     parse_constant=reject_ack_constant,parse_float=finite_ack_float)
    except urllib.error.HTTPError as e:
        status=e.code
        e.close()
        return status,{}
    except (OSError,ValueError,urllib.error.URLError,http.client.HTTPException,RecursionError):
        return status,{}

def drain(db,router,token,limit=20,send=post,pause=time.sleep,retry_attempts=1,before_attempt=None,origin=None,source=None):
    exact=origin is not None
    # Do not normalize an omitted origin into a strict explicit origin.
    if exact: origin=configured_origin(origin)
    if not re.fullmatch(r"[a-fA-F0-9]{64}",token or ""): raise ValueError("Router token required in environment")
    if not 1<=limit<=100 or type(retry_attempts) is not int or not 1<=retry_attempts<=5:
        raise ValueError("Invalid drain or retry limit")
    binding=db.execute("SELECT router_id,source FROM binding WHERE id=1").fetchone()
    if source is None:
        if not binding or binding[0]!=router or exact or not re.fullmatch(r"[A-Za-z0-9._-]{1,80}",binding[1]):
            raise ValueError("Explicit destination/source required for this spool")
        source=binding[1]
    require_binding(db,router,source,origin)
    if exact and send is not post:
        raise ValueError("Exact receipt mode requires the bound HTTPS transport")
    if before_attempt is not None and not callable(before_attempt):
        raise ValueError("Invalid delivery authorization guard")
    # Keep the existing default (one attempt). Explicitly enabled bounded
    # transient retries never hold the SQLite lock while backing off.
    # All failures retain the payload and stable event ID for later replay.
    count=0
    last_event=None
    tries=0
    while count<limit:
        with db:
            db.execute("BEGIN IMMEDIATE")
            # Checkpoint-owned spools must use the receiver adapter guard,
            # including when ownership changes during retry backoff.
            if before_attempt is None and db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='oracle_sync_checkpoint'").fetchone():
                raise ValueError("Checkpoint-owned spool requires the receiver delivery guard")
            row=db.execute("SELECT event_id,payload,record_count,digest FROM spool WHERE state='pending' ORDER BY rowid LIMIT 1").fetchone()
            if not row: break
            eid,payload,n,digest=row
            if eid!=last_event:
                last_event=eid
                tries=0
            try:
                envelope=json.loads(payload)
                intact=(hashlib.sha256(payload.encode()).hexdigest()==digest and
                        isinstance(envelope,dict) and envelope.get("event_id")==eid and
                        envelope.get("event_type") in ("flow_batch","nat_mapping_batch") and
                        isinstance(envelope.get("records"),list) and
                        len(envelope["records"])==n and 1<=n<=50 and
                        len(payload.encode())<=MAX_BYTES)
                at=dt.datetime.fromisoformat(envelope["timestamp"].replace("Z","+00:00")) if intact else None
                if at is None or at.tzinfo is None: raise ValueError("Spool integrity")
                age=(dt.datetime.now(UTC)-at).total_seconds()
            except (ValueError,TypeError,AttributeError,KeyError,OverflowError,RecursionError):
                db.execute("UPDATE spool SET last_status='integrity_error' WHERE event_id=?",(eid,))
                break
            if age>30*86400 or age < -300:
                db.execute("UPDATE spool SET last_status='outside_ingest_time_window' WHERE event_id=?",(eid,))
                break
            # Guard rejection is not a transport error. Preserve the pending
            # record and do not send or retry under a changed source binding.
            if before_attempt is not None: before_attempt()
            require_binding(db,router,source,origin)
            try:
                status,reply=post(router,token,payload,origin=origin) if send is post else send(router,token,payload)
            except (OSError,ValueError): status,reply=0,{}
            tries+=1
            # The deployed Worker returns either processed duplicate + zero
            # accepted, or full accepted count and matching type. Never
            # accept contradictory duplicate/accepted combinations.
            ack=(type(status) is int and 200<=status<300 and
                 isinstance(reply,dict) and reply.get("success") is True and
                 type(reply.get("accepted")) is int and
                 ((reply.get("duplicate") is True and reply["accepted"]==0 and
                   reply.get("event_type",envelope["event_type"])==envelope["event_type"]) or
                  (reply.get("duplicate",False) is False and reply["accepted"]==n and
                   reply.get("event_type")==envelope["event_type"])))
            if ack and exact:
                ack=(reply.get("event_id")==eid and reply.get("event_type")==envelope["event_type"] and
                     type(reply.get("router_id")) is int and reply["router_id"]==router and
                     type(reply.get("record_count")) is int and reply["record_count"]==n and
                     reply.get("payload_sha256")==digest)
            if ack:
                db.execute("UPDATE spool SET state='acked',payload='',attempts=attempts+1,last_status='ack',acked_at=CURRENT_TIMESTAMP WHERE event_id=?",(eid,))
                count+=1
            else:
                safe_status=status if type(status) is int and 100<=status<=599 else 0
                db.execute("UPDATE spool SET attempts=attempts+1,last_status=? WHERE event_id=?",("http_"+str(safe_status),eid))
        if ack:
            last_event=None
            pause(1)
            continue
        # Auth, conflict, malformed success and other permanent/ambiguous
        # responses stop without discarding the pending record. A future
        # explicit drain can retry them after operator reconciliation.
        transient=(type(status) is int and (status in (0,408,429) or 500<=status<=599))
        if not transient or tries>=retry_attempts: break
        pause(min(30,2**(tries-1)))
    return count

def main():
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--spool",required=True);p.add_argument("--router-id",type=int,required=True);p.add_argument("--source",required=True)
    p.add_argument("--erp-origin",help="Explicit provisioned HTTPS origin; exact receipts, immutable per spool")
    sub=p.add_subparsers(dest="cmd",required=True);sub.add_parser("enqueue");sub.add_parser("status");d=sub.add_parser("drain");d.add_argument("--limit",type=int,default=20);d.add_argument("--enable-send",action="store_true");d.add_argument("--retry-attempts",type=int,choices=range(1,6),default=1)
    a=p.parse_args()
    if a.router_id<1 or not re.fullmatch(r"[A-Za-z0-9._-]{1,80}",a.source):p.error("Invalid router or source")
    db=open_spool(a.spool,a.router_id,a.source,a.erp_origin)
    try:
        if a.cmd in ("enqueue","drain") and db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='oracle_sync_checkpoint'").fetchone():
            raise ValueError("Checkpoint-owned spool requires the receiver sync adapter")
        if a.cmd=="enqueue":
            # Only newline-delimited normalized batches; no raw source guess.
            count=0
            for line in sys.stdin.buffer:
                if len(line)>32768: raise ValueError("Input line too large")
                if line.strip(): count+=int(enqueue(db,json.loads(line),a.source,a.erp_origin))
            print(json.dumps({"new_batches":count}))
        elif a.cmd=="status":
            print(json.dumps(dict(db.execute("SELECT state,COUNT(*) FROM spool GROUP BY state").fetchall())))
        else:
            if not a.enable_send: raise ValueError("Sending requires explicit --enable-send")
            print(json.dumps({"acked_batches":drain(db,a.router_id,os.environ.get("JUPITER_ROUTER_TOKEN",""),a.limit,retry_attempts=a.retry_attempts,origin=a.erp_origin,source=a.source)}))
    finally: db.close()

if __name__=="__main__":
    try: main()
    except (ValueError,OSError,sqlite3.Error) as e:
        # Never echo raw inputs, paths, token, remote body, or customer data.
        print("Forwarder stopped; inspect configuration and retained spool.",file=sys.stderr)
        sys.exit(1)

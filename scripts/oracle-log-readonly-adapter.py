#!/usr/bin/env python3
"""Inspect the existing Oracle JSON receiver without changing its DB or service.
Only explicitly normalized Flow/NAT batches can be staged, never arbitrary logs.
No network transmission. Default mode reports aggregate counts only."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
from contextlib import closing

spec=importlib.util.spec_from_file_location("forwarder",Path(__file__).with_name("cloud-ip-log-forwarder.py"))
forwarder=importlib.util.module_from_spec(spec)
spec.loader.exec_module(forwarder)

def open_receiver(path):
    path=Path(path).resolve(strict=True)
    db=sqlite3.connect(path.as_uri()+"?mode=ro",uri=True,timeout=5)
    db.execute("PRAGMA query_only=ON")
    columns={x[1] for x in db.execute("PRAGMA table_info(events)")}
    if not {"event_id","source","payload","received_at"}<=columns:
        db.close()
        raise ValueError("Unsupported receiver schema")
    return db

def strict_object(pairs):
    out={}
    for k,v in pairs:
        if k in out: raise ValueError("Duplicate JSON field")
        out[k]=v
    return out

def reject_constant(_): raise ValueError("Nonfinite JSON")

def examine(db,source,after,limit,spool=None,namespace=None):
    # Explicit source selection prevents cross-router source inference. Cursor
    # is returned to the operator, not persisted or advanced automatically.
    if not 1<=limit<=500 or after<0:raise ValueError("Invalid batch window")
    result={"examined":0,"eligible":0,"unsupported":0,"staged":0,"duplicate":0,"last_rowid":after,"blocked_at":None}
    rows=db.execute("SELECT rowid,event_id,source,payload FROM events WHERE source=? AND rowid>? ORDER BY rowid LIMIT ?",(source,after,limit))
    for rid,eid,src,raw in rows:
        result["examined"]+=1
        try:
            if not isinstance(raw,str) or len(raw)>32768:raise ValueError("Unsupported payload size")
            event=json.loads(raw,object_pairs_hook=strict_object,parse_constant=reject_constant)
            if not isinstance(event,dict) or set(event)!={"event_id","source","event_type","timestamp","records"}:
                raise ValueError("Not a normalized receiver envelope")
            if event["event_id"]!=eid or event["source"]!=src:raise ValueError("Receiver identity mismatch")
            batch={"source_id":eid,"event_type":event["event_type"],"timestamp":event["timestamp"],"records":event["records"]}
            forwarder.normalize(batch,namespace or "inspection")
        except (ValueError,TypeError,RecursionError,OverflowError):
            result["unsupported"]+=1
            if spool is not None:
                result["blocked_at"]=rid
                break
            result["last_rowid"]=rid
            continue
        result["eligible"]+=1
        if spool is not None:
            if forwarder.enqueue(spool,batch,namespace):result["staged"]+=1
            else:result["duplicate"]+=1
        result["last_rowid"]=rid
    return result

def main():
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--db",default="/opt/jupiterbd-collector/data/receiver.db")
    p.add_argument("--source",required=True,help="Verified existing event source; not a guessed router ID")
    p.add_argument("--after-rowid",type=int,default=0)
    p.add_argument("--limit",type=int,default=100)
    p.add_argument("--stage",action="store_true")
    p.add_argument("--spool")
    p.add_argument("--router-id",type=int)
    p.add_argument("--namespace")
    a=p.parse_args()
    if not 1<=len(a.source)<=200 or not 1<=a.limit<=500 or a.after_rowid<0:p.error("Invalid inspection range")
    if a.stage and (not a.spool or not a.router_id or a.router_id<1 or not re.fullmatch(r"[A-Za-z0-9._-]{1,80}",a.namespace or "")):
        p.error("Staging requires explicit verified router ID, namespace and private spool")
    if not a.stage and any(x is not None for x in (a.spool,a.router_id,a.namespace)):
        p.error("Staging options require --stage")
    with closing(open_receiver(a.db)) as db:
        if a.stage:
            if Path(a.db).resolve()==Path(a.spool).resolve():raise ValueError("Spool must be a separate file")
            with closing(forwarder.open_spool(a.spool,a.router_id,a.namespace)) as spool:
                result=examine(db,a.source,a.after_rowid,a.limit,spool,a.namespace)
        else:result=examine(db,a.source,a.after_rowid,a.limit)
    print(json.dumps(result,sort_keys=True))
    return 2 if result["blocked_at"] is not None else 0
if __name__=="__main__":
    try:sys.exit(main())
    except (ValueError,TypeError,OSError,sqlite3.Error):
        print("Inspection stopped; verify receiver schema, source mapping and private spool. No raw event printed.",file=sys.stderr)
        sys.exit(1)

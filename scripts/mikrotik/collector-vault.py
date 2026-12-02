#!/usr/bin/env python3
"""Mirror an installation-owned D1 export and encrypted network config receipts."""
import datetime as dt
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit
from uuid import UUID

UTC = dt.timezone.utc
PREFIX = "host-vault-v1"
ROOT = Path("/var/backups/jupiterbd-erp")
MANIFEST = "receipt.json"


def hash_file(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream,"sha256").hexdigest()


def export_call(config, endpoint, body):
    account, db = config["account"], str(UUID(config["database"]))
    if not re.fullmatch(r"[a-f0-9]{32}",account):
        raise ValueError("Invalid account")
    with_connection = http.client.HTTPSConnection("api.cloudflare.com",timeout=60)
    try:
        with_connection.request("POST",f"/client/v4/accounts/{account}/d1/database/{db}/{endpoint}",
                                json.dumps(body),{"Authorization":"Bearer "+config["d1_token"],"Content-Type":"application/json"})
        res=with_connection.getresponse()
        if res.status!=200:
            raise ValueError("D1 request failed")
        raw=res.read(4*1024*1024+1)
        if len(raw)>4*1024*1024:
            raise ValueError("D1 reply exceeds limit")
        data=json.loads(raw)
        if not data.get("success"):
            raise ValueError("D1 operation rejected")
        return data["result"]
    finally:
        with_connection.close()


def download_sql(cfg, out):
    opts={"output_format":"polling"}
    for _ in range(120):
        state=export_call(cfg,"export",opts)
        if state.get("status")=="complete":
            break
        if state.get("status")=="error" or not state.get("at_bookmark"):
            raise ValueError("D1 export did not complete")
        opts["current_bookmark"]=state["at_bookmark"]
        time.sleep(5)
    else:
        raise ValueError("D1 export timed out")
    url=urlsplit(state["result"]["signed_url"])
    if url.scheme!="https" or not url.hostname or url.username or url.password or url.port not in (None,443):
        raise ValueError("Invalid signed export URL")
    # No API credentials and no redirect forwarding on the signed object download.
    conn=http.client.HTTPSConnection(url.hostname,timeout=60)
    try:
        conn.request("GET",url.path+("?"+url.query if url.query else ""))
        res=conn.getresponse()
        if res.status!=200:
            raise ValueError("Export download failed")
        free=shutil.disk_usage(out.parent).free
        limit=min(int(cfg["max_sql_bytes"]),free//4)
        received=0
        with out.open("xb") as dest:
            while chunk:=res.read(1024*1024):
                received+=len(chunk)
                if received>limit:
                    raise ValueError("Private restore workspace capacity exceeded")
                dest.write(chunk)
        if not received or (res.getheader("Content-Length") and received!=int(res.getheader("Content-Length"))):
            raise ValueError("Incomplete export")
    finally:
        conn.close()
    return state["at_bookmark"]


def restore_sql(dump,database):
    if database.exists():
        raise ValueError("Isolated restore needs a new file")
    conn=sqlite3.connect(database)
    try:
        triggers=[]
        leading=re.compile(r"^(?:\s+|--[^\n]*(?:\n|$)|/\*.*?\*/)*",re.S)
        def apply(stmt):
            stripped=stmt[leading.match(stmt).end():]
            if not stripped:
                return
            if re.match(r"CREATE\s+TRIGGER\b",stripped,re.I):
                triggers.append(stmt)
            else:
                conn.execute(stmt)
        # No ATTACH or extension loading in an offline restore.
        conn.set_authorizer(lambda op,*_: sqlite3.SQLITE_DENY if op in (sqlite3.SQLITE_ATTACH,sqlite3.SQLITE_DETACH) else sqlite3.SQLITE_OK)
        buf=[]
        with dump.open(encoding="utf-8-sig") as src:
            for line in src:
                buf.append(line)
                if not line.rstrip().endswith(";"):
                    continue
                sql="".join(buf)
                if not sqlite3.complete_statement(sql):
                    continue
                start=0
                for matched in re.finditer(";",sql):
                    pos=matched.end()
                    if sqlite3.complete_statement(sql[start:pos]):
                        apply(sql[start:pos])
                        start=pos
                apply(sql[start:])
                buf.clear()
        if buf and "".join(buf)[leading.match("".join(buf)).end():].strip():
            raise ValueError("Truncated SQL export")
        for stmt in triggers:
            conn.execute(stmt)
        conn.commit()
        if conn.execute("PRAGMA integrity_check").fetchall()!=[("ok",)] or conn.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("SQLite restore integrity failed")
        schema=conn.execute("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name").fetchall()
        core=("customers","invoices","payments","staff","d1_migrations")
        counts={name:conn.execute("SELECT count(*) FROM "+name).fetchone()[0] for name in core}
        return {"tables":counts,"schema_sha256":hashlib.sha256(json.dumps(schema).encode()).hexdigest()}
    finally:
        conn.close()


def external(argv):
    subprocess.run(argv,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                   check=True,timeout=3600)


def rclone(cfg,*args):
    external(["/usr/bin/rclone","--config",str(Path(os.environ["CREDENTIALS_DIRECTORY"])/"rclone.conf"),*args])


def mirror_configs(cfg,stage):
    result=[]
    # The global D1 vault requires its own operator-provisioned installation; a POP node never inherits it.
    tenant=cfg["tenant"]
    if tenant!="owner_standalone":
        raise ValueError("Full database vault requires an owner installation")
    cursor=""
    while True:
        rows=export_call(cfg,"query",{"sql":"SELECT q.id,q.device_id,q.vendor_key,q.receipt_json FROM network_config_backup_requests q WHERE q.tenant_id=? AND q.status='completed' AND q.id>? AND NOT EXISTS(SELECT 1 FROM network_config_backup_requests n WHERE n.tenant_id=q.tenant_id AND n.device_id=q.device_id AND n.status='completed' AND (n.requested_ms,n.id)>(q.requested_ms,q.id)) ORDER BY q.id LIMIT 50","params":[tenant,cursor]})[0]["results"]
        if not rows:
            return result
        for row in rows:
            uid=str(UUID(row["id"]))
            device=int(row["device_id"])
            vendor=row["vendor_key"]
            if device<1 or not re.fullmatch(r"[a-z0-9_-]{1,64}",vendor):
                raise ValueError("Invalid device receipt")
            receipt=json.loads(row["receipt_json"])
            key=f"backups/{uid}/network/{tenant}/{device}/{vendor}.config.enc"
            if (receipt["key"]!=key or receipt["format"]!="jupiterbd-backup-chunk-v1"
                    or not 29<=receipt["ciphertextBytes"]<=4194332 or not re.fullmatch(r"[a-f0-9]{64}",receipt["sha256"])):
                raise ValueError("Invalid encrypted config metadata")
            dest=stage/(uid+".config.enc")
            rclone(cfg,"copyto","--immutable",cfg["r2_root"]+"/"+key,str(dest))
            if dest.stat().st_size!=receipt["ciphertextBytes"] or hash_file(dest)!=receipt["sha256"]:
                raise ValueError("Router config mirror checksum failed")
            result.append({"device":device,"vendor":vendor,"receipt":receipt,"name":dest.name})
            cursor=row["id"]


def owned_receipt(path, cfg):
    if path.is_symlink() or not path.is_dir() or not re.fullmatch(r"\d{4}-\d\d-\d\d",path.name):
        raise ValueError("Invalid vault snapshot directory")
    record=json.loads((path/MANIFEST).read_text())
    if record["format"]!=PREFIX or record["database"]!=cfg["database"] or record["day"]!=path.name:
        raise ValueError("Unmanaged vault entry")
    return record


def run(cfg, mode):
    if cfg["tenant"]!="owner_standalone" or not re.fullmatch(r"[\w-]+:[A-Za-z0-9._/-]+",cfg["r2_root"]) or ".." in cfg["r2_root"]:
        raise ValueError("Invalid vault scope")
    today=dt.datetime.now(UTC).date()
    day=today.isoformat()
    base=ROOT/str(UUID(cfg["database"]))
    base.mkdir(mode=0o700,parents=True,exist_ok=True)
    runtime=Path(os.environ["RUNTIME_DIRECTORY"])
    with (base/".lock").open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        with tempfile.TemporaryDirectory(dir=runtime) as tmp:
            scratch=Path(tmp)
            if mode=="restore":
                candidates=sorted((p for p in base.iterdir() if re.fullmatch(r"\d{4}-\d\d-\d\d",p.name)),reverse=True)
                if not candidates:
                    raise ValueError("No vault snapshot")
                path=candidates[0]
                receipt=owned_receipt(path,cfg)
                enc=path/"database.sql.age"
                if hash_file(enc)!=receipt["ciphertext_sha256"]:
                    raise ValueError("Offline ciphertext checksum failed")
                out=scratch/"restore.sql"
                external(["/usr/bin/age","-d","-i",str(Path(os.environ["CREDENTIALS_DIRECTORY"])/"age.identity"),"-o",str(out),str(enc)])
                if hash_file(out)!=receipt["sql_sha256"] or restore_sql(out,scratch/"restore.sqlite")!=receipt["proof"]:
                    raise ValueError("Offline restore mismatch")
                print("PASS isolated vault restore",path.name)
                return
            ready=base/day
            if not ready.exists():
                with tempfile.TemporaryDirectory(dir=base,prefix=".stage-") as tmpstage:
                    stage=Path(tmpstage)/"archive"
                    stage.mkdir(mode=0o700)
                    dump=scratch/"snapshot.sql"
                    bookmark=download_sql(cfg,dump)
                    enc=stage/"database.sql.age"
                    external(["/usr/bin/age","-r",cfg["age_recipient"],"-o",str(enc),str(dump)])
                    source_hash=hash_file(dump)
                    dump.unlink()
                    external(["/usr/bin/age","-d","-i",str(Path(os.environ["CREDENTIALS_DIRECTORY"])/"age.identity"),"-o",str(dump),str(enc)])
                    if hash_file(dump)!=source_hash:
                        raise ValueError("Encrypted SQL round-trip failed")
                    proof=restore_sql(dump,scratch/"drill.sqlite")
                    configs=mirror_configs(cfg,stage)
                    receipt={"format":PREFIX,"database":cfg["database"],"day":day,"bookmark":bookmark,
                             "sql_sha256":source_hash,"ciphertext_sha256":hash_file(enc),"proof":proof,"configs":configs}
                    (stage/MANIFEST).write_text(json.dumps(receipt,sort_keys=True))
                    # Persist the local archive first. A retry after upload failure uses identical bytes.
                    os.rename(stage,ready)
            receipt=owned_receipt(ready,cfg)
            if hash_file(ready/"database.sql.age")!=receipt["ciphertext_sha256"]:
                raise ValueError("Local vault checksum failed")
            for item in receipt["configs"]:
                if not re.fullmatch(r"[a-f0-9-]{36}\.config\.enc",item["name"]) or hash_file(ready/item["name"])!=item["receipt"]["sha256"]:
                    raise ValueError("Local router backup checksum failed")
            remote=cfg["r2_root"]+"/"+PREFIX+"/"+cfg["database"]+"/"+day
            rclone(cfg,"copy","--immutable",str(ready),remote)
            rclone(cfg,"check","--download","--one-way",str(ready),remote)
            seal=scratch/"verified.sha256"
            seal.write_text(hash_file(ready/MANIFEST)+"\n")
            rclone(cfg,"copyto","--immutable",str(seal),remote+"/verified.sha256")
            for entry in base.iterdir():
                if re.fullmatch(r"\d{4}-\d\d-\d\d",entry.name) and dt.date.fromisoformat(entry.name)<=today-dt.timedelta(days=30):
                    owned_receipt(entry,cfg)
                    shutil.rmtree(entry)
            print("PASS encrypted dual-vault copy",day,"router receipts",len(receipt["configs"]))


if __name__=="__main__":
    try:
        mode=sys.argv[1]
        if mode not in ("backup","restore"):
            raise ValueError("Unknown mode")
        os.umask(0o077)
        cfg=json.loads((Path(os.environ["CREDENTIALS_DIRECTORY"])/"vault.json").read_text())
        run(cfg,mode)
    except Exception as error:
        print("Vault operation failed:",type(error).__name__,file=sys.stderr)
        sys.exit(1)

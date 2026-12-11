"""Create and verify private SQLite recovery snapshots. No production writes."""
import json
import hashlib
import tempfile
import os
import re
import sqlite3
import sys
import time
import urllib.request
import urllib.parse
from pathlib import Path
from contextlib import closing


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("Redirect refused")


def check(file, tenant):
    with closing(sqlite3.connect(file.resolve().as_uri()+"?mode=ro", uri=True)) as db, db:
        db.execute("PRAGMA trusted_schema=OFF")
        if db.execute("PRAGMA integrity_check").fetchall()!=[("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Database integrity or referential check failed")
        tables={row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if not {"customers","settings","staff"}<=tables:
            raise ValueError("ERP tables missing")
        ids=list(db.execute("SELECT tenant_id FROM tenant_installation_state LIMIT 2")) if "tenant_installation_state" in tables else []
        if ids!=[(tenant,)] and not (tenant=="owner_standalone" and not ids):
            raise ValueError("Snapshot installation identity mismatch")


def import_dump(source, dest, defer_schema=False):
    with closing(sqlite3.connect(dest)) as db, db:
        db.execute("PRAGMA trusted_schema=OFF")
        def allowed(action, arg, other, schema, trigger):
            if defer_schema and (schema=="temp" or (action==sqlite3.SQLITE_PRAGMA and str(arg).lower() in ("journal_mode","locking_mode","wal_checkpoint","temp_store"))):
                return sqlite3.SQLITE_DENY
            if action in (sqlite3.SQLITE_ATTACH,sqlite3.SQLITE_DETACH) or (action==sqlite3.SQLITE_PRAGMA and str(arg).lower() in ("writable_schema","trusted_schema","temp_store_directory","data_store_directory")) or (action==sqlite3.SQLITE_FUNCTION and str(other).lower() in ("load_extension","writefile","readfile")):
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK
        db.set_authorizer(allowed)
        deferred={"INDEX":[],"VIEW":[],"TRIGGER":[]}
        def execute(statement):
            # D1 dumps can interleave triggers with row inserts. Replay schema
            # objects only after all original rows, avoiding side effects.
            prefix=re.sub(r"\A(?:\s|--[^\n]*(?:\n|$)|/\*.*?\*/)*","",statement,flags=re.S)
            kind=re.match(r"CREATE\s+(?:UNIQUE\s+)?(INDEX|VIEW|TRIGGER)\b",prefix,re.I)
            if defer_schema and kind:
                deferred[kind.group(1).upper()].append(statement)
            else:
                db.execute(statement)
        # complete_statement respects semicolons in strings and trigger bodies.
        buffer=""
        # Preserve original schema text, including CRLF; fingerprints hash exact DDL.
        with source.open(encoding="utf-8-sig", newline="") as stream:
            for line in stream:
                for part in line.splitlines(keepends=True):
                    cursor=0
                    for end in re.finditer(";",part):
                        buffer+=part[cursor:end.end()]
                        cursor=end.end()
                        if sqlite3.complete_statement(buffer):
                            execute(buffer)
                            buffer=""
                    buffer+=part[cursor:]
                    if len(buffer)>100_000_000:
                        raise ValueError("Oversized SQL statement")
        if buffer.strip():
            execute(buffer)
        for kind in ("INDEX","VIEW","TRIGGER"):
            for statement in deferred[kind]:
                db.execute(statement)


def restore_offline(cfg, destination):
    """Restore an already downloaded, verified SQL dump; no provider access."""
    source=Path(cfg["sql_source"]).resolve(strict=True)
    expected=cfg["sql_sha256"]
    if not re.fullmatch(r"[a-fA-F0-9]{64}",expected):
        raise ValueError("Invalid expected SQL SHA256")
    if not source.is_file() or source.stat().st_mode & 0o077:
        raise ValueError("SQL source must be a private regular file")
    destination=destination.absolute()
    if destination.exists() or destination.is_symlink():
        raise ValueError("Restore destination already exists")
    if destination.parent.stat().st_mode & 0o077:
        raise ValueError("Restore directory must be private")
    def digest():
        with source.open("rb") as stream:
            return hashlib.file_digest(stream,"sha256").hexdigest()
    if digest()!=expected.lower():
        raise ValueError("SQL hash mismatch")
    with tempfile.TemporaryDirectory(prefix=".restore-",dir=destination.parent) as work:
        staged=Path(work)/"restored.sqlite"
        with open(staged,"xb",opener=lambda path,flags: os.open(path,flags,0o600)):
            pass
        import_dump(source,staged,defer_schema=True)
        if digest()!=expected.lower():
            raise ValueError("SQL source changed during restore")
        check(staged,cfg["tenant"])
        with staged.open("rb") as stream:
            os.fsync(stream.fileno())
        # Atomic, no-replace publication; preserve both original dump and backup.
        os.link(staged,destination)
        fd=os.open(destination.parent,os.O_RDONLY|os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def d1_snapshot(cfg, destination):
    cf=cfg["cloudflare"]
    if not re.fullmatch("[a-fA-F0-9]{32}",cf["account"]) or not re.fullmatch("[a-fA-F0-9-]{36}",cf["database"]):
        raise ValueError("Invalid D1 identity")
    endpoint="https://api.cloudflare.com/client/v4/accounts/{}/d1/database/{}/export".format(cf["account"],cf["database"])
    opener=urllib.request.build_opener(NoRedirect())
    params={"output_format":"polling"}
    for _ in range(180):
        req=urllib.request.Request(endpoint, data=json.dumps(params).encode(), headers={"Content-Type":"application/json","Authorization":"Bearer "+os.environ[cf["token_env"]]})
        with opener.open(req,timeout=30) as response:
            payload=json.load(response)
        result=payload["result"]
        if not payload.get("success") or result.get("status")=="error":
            raise ValueError("D1 export failed")
        if result.get("status")=="complete":
            break
        bookmark=result.get("at_bookmark")
        if not bookmark:
            raise ValueError("Missing export bookmark")
        params["current_bookmark"]=bookmark
        time.sleep(3)
    else:
        raise TimeoutError("D1 export did not complete")
    url=urllib.parse.urlsplit(result["result"]["signed_url"])
    allowed_host=cf.get("download_host")
    if url.scheme!="https" or url.username or url.password or url.port or not (url.hostname and (url.hostname.endswith(".r2.cloudflarestorage.com") or allowed_host and url.hostname==allowed_host)):
        raise ValueError("Invalid export download origin")
    dump=destination.with_suffix(".sql")
    with opener.open(url.geturl(),timeout=120) as response,dump.open("xb") as output:
        while block:=response.read(1024*1024):
            output.write(block)
    import_dump(dump,destination)
    dump.unlink()


if __name__=="__main__":
    os.umask(0o077)
    cmd,config_file,target=sys.argv[1:]
    cfg=json.loads(Path(config_file).read_text(encoding="utf-8"))
    dest=Path(target)
    if cmd=="restore-offline":
        restore_offline(cfg,dest)
        sys.exit(0)
    if cmd=="snapshot":
        if dest.exists():
            raise ValueError("Snapshot file already exists")
        if cfg.get("sqlite_source"):
            source=Path(cfg["sqlite_source"]).resolve(strict=True)
            with sqlite3.connect(source.as_uri()+"?mode=ro",uri=True) as original, sqlite3.connect(dest) as output:
                original.backup(output,pages=1024)
        else:
            d1_snapshot(cfg,dest)
    elif cmd!="verify":
        raise ValueError("Invalid operation")
    check(dest,cfg["tenant"])

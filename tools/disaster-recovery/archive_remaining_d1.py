#!/usr/bin/env python3
"""Archive the three remaining isolated preview/recovery databases.
Reuse the owner-held key and reviewed archive helpers; never retire a source.
"""
import argparse
import datetime
import hashlib
import json
import os
import pathlib
import re
import sqlite3
import stat
import struct
import tempfile
from contextlib import closing

import archive_retired_d1 as legacy
from module_bulk_import import CLI

DEST = ("isp-erp-d1-10-system", "213e81f0-d8ab-429f-aa37-aa6428a238d7")
SOURCES = [
    ("isp-erp-pr-preview-db", "046c3379-83bb-4e54-8a18-a744657e0120"),
    ("stage-jupiterbd-encrypted-restore-db", "a359a57d-b515-41e5-937a-92e263918686"),
    ("stage-jupiterbd-recovery-probe-db", "116331bd-531a-4c01-976d-0d2c93bef087"),
]
KEY = pathlib.Path.home() / "jupiter-retired-archive.key"


def fingerprint(db, binary_real=False):
    qi, lit = legacy.ident, legacy.literal
    def typed(c):
        sql = legacy.typed(c)
        if binary_real:
            old = "'R'||printf('%!.26g'," + qi(c) + ")"
            if sql.count(old) != 1:
                raise ValueError("REAL encoding contract")
            sql = sql.replace(old, "fp64(" + qi(c) + ")")
        return sql
    if binary_real:
        db.create_function("fp64", 1, lambda v: "F" + struct.pack(">d", float(v)).hex())
    objects = [list(x) for x in db.execute(
        "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL "
        "AND substr(name,1,7)!='sqlite_' AND substr(name,1,4)!='_cf_' "
        "ORDER BY type COLLATE BINARY,name COLLATE BINARY")]
    tables = [x[1] for x in objects if x[0] == "table"]
    counts = [[t, db.execute("SELECT COUNT(*) FROM "+qi(t)).fetchone()[0]] for t in tables]
    if len(objects)>1500 or sum(n for _,n in counts)>1000 or any(n>500 for _,n in counts):
        raise ValueError("archive inventory bound")
    data = []
    for t, n in counts:
        if not n:
            continue
        cols = list(db.execute("SELECT name,pk,hidden FROM pragma_table_xinfo("+lit(t)+") ORDER BY cid"))
        mode = db.execute("SELECT wr,type FROM pragma_table_list WHERE schema='main' AND name=?", (t,)).fetchone()
        if not cols or any(c[2]==1 for c in cols) or not mode or mode[1]!="table":
            raise ValueError("column shape")
        names = [c[0] for c in cols]
        rid = None if mode[0] else next((x for x in ("_rowid_","rowid","oid") if x.casefold() not in {n.casefold() for n in names}), None)
        order = [c[0] for c in sorted((c for c in cols if c[1]),key=lambda c:c[1])] if mode[0] else [rid]
        if not order or any(not x for x in order):
            raise ValueError("rowid shape")
        fields = ([] if mode[0] else [rid])+names
        rows = [list(r) for r in db.execute("SELECT "+",".join(typed(c) for c in fields)+" FROM "+qi(t)+" ORDER BY "+",".join(map(qi,order)))]
        if len(rows)!=n or any(v=="?" or not isinstance(v,str) for r in rows for v in r):
            raise ValueError("typed rows")
        data.append([t,fields,rows])
    exists = db.execute("SELECT COUNT(*) FROM sqlite_schema WHERE name='sqlite_sequence'").fetchone()[0]
    seq = [list(r) for r in db.execute("SELECT name,CAST(seq AS TEXT) AS seq FROM sqlite_sequence ORDER BY name COLLATE BINARY,seq")] if exists else []
    if any(not re.fullmatch(r"[0-9]+",s) for _,s in seq) or len({t for t,_ in seq})!=len(seq):
        raise ValueError("sequence shape")
    value = ["jupiter-retired-d1-archive-v1",objects,counts,data,exists,seq]
    return hashlib.sha256(json.dumps(value,ensure_ascii=False,separators=(",",":")).encode()).hexdigest(), len(tables),sum(n for _,n in counts)


def keyfile():
    fd = os.open(KEY,os.O_RDONLY|os.O_NOFOLLOW)
    with os.fdopen(fd,"rb") as f:
        s=os.fstat(f.fileno())
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.geteuid() or s.st_mode&0o077:
            raise ValueError("private owner key required")
        raw=f.read(4097)
    if len(raw)>4096:
        raise ValueError("key size")
    key=raw.decode().rstrip("\r\n")
    if len(key)<24 or "\n" in key or "\r" in key:
        raise ValueError("key shape")
    return key


def receipt(cli,source,aid):
    q=legacy.read_sql(aid)
    n=cli.query(DEST,["SELECT COUNT(*) AS n FROM "+legacy.TABLE+" WHERE archive_id="+legacy.literal(aid)])[0][0]["n"]
    if not 1<=n<=512:
        raise ValueError("archive incomplete")
    rows=[]
    for i in range(0,n,4):
        rows.extend(cli.query(DEST,[q+" LIMIT 4 OFFSET "+str(i)])[0])
    return legacy.decode_rows(source,aid,rows)


def payload(source,aid,cipher,path):
    if not 0<len(cipher)<=8388608:
        raise ValueError("cipher size")
    parts=[cipher[i:i+16384] for i in range(0,len(cipher),16384)]
    stamp=datetime.datetime.now(datetime.timezone.utc).isoformat()
    lit=legacy.literal
    common=[lit(aid),lit(source[1]),lit(source[0]),lit(legacy.FORMAT),lit(legacy.sha(cipher)),str(len(cipher)),str(len(parts))]
    with path.open("x",encoding="ascii") as f:
        for i,p in enumerate(parts):
            values=common+[str(i),"X'"+p.hex()+"'",lit(stamp)]
            f.write("INSERT INTO "+legacy.TABLE+" (archive_id,source_uuid,source_name,format,cipher_sha256,cipher_bytes,chunk_count,chunk_index,payload,created_at) VALUES ("+",".join(values)+");\n")


def trigger_order_fingerprint(db):
    names = [r[0] for r in db.execute(
        "SELECT name FROM sqlite_schema WHERE type='trigger' AND sql IS NOT NULL "
        "AND substr(name,1,7)!='sqlite_' AND substr(name,1,4)!='_cf_' ORDER BY rowid")]
    return hashlib.sha256(json.dumps(names,ensure_ascii=False,separators=(",",":")).encode()).hexdigest()


def verify_dump(dump,db,expected,*,binary_real=False,trigger_order=None):
    if not 0<dump.stat().st_size<=2000000:
        raise ValueError("dump size")
    legacy.restore(dump,db)
    with closing(sqlite3.connect(db)) as d:
        d.execute("PRAGMA query_only=ON")
        actual,tables,rows=fingerprint(d,binary_real=binary_real)
        if trigger_order is not None and trigger_order_fingerprint(d)!=trigger_order:
            raise ValueError("provider trigger order mismatch")
    if actual!=expected:
        raise ValueError("provider snapshot fingerprint mismatch")
    return tables,rows


def run(root,expected,*,verify_only=False,preview_binary=None,preview_trigger_order=None):
    if (preview_binary is None) != (preview_trigger_order is None):
        raise ValueError("paired preview binary and trigger order pins required")
    if preview_binary is not None and not verify_only:
        raise ValueError("binary verification only applies to existing archives")
    legacy.SOURCES=[(s,DEST) for s in SOURCES]
    cli=legacy.Wrangler(root)
    CLI.guard(cli)
    key=keyfile()
    home=root/"gnupg"; home.mkdir(mode=0o700)
    ddl=cli.query(DEST,["SELECT sql FROM sqlite_schema WHERE name="+legacy.literal(legacy.TABLE)+" AND type='table'"])[0]
    if ddl!=[{"sql":legacy.archive_ddl(DEST)}]:
        raise ValueError("archive DDL mismatch")
    for i in (1,2,0):
        source,want=SOURCES[i],expected[i]
        use_binary = i == 0 and preview_binary is not None
        CLI.guard(cli)
        p=root/str(i);p.mkdir(mode=0o700)
        existing=cli.query(DEST,["SELECT DISTINCT archive_id FROM "+legacy.TABLE+" WHERE source_uuid="+legacy.literal(source[1])+" LIMIT 2"])[0]
        if len(existing)>1:
            raise ValueError("multiple archive versions; review required")
        if existing:
            aid=existing[0]["archive_id"]
        else:
            if verify_only:
                raise ValueError("required existing archive absent")
            dump=p/"source.sql";cli.export(source,dump)
            verify_dump(dump,p/"source.sqlite",want)
            aid=legacy.archive_id(source,dump.read_bytes())
            cipher=legacy.gpg(home,key,dump)
            test=p/"local.gpg";test.write_bytes(cipher)
            if legacy.gpg(home,key,test,True)!=dump.read_bytes():
                raise ValueError("local encryption roundtrip")
            f=p/"payload.sql";payload(source,aid,cipher,f)
            CLI.guard(cli)
            if cli.query(DEST,["SELECT COUNT(*) AS n FROM "+legacy.TABLE+" WHERE source_uuid="+legacy.literal(source[1])])[0]!=[{"n":0}]:
                raise ValueError("archive destination changed")
            cli.run("d1","execute",DEST[0],"--remote","--yes","--file",str(f),"--json")
        if not re.fullmatch("[0-9a-f]{64}",aid):
            raise ValueError("archive id shape")
        remote=receipt(cli,source,aid)
        encrypted=p/"remote.gpg";encrypted.write_bytes(remote)
        restored=p/"remote.sql";restored.write_bytes(legacy.gpg(home,key,encrypted,True))
        if legacy.archive_id(source,restored.read_bytes())!=aid:
            raise ValueError("archive identity mismatch")
        tables,rows=verify_dump(
            restored,p/"remote.sqlite",preview_binary if use_binary else want,
            binary_real=use_binary,trigger_order=preview_trigger_order if use_binary else None)
        print(f"{source[0]}: {tables} tables, {rows} rows, {len(remote)} encrypted bytes - ARCHIVE VERIFIED",flush=True)
    CLI.guard(cli)
    print("ALL THREE REMAINING ARCHIVES VERIFIED AGAINST PINNED SOURCE FINGERPRINTS; NO SOURCE DELETION",flush=True)
    if verify_only:
        print("READBACK ONLY; NO ARCHIVE UPLOAD OR SOURCE EXPORT",flush=True)


def self_test():
    with closing(sqlite3.connect(":memory:")) as db:
        db.executescript("CREATE TABLE t(id INTEGER PRIMARY KEY AUTOINCREMENT,x TEXT,b BLOB); INSERT INTO t VALUES(7,'x',X'00FF'); UPDATE sqlite_sequence SET seq=19 WHERE name='t';")
        expected=["jupiter-retired-d1-archive-v1",[["table","t","t","CREATE TABLE t(id INTEGER PRIMARY KEY AUTOINCREMENT,x TEXT,b BLOB)"]],[["t",1]],[["t",["_rowid_","id","x","b"],[["I7","I7","T78","B00FF"]]]],1,[["t","19"]]]
        assert fingerprint(db)[0]==hashlib.sha256(json.dumps(expected,separators=(",",":")).encode()).hexdigest()
        db.execute("UPDATE t SET x='y'")
        assert fingerprint(db)[0]!=hashlib.sha256(json.dumps(expected,separators=(",",":")).encode()).hexdigest()
    with tempfile.TemporaryDirectory() as work:
        legacy.SOURCES=[(s,DEST) for s in SOURCES]
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute(legacy.archive_ddl(DEST))
            source=SOURCES[0];cipher=bytes(range(256))*200;aid=legacy.archive_id(source,b"test")
            f=pathlib.Path(work)/"payload.sql";payload(source,aid,cipher,f)
            db.executescript(f.read_text())
            db.row_factory=sqlite3.Row
            rows=[dict(x) for x in db.execute(legacy.read_sql(aid))]
            assert legacy.decode_rows(source,aid,rows)==cipher
            try:
                legacy.decode_rows(source,aid,rows[:-1])
            except ValueError:
                pass
            else:
                raise AssertionError("missing archive chunk accepted")
    # Synthetic exact-schema and binary64 recovery regression.
    with tempfile.TemporaryDirectory() as work:
        root=pathlib.Path(work)
        table="CREATE TABLE t(\r\n id INTEGER PRIMARY KEY AUTOINCREMENT,v REAL,x TEXT\r\n)"
        index="CREATE INDEX t_v\r\n ON t(v)"
        view="CREATE VIEW t_view AS SELECT v FROM t"
        first="CREATE TRIGGER z_after AFTER INSERT ON t BEGIN\r\n SELECT 1;\r\nEND"
        second="CREATE TRIGGER a_after AFTER INSERT ON t BEGIN SELECT 2; END"
        dump=root/"fixture.sql"
        dump.write_bytes((table+";\n"+
            "INSERT INTO t VALUES(7,CAST(4503599627370497 AS REAL)/4503599627370496,'a;b');\n"+
            "UPDATE sqlite_sequence SET seq=19 WHERE name='t';\n"+
            ";\n".join((index,view,first,second))+";\n").encode())
        with closing(sqlite3.connect(":memory:")) as reference:
            reference.execute(table)
            reference.execute("INSERT INTO t VALUES(7,?,?)",(1.0000000000000002,"a;b"))
            reference.execute("UPDATE sqlite_sequence SET seq=19 WHERE name='t'")
            for sql in (index,view,first,second):
                reference.execute(sql)
            exact=fingerprint(reference,binary_real=True)[0]
            order=trigger_order_fingerprint(reference)
        assert verify_dump(dump,root/"restored.sqlite",exact,binary_real=True,trigger_order=order)==(1,1)
        with closing(sqlite3.connect(root/"restored.sqlite")) as db:
            assert db.execute("SELECT sql FROM sqlite_schema WHERE name='t'").fetchone()[0]==table
            assert db.execute("SELECT v FROM t").fetchone()[0].hex()=="0x1.0000000000001p+0"
        for name,digest,order_pin in (("bad-data","0"*64,order),("bad-order",exact,"0"*64)):
            try:
                verify_dump(dump,root/(name+".sqlite"),digest,binary_real=True,trigger_order=order_pin)
            except ValueError:
                pass
            else:
                raise AssertionError("archive verification accepted incorrect pin")
    print("LOCAL REMAINING ARCHIVE TESTS PASS",flush=True)


if __name__=="__main__":
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--self-test",action="store_true")
    p.add_argument("--expected",nargs=3)
    p.add_argument("--verify-only",action="store_true",help="verify existing stored archives without export or upload")
    p.add_argument("--preview-binary",help="independently pinned binary64 preview fingerprint; verify-only")
    p.add_argument("--preview-trigger-order",help="independently pinned preview trigger order; verify-only")
    args=p.parse_args()
    try:
        self_test()
        if args.self_test:
            if args.expected or args.verify_only or args.preview_binary or args.preview_trigger_order:
                raise ValueError("self-test only")
        else:
            if not args.expected or any(not re.fullmatch("[0-9a-f]{64}",x) for x in args.expected):
                raise ValueError("three pinned provider fingerprints required")
            with tempfile.TemporaryDirectory(prefix="jupiter-remaining-archive-") as work:
                for pin in (args.preview_binary,args.preview_trigger_order):
                    if pin is not None and not re.fullmatch("[0-9a-f]{64}",pin):
                        raise ValueError("invalid preview pin")
                run(pathlib.Path(work),args.expected,verify_only=args.verify_only,
                    preview_binary=args.preview_binary,preview_trigger_order=args.preview_trigger_order)
    except (Exception,KeyboardInterrupt) as e:
        print("ARCHIVE STOPPED SAFELY:",type(e).__name__,flush=True)
        raise SystemExit(2)

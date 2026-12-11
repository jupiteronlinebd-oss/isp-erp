#!/usr/bin/env python3
"""Archive exactly three isolated D1 sources into the approved two destinations.
Owner executes on a trusted terminal. No deployment, deletion, or source writes.
Only ciphertext and non-secret archive metadata are written to Cloudflare.
"""
import datetime
import getpass
import hashlib
import json
import os
import pathlib
import re
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import closing

ACCOUNT = '4cef4754dcb4078128b3ce8bc10269a8'
TABLE = 'retired_d1_archive_chunks_v1'
FORMAT = 'openpgp-aes256-sql-v1'
NOTIFICATION = ('isp-erp-d1-08-notification','7a5cdf3e-f4d9-4f89-b8ba-f89cdc7c6f4b')
BANDWIDTH = ('isp-erp-d1-06-bandwidth','7b39ee16-f81a-420f-8888-d6e410858192')
SOURCES = [
    (('stage-jupiterbd-isp-a-db','46e82ca2-1691-435d-97a2-2fd1e1f2c022'), NOTIFICATION),
    (('stage-jupiterbd-isp-b-db','109d792a-464a-40e4-a9cf-47d641a962b6'), NOTIFICATION),
    (('stage-jupiterbd-master-control-db','81fcf96c-dac6-4978-ae19-140fbbff047e'), BANDWIDTH),
]
STAGE_TABLES = {'saas_provisioning_fixture_v1','saas_stage_identity'}
CONTROL_TABLES = set('saas_control_audit saas_domains saas_feature_preview_reviews saas_licenses saas_limits saas_module_catalog saas_module_grants saas_pending_config_revisions saas_release_artifact_registry saas_release_catalog_admissions saas_release_policy_revisions saas_resource_assignments saas_stage_provider_dispatches saas_stage_release_attempt_results saas_stage_release_attempts saas_stage_release_recovery_links saas_tenants'.split())
SCHEMA_SQL = "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND substr(name,1,7)!='sqlite_' AND substr(name,1,4)!='_cf_' ORDER BY type,name"


def literal(s):
    return "'" + s.replace("'", "''") + "'"


def ident(s):
    return '"' + s.replace('"', '""') + '"'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def archive_id(source, dump):
    return sha(source[1].encode('ascii') + b'\0' + hashlib.sha256(dump).digest())


def archive_ddl(dest):
    allowed = ' OR '.join('(source_uuid='+literal(s[1])+' AND source_name='+literal(s[0])+')' for s,d in SOURCES if d==dest)
    return "CREATE TABLE retired_d1_archive_chunks_v1 (archive_id TEXT NOT NULL CHECK(length(archive_id)=64 AND archive_id NOT GLOB '*[^a-f0-9]*'), source_uuid TEXT NOT NULL, source_name TEXT NOT NULL, format TEXT NOT NULL CHECK(format='openpgp-aes256-sql-v1'), cipher_sha256 TEXT NOT NULL CHECK(length(cipher_sha256)=64 AND cipher_sha256 NOT GLOB '*[^a-f0-9]*'), cipher_bytes INTEGER NOT NULL CHECK(typeof(cipher_bytes)='integer' AND cipher_bytes BETWEEN 1 AND 8388608), chunk_count INTEGER NOT NULL CHECK(typeof(chunk_count)='integer' AND chunk_count BETWEEN 1 AND 512), chunk_index INTEGER NOT NULL CHECK(typeof(chunk_index)='integer' AND chunk_index>=0 AND chunk_index<chunk_count), payload BLOB NOT NULL CHECK(typeof(payload)='blob' AND length(payload) BETWEEN 1 AND 16384), created_at TEXT NOT NULL, PRIMARY KEY(archive_id,chunk_index), CHECK("+allowed+"))"


def insert_sql(source, aid, ciphertext):
    # Keep all chunks in one atomic INSERT, below D1's 100 KB statement limit.
    if not 0 < len(ciphertext) <= 40000:
        raise ValueError('Encrypted archive exceeds single-statement safety limit')
    chunks = [ciphertext[i:i+16384] for i in range(0,len(ciphertext),16384)]
    stamp = datetime.datetime.now(datetime.timezone.utc).isoformat()
    common = [literal(aid),literal(source[1]),literal(source[0]),literal(FORMAT),literal(sha(ciphertext)),str(len(ciphertext)),str(len(chunks))]
    values = ['('+','.join(common+[str(i),"X'"+p.hex()+"'",literal(stamp)])+')' for i,p in enumerate(chunks)]
    sql = 'INSERT INTO '+TABLE+' (archive_id,source_uuid,source_name,format,cipher_sha256,cipher_bytes,chunk_count,chunk_index,payload,created_at) VALUES '+','.join(values)
    if len(sql.encode()) > 95000:
        raise ValueError('Statement too large')
    return sql


def read_sql(aid):
    return 'SELECT archive_id,source_uuid,source_name,format,cipher_sha256,cipher_bytes,chunk_count,chunk_index,hex(payload) AS payload_hex FROM '+TABLE+' WHERE archive_id='+literal(aid)+' ORDER BY chunk_index'


def decode_rows(source, aid, rows):
    if not rows or len(rows)>512:
        raise ValueError('Missing or oversized archive')
    first=rows[0]
    meta=(aid,source[1],source[0],FORMAT,first['cipher_sha256'],first['cipher_bytes'],len(rows))
    keys=('archive_id','source_uuid','source_name','format','cipher_sha256','cipher_bytes','chunk_count')
    if not 0 < first['cipher_bytes'] <= 8388608 or not re.fullmatch('[0-9a-f]{64}',first['cipher_sha256']):
        raise ValueError('Invalid archive metadata')
    chunks=[]
    for i,row in enumerate(rows):
        if tuple(row[k] for k in keys)!=meta or row['chunk_index']!=i:
            raise ValueError('Archive chunk metadata mismatch')
        b=bytes.fromhex(row['payload_hex'])
        if not 0 < len(b) <= 16384:
            raise ValueError('Invalid chunk size')
        chunks.append(b)
    data=b''.join(chunks)
    if len(data)!=first['cipher_bytes'] or sha(data)!=first['cipher_sha256']:
        raise ValueError('Archive checksum mismatch')
    return data


def typed(c):
    n=ident(c)
    return f"CASE typeof({n}) WHEN 'null' THEN 'N' WHEN 'integer' THEN 'I'||CAST({n} AS TEXT) WHEN 'real' THEN 'R'||printf('%!.26g',{n}) WHEN 'text' THEN 'T'||hex(CAST({n} AS BLOB)) WHEN 'blob' THEN 'B'||hex({n}) ELSE '?' END"


def canonical(rows):
    return sorted(json.dumps(dict(r),ensure_ascii=True,sort_keys=True,separators=(',',':')) for r in rows)


def restore(dump_path, db_path):
    # Reuse the repository's reviewed trusted-D1 dump parser, deferring triggers.
    from snapshot import import_dump
    with db_path.open('xb'):
        pass
    import_dump(dump_path,db_path,defer_schema=True)
    with closing(sqlite3.connect(db_path)) as db:
        if db.execute('PRAGMA integrity_check').fetchall()!=[('ok',)] or db.execute('PRAGMA foreign_key_check').fetchone():
            raise ValueError('Isolated restore failed')


def local_checks(path, expected):
    with closing(sqlite3.connect(path)) as db:
        db.row_factory=sqlite3.Row
        schema=[dict(x) for x in db.execute(SCHEMA_SQL)]
        tables={x['name'] for x in schema if x['type']=='table'}
        if tables!=expected:
            raise ValueError('Unexpected source schema inventory')
        queries=[SCHEMA_SQL]
        expected_rows=[schema]
        for t in sorted(tables):
            cols=list(db.execute('PRAGMA table_xinfo('+ident(t)+')'))
            if not cols or any(c['hidden'] for c in cols):
                raise ValueError('Unexpected table columns')
            names={c['name'].casefold() for c in cols}
            rowid=next((n for n in ('_rowid_','rowid','oid') if n not in names),None)
            mode=db.execute("SELECT wr,type FROM pragma_table_list WHERE schema='main' AND name=?",(t,)).fetchone()
            if mode is None or mode['type']!='table' or (not mode['wr'] and not rowid):
                raise ValueError('Unsupported rowid contract')
            fields=([rowid] if not mode['wr'] else [])+[c['name'] for c in cols]
            sql='SELECT '+','.join(typed(c)+' AS '+ident('c'+str(i)) for i,c in enumerate(fields))+' FROM '+ident(t)
            rows=[dict(r) for r in db.execute(sql)]
            if len(rows)>1000 or any(v=='?' for r in rows for v in r.values()):
                raise ValueError('Unsupported row or size')
            queries.append(sql)
            expected_rows.append(rows)
        if db.execute("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").fetchone():
            sql="SELECT name,CAST(seq AS TEXT) AS seq FROM sqlite_sequence"
            queries.append(sql)
            expected_rows.append([dict(r) for r in db.execute(sql)])
        return queries,expected_rows,len(tables),sum(len(r) for r in expected_rows[1:1+len(tables)])


class Wrangler:
    def __init__(self,root):
        self.root=root
        self.config=root/'wrangler.json'
        resources=list(dict.fromkeys(x for pair in SOURCES for x in pair))
        self.config.write_text(json.dumps({'name':'jupiter-retired-archive','account_id':ACCOUNT,'compatibility_date':'2026-12-07','d1_databases':[{'binding':'ARCHIVE_'+str(i),'database_name':n,'database_id':uid} for i,(n,uid) in enumerate(resources)]}))
        self.env={**os.environ,'CLOUDFLARE_ACCOUNT_ID':ACCOUNT,'CI':'true','WRANGLER_SEND_METRICS':'false'}
        inventory=self.json('d1','list','--json')
        if not isinstance(inventory,list):
            raise ValueError('Unexpected database list')
        if any(not any(d.get('name')==n and d.get('uuid',d.get('id'))==uid for d in inventory) for n,uid in resources):
            raise ValueError('Database identity mismatch')

    def run(self,*args):
        p=subprocess.run(['npx','--yes','wrangler@4.171.1',*args,'--config',str(self.config)],cwd=self.root,env=self.env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=180)
        if p.returncode:
            raise RuntimeError('Wrangler command failed (private output withheld)')
        return p.stdout

    def json(self,*args):
        return json.loads(self.run(*args))

    def query(self,db,queries):
        if not queries or any(';' in q for q in queries):
            raise ValueError('Invalid query batch')
        out=self.json('d1','execute',db[0],'--remote','--json','--command',';\n'.join(queries))
        if not isinstance(out,list) or len(out)!=len(queries) or any(r.get('success') is not True or not isinstance(r.get('results'),list) for r in out):
            raise RuntimeError('D1 query receipt failed')
        return [r['results'] for r in out]

    def export(self,source,path):
        self.run('d1','export',source[0],'--remote','--skip-confirmation','--output',str(path))
        if not path.is_file() or not 0 < path.stat().st_size <= 2000000:
            raise ValueError('Unexpected export size')

    def verify_source(self,source,queries,expected):
        # Keep CLI payloads small; reject any source/dump schema or value drift.
        for i in range(0,len(queries),5):
            got=self.query(source,queries[i:i+5])
            if any(canonical(a)!=canonical(b) for a,b in zip(got,expected[i:i+5])):
                raise ValueError('Source/export parity changed')


def gpg(home,key,data,decrypt=False):
    args=['gpg','--homedir',str(home),'--batch','--no-tty','--no-symkey-cache','--pinentry-mode','loopback','--passphrase-fd','0','--output','-']
    args+=['--decrypt'] if decrypt else ['--symmetric','--cipher-algo','AES256','--s2k-mode','3','--s2k-digest-algo','SHA512','--compress-algo','zlib']
    p=subprocess.run(args+[str(data)],input=key.encode()+b'\n',stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=90)
    if p.returncode or not p.stdout:
        raise RuntimeError('GPG encryption/decryption failed')
    return p.stdout


def execute(root,key):
    cli=Wrangler(root)
    ghome=root/'gnupg'; ghome.mkdir(mode=0o700)
    for dest in (NOTIFICATION,BANDWIDTH):
        actual=cli.query(dest,["SELECT sql FROM sqlite_schema WHERE type='table' AND name="+literal(TABLE)])[0]
        if actual!=[{'sql':archive_ddl(dest)}]:
            raise ValueError('Archive destination DDL mismatch')
    for i,(source,dest) in enumerate(SOURCES):
        dump=root/f'source-{i}.sql'
        cli.export(source,dump)
        original=dump.read_bytes(); aid=archive_id(source,original)
        first=root/f'first-{i}.sqlite'
        restore(dump,first)
        expected_tables=CONTROL_TABLES if dest==BANDWIDTH else STAGE_TABLES
        queries,expected,tables,rows=local_checks(first,expected_tables)
        cli.verify_source(source,queries,expected)
        stored=cli.query(dest,[read_sql(aid)])[0]
        if not stored:
            cipher=gpg(ghome,key,dump)
            local_cipher=root/f'cipher-{i}.gpg'; local_cipher.write_bytes(cipher)
            if gpg(ghome,key,local_cipher,True)!=original:
                raise ValueError('Local encryption roundtrip failed')
            cli.query(dest,[insert_sql(source,aid,cipher)])
            stored=cli.query(dest,[read_sql(aid)])[0]
        remote_cipher=decode_rows(source,aid,stored)
        download=root/f'readback-{i}.gpg'; download.write_bytes(remote_cipher)
        verified_dump=root/f'readback-{i}.sql'; verified_dump.write_bytes(gpg(ghome,key,download,True))
        if verified_dump.read_bytes()!=original:
            raise ValueError('Remote archive plaintext mismatch')
        second=root/f'second-{i}.sqlite'; restore(verified_dump,second)
        q2,e2,t2,r2=local_checks(second,expected_tables)
        if q2!=queries or any(canonical(a)!=canonical(b) for a,b in zip(e2,expected)) or (t2,r2)!=(tables,rows):
            raise ValueError('Remote archive restore parity failed')
        cli.verify_source(source,queries,expected)
        print(f'{source[0]} -> {dest[0]}: {tables} tables, {rows} rows, {len(remote_cipher)} encrypted bytes — ARCHIVE VERIFIED',flush=True)
    print('ALL THREE CLOUD ARCHIVES VERIFIED; NO SOURCE DELETION OR REBINDING',flush=True)


def self_test():
    source,dest=SOURCES[0]
    with closing(sqlite3.connect(':memory:')) as db:
        db.row_factory=sqlite3.Row
        db.execute(archive_ddl(dest))
        data=bytes(range(256))*100
        aid=archive_id(source,b'test')
        db.execute(insert_sql(source,aid,data))
        rows=[dict(r) for r in db.execute(read_sql(aid))]
        assert decode_rows(source,aid,rows)==data
        try:
            decode_rows(source,aid,rows[:-1])
        except ValueError:
            pass
        else:
            raise AssertionError('Missing chunk accepted')
        wrong_source=SOURCES[2][0]
        try:
            db.execute(insert_sql(wrong_source,archive_id(wrong_source,b'test'),data))
        except sqlite3.IntegrityError:
            pass
        else:
            raise AssertionError('Wrong destination accepted')
        try:
            db.execute(insert_sql(source,aid,data))
        except sqlite3.IntegrityError:
            pass
        else:
            raise AssertionError('Duplicate archive overwritten')
    with tempfile.TemporaryDirectory() as work:
        root=pathlib.Path(work); home=root/'gnupg'; home.mkdir(mode=0o700)
        payload=root/'source'; payload.write_bytes(b'synthetic SQL\n'*30)
        key='Synthetic local test passphrase only!'
        encrypted=root/'encrypted'; encrypted.write_bytes(gpg(home,key,payload))
        assert gpg(home,key,encrypted,True)==payload.read_bytes()
    print('LOCAL ARCHIVE CHUNK, ROUTING, DUPLICATE AND GPG TESTS PASS')


if __name__=='__main__':
    os.umask(0o077)
    try:
        if sys.argv[1:]==['--self-test']:
            self_test()
        elif sys.argv[1:]:
            raise ValueError('Unexpected arguments')
        else:
            if not sys.stdin.isatty():
                raise ValueError('Run on trusted owner terminal')
            key=getpass.getpass('Independent archive passphrase (24+ characters, keep securely): ')
            if len(key)<24 or key!=getpass.getpass('Confirm archive passphrase: '):
                raise ValueError('Passphrase confirmation failed')
            with tempfile.TemporaryDirectory(prefix='jupiter-retired-archive-') as work:
                execute(pathlib.Path(work),key)
    except (Exception, KeyboardInterrupt) as exc:
        # Never echo SQL, signed URLs, ciphertext, secrets or personal data.
        print('ARCHIVE STOPPED SAFELY:',type(exc).__name__,file=sys.stderr)
        sys.exit(2)

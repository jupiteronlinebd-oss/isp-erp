#!/usr/bin/env python3
"""Owner-side data-only staging from the existing ERP recovery snapshot.
No live export, source writes, deployment, binding changes, or deletion.
All SQL and verification exports remain private on the owner host.
"""
import argparse
import hashlib
import fcntl
import json
import math
import os
import pathlib
import re
import shutil
import sqlite3
import subprocess
import tempfile
from contextlib import closing

ACCOUNT = '4cef4754dcb4078128b3ce8bc10269a8'
SNAPSHOT = '/home/ubuntu/jupiter-d1-recovery.Cjptnb60/restored-1449183.sqlite'
DBS = {
    '01': ('isp-erp-d1-01-business','9820f6d6-2b5c-4ecb-ad32-0fba67c16475'),
    '04': ('isp-erp-d1-04-networking','82ab071b-de4d-46e6-9667-ff98e2b1c0bf'),
    '05': ('isp-erp-d1-05-monitoring','f2c55f06-3579-49c8-b0c7-a5871f6e45ad'),
    '06': ('isp-erp-d1-06-bandwidth','7b39ee16-f81a-420f-8888-d6e410858192'),
    '07': ('isp-erp-d1-07-btrc','51d6d8ab-023f-4ad3-a56e-447d3f48ca58'),
    '10': ('isp-erp-d1-10-system','213e81f0-d8ab-429f-aa37-aa6428a238d7'),
}
VERSIONS = {
    'isp-erp':'02fe3e82-d1ba-4b59-ae02-33c01e7d28a3',
    'stage-jupiterbd-isp-a':'aa02e136-fb9a-405c-9769-b450e9ed6e31',
    'stage-jupiterbd-isp-b':'8bde4127-9534-432a-8a9f-a330a022cd6a',
    'stage-jupiterbd-master-control':'5eaa4d71-4355-4f25-a968-008777197b43',
    'stage-jupiterbd-release-probe':'b9f5c9bf-ba39-478f-b2bc-81447acbfb63',
}
# FIFO state is intentionally excluded until its complete traffic state is reconciled.
# Wide sync-page/UI-revision payloads can exceed the provider's per-statement cap;
# defer them safely rather than truncating a value or weakening a constraint.
TABLES = {
    '04':['collector_host_audit','mikrotik_agent_commands','mikrotik_sync_objects','network_ingest_events','mikrotik_agent_sync_pages'],
    '05':['network_custom_ping_samples','network_router_ping_samples'],
    '06':['network_pppoe_usage_samples','network_traffic_samples'],
    '07':['network_accounting_events'],
    '10':['erp_audit_logs','staff_login_activity','erp_ui_revisions','erp_ui_publication'],
    '01':['customer_mikrotik_agent_state'],
}
LIMIT = 90000
MAX_FILE = 1500000000


def qi(s):
    return '"'+s.replace('"','""')+'"'


def literal(v):
    if v is None: return 'NULL'
    if isinstance(v, int): return str(v)
    if isinstance(v, float) and math.isfinite(v): return repr(v)
    if isinstance(v, bytes): return "X'"+v.hex()+"'"
    if isinstance(v, str): return "CAST(X'"+v.encode('utf-8').hex()+"' AS TEXT)"
    raise ValueError('unsupported value')


def count(db,t):
    return db.execute('SELECT COUNT(*) FROM '+qi(t)).fetchone()[0]


def objects(db):
    return list(db.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND substr(name,1,7)!='sqlite_' AND substr(name,1,4)!='_cf_' ORDER BY type,name"))


def sequence(db,t):
    if not db.execute("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").fetchone(): return []
    return list(db.execute('SELECT seq FROM sqlite_sequence WHERE name=?',(t,)))


def shape(db,t):
    cols=list(db.execute('PRAGMA table_xinfo('+qi(t)+')'))
    mode=db.execute("SELECT wr,type FROM pragma_table_list WHERE schema='main' AND name=?",(t,)).fetchone()
    if not cols or not mode or mode[1]!='table' or any(c[6] == 1 for c in cols): raise ValueError('unsupported columns')
    names=[c[1] for c in cols]
    rid=None if mode[0] else next((x for x in ('_rowid_','rowid','oid') if x.casefold() not in {n.casefold() for n in names}),None)
    if not mode[0] and rid is None: raise ValueError('rowid aliases shadowed')
    pk=[c[1] for c in sorted((c for c in cols if c[5]),key=lambda c:c[5])]
    if not rid and not pk: raise ValueError('missing primary key')
    alias=bool(rid and len(pk)==1 and next(c for c in cols if c[1]==pk[0])[2].upper()=='INTEGER' and not any(x[3]=='pk' for x in db.execute('PRAGMA index_list('+qi(t)+')')))
    return cols, names, rid, pk, alias


def fingerprint(db,t,include_rowid=False):
    from module_reconcile import digest
    cols,names,rid,pk,alias=shape(db,t)
    sig=[(c[1],c[2],c[3],c[5],c[6]) for c in cols]
    if include_rowid and rid: sig=[(rid,'',0,0,0)]+sig
    n,h=digest(db,t,sig)
    return n,h,sequence(db,t)


def expected_schema(src,dst,t,owner,role):
    s=[x for x in objects(src) if x[2]==t and x[0] in ('table','index')]
    d=[x for x in objects(dst) if x[2]==t]
    if not s or shape(src,t)!=shape(dst,t): raise ValueError('column/rowid schema mismatch')
    fk=list(src.execute('PRAGMA foreign_key_list('+qi(t)+')'))
    mapped={}
    for e in fk:
        parent=e[2]; pr=owner.get(parent)
        if not pr: raise ValueError('unassigned parent')
        if pr!=role:
            if e[1]!=0 or e[4]!='id' or sum(f[0]==e[0] for f in fk)!=1: raise ValueError('unsupported cross key')
            mapped[parent]='module_ref_'+pr+'_'+parent
    planned=[]
    for k,n,tab,sql in s:
        if k=='table':
            for parent,ref in mapped.items():
                pattern=r'\bREFERENCES\s+(?:"'+re.escape(parent)+r'"|'+re.escape(parent)+r')\s*\(\s*(?:"id"|id)\s*\)'
                sql,c=re.subn(pattern,'REFERENCES '+ref+'(id)',sql,flags=re.I)
                if c!=sum(f[2]==parent for f in fk): raise ValueError('FK rewrite mismatch')
        planned.append((k,n,tab,sql))
    if planned!=d: raise ValueError('exact target schema mismatch')
    expected=[tuple([e[0],e[1],mapped.get(e[2],e[2]),*e[3:]]) for e in fk]
    if expected!=list(dst.execute('PRAGMA foreign_key_list('+qi(t)+')')): raise ValueError('FK actions mismatch')
    return mapped


def emit_table(src,dst,t,path):
    if count(dst,t): raise ValueError('target not empty')
    cols,names,rid,pk,_=shape(src,t)
    fields=([rid] if rid else [])+[c[1] for c in cols if c[6]==0]
    order=qi(rid) if rid else ','.join(map(qi,pk))
    prefix='INSERT INTO '+qi(t)+' ('+','.join(map(qi,fields))+') VALUES '
    source_seq=sequence(src,t); target_seq=sequence(dst,t)
    if len(source_seq)>1 or len(target_seq)>1 or target_seq and (not source_seq or target_seq[0][0]>source_seq[0][0]): raise ValueError('sequence conflict')
    if any(not isinstance(v[0],int) or v[0]<0 for v in source_seq): raise ValueError('invalid sequence')
    n=0; size=0; chunk=[]
    with path.open('x',encoding='ascii') as f:
        def flush():
            nonlocal size,chunk
            if chunk:
                sql=prefix+','.join(chunk)+';\n'; f.write(sql); size+=len(sql); chunk=[]
                if size>MAX_FILE: raise ValueError('import file cap')
        for row in src.execute('SELECT '+','.join(map(qi,fields))+' FROM '+qi(t)+' ORDER BY '+order):
            tup='('+','.join(map(literal,row))+')'
            if len(prefix)+len(tup)+2>LIMIT: raise ValueError('oversized row')
            if chunk and (len(chunk)>=200 or len(prefix)+sum(map(len,chunk))+len(chunk)+len(tup)+2>LIMIT): flush()
            chunk.append(tup); n+=1
        flush()
        if source_seq:
            v=source_seq[0][0]; name=literal(t)
            f.write('UPDATE sqlite_sequence SET seq='+str(v)+' WHERE name='+name+';\n')
            f.write('INSERT INTO sqlite_sequence(name,seq) SELECT '+name+','+str(v)+' WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='+name+');\n')
    if n!=count(src,t): raise ValueError('source count changed')
    return n


def replay(db,path):
    # Every generated statement is ASCII and on a single line. No transaction
    # control or schema changes in the data-only upload.
    with path.open(encoding='ascii') as f:
        for line in f:
            if len(line.encode())>LIMIT or not sqlite3.complete_statement(line): raise ValueError('statement bound')
            db.execute(line)


def healthy(db):
    if db.execute('PRAGMA integrity_check').fetchall()!=[('ok',)] or db.execute('PRAGMA foreign_key_check').fetchone(): raise ValueError('integrity/FK check failed')


class CLI:
    def __init__(self,root):
        self.root=root; self.config=root/'wrangler.json'
        self.config.write_text(json.dumps({'name':'jupiter-module-import','account_id':ACCOUNT,'compatibility_date':'2026-12-07','d1_databases':[{'binding':'MODULE_'+r,'database_name':n,'database_id':u} for r,(n,u) in DBS.items()]}))
        self.env={**os.environ,'CLOUDFLARE_ACCOUNT_ID':ACCOUNT,'CI':'true','WRANGLER_SEND_METRICS':'false'}
        inv=self.json('d1','list','--json')
        if not isinstance(inv,list) or len(inv)!=18 or any(not any(x.get('name')==n and x.get('uuid',x.get('id'))==u for x in inv) for n,u in DBS.values()): raise ValueError('database identity changed')
    def run(self,*args):
        p=subprocess.run(['npx','--yes','wrangler@4.171.1',*args,'--config',str(self.config)],cwd=self.root,env=self.env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=3600)
        if p.returncode: raise RuntimeError('Wrangler failed; private output withheld')
        return p.stdout
    def json(self,*args): return json.loads(self.run(*args))
    def guard(self):
        for name,version in VERSIONS.items():
            x=self.json('deployments','status','--name',name,'--json')
            if isinstance(x,list) and len(x)==1: x=x[0]
            if not isinstance(x,dict) or x.get('versions')!=[{'version_id':version,'percentage':100}]:
                # Some CLI versions include extra version metadata.
                v=x.get('versions') if isinstance(x,dict) else None
                if not isinstance(v,list) or len(v)!=1 or v[0].get('version_id')!=version or v[0].get('percentage')!=100: raise ValueError('active Worker version changed')
    def query(self,r,sqls):
        out=[]
        for i in range(0,len(sqls),20):
            batch=sqls[i:i+20]
            z=self.json('d1','execute',DBS[r][0],'--remote','--json','--command',';\n'.join(batch))
            if not isinstance(z,list) or len(z)!=len(batch) or any(x.get('success') is not True or x.get('meta',{}).get('rows_written')!=0 or not isinstance(x.get('results'),list) for x in z): raise ValueError('read-only receipt invalid')
            out.extend(x['results'] for x in z)
        return out
    def export(self,r,sql,db):
        from snapshot import import_dump
        self.run('d1','export',DBS[r][0],'--remote','--skip-confirmation','--output',str(sql))
        if not sql.is_file() or not 0<sql.stat().st_size<MAX_FILE: raise ValueError('export size cap')
        with db.open('xb'): pass
        import_dump(sql,db,defer_schema=True)
        with closing(sqlite3.connect(db)) as d: healthy(d)
        sql.unlink()
    def ingest(self,r,path): self.run('d1','execute',DBS[r][0],'--remote','--yes','--file',str(path),'--json')


def id_keys(db,t): return [x[0] for x in db.execute('SELECT id FROM '+qi(t)+' ORDER BY id')]


def remote_ids(cli,r,t,n):
    if n>10000: raise ValueError('parent key bound')
    sqls=['SELECT CAST(id AS TEXT) AS id FROM '+qi(t)+' ORDER BY id LIMIT 100 OFFSET '+str(i) for i in range(0,n,100)]
    sqls+=['SELECT COUNT(*) AS n FROM '+qi(t)]
    z=cli.query(r,sqls); ids=[int(x['id']) for page in z[:-1] for x in page]
    if len(ids)!=n or z[-1]!=[{'n':n}] or len(set(ids))!=n: raise ValueError('parent key readback')
    return ids


def rowid_check(cli,role,src,t):
    _,_,rid,pk,alias=shape(src,t)
    if not rid or alias: return
    n=count(src,t)
    if n>10000 or not pk: raise ValueError('implicit rowid verification bound')
    # Check the actual provider rowid and primary key mapping independently of
    # whether native SQL export preserves implicit rowids.
    def field(c,i): return 'CASE typeof('+qi(c)+") WHEN 'integer' THEN 'I'||CAST("+qi(c)+" AS TEXT) WHEN 'text' THEN 'T'||hex(CAST("+qi(c)+" AS BLOB)) ELSE '?' END AS k"+str(i)
    selection='CAST('+qi(rid)+' AS TEXT) AS rid,'+','.join(field(c,i) for i,c in enumerate(pk))
    base='SELECT '+selection+' FROM '+qi(t)+' ORDER BY '+qi(rid)
    local=src.execute(base); qs=[base+' LIMIT 100 OFFSET '+str(i) for i in range(0,n,100)]
    got=cli.query(role,qs)
    for page in got:
        expected=local.fetchmany(100); rows=[tuple([x['rid']]+[x['k'+str(i)] for i in range(len(pk))]) for x in page]
        if rows!=expected or any('?' in x[1:] for x in rows): raise ValueError('implicit rowid mismatch')
    if local.fetchone() is not None: raise ValueError('implicit rowid count mismatch')


def execute(source,root,manifest):
    from module_reconcile import open_snapshot,table_names
    from snapshot import check
    owner={t:r for r,v in manifest['roles'].items() for t in v['tables']}
    if len(owner)!=411 or set(manifest['roles'])!={f'{i:02}' for i in range(1,11)}: raise ValueError('manifest identity')
    check(source,'owner_standalone')
    def sha():
        with source.open('rb') as f: return hashlib.file_digest(f,'sha256').hexdigest()
    before=sha(); cli=CLI(root); cli.guard(); results=[]; verified_commands=False
    with closing(open_snapshot(source)) as src:
        if table_names(src)!=set(owner): raise ValueError('snapshot inventory mismatch')
        for role,ts in TABLES.items():
            work=root/role; work.mkdir(mode=0o700)
            local=work/'before.sqlite'; cli.export(role,work/'before.sql',local)
            accepted=[]; deferred=[]; payload=work/'import.sql'; sqlfiles=[]; checked_parents=set(); original_sequences={}
            with closing(sqlite3.connect(local)) as d:
                d.execute('PRAGMA foreign_keys=ON'); d.execute('PRAGMA trusted_schema=OFF')
                original=objects(d)
                if any(x[0] in ('trigger','view') for x in original): raise ValueError('target no longer isolated staging schema')
                expected_names={t for t,r in owner.items() if r==role}
                if {x[1] for x in original if x[0]=='table' and x[1] in owner}!=expected_names: raise ValueError('module table inventory changed')
                if role=='01' and verified_commands:
                    # Populate only actual verified canonical command IDs; never source-only IDs.
                    ref='module_ref_04_mikrotik_agent_commands'; keys=id_keys(src,'mikrotik_agent_commands')
                    actual=remote_ids(cli,'04','mikrotik_agent_commands',len(keys))
                    if actual!=keys: raise ValueError('canonical command keys changed')
                    old=id_keys(d,ref)
                    if old and old!=keys: raise ValueError('command projection conflict')
                    if not old and keys:
                        f=work/'command-refs.sql'
                        with f.open('x',encoding='ascii') as out:
                            for i in range(0,len(keys),200): out.write('INSERT INTO '+qi(ref)+'(id) VALUES '+','.join('('+literal(k)+')' for k in keys[i:i+200])+';\n')
                        with d: replay(d,f)
                        sqlfiles.append(f)
                for t in ts:
                    if owner.get(t)!=role: raise ValueError('table role mismatch')
                    try:
                        mapping=expected_schema(src,d,t,owner,role)
                        for parent,ref in mapping.items():
                            if parent in checked_parents: continue
                            keys=id_keys(d,ref)
                            if keys!=remote_ids(cli,owner[parent],parent,len(keys)): raise ValueError('projection drift')
                            checked_parents.add(parent)
                    except ValueError:
                        deferred.append((t,'schema or canonical parent mismatch')); continue
                    original_sequences[t]=sequence(d,t)
                    if count(d,t):
                        if fingerprint(src,t)==fingerprint(d,t): accepted.append((t,count(d,t),False))
                        else: deferred.append((t,'already populated, delta required'))
                        continue
                    if not count(src,t): deferred.append((t,'snapshot empty, live delta required')); continue
                    if role=='01' and not verified_commands: deferred.append((t,'command history not verified')); continue
                    f=work/(t+'.sql')
                    try:
                        n=emit_table(src,d,t,f)
                        with d:
                            replay(d,f)
                            if fingerprint(src,t,True)!=fingerprint(d,t,True): raise ValueError('local typed/rowid/sequence mismatch')
                            if d.execute('PRAGMA foreign_key_check('+qi(t)+')').fetchone(): raise ValueError('local FK mismatch')
                        sqlfiles.append(f); accepted.append((t,n,True))
                    except (ValueError,sqlite3.Error,OverflowError):
                        deferred.append((t,'row size, sequence or parent constraint')); continue
                healthy(d)
                expected_objects=objects(d)
                # Existing business rows and encrypted archives are part of the comparison.
                expected={x[1]:fingerprint(d,x[1]) for x in expected_objects if x[0]=='table'}
                with payload.open('xb') as out:
                    for f in sqlfiles:
                        with f.open('rb') as stream: shutil.copyfileobj(stream,out)
                        if out.tell()>MAX_FILE: raise ValueError('module payload cap')
            if sqlfiles:
                cli.guard()
                new=[t for t,_,w in accepted if w]
                targets=new+(['module_ref_04_mikrotik_agent_commands'] if role=='01' and (work/'command-refs.sql').exists() else [])
                counts=cli.query(role,['SELECT COUNT(*) AS n FROM '+qi(t) for t in targets])
                if any(c!=[{'n':0}] for c in counts): raise ValueError('target no longer empty')
                seq_tables=[t for t in new if re.search(r'\bAUTOINCREMENT\b',next(x[3] for x in expected_objects if x[0]=='table' and x[1]==t),re.I)]
                remote_seq=cli.query(role,['SELECT CAST(seq AS TEXT) AS seq FROM sqlite_sequence WHERE name='+literal(t) for t in seq_tables])
                if any([int(x['seq']) for x in rows]!=[x[0] for x in original_sequences[t]] for t,rows in zip(seq_tables,remote_seq)): raise ValueError('target sequence changed')
                cli.ingest(role,payload)
            # A fresh export of ONLY the isolated new destination proves readback;
            # no original production export is performed.
            post=work/'after.sqlite'; cli.export(role,work/'after.sql',post)
            with closing(sqlite3.connect(post)) as d:
                if objects(d)!=expected_objects or any(fingerprint(d,t)!=v for t,v in expected.items()): raise ValueError('remote export parity failed')
                for t,n,w in accepted:
                    if fingerprint(src,t)!=fingerprint(d,t): raise ValueError('source snapshot parity failed')
                    rowid_check(cli,role,src,t)
                healthy(d)
            for t,n,w in accepted:
                if sequence(src,t):
                    z=cli.query(role,['SELECT CAST(seq AS TEXT) AS seq FROM sqlite_sequence WHERE name='+literal(t)])[0]
                    if [int(x['seq']) for x in z]!=[v[0] for v in sequence(src,t)]: raise ValueError('provider sequence mismatch')
            if role=='04': verified_commands=any(t=='mikrotik_agent_commands' for t,_,_ in accepted)
            print(json.dumps({'role':role,'verified_snapshot_rows':sum(n for _,n,_ in accepted),'new_rows':sum(n for _,n,w in accepted if w),'tables':[{'table':t,'rows':n,'new':w} for t,n,w in accepted],'deferred':[{'table':t,'reason':v} for t,v in deferred]}),flush=True)
            results.extend(accepted)
            # Remove temporary copies, never the original owner recovery snapshot.
            shutil.rmtree(work)
    if sha()!=before: raise ValueError('source snapshot changed')
    cli.guard()
    print('REPORTED SNAPSHOT TABLES VERIFIED; DEFERRED TABLES, LIVE DELTA, TRIGGERS, VIEWS AND CUTOVER STILL REQUIRED',flush=True)


def self_test():
    with tempfile.TemporaryDirectory() as folder:
        p=pathlib.Path(folder)
        with closing(sqlite3.connect(p/'s.db')) as s,closing(sqlite3.connect(p/'d.db')) as d:
            ddl='CREATE TABLE history(id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT, value REAL, payload BLOB, optional TEXT)'
            for db in (s,d): db.execute(ddl)
            s.executemany('INSERT INTO history VALUES(?,?,?,?,?)',[(2,"x'\nবাংলা\x00",1.25,b'\x00\xff',None),(7,'tail',-3.5,b'', 'NULL')]);s.execute("UPDATE sqlite_sequence SET seq=19 WHERE name='history'");s.commit()
            expected_schema(s,d,'history',{'history':'05'},'05')
            f=p/'upload.sql';assert emit_table(s,d,'history',f)==2
            with d: replay(d,f)
            assert fingerprint(s,'history',True)==fingerprint(d,'history',True)
            try: emit_table(s,d,'history',p/'duplicate.sql')
            except ValueError: pass
            else: raise AssertionError('duplicate accepted')
            for db in (s,d): db.execute('CREATE TABLE wide(id INTEGER PRIMARY KEY, payload TEXT)')
            s.execute('INSERT INTO wide VALUES(?,?)',(1,'x'*50000))
            try: emit_table(s,d,'wide',p/'oversize.sql')
            except ValueError: pass
            else: raise AssertionError('oversize accepted')
            assert count(d,'wide')==0
            s.execute('CREATE TABLE parent(id INTEGER PRIMARY KEY)');s.execute('CREATE TABLE child(id INTEGER PRIMARY KEY,p INTEGER REFERENCES parent(id) ON DELETE SET NULL)')
            d.execute('CREATE TABLE module_ref_10_parent (id INTEGER PRIMARY KEY)');d.execute('CREATE TABLE child(id INTEGER PRIMARY KEY,p INTEGER REFERENCES module_ref_10_parent(id) ON DELETE SET NULL)')
            expected_schema(s,d,'child',{'parent':'10','child':'05'},'05')
    print('LOCAL DATA-ONLY IMPORT TESTS PASS',flush=True)


if __name__=='__main__':
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--self-test',action='store_true');p.add_argument('--apply',action='store_true');p.add_argument('--included-quota-confirmed',action='store_true');args=p.parse_args()
    try:
        self_test()
        if args.apply:
            if not args.included_quota_confirmed: raise ValueError('confirm included D1 usage headroom before remote import')
            source=pathlib.Path(SNAPSHOT).resolve(strict=True)
            if source.stat().st_mode & 0o077 or shutil.disk_usage(source.parent).free<4*1024**3: raise ValueError('private source or scratch space preflight')
            manifest=json.loads(pathlib.Path(__file__).with_name('module_roles.json').read_text())
            lock=source.parent/'module-cloud-import.lock'
            fd=os.open(lock,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
            with os.fdopen(fd,'w') as stream:
                fcntl.flock(stream,fcntl.LOCK_EX|fcntl.LOCK_NB)
                with tempfile.TemporaryDirectory(prefix='module-cloud-import-',dir=source.parent) as work: execute(source,pathlib.Path(work),manifest)
        elif not args.self_test: print('No remote writes; use --apply on owner host after coordination.')
    except (Exception,KeyboardInterrupt) as exc:
        print('BULK IMPORT STOPPED SAFELY:',type(exc).__name__,flush=True)
        raise SystemExit(2)

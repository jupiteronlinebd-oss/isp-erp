#!/usr/bin/env python3
"""Create private, offline, non-runnable module rehearsal databases.
Preserve original table/index DDL, rowids, values and sequences. Keep views and
triggers as private review metadata, not executable schema. Cross-module foreign
keys remain declared; no foreign-key constraint is removed. Never deploy these
files: cross-module runtime adapters and final reconciliation are still required.
"""
import argparse
import hashlib
import json
import pathlib
import sqlite3
from contextlib import closing
from module_reconcile import open_snapshot, table_names, quote, signature, digest

ROLES = {f'{i:02}' for i in range(1, 11)}


def file_hash(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def rowid_name(db, table, cols):
    info = db.execute("SELECT wr,type FROM pragma_table_list WHERE schema='main' AND name=?", (table,)).fetchone()
    if not info or info[1] != 'table':
        raise ValueError('Unsupported table kind')
    if info[0]:
        return None
    names = {c[0].casefold() for c in cols}
    for name in ('_rowid_', 'rowid', 'oid'):
        if name not in names:
            return name
    raise ValueError('All implicit rowid aliases are shadowed')


def sequences(db):
    if db.execute("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence' AND type='table'").fetchone():
        return list(db.execute('SELECT name,seq FROM sqlite_sequence ORDER BY name,seq'))
    return []


def stage(source, output, manifest):
    source = pathlib.Path(source).resolve(strict=True)
    output = pathlib.Path(output).absolute()
    if output.parent.stat().st_mode & 0o077:
        raise ValueError('Output parent must be private')
    roles = manifest['roles']
    if set(roles) != ROLES:
        raise ValueError('Invalid module roles')
    assigned = [t for spec in roles.values() for t in spec['tables']]
    if len(assigned) != len(set(assigned)):
        raise ValueError('Duplicate assignment')
    before = file_hash(source)
    with closing(open_snapshot(source)) as src:
        if table_names(src) != set(assigned):
            raise ValueError('Source manifest mismatch')
        if src.execute('PRAGMA integrity_check').fetchall() != [('ok',)] or src.execute('PRAGMA foreign_key_check').fetchone():
            raise ValueError('Source restore failed integrity or FK checks')
        schema = list(src.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name"))
        seq = sequences(src)
        if any(t not in assigned for t, _ in seq) or len(seq) != len({t for t, _ in seq}):
            raise ValueError('Unexpected source sequence inventory')
        output.mkdir(mode=0o700, exist_ok=False)
        # All output is new, private, isolated, and unusable for live deployment.
        with (output / 'schema-review.json').open('x', encoding='utf-8') as f:
            json.dump([dict(zip(('type','name','table','sql'), row)) for row in schema], f, indent=2)
        result = {'production_ready':False,'modules':{},'views_deferred':sum(r[0]=='view' for r in schema),'triggers_deferred':sum(r[0]=='trigger' for r in schema)}
        for role in sorted(roles):
            owned = set(roles[role]['tables'])
            dest = output / ('D1-'+role+'.sqlite')
            with dest.open('xb'):
                pass
            with closing(sqlite3.connect(dest)) as db:
                db.execute('PRAGMA trusted_schema=OFF')
                db.execute('PRAGMA foreign_keys=OFF')
                db.execute('BEGIN')
                for kind,name,table,sql in schema:
                    if kind=='table' and name in owned:
                        db.execute(sql)
                cols_by_table = {}
                for table in sorted(owned):
                    cols = signature(src,table)
                    rowid = rowid_name(src,table,cols)
                    if cols != signature(db,table) or rowid != rowid_name(db,table,cols):
                        raise ValueError('Column or rowid signature changed')
                    writable = [c[0] for c in cols if c[4]==0]
                    if rowid:
                        writable.insert(0,rowid)
                    names = ','.join(map(quote,writable))
                    query = 'INSERT INTO '+quote(table)+'('+names+') VALUES('+','.join('?' for _ in writable)+')'
                    cursor = src.execute('SELECT '+names+' FROM '+quote(table))
                    while True:
                        rows = cursor.fetchmany(16)
                        if not rows:
                            break
                        db.executemany(query,rows)
                    cols_by_table[table] = ([(rowid,'',0,0,0)] if rowid else [])+cols
                for kind,name,table,sql in schema:
                    if kind=='index' and table in owned:
                        db.execute(sql)
                expected_seq = [(t,n) for t,n in seq if t in owned]
                if db.execute("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").fetchone():
                    db.execute('DELETE FROM sqlite_sequence')
                    db.executemany('INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)',expected_seq)
                if sequences(db) != expected_seq:
                    raise ValueError('Sequence parity failed')
                expected_ddl = [(k,n,t,s) for k,n,t,s in schema if (k=='table' and n in owned) or (k=='index' and t in owned)]
                actual_ddl = list(db.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name!='sqlite_sequence' ORDER BY type,name"))
                if actual_ddl != expected_ddl or table_names(db) != owned:
                    raise ValueError('Table/index DDL parity failed')
                db.commit()
                if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
                    raise ValueError('Module integrity failed')
                rows_total = 0
                cross = set()
                checked = 0
                for table,cols in cols_by_table.items():
                    a = digest(src,table,cols)
                    b = digest(db,table,cols)
                    if a != b:
                        raise ValueError('Row or implicit rowid parity failed')
                    rows_total += a[0]
                    refs = list(db.execute('PRAGMA foreign_key_list('+quote(table)+')'))
                    external = {(table,r[0],r[2]) for r in refs if r[2].casefold() not in {t.casefold() for t in owned}}
                    cross.update(external)
                    if not external:
                        if db.execute('PRAGMA foreign_key_check('+quote(table)+')').fetchone():
                            raise ValueError('Local FK check failed')
                        checked += 1
                result['modules'][role] = {'tables':len(owned),'rows':rows_total,'bytes':dest.stat().st_size,'rowid_row_index_sequence_parity':True,'cross_role_fk_constraints':len(cross),'tables_checked_for_local_fk':checked}
        if file_hash(source) != before:
            raise ValueError('Source file changed during rehearsal')
        with (output / 'REHEARSAL_ONLY.json').open('x', encoding='utf-8') as f:
            json.dump(result,f,indent=2)
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source')
    parser.add_argument('output')
    parser.add_argument('--manifest',type=pathlib.Path,default=pathlib.Path(__file__).with_name('module_roles.json'))
    args = parser.parse_args()
    import os
    os.umask(0o077)
    try:
        with args.manifest.open(encoding='utf-8') as f:
            result = stage(args.source,args.output,json.load(f))
        print(json.dumps(result,indent=2))
        print('OFFLINE REHEARSAL VERIFIED — NOT PRODUCTION READY')
    except Exception as exc:
        print('REHEARSAL FAILED:',type(exc).__name__,getattr(exc,'sqlite_errorname',''))
        raise SystemExit(2)


if __name__=='__main__':
    main()

#!/usr/bin/env python3
"""Compare an isolated source table to its staged module copy, without modifying either.
No database connection other than owner-supplied local SQLite files is supported.
Report only table names, row counts and equality, never values or row digests.
"""
import argparse
import hashlib
import json
import pathlib
import sqlite3
import struct
from contextlib import closing


def quote(name):
    return '"' + name.replace('"', '""') + '"'


def open_snapshot(path):
    path = pathlib.Path(path).resolve(strict=True)
    if not path.is_file() or path.stat().st_mode & 0o077:
        raise ValueError('Expected a private local SQLite snapshot')
    if any(pathlib.Path(str(path) + suffix).exists() for suffix in ('-wal', '-shm', '-journal')):
        raise ValueError('Expected a quiescent offline copy without sidecars')
    db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)
    try:
        db.execute('PRAGMA query_only=ON')
        db.execute('PRAGMA trusted_schema=OFF')
        db.execute('BEGIN')
        return db
    except BaseException:
        db.close()
        raise


def table_names(db):
    return {row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")
            if not row[0].startswith(('sqlite_', '_cf_'))}


def signature(db, table):
    # Include generated values as well as stored columns. Refuse virtual tables.
    kind = db.execute('SELECT type FROM pragma_table_list WHERE schema=\'main\' AND name=?', (table,)).fetchone()
    if kind != ('table',):
        raise ValueError('Unsupported table kind')
    columns = list(db.execute('PRAGMA table_xinfo(' + quote(table) + ')'))
    if not columns or any(c[6] == 1 for c in columns):
        raise ValueError('Unsupported table columns')
    return [(c[1], c[2], c[3], c[5], c[6]) for c in columns]


def digest(db, table, columns, *, through_id=None):
    # Type + byte length + exact value avoids text/blob, numeric and delimiter ambiguity.
    names = [quote(c[0]) for c in columns]
    ordering = ','.join('typeof(' + n + '),' + n + ' COLLATE BINARY' for n in names)
    where, params = '', ()
    if through_id is not None:
        if type(through_id) is not int or through_id < 1 or '"id"' not in names:
            raise ValueError('Invalid bounded digest')
        where, params = ' WHERE "id"<=?', (through_id,)
        ordering = '"id"'
    h = hashlib.sha256(b'jupiter-module-rows-v1\x00')
    count = 0
    for row in db.execute('SELECT ' + ','.join(names) + ' FROM ' + quote(table) + where + ' ORDER BY ' + ordering, params):
        count += 1
        for value in row:
            if value is None:
                tag, data = b'n', b''
            elif isinstance(value, int):
                tag, data = b'i', str(value).encode('ascii')
            elif isinstance(value, float):
                tag, data = b'r', struct.pack('>d', value if value != 0 else 0.0)
            elif isinstance(value, str):
                tag, data = b't', value.encode('utf-8')
            elif isinstance(value, bytes):
                tag, data = b'b', value
            else:
                raise ValueError('Unsupported SQLite value')
            h.update(tag + struct.pack('>Q', len(data)) + data)
    return count, h.digest()


def reconcile(source, staged, manifest, role):
    roles = manifest['roles']
    if role not in roles or set(roles) != {f'{i:02}' for i in range(1, 11)}:
        raise ValueError('Invalid module role')
    assigned = [t for spec in roles.values() for t in spec['tables']]
    if len(assigned) != len(set(assigned)):
        raise ValueError('Duplicate assignment')
    expected = set(roles[role]['tables'])
    if pathlib.Path(source).samefile(staged):
        raise ValueError('Source and staged must be distinct files')
    with closing(open_snapshot(source)) as a, closing(open_snapshot(staged)) as b:
        source_tables, staged_tables = table_names(a), table_names(b)
        if source_tables != set(assigned):
            raise ValueError('Source manifest mismatch')
        missing, unexpected = sorted(expected-staged_tables), sorted(staged_tables-expected)
        results = []
        for table in sorted(expected & staged_tables):
            ac, bc = signature(a, table), signature(b, table)
            if ac != bc:
                results.append({'table':table,'equal':False,'reason':'column signature mismatch'})
                continue
            ar, ah = digest(a, table, ac)
            br, bh = digest(b, table, bc)
            results.append({'table':table,'source_rows':ar,'staged_rows':br,'equal':ar == br and ah == bh})
        integrity = all(db.execute('PRAGMA integrity_check').fetchall() == [('ok',)] for db in (a,b))
        return {'role':role,'missing':missing,'unexpected':unexpected,'tables':results,
                'integrity_ok':integrity,'row_parity':integrity and not missing and not unexpected and all(r['equal'] for r in results),
                'production_ready':False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source')
    parser.add_argument('staged')
    parser.add_argument('role')
    parser.add_argument('--manifest',type=pathlib.Path,default=pathlib.Path(__file__).with_name('module_roles.json'))
    args = parser.parse_args()
    with args.manifest.open(encoding='utf-8') as f:
        report = reconcile(args.source,args.staged,json.load(f),args.role)
    print(json.dumps(report,indent=2))
    if not report['row_parity']:
        raise SystemExit(2)


if __name__ == '__main__':
    main()

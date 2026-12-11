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


def retained_parent_key_schema(db, parents):
    """Describe additive key-only retention guards for an offline target.

    The anchor's RESTRICT foreign key also covers REPLACE's implicit deletes
    when recursive_triggers is OFF. Ordinary BEFORE DELETE triggers alone do
    not. This protocol requires foreign_keys=ON; it never toggles that setting
    or removes an original constraint. It is not a cross-store FK adapter.
    """
    if (not isinstance(parents, (list, tuple)) or not parents
            or any(not isinstance(p, str) or not p for p in parents)
            or len(set(parents)) != len(parents)):
        raise ValueError('Expected distinct retained parent tables')
    if db.execute('PRAGMA foreign_keys').fetchone() != (1,):
        raise ValueError('Retained parent keys require foreign_keys=ON')
    result = []
    for parent in sorted(parents):
        # Do not derive object names from an unbounded or ambiguous identifier.
        import re
        if not re.fullmatch(r'[a-z][a-z0-9_]{0,62}', parent):
            raise ValueError('Unsupported retained parent name')
        table = quote(parent)
        info = db.execute("SELECT type,wr FROM pragma_table_list WHERE schema='main' AND name=?", (parent,)).fetchall()
        cols = list(db.execute('PRAGMA main.table_xinfo(' + table + ')'))
        primary = [(r[1], r[2].upper(), r[5], r[6]) for r in cols if r[5]]
        # INTEGER PRIMARY KEY DESC and WITHOUT ROWID do not provide the same
        # immutable rowid identity. Never infer their safety from an empty file.
        pk_index = any(r[3] == 'pk' for r in db.execute('PRAGMA main.index_list(' + table + ')'))
        if info != [('table', 0)] or primary != [('id', 'INTEGER', 1, 0)] or pk_index:
            raise ValueError('Retained parent must use an INTEGER id rowid primary key')
        anchor = '_erp_retained_key_' + parent
        qanchor = quote(anchor)
        objects = [(anchor, 'table', anchor,
            'CREATE TABLE ' + qanchor + '(parent_id INTEGER PRIMARY KEY REFERENCES '
            + table + '(id) ON DELETE RESTRICT ON UPDATE RESTRICT)')]
        trigger_specs = [
            (anchor + '_insert', anchor,
             'BEFORE INSERT ON ' + qanchor + ' WHEN EXISTS(SELECT 1 FROM ' + qanchor
             + ' WHERE parent_id=NEW.parent_id) BEGIN SELECT RAISE(ABORT,\'retained_parent_key_immutable\'); END'),
            (anchor + '_update', anchor,
             'BEFORE UPDATE ON ' + qanchor + ' BEGIN SELECT RAISE(ABORT,\'retained_parent_key_immutable\'); END'),
            (anchor + '_delete', anchor,
             'BEFORE DELETE ON ' + qanchor + ' BEGIN SELECT RAISE(ABORT,\'retained_parent_key_immutable\'); END'),
            (anchor + '_parent_delete', parent,
             'BEFORE DELETE ON ' + table + ' BEGIN SELECT RAISE(ABORT,\'retained_parent_requires_archive\'); END'),
            (anchor + '_parent_update', parent,
             'BEFORE UPDATE ON ' + table + ' WHEN NEW.id IS NOT OLD.id '
             + 'BEGIN SELECT RAISE(ABORT,\'retained_parent_id_immutable\'); END'),
            (anchor + '_parent_insert', parent,
             'AFTER INSERT ON ' + table + ' BEGIN INSERT INTO ' + qanchor
             + '(parent_id) VALUES(NEW.id); SELECT RAISE(ABORT,\'retained_parent_anchor_missing\') '
             + 'WHERE changes()<>1 OR NOT EXISTS(SELECT 1 FROM ' + qanchor + ' WHERE parent_id=NEW.id); END'),
        ]
        objects.extend((name, 'trigger', owner, 'CREATE TRIGGER ' + quote(name) + ' ' + body)
                       for name, owner, body in trigger_specs)
        result.append({'parent': parent, 'anchor': anchor, 'objects': objects})
    return result


def install_retained_parent_keys(db, parents):
    """Install/read back exact additive guards in a new offline target only.

    The caller owns the isolated connection and its transaction. No provider
    connection, source-file opening, activation or pruning is performed here.
    Existing guards must match completely; partial/changed coverage fails.
    Anchors contain IDs only and must never be used for permission decisions.
    """
    specs = retained_parent_key_schema(db, parents)
    def extra_anchor_objects(spec):
        allowed = {name for name, _, owner, _ in spec['objects'] if owner == spec['anchor']}
        return any(name not in allowed for name, in db.execute(
            'SELECT name FROM main.sqlite_schema WHERE tbl_name=?', (spec['anchor'],)))
    initial = []
    for spec in specs:
        actual = [db.execute('SELECT type,tbl_name,sql FROM main.sqlite_schema WHERE name=?',
                             (name,)).fetchone() for name, _, _, _ in spec['objects']]
        expected = [(kind, owner, sql) for _, kind, owner, sql in spec['objects']]
        if extra_anchor_objects(spec) or (any(item is not None for item in actual) and actual != expected):
            raise ValueError('Existing retained parent guard differs or is incomplete')
        initial.append(all(item is None for item in actual))
    db.execute('SAVEPOINT module_retained_parent_keys')
    try:
        reports = []
        for spec, create in zip(specs, initial):
            parent, anchor = quote(spec['parent']), quote(spec['anchor'])
            if create:
                db.execute(spec['objects'][0][3])
                db.execute('INSERT INTO ' + anchor + '(parent_id) SELECT id FROM ' + parent)
                for _, _, _, sql in spec['objects'][1:]:
                    db.execute(sql)
            expected = [(kind, owner, sql) for _, kind, owner, sql in spec['objects']]
            actual = [db.execute('SELECT type,tbl_name,sql FROM main.sqlite_schema WHERE name=?',
                                 (name,)).fetchone() for name, _, _, _ in spec['objects']]
            missing = db.execute('SELECT id FROM ' + parent + ' EXCEPT SELECT parent_id FROM ' + anchor + ' LIMIT 1').fetchone()
            extra = db.execute('SELECT parent_id FROM ' + anchor + ' EXCEPT SELECT id FROM ' + parent + ' LIMIT 1').fetchone()
            if actual != expected or extra_anchor_objects(spec) or missing or extra or db.execute('PRAGMA foreign_key_check(' + anchor + ')').fetchone():
                raise ValueError('Retained parent guard or key coverage failed')
            reports.append({'parent': spec['parent'], 'anchor_table': spec['anchor'],
                            'keys': db.execute('SELECT COUNT(*) FROM ' + anchor).fetchone()[0],
                            'created': create, 'exact_guard_and_key_coverage': True})
        db.execute('RELEASE module_retained_parent_keys')
        return {'parents': reports, 'requires_foreign_keys': True,
                'original_parent_rows_changed': False, 'production_ready': False,
                'cross_store_integrity_qualified': False}
    except Exception:
        db.execute('ROLLBACK TO module_retained_parent_keys')
        db.execute('RELEASE module_retained_parent_keys')
        raise


def stage(source, output, manifest, retained_parents=None):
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
    if retained_parents is not None and (not retained_parents
            or len(retained_parents) != len(set(retained_parents))
            or set(retained_parents) - set(assigned)):
        raise ValueError('Retained parents must be distinct assigned tables')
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
                selected = sorted(owned.intersection(retained_parents or ()))
                if selected:
                    db.execute('PRAGMA foreign_keys=ON')
                    result['modules'][role]['retained_parent_keys'] = install_retained_parent_keys(db, selected)
                    db.commit()
                    result['modules'][role]['bytes'] = dest.stat().st_size
        if file_hash(source) != before:
            raise ValueError('Source file changed during rehearsal')
        with (output / 'REHEARSAL_ONLY.json').open('x', encoding='utf-8') as f:
            json.dump(result,f,indent=2)
        return result


PING_TABLES = ('network_router_ping_samples', 'network_custom_ping_samples')
GRAPH_TABLES = ('network_traffic_samples',)


def stage_ping_history(source, output, limits, expected_source_sha256):
    return _stage_history_prefix(source, output, limits, expected_source_sha256, PING_TABLES)


def stage_graph_history(source, output, limits, expected_source_sha256):
    return _stage_history_prefix(source, output, limits, expected_source_sha256, GRAPH_TABLES)


def _stage_history_prefix(source, output, limits, expected_source_sha256, tables):
    """Archive an allowlisted offline telemetry prefix; never modify or prune a source."""
    import os
    import re
    import stat
    import tempfile
    if tables not in (PING_TABLES, GRAPH_TABLES):
        raise ValueError('Unsupported history family')
    graph = tables == GRAPH_TABLES
    manifest_table = 'graph_history_archive_manifest' if graph else 'ping_history_archive_manifest'
    source = pathlib.Path(source).resolve(strict=True)
    output = pathlib.Path(output).absolute()
    parent = output.parent
    if parent.resolve(strict=True) != parent:
        raise ValueError('Expected a canonical archive directory')
    info = parent.stat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise ValueError('Expected a private owner archive directory')
    if output.exists() or output.is_symlink():
        raise FileExistsError('Archive destination already exists')
    if set(limits) != set(tables) or any(type(v) is not int or v < 1 for v in limits.values()):
        raise ValueError('Explicit positive history ID cutoffs required')
    if not re.fullmatch('[0-9a-f]{64}', expected_source_sha256) or file_hash(source) != expected_source_sha256:
        raise ValueError('Pinned offline source hash mismatch')
    with closing(open_snapshot(source)) as src:
        if src.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
            raise ValueError('Offline source integrity failed')
        schema = list(src.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name"))
        definitions, columns, refs = {}, {}, {}
        parent_names = set()
        source_sequences = dict(sequences(src))
        for table in tables:
            owned = [r for r in schema if r[2] == table]
            table_defs = [r for r in owned if r[0] == 'table' and r[1] == table]
            if len(table_defs) != 1 or any(r[0] == 'trigger' for r in owned):
                raise ValueError('Unexpected history schema or trigger')
            definitions[table] = table_defs + [r for r in owned if r[0] == 'index']
            cols = signature(src, table)
            if not cols or cols[0][0:2] != ('id', 'INTEGER') or cols[0][3] != 1 or any(c[4] for c in cols):
                raise ValueError('Expected writable history columns and integer ID')
            if rowid_name(src, table, cols) != '_rowid_':
                raise ValueError('Unexpected history rowid contract')
            required = {'router_id', 'event_id', 'received_at', 'source_timestamp'}
            required.update({'interface_name', 'rx_bps', 'tx_bps'} if graph else {'raw_payload', 'target_key'})
            if not required <= {c[0] for c in cols}:
                raise ValueError('Incomplete history schema')
            columns[table] = cols
            if src.execute('SELECT 1 FROM '+quote(table)+' WHERE id IS NOT _rowid_ LIMIT 1').fetchone():
                raise ValueError('History ID is not its original rowid')
            last = src.execute('SELECT MAX(id) FROM '+quote(table)).fetchone()[0]
            if last is None or limits[table] > last or source_sequences.get(table, -1) < last:
                raise ValueError('History cutoff or source sequence mismatch')
            if src.execute('PRAGMA foreign_key_check('+quote(table)+')').fetchone():
                raise ValueError('Source history reference mismatch')
            fks = list(src.execute('PRAGMA foreign_key_list('+quote(table)+')'))
            router = [r for r in fks if r[2] in ('network_ingest_routers', 'module_ref_04_network_ingest_routers') and r[3:5] == ('router_id','id') and r[1] == 0]
            target = [r for r in fks if r[2] == 'network_ping_targets' and r[3:5] == ('target_key','target_key') and r[1] == 0]
            custom = table == 'network_custom_ping_samples'
            if len(router) != 1 or len(target) != int(custom) or len(fks) != 1+int(custom):
                raise ValueError('Unexpected history reference layout')
            refs[table] = [(r[2], r[3], r[4]) for r in fks]
            parent_names.add(router[0][2])
        if len(parent_names) != 1:
            raise ValueError('Inconsistent router identity projection')
        with tempfile.TemporaryDirectory(prefix='.history-archive-', dir=parent) as work:
            dest = pathlib.Path(work)/'history.sqlite'
            dest.touch(mode=0o600, exist_ok=False)
            with closing(sqlite3.connect(dest)) as db:
                db.execute('PRAGMA trusted_schema=OFF')
                db.execute('PRAGMA foreign_keys=ON')
                db.execute('BEGIN')
                for name in sorted(parent_names):
                    db.execute('CREATE TABLE '+quote(name)+' (id INTEGER PRIMARY KEY)')
                if not graph:
                    db.execute('CREATE TABLE network_ping_targets (target_key TEXT PRIMARY KEY NOT NULL)')
                # Key-only references for archive FK validation, never authorization or credentials.
                for table in tables:
                    for ref, child, key in refs[table]:
                        sql = 'SELECT DISTINCT '+quote(child)+' FROM '+quote(table)+' WHERE id<=?'
                        cursor = src.execute(sql, (limits[table],))
                        insert = 'INSERT OR IGNORE INTO '+quote(ref)+'('+quote(key)+') VALUES(?)'
                        while batch := cursor.fetchmany(256):
                            db.executemany(insert, batch)
                db.execute('CREATE TABLE '+quote(manifest_table)+' (table_name TEXT PRIMARY KEY, through_id INTEGER NOT NULL, row_count INTEGER NOT NULL, row_sha256 TEXT NOT NULL, source_sha256 TEXT NOT NULL, source_sequence INTEGER NOT NULL)')
                report = {'production_ready':False,'source_sha256':expected_source_sha256,'tables':{},'source_modified':False,'deletion_authorized':False}
                for table in tables:
                    defs = definitions[table]
                    db.execute(defs[0][3])
                    cols = columns[table]
                    if signature(db, table) != cols or rowid_name(db,table,cols) != '_rowid_':
                        raise ValueError('Archive column or rowid mismatch')
                    names = ','.join(quote(c[0]) for c in cols)
                    insert = 'INSERT INTO '+quote(table)+'('+names+') VALUES('+','.join('?' for _ in cols)+')'
                    cursor = src.execute('SELECT '+names+' FROM '+quote(table)+' WHERE id<=? ORDER BY id', (limits[table],))
                    while batch := cursor.fetchmany(256):
                        db.executemany(insert,batch)
                    for row in defs[1:]:
                        db.execute(row[3])
                    seq = source_sequences[table]
                    changed = db.execute('UPDATE sqlite_sequence SET seq=? WHERE name=?',(seq,table)).rowcount
                    if changed == 0:
                        db.execute('INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)',(table,seq))
                    elif changed != 1:
                        raise ValueError('Archive sequence inventory mismatch')
                    if dict(sequences(db)).get(table) != seq:
                        raise ValueError('Archive sequence mismatch')
                    ddl = list(db.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE tbl_name=? AND sql IS NOT NULL ORDER BY type,name",(table,)))
                    if ddl != sorted(defs, key=lambda r:(r[0],r[1])):
                        raise ValueError('Archive DDL mismatch')
                    fields = [('_rowid_','',0,0,0)]+cols
                    ar = digest(src,table,fields,through_id=limits[table])
                    br = digest(db,table,fields,through_id=limits[table])
                    if not ar[0] or ar != br or db.execute('SELECT COUNT(*) FROM '+quote(table)).fetchone()[0] != ar[0]:
                        raise ValueError('Archive typed row or ID parity failed')
                    if db.execute('PRAGMA foreign_key_check('+quote(table)+')').fetchone():
                        raise ValueError('Archive reference mismatch')
                    db.execute('INSERT INTO '+quote(manifest_table)+' VALUES(?,?,?,?,?,?)',(table,limits[table],ar[0],ar[1].hex(),expected_source_sha256,seq))
                    report['tables'][table] = {'through_id':limits[table],'rows':ar[0],'row_parity':True,'original_sequence':seq}
                db.commit()
                if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)] or db.execute('PRAGMA foreign_key_check').fetchone():
                    raise ValueError('Archive integrity failed')
            if file_hash(source) != expected_source_sha256:
                raise ValueError('Source snapshot changed')
            with dest.open('rb') as stream:
                os.fsync(stream.fileno())
            report['archive_bytes'] = dest.stat().st_size
            report['archive_sha256'] = file_hash(dest)
            os.link(dest, output, follow_symlinks=False)
            fd = os.open(parent,os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
            return report


def read_btrc_daily_partitions(archive, tail, *, archive_sha256, tail_sha256,
                               archive_source_sha256, through_id, tail_through_id,
                               tail_rows, router_id, interface, from_date, to_date):
    """Offline read seam for an independently authorized and reconciled graph scope.

    All pins, cutoffs and the router/interface must come from trusted receipts and
    canonical authorization, never from a request or an archive key projection.
    Both inputs are private quiescent copies; tail contains ONLY post-cutoff rows.
    This is not an HTTP endpoint, authorization check or proof of global coverage.
    """
    import datetime
    import re
    pins = (archive_sha256, tail_sha256, archive_source_sha256)
    if any(not isinstance(p, str) or not re.fullmatch('[0-9a-f]{64}', p) for p in pins):
        raise ValueError('Expected trusted archive and tail pins')
    if (type(through_id) is not int or through_id < 1 or type(tail_through_id) is not int
            or tail_through_id < through_id or type(tail_rows) is not int or tail_rows < 0
            or type(router_id) is not int or router_id < 1
            or not isinstance(interface, str) or not 1 <= len(interface) <= 128
            or any(ord(c) < 32 for c in interface)):
        raise ValueError('Invalid graph partition scope')
    def date(value):
        if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
            raise ValueError('Invalid graph date')
        return datetime.date.fromisoformat(value)
    days = (date(to_date) - date(from_date)).days
    if not 0 <= days <= 365:
        raise ValueError('Invalid graph date range')
    archive = pathlib.Path(archive).resolve(strict=True)
    tail = pathlib.Path(tail).resolve(strict=True)
    if archive.samefile(tail) or file_hash(archive) != archive_sha256 or file_hash(tail) != tail_sha256:
        raise ValueError('Graph partition pin mismatch')
    table = 'network_traffic_samples'
    with closing(open_snapshot(archive)) as db, closing(open_snapshot(tail)) as hot:
        manifest = db.execute('SELECT table_name,through_id,row_count,source_sha256,source_sequence,row_sha256 '
                              'FROM graph_history_archive_manifest').fetchall()
        if (len(manifest) != 1 or manifest[0][0:2] != (table, through_id)
                or type(manifest[0][2]) is not int or manifest[0][2] < 1
                or manifest[0][3] != archive_source_sha256
                or type(manifest[0][4]) is not int or manifest[0][4] < through_id
                or not isinstance(manifest[0][5], str)
                or not re.fullmatch('[0-9a-f]{64}', manifest[0][5])):
            raise ValueError('Graph archive coverage mismatch')
        archive_sequences = [seq for name, seq in sequences(db) if name == table]
        if (len(archive_sequences) != 1 or type(archive_sequences[0]) is not int
                or archive_sequences[0] != manifest[0][4]):
            raise ValueError('Graph archive sequence mismatch')
        columns = signature(db, table)
        if columns != signature(hot, table):
            raise ValueError('Graph partition schema mismatch')
        if (not columns or columns[0][0:2] != ('id', 'INTEGER') or columns[0][3] != 1
                or any(c[4] for c in columns)):
            raise ValueError('Graph partition ID column mismatch')
        for partition in (db, hot):
            if (rowid_name(partition, table, columns) != '_rowid_'
                    or partition.execute('SELECT 1 FROM network_traffic_samples WHERE id IS NOT _rowid_ LIMIT 1').fetchone()):
                raise ValueError('Graph partition rowid mismatch')
        if db.execute('SELECT 1 FROM network_traffic_samples WHERE id<=0 OR id>? LIMIT 1', (through_id,)).fetchone():
            raise ValueError('Graph archive cutoff mismatch')
        count, row_hash = digest(db, table, [('_rowid_', '', 0, 0, 0)] + columns, through_id=through_id)
        if count != manifest[0][2] or row_hash.hex() != manifest[0][5]:
            raise ValueError('Graph archive typed row or count mismatch')
        n, low, high = hot.execute('SELECT COUNT(*),MIN(id),MAX(id) FROM network_traffic_samples').fetchone()
        if (n != tail_rows or (n and (low <= through_id or high != tail_through_id))
                or (not n and tail_through_id != through_id)):
            raise ValueError('Graph tail coverage mismatch')
        tail_sequences = [seq for name, seq in sequences(hot) if name == table]
        if (len(tail_sequences) != 1 or type(tail_sequences[0]) is not int
                or tail_sequences[0] < max(manifest[0][4], tail_through_id)):
            raise ValueError('Graph tail sequence mismatch')
        db.execute('ATTACH DATABASE ? AS tail', (tail.as_uri() + '?mode=ro',))
        # IDs are disjoint by cutoff; reject a replay with a new ID across the boundary.
        if db.execute('SELECT 1 FROM main.network_traffic_samples a JOIN tail.network_traffic_samples t '
                      'ON a.router_id=t.router_id AND a.event_id=t.event_id WHERE a.router_id=? LIMIT 1',
                      (router_id,)).fetchone():
            raise ValueError('Graph event replay across partitions')
        # Aggregate the raw union once, not an average of partition averages. Timestamp
        # membership is independent of the ID cutoff, including delayed samples.
        cols = 'id,router_id,interface_name,rx_bps,tx_bps,source_timestamp'
        sql = ("WITH samples AS (SELECT " + cols + " FROM main.network_traffic_samples WHERE router_id=? AND interface_name=? AND id<=? "
               "UNION ALL SELECT " + cols + " FROM tail.network_traffic_samples WHERE router_id=? AND interface_name=? AND id>?) "
               "SELECT strftime('%Y-%m-%d',datetime(source_timestamp,'+6 hours')) AS period, COUNT(*) AS samples, "
               "AVG(rx_bps) AS average_rx_bps,AVG(tx_bps) AS average_tx_bps,MAX(rx_bps) AS peak_rx_bps,MAX(tx_bps) AS peak_tx_bps, "
               "MIN(source_timestamp) AS first_sample,MAX(source_timestamp) AS last_sample "
               "FROM samples WHERE datetime(source_timestamp)>=datetime(?,'-6 hours') AND datetime(source_timestamp)<datetime(?,'+1 day','-6 hours') "
               "GROUP BY period ORDER BY period LIMIT 366")
        cur = db.execute(sql, (router_id, interface, through_id, router_id, interface, through_id, from_date, to_date))
        result = [dict(zip((d[0] for d in cur.description), row)) for row in cur]
    if file_hash(archive) != archive_sha256 or file_hash(tail) != tail_sha256:
        raise ValueError('Graph partition changed during read')
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source')
    parser.add_argument('output')
    parser.add_argument('--manifest',type=pathlib.Path,default=pathlib.Path(__file__).with_name('module_roles.json'))
    archives=parser.add_mutually_exclusive_group()
    archives.add_argument('--ping-history-archive',action='store_true',help='Archive only two ping tables from a pinned offline copy')
    archives.add_argument('--graph-history-archive',action='store_true',help='Archive only router traffic samples from a pinned offline copy')
    parser.add_argument('--source-sha256')
    parser.add_argument('--traffic-max-id',type=int)
    parser.add_argument('--router-max-id',type=int)
    parser.add_argument('--custom-max-id',type=int)
    parser.add_argument('--retain-parent-keys',nargs='+',metavar='TABLE',
        help='Rehearse additive permanent-ID guards only in the new offline module files; not a live migration')
    args = parser.parse_args()
    import os
    os.umask(0o077)
    try:
        if args.ping_history_archive:
            if args.retain_parent_keys is not None:
                raise ValueError('Parent guards require module rehearsal mode')
            if args.traffic_max_id is not None or not args.source_sha256 or args.router_max_id is None or args.custom_max_id is None:
                raise ValueError('Pinned source and two explicit cutoffs required')
            result = stage_ping_history(args.source,args.output,
                dict(zip(PING_TABLES,(args.router_max_id,args.custom_max_id))),args.source_sha256)
            print(json.dumps(result,indent=2))
            print('OFFLINE PING HISTORY ARCHIVE VERIFIED — NO SOURCE DELETION')
        elif args.graph_history_archive:
            if args.retain_parent_keys is not None:
                raise ValueError('Parent guards require module rehearsal mode')
            if not args.source_sha256 or args.traffic_max_id is None or args.router_max_id is not None or args.custom_max_id is not None:
                raise ValueError('Pinned source and explicit traffic cutoff required')
            result = stage_graph_history(args.source,args.output,{'network_traffic_samples':args.traffic_max_id},args.source_sha256)
            print(json.dumps(result,indent=2))
            print('OFFLINE GRAPH HISTORY ARCHIVE VERIFIED — NO SOURCE DELETION')
        else:
            if any(v is not None for v in (args.source_sha256,args.router_max_id,args.custom_max_id,args.traffic_max_id)):
                raise ValueError('Archive arguments require an explicit archive mode')
            with args.manifest.open(encoding='utf-8') as f:
                result = stage(args.source,args.output,json.load(f),args.retain_parent_keys)
            print(json.dumps(result,indent=2))
            print('OFFLINE REHEARSAL VERIFIED — NOT PRODUCTION READY')
    except Exception as exc:
        print('REHEARSAL FAILED:',type(exc).__name__,getattr(exc,'sqlite_errorname',''))
        raise SystemExit(2)


if __name__=='__main__':
    main()

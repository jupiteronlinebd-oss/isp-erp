#!/usr/bin/env python3
"""Read-only module allocation preflight for an isolated, restored SQLite copy.
Never opens a Cloudflare connection or changes the input database.
"""
import argparse
import json
import pathlib
import sqlite3
from collections import Counter

ROLES = ('01', '02', '03', '04', '05', '06', '07', '08', '09', '10')

def quote(value):
    return '"' + value.replace('"', '""') + '"'

def dependency_review(db, schema, assignments):
    """Compile (never execute) representative DML and view reads for review.

    The SQLite authorizer identifies actual resolved table references, including
    trigger/view expansion and FK actions. This is not application SQL coverage.
    Unknown or uncompiled operations are not eligible for cutover.
    """
    objects = {name: kind for kind, name, _, _ in schema}
    triggers = {name for kind, name, _, _ in schema if kind == 'trigger'}
    views = {name for kind, name, _, _ in schema if kind == 'view'}
    reached = set()
    reviews = []
    access = {sqlite3.SQLITE_READ: 'read', sqlite3.SQLITE_INSERT: 'write',
              sqlite3.SQLITE_UPDATE: 'write', sqlite3.SQLITE_DELETE: 'write'}

    def compile_probe(name, operation, statement):
        reads, writes, expanded, unresolved = set(), set(), set(), set()

        def authorize(action, arg1, arg2, database, origin):
            if origin in triggers or origin in views:
                expanded.add(origin)
            if action == sqlite3.SQLITE_ATTACH or action == sqlite3.SQLITE_DETACH:
                return sqlite3.SQLITE_DENY
            if action in access and arg1:
                if database not in ('main', None):
                    unresolved.add(arg1)
                elif arg1 in assignments:
                    (reads if access[action] == 'read' else writes).add(arg1)
                elif arg1 in views:
                    expanded.add(arg1)
                elif arg1 != 'sqlite_sequence':
                    unresolved.add(arg1)
            return sqlite3.SQLITE_OK

        error = None
        db.set_authorizer(authorize)
        try:
            # EXPLAIN returns bytecode, not the result of the underlying DML.
            # The connection is opened read-only with query_only enabled.
            db.execute('EXPLAIN ' + statement).close()
        except sqlite3.DatabaseError as exc:
            # Do not include SQL, schema literals, data or raw error messages.
            error = getattr(exc, 'sqlite_errorname', 'SQLITE_ERROR')
        finally:
            db.set_authorizer(None)
        if error is None:
            reached.update(expanded & triggers)
        touched = reads | writes | ({name} if name in assignments else set())
        roles = sorted({assignments[t] for t in touched})
        reviews.append({'object': name, 'operation': operation,
                        'read_tables': sorted(reads), 'write_tables': sorted(writes),
                        'expanded_objects': sorted(expanded), 'roles': roles,
                        'cross_role': len(roles) > 1,
                        'unresolved_objects': sorted(unresolved), 'compile_error': error})

    for name, kind in sorted(objects.items()):
        if kind == 'view':
            compile_probe(name, 'select', 'SELECT * FROM ' + quote(name))
            # Only attempt view writes if an INSTEAD OF trigger may exist.
            if not any(k == 'trigger' and table == name for k, _, table, _ in schema):
                continue
        elif kind != 'table' or name not in assignments:
            continue
        target = quote(name)
        compile_probe(name, 'insert', 'INSERT INTO ' + target + ' DEFAULT VALUES')
        compile_probe(name, 'delete', 'DELETE FROM ' + target)
        columns = [row[1] for row in db.execute('PRAGMA table_xinfo(' + target + ')') if row[6] == 0]
        if columns:
            compile_probe(name, 'update', 'UPDATE ' + target + ' SET ' + ', '.join(
                quote(column) + '=' + quote(column) for column in columns))
    return {'probes': reviews, 'unreached_triggers': sorted(triggers - reached),
            'cross_role_probes': sum(r['cross_role'] for r in reviews),
            'unresolved_probes': sum(bool(r['compile_error'] or r['unresolved_objects']) for r in reviews),
            'production_ready': False}

def assess(source, manifest, include_dependencies=False):
    roles = manifest['roles']
    if set(roles) != set(ROLES):
        raise ValueError('Expected exactly ten module roles')
    assignments = {}
    for role, spec in roles.items():
        for table in spec['tables']:
            if not isinstance(table, str) or not table or table in assignments:
                raise ValueError('Invalid or duplicate table assignment')
            assignments[table] = role
    source = pathlib.Path(source).resolve(strict=True)
    if not source.is_file():
        raise ValueError('Expected an isolated SQLite file')
    with source.open('rb') as stream:
        if stream.read(16) != b'SQLite format 3\x00':
            raise ValueError('Not a restored SQLite database')
    db = sqlite3.connect(source.as_uri()+'?mode=ro', uri=True, cached_statements=0 if include_dependencies else 128)
    try:
        db.execute('PRAGMA query_only=ON')
        db.execute('PRAGMA trusted_schema=OFF')
        if include_dependencies:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('PRAGMA recursive_triggers=ON')
        db.execute('BEGIN')
        schema = list(db.execute('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name'))
        objects = {name: (kind, table) for kind, name, table, _ in schema}
        tables = {name for kind,name,_,_ in schema if kind == 'table' and not name.startswith(('sqlite_', '_cf_'))}
        missing = sorted(set(assignments)-tables)
        unknown = sorted(tables-set(assignments))
        # Never guess ownership of unexpected tables. Count them separately.
        usage = Counter()
        internal = 0
        for name, size in db.execute('SELECT name, SUM(pgsize) FROM dbstat GROUP BY name'):
            kind, table = objects.get(name, ('internal', name))
            if table in tables and kind in ('table', 'index'):
                usage[table] += size
            else:
                internal += size
        counts = {table: db.execute('SELECT COUNT(*) FROM '+quote(table)).fetchone()[0] for table in sorted(tables)}
        names = {name.casefold():name for name in tables}
        edges = []
        for table in sorted(tables):
            for row in db.execute('PRAGMA foreign_key_list('+quote(table)+')'):
                parent = names.get(row[2].casefold(), row[2])
                child_role, parent_role = assignments.get(table), assignments.get(parent)
                if child_role != parent_role or parent not in tables or child_role is None:
                    edges.append({'child':table,'parent':parent,'child_role':child_role,'parent_role':parent_role,'fk_id':row[0],'column_seq':row[1],'from':row[3],'to':row[4],'on_update':row[5],'on_delete':row[6]})
        integrity = db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
        fk_violations = sum(1 for _ in db.execute('PRAGMA foreign_key_check'))
        page_size = db.execute('PRAGMA page_size').fetchone()[0]
        page_count = db.execute('PRAGMA page_count').fetchone()[0]
        free_pages = db.execute('PRAGMA freelist_count').fetchone()[0]
        totals = {}
        for role in ROLES:
            owned = [t for t in sorted(tables) if assignments.get(t)==role]
            totals[role] = {'label':roles[role]['label'],'tables':len(owned),'rows':sum(counts[t] for t in owned),'table_index_bytes':sum(usage[t] for t in owned)}
        result = {'schema_inventory_matches':not missing and not unknown,'missing_tables':missing,'unassigned_tables':unknown,'integrity_ok':integrity,'foreign_key_violations':fk_violations,'page_size':page_size,'allocated_bytes':page_size*page_count,'freelist_bytes':page_size*free_pages,'internal_bytes':internal,'module_totals':totals,'table_totals':[{'table':t,'role':assignments.get(t),'rows':counts[t],'table_index_bytes':usage[t]} for t in sorted(tables)],'cross_role_foreign_key_columns':edges,'views_needing_review':[n for k,n,t,s in schema if k=='view'],'triggers_needing_review':[n for k,n,t,s in schema if k=='trigger'],'production_ready':False}
        if include_dependencies:
            result['dependency_review'] = dependency_review(db, schema, assignments)
        return result
    finally:
        db.close()

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('restored_sqlite',help='Existing private offline restored SQLite database')
    parser.add_argument('--manifest',type=pathlib.Path,default=pathlib.Path(__file__).with_name('module_roles.json'))
    parser.add_argument('--dependency-review',action='store_true',help='Compile representative DML and view reads without executing them')
    args=parser.parse_args()
    with args.manifest.open(encoding='utf-8') as stream:
        result=assess(args.restored_sqlite,json.load(stream),include_dependencies=args.dependency_review)
    print(json.dumps(result,indent=2,sort_keys=True))
    if not result['schema_inventory_matches'] or not result['integrity_ok'] or result['foreign_key_violations']:
        raise SystemExit(2)
    # Cross-role references still require design, independent reconciliation, and
    # manual approval. Success means inspection completed, NOT safe cutover.

if __name__=='__main__':
    main()

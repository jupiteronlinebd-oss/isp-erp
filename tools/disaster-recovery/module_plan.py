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

def assess(source, manifest):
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
    db = sqlite3.connect(source.as_uri()+'?mode=ro', uri=True)
    try:
        db.execute('PRAGMA query_only=ON')
        db.execute('PRAGMA trusted_schema=OFF')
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
        return result
    finally:
        db.close()

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('restored_sqlite',help='Existing private offline restored SQLite database')
    parser.add_argument('--manifest',type=pathlib.Path,default=pathlib.Path(__file__).with_name('module_roles.json'))
    args=parser.parse_args()
    with args.manifest.open(encoding='utf-8') as stream:
        result=assess(args.restored_sqlite,json.load(stream))
    print(json.dumps(result,indent=2,sort_keys=True))
    if not result['schema_inventory_matches'] or not result['integrity_ok'] or result['foreign_key_violations']:
        raise SystemExit(2)
    # Cross-role references still require design, independent reconciliation, and
    # manual approval. Success means inspection completed, NOT safe cutover.

if __name__=='__main__':
    main()

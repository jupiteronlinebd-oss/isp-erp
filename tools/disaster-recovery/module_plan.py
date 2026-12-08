#!/usr/bin/env python3
"""Read-only module allocation preflight for an isolated, restored SQLite copy.
Never opens a Cloudflare connection or changes the input database.
"""
import argparse
import json
import pathlib
import re
import sqlite3
from collections import Counter

ROLES = ('01', '02', '03', '04', '05', '06', '07', '08', '09', '10')

def quote(value):
    return '"' + value.replace('"', '""') + '"'

_TRIGGER_TOKEN = re.compile(r'''(?P<space>\s+|--[^\r\n]*|/\*.*?\*/)
    |(?P<quoted>"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\])
    |(?P<word>[A-Za-z_\x80-\U0010ffff][A-Za-z0-9_$\x80-\U0010ffff]*)
    |(?P<other>.)''', re.VERBOSE | re.DOTALL)

def view_trigger_operation(sql):
    """Read only the CREATE TRIGGER header; never search a name or its body.

    Schema DDL has already been parsed by SQLite. An unfamiliar header stays
    unresolved instead of allowing the reviewer to omit a possible operation.
    Quoted identifiers are distinct from keywords, and comments are skipped.
    """
    if not isinstance(sql, str):
        return None
    tokens = ((match.lastgroup, match.group().upper())
              for match in _TRIGGER_TOKEN.finditer(sql) if match.lastgroup != 'space')
    if next(tokens, None) != ('word', 'CREATE'):
        return None
    token = next(tokens, None)
    if token in (('word', 'TEMP'), ('word', 'TEMPORARY')):
        token = next(tokens, None)
    if token != ('word', 'TRIGGER'):
        return None
    token = next(tokens, None)
    if token == ('word', 'IF'):
        if next(tokens, None) != ('word', 'NOT') or next(tokens, None) != ('word', 'EXISTS'):
            return None
        token = next(tokens, None)
    if token is None or token[0] not in ('word', 'quoted'):
        return None
    token = next(tokens, None)
    if token == ('other', '.'):
        token = next(tokens, None)
        if token is None or token[0] not in ('word', 'quoted'):
            return None
        token = next(tokens, None)
    if token != ('word', 'INSTEAD') or next(tokens, None) != ('word', 'OF'):
        return None
    token = next(tokens, None)
    if token not in (('word', 'INSERT'), ('word', 'DELETE'), ('word', 'UPDATE')):
        return None
    following = next(tokens, None)
    if following != ('word', 'ON') and not (token == ('word', 'UPDATE') and following == ('word', 'OF')):
        return None
    return token[1].lower()

def leading_materialized_cte(sql):
    """Recognize only the existing simple WITH name AS MATERIALIZED ( header.

    SQLite can report COUNT(*) over this ephemeral CTE as a READ with no
    database/column. It is not a persisted relation. Do not exempt names in a
    real schema, arbitrary unresolved reads, recursive/multiple/quoted CTE
    declarations, or a statement that fails to compile. Underlying reads and
    trigger/FK effects still come from the authorizer, never this header.
    """
    tokens = ((match.lastgroup, match.group())
              for match in _TRIGGER_TOKEN.finditer(sql) if match.lastgroup != 'space')
    def keyword(value):
        token = next(tokens, None)
        return token is not None and token[0] == 'word' and token[1].upper() == value
    if not keyword('WITH'):
        return set()
    name = next(tokens, None)
    if (name is None or name[0] != 'word'
            or re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', name[1]) is None
            or not keyword('AS') or not keyword('MATERIALIZED')
            or next(tokens, None) != ('other', '(')):
        return set()
    depth = 1
    while depth:
        token = next(tokens, None)
        if token is None:
            return set()
        if token == ('other', '('):
            depth += 1
        elif token == ('other', ')'):
            depth -= 1
    following = next(tokens, None)
    if (following is None or following[0] != 'word'
            or following[1].upper() not in {'SELECT','INSERT','UPDATE','DELETE','REPLACE'}):
        return set()
    return {name[1].casefold()}

def transaction_groups_review(groups, compile_probe, assignments):
    """Union exact statement dependencies across a reviewed application batch.

    A cross-role read is included, not just writes: an authorization predicate
    or changes() chain may require the same transaction snapshot. This is a
    review report, not a runtime router or an allocation authorization.
    """
    if not isinstance(groups, list) or not groups:
        raise ValueError('Expected nonempty transaction groups')
    names, reports = set(), []
    for group in groups:
        if not isinstance(group, dict) or set(group) != {'name', 'statements'}:
            raise ValueError('Invalid transaction group')
        name, statements = group['name'], group['statements']
        if (not isinstance(name, str) or not name or len(name) > 100 or name in names
                or not all(c.isascii() and (c.isalnum() or c in '._-') for c in name)
                or not isinstance(statements, list) or not statements):
            raise ValueError('Invalid transaction group name or statements')
        names.add(name)
        reads, writes, expanded, table_functions, cte_reads, failures = set(), set(), set(), set(), set(), []
        for index, item in enumerate(statements):
            if not isinstance(item, dict) or set(item) != {'sql', 'bind_count'}:
                raise ValueError('Invalid transaction statement')
            sql, count = item['sql'], item['bind_count']
            if (not isinstance(sql, str) or not sql.strip() or len(sql) > 100000
                    or sql.split()[0].upper() not in {'SELECT','INSERT','UPDATE','DELETE','REPLACE','WITH'}
                    or type(count) is not int or not 0 <= count <= 1000):
                raise ValueError('Invalid transaction statement or bind count')
            probe = compile_probe(name, str(index), sql, (None,) * count)
            reads.update(probe['read_tables'])
            writes.update(probe['write_tables'])
            expanded.update(probe['expanded_objects'])
            table_functions.update(probe.get('table_functions', ()))
            cte_reads.update(probe.get('materialized_cte_reads', ()))
            if probe['compile_error'] or probe['unresolved_objects']:
                failures.append(index)
        tables = reads | writes
        roles = sorted({assignments[t] for t in tables})
        read_roles = sorted({assignments[t] for t in reads})
        write_roles = sorted({assignments[t] for t in writes})
        reports.append({'group':name, 'read_tables':sorted(reads), 'write_tables':sorted(writes),
                        'expanded_objects':sorted(expanded), 'table_functions':sorted(table_functions),
                        'materialized_cte_reads':sorted(cte_reads), 'roles':roles,
                        'read_roles':read_roles, 'write_roles':write_roles,
                        'cross_role_writes':len(write_roles)>1,
                        'unresolved_statement_indices':failures,
                        'cross_role':len(roles)>1, 'contains_writes':bool(writes),
                        'review_complete':False})
    # Connected components only for batches which write. Unresolved groups are
    # retained in the report but must not be treated as a closed allocation.
    components = []
    for report in reports:
        if not report['contains_writes']:
            continue
        tables = set(report['read_tables']) | set(report['write_tables'])
        overlaps = [c for c in components if c & tables]
        for component in overlaps:
            tables.update(component)
            components.remove(component)
        components.append(tables)
    return {'groups':reports,
            'candidate_atomic_components':sorted([sorted(c) for c in components]),
            'unresolved_groups':sum(bool(r['unresolved_statement_indices']) for r in reports),
            'production_ready':False}

def dependency_review(db, schema, assignments, transaction_groups=None):
    """Compile (never execute) representative DML and view reads for review.

    The SQLite authorizer identifies actual resolved table references, including
    trigger/view expansion and FK actions. This is not application SQL coverage.
    Unknown or uncompiled operations are not eligible for cutover.
    """
    objects = {name: kind for kind, name, _, _ in schema}
    triggers = {name for kind, name, _, _ in schema if kind == 'trigger'}
    views = {name for kind, name, _, _ in schema if kind == 'view'}
    # Eponymous JSON modules have no persisted schema table. Do not exempt a
    # real table/view with the same name, another module, or a foreign schema.
    relations = {name.casefold() for kind, name, _, _ in schema if kind in ('table', 'view')}
    json_candidates = {'json_each', 'json_tree'} - relations
    # Some SQLite builds register JSON modules lazily. Prepare only these exact,
    # unshadowed helpers before reading module_list or installing an authorizer.
    # EXPLAIN does not execute the underlying SELECT or any application DML.
    available_json = set()
    for name in sorted(json_candidates):
        try:
            db.execute('EXPLAIN SELECT value FROM main.' + quote(name) + '(NULL)').close()
        except sqlite3.DatabaseError:
            continue
        available_json.add(name)
    modules = {row[0].casefold() for row in db.execute('PRAGMA module_list')}
    json_table_functions = available_json & modules
    reached = set()
    reviews = []
    skipped_view_operations = []
    unresolved_view_triggers = []
    write_operations = {'insert', 'delete', 'update'}
    access = {sqlite3.SQLITE_READ: 'read', sqlite3.SQLITE_INSERT: 'write',
              sqlite3.SQLITE_UPDATE: 'write', sqlite3.SQLITE_DELETE: 'write'}

    def compile_probe(name, operation, statement, parameters=(), record=True):
        reads, writes, expanded, unresolved, table_functions = set(), set(), set(), set(), set()
        declared_ctes, cte_reads = leading_materialized_cte(statement), set()

        def authorize(action, arg1, arg2, database, origin):
            if origin in triggers or origin in views:
                expanded.add(origin)
            if action == sqlite3.SQLITE_ATTACH or action == sqlite3.SQLITE_DETACH:
                return sqlite3.SQLITE_DENY
            if action in access and arg1:
                if (action == sqlite3.SQLITE_READ and database is None and arg2 in (None, '')
                        and arg1.casefold() in declared_ctes):
                    cte_reads.add(arg1.casefold())
                elif database not in ('main', None):
                    unresolved.add(arg1)
                elif arg1 in assignments:
                    (reads if access[action] == 'read' else writes).add(arg1)
                elif arg1 in views:
                    expanded.add(arg1)
                elif action == sqlite3.SQLITE_READ and arg1.casefold() in json_table_functions:
                    table_functions.add(arg1.casefold())
                elif arg1 != 'sqlite_sequence':
                    unresolved.add(arg1)
            return sqlite3.SQLITE_OK

        error = None
        db.set_authorizer(authorize)
        try:
            # EXPLAIN returns bytecode, not the result of the underlying DML.
            # The connection is opened read-only with query_only enabled.
            db.execute('EXPLAIN ' + statement, parameters).close()
        except sqlite3.DatabaseError as exc:
            # Do not include SQL, schema literals, data or raw error messages.
            error = getattr(exc, 'sqlite_errorname', 'SQLITE_ERROR')
        finally:
            db.set_authorizer(None)
        if error is None and record:
            reached.update(expanded & triggers)
        touched = reads | writes | ({name} if name in assignments else set())
        roles = sorted({assignments[t] for t in touched})
        read_roles = sorted({assignments[t] for t in reads})
        write_roles = sorted({assignments[t] for t in writes})
        probe = {'object': name, 'operation': operation,
                        'read_tables': sorted(reads), 'write_tables': sorted(writes),
                        'expanded_objects': sorted(expanded), 'table_functions': sorted(table_functions), 'roles': roles,
                        'materialized_cte_reads': sorted(cte_reads),
                        'cross_role': len(roles) > 1,
                        'read_roles': read_roles, 'write_roles': write_roles,
                        'cross_role_writes': len(write_roles) > 1,
                        'unresolved_objects': sorted(unresolved), 'compile_error': error}
        if record:
            reviews.append(probe)
        return probe

    for name, kind in sorted(objects.items()):
        operations = write_operations
        if kind == 'view':
            compile_probe(name, 'select', 'SELECT * FROM ' + quote(name))
            operations = set()
            for trigger_kind, trigger_name, table, sql in schema:
                if trigger_kind != 'trigger' or table != name:
                    continue
                operation = view_trigger_operation(sql)
                if operation is None:
                    unresolved_view_triggers.append(trigger_name)
                    operations.update(write_operations)
                else:
                    operations.add(operation)
            skipped = sorted(write_operations - operations)
            if skipped:
                skipped_view_operations.append({'view': name, 'operations': skipped})
        elif kind != 'table' or name not in assignments:
            continue
        target = quote(name)
        if 'insert' in operations:
            compile_probe(name, 'insert', 'INSERT INTO ' + target + ' DEFAULT VALUES')
        if 'delete' in operations:
            compile_probe(name, 'delete', 'DELETE FROM ' + target)
        if 'update' in operations:
            columns = [row[1] for row in db.execute('PRAGMA table_xinfo(' + target + ')') if row[6] == 0]
            if columns:
                compile_probe(name, 'update', 'UPDATE ' + target + ' SET ' + ', '.join(
                    quote(column) + '=' + quote(column) for column in columns))
    report = {'probes': reviews, 'unreached_triggers': sorted(triggers - reached),
            'skipped_view_operations': skipped_view_operations,
            'unresolved_view_triggers': sorted(unresolved_view_triggers),
            'cross_role_probes': sum(r['cross_role'] for r in reviews),
            'cross_role_write_probes': sum(r['cross_role_writes'] for r in reviews),
            'unresolved_probes': sum(bool(r['compile_error'] or r['unresolved_objects']) for r in reviews),
            'production_ready': False}
    if transaction_groups is not None:
        report['transaction_groups'] = transaction_groups_review(transaction_groups,
            lambda name, op, sql, params: compile_probe(name, op, sql, params, record=False), assignments)
    return report

def assess(source, manifest, include_dependencies=False, transaction_groups=None):
    include_dependencies = include_dependencies or transaction_groups is not None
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
            result['dependency_review'] = dependency_review(db, schema, assignments, transaction_groups)
            if transaction_groups is not None:
                review = result['dependency_review']['transaction_groups']
                review['component_table_index_bytes'] = [sum(usage[t] for t in component)
                    for component in review['candidate_atomic_components']]
        return result
    finally:
        db.close()

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('restored_sqlite',help='Existing private offline restored SQLite database')
    parser.add_argument('--manifest',type=pathlib.Path,default=pathlib.Path(__file__).with_name('module_roles.json'))
    parser.add_argument('--dependency-review',action='store_true',help='Compile representative DML and view reads without executing them')
    parser.add_argument('--transaction-groups',type=pathlib.Path,help='Private reviewed exact SQL batch JSON: [{name, statements:[{sql, bind_count}]}]; compiled only')
    args=parser.parse_args()
    groups = None
    if args.transaction_groups is not None:
        with args.transaction_groups.open(encoding='utf-8') as stream:
            groups = json.load(stream)
    with args.manifest.open(encoding='utf-8') as stream:
        result=assess(args.restored_sqlite,json.load(stream),include_dependencies=args.dependency_review,transaction_groups=groups)
    print(json.dumps(result,indent=2,sort_keys=True))
    if not result['schema_inventory_matches'] or not result['integrity_ok'] or result['foreign_key_violations']:
        raise SystemExit(2)
    # Cross-role references still require design, independent reconciliation, and
    # manual approval. Success means inspection completed, NOT safe cutover.

if __name__=='__main__':
    main()


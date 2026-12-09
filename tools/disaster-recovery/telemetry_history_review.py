#!/usr/bin/env python3
"""Offline all-history scope and no-D1-history SQL review. Never activates a mode.

Use an existing private, quiescent restored database, exact reviewed SQL groups,
and explicit allowlists. EXPLAIN compiles statements, including FK/trigger effects;
it does not execute them. Reports contain schema names and counts only.
"""
import argparse
import hashlib
import json
import pathlib
import re
import sqlite3
from contextlib import closing

from module_reconcile import open_snapshot, quote, signature, digest
from module_stage import file_hash, rowid_name, sequences

# Owner scope 2026-12-09, issue #524 comment 7553250211. Distinct semantic
# classes; do not change active module allocation or infer retention from names.
MONITORING = frozenset('''network_router_ping_samples network_custom_ping_samples
network_traffic_samples network_router_link_events network_logs network_monitoring
network_stats network_ingest_events nms_ingest_events nms_metric_samples
nms_metric_hourly nms_metric_daily olt_connector_samples pon_power_logs
nms_alert_events bandwidth_snapshots network_pppoe_usage_samples
switch_snmp_traffic_samples ipam_daily_presence'''.split())
REGULATORY = frozenset('''network_accounting_events network_dns_activity_records
network_flow_records network_nat_mappings'''.split())
MIXED = frozenset('''bandwidth_usage bandwidth_sessions network_pppoe_sessions
hourly_usage daily_usage monthly_usage'''.split())
LATEST = frozenset('''network_router_telemetry network_router_link_state
switch_snmp_ports_latest mikrotik_pppoe_card_samples nms_olt_onu_previous_snapshots'''.split())
REVIEW = frozenset('''connection_logs ipam_observations mikrotik_agent_session_observations
mikrotik_agent_pppoe_summaries mikrotik_pppoe_bridge_observations mikrotik_sync_observations
mikrotik_sync_snapshots olt_router_observations vpn_node_diagnostics vpn_node_host_reports
network_workspace_jobs mikrotik_webhook_events mikrotik_agent_sync_pages
mikrotik_sync_objects support_onu_transitions support_pon_incidents'''.split())
PROTECTED = frozenset('''collector_host_actions collector_host_audit nms_audit_logs
network_device_activity_audit ipam_audit customer_audit_logs erp_audit_logs
finance_ledger_entries invoices payments'''.split())
CLASSES = {'monitoring': MONITORING, 'regulatory': REGULATORY, 'mixed': MIXED,
           'latest': LATEST, 'review': REVIEW, 'protected': PROTECTED}
SCOPE = frozenset().union(*CLASSES.values())
# Mixed and additional candidate families remain denied in a post-handoff
# history-specific capture until their state/ledger semantics are resolved.
DENIED = MONITORING | REGULATORY | MIXED | REVIEW


def schema_rows(db):
    return list(db.execute('SELECT type,name,tbl_name,sql FROM main.sqlite_schema ORDER BY type,name'))


def schema_pin(db):
    # Includes provider and auxiliary schema objects; no prefix exemption.
    return hashlib.sha256(json.dumps(schema_rows(db), ensure_ascii=False,
        separators=(',', ':')).encode('utf-8')).hexdigest()


def manifest_tables(manifest):
    roles = manifest['roles']
    if set(roles) != {f'{i:02}' for i in range(1, 11)}:
        raise ValueError('Expected exact ten role inventory')
    tables = [t for role in roles.values() for t in role['tables']]
    if len(tables) != len(set(tables)) or any(not isinstance(t, str) or not t for t in tables):
        raise ValueError('Duplicate or malformed table assignment')
    return set(tables)


def inventory(db, manifest, *, provider_objects=()):
    rows = schema_rows(db)
    declared = manifest_tables(manifest)
    # Only explicitly pinned provider object tuples are accepted, never name prefixes.
    allowed = set(tuple(row) for row in provider_objects)
    if (any(len(row) != 4 or row[1] in declared or row != ('table','_cf_KV','_cf_KV','CREATE TABLE _cf_KV (\n        key TEXT PRIMARY KEY,\n        value BLOB\n      ) WITHOUT ROWID') for row in allowed)
            or not allowed <= set(rows)):
        raise ValueError('Provider object receipt differs')
    tables = {row[1] for row in rows if row[0] == 'table'
              and row[1] != 'sqlite_sequence' and row not in allowed}
    # A name alone never allows telemetry. The exact schema pin must be reviewed.
    reports = []
    for kind, names in CLASSES.items():
        for name in sorted(names & tables):
            columns = signature(db, name)
            primary = [c[0] for c in sorted((c for c in columns if c[3]), key=lambda c:c[3])]
            reports.append({'table': name, 'class': kind, 'primary_key': primary,
                'implicit_rowid': rowid_name(db,name,columns),
                'triggers': sorted(n for k,n,t,_ in rows if k == 'trigger' and t == name),
                'fk_parents': sorted({r[2] for r in db.execute('PRAGMA main.foreign_key_list('+quote(name)+')')})})
    unclassified = sorted(tables-declared)
    missing = sorted(declared-tables)
    scope_missing = sorted(SCOPE-tables)
    return {'schema_sha256':schema_pin(db), 'unknown_tables':unclassified,
            'missing_tables':missing, 'scope_missing':scope_missing, 'families':reports,
            'outside_named_scope':sorted(tables-SCOPE),
            'inventory_matches':not(unclassified or missing or scope_missing),
            'production_ready':False, 'pruning_authorized':False}


def review_groups(db, groups, *, expected_schema_sha256, allowed_reads, allowed_writes):
    """Review exact captured application SQL for one post-handoff history flow.

    Explicit allowed canonical tables, not a broad all-table exemption. The
    authorizer sees SQL expansion (trigger, view and FK actions). No unknown
    SQL functions, table names, view aliases or CTEs are silently exempted as
    persisted relations. Unresolved probes fail. This is not a production guard.
    """
    if not re.fullmatch(r'[0-9a-f]{64}', expected_schema_sha256) or schema_pin(db) != expected_schema_sha256:
        raise ValueError('Reviewed exact schema pin mismatch')
    if db.execute('PRAGMA query_only').fetchone() != (1,):
        raise ValueError('Require query-only connection')
    if db.execute('PRAGMA foreign_keys').fetchone() != (1,) or db.execute('PRAGMA recursive_triggers').fetchone() != (1,):
        raise ValueError('Require FK and recursive trigger expansion')
    tables = {name for kind,name,_,_ in schema_rows(db) if kind=='table'}
    allowed_reads,allowed_writes=set(allowed_reads),set(allowed_writes)
    if not allowed_reads <= tables or not allowed_writes <= tables:
        raise ValueError('Unknown canonical allowlist table')
    if (set(allowed_reads)|set(allowed_writes)) & DENIED:
        raise ValueError('History/review table cannot be allowed in this flow')
    views = {name for kind,name,_,_ in schema_rows(db) if kind=='view'}
    if not isinstance(groups,list) or not groups:
        raise ValueError('Expected nonempty captured groups')
    result = []
    names = set()
    access = {sqlite3.SQLITE_READ:'read',sqlite3.SQLITE_INSERT:'write',
              sqlite3.SQLITE_UPDATE:'write',sqlite3.SQLITE_DELETE:'write'}
    allowed_actions = {sqlite3.SQLITE_SELECT,sqlite3.SQLITE_FUNCTION,sqlite3.SQLITE_RECURSIVE}
    before = db.total_changes
    for group in groups:
        if (not isinstance(group,dict) or set(group) != {'name','statements'}
                or not isinstance(group['name'],str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,100}',group['name'])
                or group['name'] in names or not isinstance(group['statements'],list) or not group['statements']):
            raise ValueError('Invalid capture group')
        names.add(group['name'])
        for index,item in enumerate(group['statements']):
            if not isinstance(item,dict) or set(item) != {'sql','bind_count'}:
                raise ValueError('Invalid capture statement')
            sql,count=item['sql'],item['bind_count']
            if (not isinstance(sql,str) or len(sql)>100000 or not sql.strip()
                    or sql.split()[0].upper() not in {'SELECT','WITH','INSERT','UPDATE','DELETE','REPLACE'}
                    or type(count) is not int or not 0<=count<=1000):
                raise ValueError('Invalid SQL or bind count')
            reads,writes,denials,expanded=set(),set(),set(),set()
            def authorize(action, a, b, database, origin):
                if origin:
                    expanded.add(origin)
                if action in access:
                    mode=access[action]
                    if database!='main' or not a:
                        denials.add((mode,a or '<unknown>'))
                    elif a in views and mode=='read':
                        # Underlying table reads are separately checked.
                        expanded.add(a)
                    else:
                        (reads if mode=='read' else writes).add(a)
                        permitted=allowed_reads if mode=='read' else allowed_writes
                        if a not in permitted or a in DENIED:
                            denials.add((mode,a))
                    return sqlite3.SQLITE_OK
                if action not in allowed_actions:
                    denials.add(('action',str(action)))
                    return sqlite3.SQLITE_DENY
                return sqlite3.SQLITE_OK
            error=None
            db.set_authorizer(authorize)
            try:
                # Unique comment avoids prepared-statement cache bypass on repeated SQL.
                # Authorizer changes also expire prepared statements in SQLite.
                db.execute('EXPLAIN /* history-review '+str(len(result))+' */ '+sql,(None,)*count).close()
            except sqlite3.DatabaseError as exc:
                error=getattr(exc,'sqlite_errorname','SQLITE_ERROR')
            finally:
                db.set_authorizer(None)
            result.append({'group':group['name'],'index':index,'reads':sorted(reads),
                'writes':sorted(writes),'denials':sorted(denials),'expanded':sorted(expanded),
                'compile_error':error,'pass':not denials and error is None})
    return {'statements':result,'all_pass':all(x['pass'] for x in result) and db.total_changes==before,
            'changes':db.total_changes-before,'production_ready':False}


def compare_family(source, archive, tables, *, expected_source_sha256, expected_archive_sha256, kind):
    """Compare full named-family offline copies, not a delta or merge manifest.

    Exact original table/index DDL, typed values, composite identities, implicit
    rowids and sequence values. Trigger DDL is reported separately (archive is
    expected to retain review metadata, not necessarily execute source triggers).
    Never accept mixed state/financial families or combine regulatory archives.
    """
    source,archive=pathlib.Path(source),pathlib.Path(archive)
    permitted={'monitoring':MONITORING,'regulatory':REGULATORY}.get(kind)
    if (not permitted or not isinstance(tables,(list,tuple)) or not tables
            or len(tables)!=len(set(tables)) or not set(tables)<=permitted
            or source.samefile(archive)):
        raise ValueError('Expected distinct same-class reviewed full-family copies')
    expected=(expected_source_sha256,expected_archive_sha256)
    if any(not re.fullmatch(r'[0-9a-f]{64}',s) for s in expected) or tuple(map(file_hash,(source,archive)))!=expected:
        raise ValueError('Snapshot pin mismatch')
    results=[]
    with closing(open_snapshot(source)) as a,closing(open_snapshot(archive)) as b:
        archive_tables={name for k,name,_,_ in schema_rows(b) if k=='table' and name!='sqlite_sequence'}
        other_families=sorted((archive_tables & (DENIED|LATEST|PROTECTED))-set(tables))
        extra_tables=sorted(archive_tables-set(tables))
        for name in sorted(tables):
            ac,bc=signature(a,name),signature(b,name)
            arid,brid=rowid_name(a,name,ac),rowid_name(b,name,bc)
            def ddl(db):
                return list(db.execute("SELECT type,name,sql FROM main.sqlite_schema WHERE tbl_name=? AND type IN ('table','index') ORDER BY type,name",(name,)))
            def seq(db):
                return [(n,s) for n,s in sequences(db) if n==name]
            sa,sb=seq(a),seq(b)
            seq_valid=lambda x:len(x)<=1 and all(type(s) is int and s>=0 for _,s in x)
            shape=ac==bc and arid==brid and ddl(a)==ddl(b)
            ca=cb=None; equal=False
            if shape:
                fields=([(arid,'',0,0,0)] if arid else [])+ac
                ca,ha=digest(a,name,fields); cb,hb=digest(b,name,fields)
                equal=ca==cb and ha==hb
            trigger_sql=list(a.execute("SELECT name,sql FROM main.sqlite_schema WHERE type='trigger' AND tbl_name=? ORDER BY name",(name,)))
            results.append({'table':name,'source_rows':ca,'archive_rows':cb,'shape_equal':shape,
                'typed_rowid_parity':equal,'sequence_equal':seq_valid(sa) and seq_valid(sb) and sa==sb,
                'source_trigger_names':[n for n,_ in trigger_sql],
                'trigger_behavior_qualified':False})
        integrity=all(db.execute('PRAGMA integrity_check').fetchall()==[('ok',)] for db in (a,b))
        # Foreign keys cannot be inferred from matching rows or original DDL.
        try:
            fk_ok=all(db.execute('PRAGMA foreign_key_check').fetchone() is None for db in (a,b))
        except sqlite3.DatabaseError:
            fk_ok=False
    unchanged=tuple(map(file_hash,(source,archive)))==expected
    return {'class':kind,'tables':results,'snapshots_unchanged':unchanged,'integrity_ok':integrity,
            'foreign_keys_ok':fk_ok,'other_history_or_state_families':other_families,
            'extra_archive_tables_requiring_independent_review':extra_tables,
            'archive_scope_verified':False,
            'row_parity':unchanged and integrity and fk_ok and not other_families and all(
                r['shape_equal'] and r['typed_rowid_parity'] and r['sequence_equal'] for r in results),
            'production_ready':False,'pruning_authorized':False,'live_final_delta_verified':False}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('snapshot',type=pathlib.Path)
    parser.add_argument('--manifest',type=pathlib.Path,default=pathlib.Path(__file__).with_name('module_roles.json'))
    parser.add_argument('--provider-objects',type=pathlib.Path,help='Private exact provider schema tuples JSON')
    parser.add_argument('--sql-capture',type=pathlib.Path,help='Private JSON with exact schema pin, explicit read/write allowlists and captured groups')
    args=parser.parse_args()
    before=file_hash(args.snapshot)
    with closing(open_snapshot(args.snapshot)) as db:
        if args.sql_capture:
            db.execute('ROLLBACK')
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('PRAGMA recursive_triggers=ON')
            db.execute('BEGIN')
        result=inventory(db,json.loads(args.manifest.read_text()),provider_objects=json.loads(args.provider_objects.read_text()) if args.provider_objects else ())
        if args.sql_capture:
            capture=json.loads(args.sql_capture.read_text())
            if set(capture)!={'groups','expected_schema_sha256','allowed_reads','allowed_writes'}:
                raise ValueError('Unexpected capture fields')
            result['sql_review']=review_groups(db,**capture)
    result['snapshot_unchanged']=before==file_hash(args.snapshot)
    print(json.dumps(result,indent=2,sort_keys=True))
    if not result['inventory_matches'] or not result['snapshot_unchanged'] or not result.get('sql_review',{'all_pass':True})['all_pass']:
        raise SystemExit(2)


if __name__=='__main__':
    main()

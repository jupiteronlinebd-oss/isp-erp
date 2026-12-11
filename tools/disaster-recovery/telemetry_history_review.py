#!/usr/bin/env python3
"""Offline all-history scope and no-D1-history SQL review. Never activates a mode.

Use an existing private, quiescent restored database, exact reviewed SQL groups,
and explicit allowlists. EXPLAIN compiles statements, including FK/trigger effects;
it does not execute them. Reports contain schema names and counts only.
"""
import argparse
import datetime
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


def compare_history_union(source, staged, archive, tables, *, expected_hashes, kind):
    """Verify three private offline files without merging conflicting identities.

    A staged-only row is evidence requiring independent provenance, not automatic
    authority to restore a deleted row. Mutable overlapping differences are never
    resolved by timestamps. Only BINARY, non-NULL integer/text/blob PKs qualify.
    This function does not authorize cutover, writes, or pruning.
    """
    from contextlib import ExitStack
    from heapq import merge
    from itertools import groupby
    from struct import pack
    paths = tuple(pathlib.Path(p).resolve(strict=True) for p in (source, staged, archive))
    permitted = {'monitoring': MONITORING, 'regulatory': REGULATORY}.get(kind)
    if (not permitted or not isinstance(tables, (list, tuple)) or not tables
            or len(tables) != len(set(tables)) or not set(tables) <= permitted
            or any(a.samefile(b) for i, a in enumerate(paths) for b in paths[i+1:])):
        raise ValueError('Expected distinct private files and one reviewed history class')
    def identity(path):
        stat = path.stat()
        if stat.st_mode & 0o077 or any(pathlib.Path(str(path)+s).exists() for s in ('-wal','-shm','-journal')):
            raise ValueError('Private quiescent snapshot required')
        return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns
    before = tuple(map(identity, paths))
    if (not isinstance(expected_hashes, (list, tuple)) or len(expected_hashes) != 3
            or any(not isinstance(h,str) or not re.fullmatch(r'[0-9a-f]{64}',h) for h in expected_hashes)
            or tuple(map(file_hash, paths)) != tuple(expected_hashes)):
        raise ValueError('Exact source/staged/archive pins required')
    def typed(value):
        if value is None: return ('null', b'')
        if type(value) is int: return ('integer', str(value).encode('ascii'))
        if type(value) is float: return ('real', pack('>d', value if value != 0 else 0.0))
        if type(value) is str: return ('text', value.encode('utf-8'))
        if type(value) is bytes: return ('blob', value)
        raise ValueError('Unsupported SQLite value')
    def pk_shape(db, table, columns, rid):
        primary = [c[0] for c in sorted((c for c in columns if c[3]),key=lambda c:c[3])]
        if not primary: raise ValueError('Explicit primary key required')
        indexes = [r[1] for r in db.execute('PRAGMA main.index_list('+quote(table)+')') if r[3]=='pk']
        if indexes:
            if len(indexes)!=1: raise ValueError('Ambiguous primary key')
            fields = [r for r in db.execute('PRAGMA main.index_xinfo('+quote(indexes[0])+')') if r[5]]
            if [r[2] for r in fields]!=primary or any(r[4]!='BINARY' for r in fields):
                raise ValueError('Non-BINARY or expression primary key')
        elif not (rid and len(primary)==1 and any(c[0]==primary[0] and c[1].upper()=='INTEGER' for c in columns)):
            raise ValueError('Unsupported primary-key identity')
        return primary
    def stream(db, table, columns, rid, primary, origin):
        names = ([rid] if rid else [])+[c[0] for c in columns]
        offsets = [names.index(n) for n in primary]
        order = ','.join('typeof('+quote(n)+') COLLATE BINARY,'+quote(n)+' COLLATE BINARY' for n in primary)
        previous = None
        for row in db.execute('SELECT '+','.join(map(quote,names))+' FROM '+quote(table)+' ORDER BY '+order):
            values = [row[i] for i in offsets]
            if any(type(v) not in (int,str,bytes) for v in values):
                raise ValueError('NULL/REAL or unsupported key requires separate review')
            key = tuple((typed(v)[0],v) for v in values)
            if previous is not None and key <= previous: raise ValueError('Ambiguous or unordered identity')
            previous = key
            yield key,origin,tuple(map(typed,row))
    def ddl(db,table):
        return list(db.execute("SELECT type,name,sql FROM main.sqlite_schema WHERE tbl_name=? AND type IN ('table','index') ORDER BY type,name",(table,)))
    def seq(db,table,rid):
        rows=[s for n,s in sequences(db) if n==table]
        if len(rows)>1 or any(type(s) is not int or s<0 for s in rows): raise ValueError('Invalid sequence')
        if rows and (not rid or db.execute('SELECT COALESCE(MAX('+quote(rid)+'),0) FROM '+quote(table)).fetchone()[0]>rows[0]):
            raise ValueError('Sequence below retained identity')
        return rows[0] if rows else None
    reports=[]
    with ExitStack() as stack:
        dbs=[stack.enter_context(closing(open_snapshot(p))) for p in paths]
        if not all(db.execute('PRAGMA integrity_check').fetchall()==[('ok',)] and db.execute('PRAGMA foreign_key_check').fetchone() is None for db in dbs):
            raise ValueError('Snapshot integrity/FK check failed')
        archive_tables={name for k,name,_,_ in schema_rows(dbs[2]) if k=='table' and name!='sqlite_sequence'}
        other=sorted((archive_tables & SCOPE)-set(tables))
        if other: raise ValueError('Unrelated named history/state/business families in archive')
        for table in sorted(tables):
            columns=[signature(db,table) for db in dbs]
            rids=[rowid_name(db,table,c) for db,c in zip(dbs,columns)]
            keys=[pk_shape(db,table,c,rid) for db,c,rid in zip(dbs,columns,rids)]
            if not(columns[0]==columns[1]==columns[2] and rids[0]==rids[1]==rids[2] and keys[0]==keys[1]==keys[2] and ddl(dbs[0],table)==ddl(dbs[2],table)):
                raise ValueError('Original archive DDL or typed identity differs')
            counts=dict(source_only=0,staged_only=0,overlap_equal=0,overlap_conflict=0,archive_missing=0,archive_extra=0,archive_value_mismatch=0)
            inputs=[stream(db,table,c,rid,key,i) for i,(db,c,rid,key) in enumerate(zip(dbs,columns,rids,keys))]
            for _,group in groupby(merge(*inputs,key=lambda row:row[0]),key=lambda row:row[0]):
                values={}
                for _,origin,row in group:
                    if origin in values: raise ValueError('Duplicate identity')
                    values[origin]=row
                a,b,c=(values.get(i) for i in range(3))
                if a is None and b is None: counts['archive_extra']+=1; continue
                if a is None: counts['staged_only']+=1
                elif b is None: counts['source_only']+=1
                elif a==b: counts['overlap_equal']+=1
                else: counts['overlap_conflict']+=1
                if c is None: counts['archive_missing']+=1
                elif any(x is not None and x!=c for x in (a,b)): counts['archive_value_mismatch']+=1
            ss=[seq(db,table,rid) for db,rid in zip(dbs,rids)]
            expected=max((s for s in ss[:2] if s is not None),default=None)
            auto=any(k=='table' and re.search(r'\bAUTOINCREMENT\b',sql or '',re.I) for k,_,sql in ddl(dbs[0],table))
            sequence_ok=ss[2]==expected and (auto or all(s is None for s in ss))
            if auto:
                for db,s in zip(dbs,ss):
                    if s is None and db.execute('SELECT 1 FROM '+quote(table)+' LIMIT 1').fetchone(): sequence_ok=False
            reports.append({'table':table,**counts,'sequence_union_equal':sequence_ok})
    stable=tuple(map(identity,paths))==before and tuple(map(file_hash,paths))==tuple(expected_hashes) and tuple(map(identity,paths))==before
    exact=stable and all(r['sequence_union_equal'] and not any(r[k] for k in ('overlap_conflict','archive_missing','archive_extra','archive_value_mismatch')) for r in reports)
    return {'class':kind,'tables':reports,'snapshots_unchanged':stable,'union_matches':exact,
            'staged_only_provenance_required':any(r['staged_only'] for r in reports),
            'extra_archive_tables_requiring_independent_review':sorted(archive_tables-set(tables)),
            'archive_scope_verified':False,'live_final_delta_verified':False,'production_ready':False,'pruning_authorized':False}


def read_nms_snapshot_graph(db, device_id, metric_key, entity_key, period, first=None, last=None, *, as_of):
    """Query the ERP graph shape on an already verified read-only NMS snapshot.

    The caller must establish archive coverage and authorize the device before
    calling this function. This helper is used by offline archive verification.
    """
    match = "device_id=? AND metric_key=? AND (? IS NULL OR entity_key=?)"
    values = (device_id, metric_key, entity_key, entity_key)
    raw = "SELECT source_timestamp,metric_value,metric_text FROM nms_metric_samples WHERE " + match
    hourly = ("SELECT bucket_at AS source_timestamp,avg_value AS metric_value,NULL AS metric_text "
              "FROM nms_metric_hourly WHERE " + match)
    daily = ("SELECT bucket_date AS source_timestamp,avg_value AS metric_value,NULL AS metric_text "
             "FROM nms_metric_daily WHERE " + match)
    raw_window = " AND source_timestamp>=datetime('now','-30 days')"
    hour_window = " AND bucket_at>=datetime('now','-365 days') AND bucket_at<datetime('now','-30 days')"
    day_window = " AND bucket_date<date('now','-365 days')"
    if period == "custom":
        if not all(isinstance(d, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", d) for d in (first, last)):
            raise ValueError("Invalid NMS graph dates")
        if datetime.date.fromisoformat(first) > datetime.date.fromisoformat(last):
            raise ValueError("Invalid NMS graph range")
        parts = [raw + raw_window + " AND source_timestamp>=? AND source_timestamp<datetime(?,'+1 day')",
                 hourly + hour_window + " AND bucket_at>=? AND bucket_at<datetime(?,'+1 day')",
                 daily + day_window + " AND bucket_date>=? AND bucket_date<=?"]
        parameters = (*values, first, last) * 3
    elif period in ("1y", "lifetime"):
        parts = [raw + raw_window, hourly + hour_window]
        if period == "lifetime":
            parts.append(daily + day_window)
        parameters = values * len(parts)
    else:
        durations = {"1h": "-1 hour", "24h": "-1 day", "7d": "-7 days", "30d": "-30 days"}
        parts = [raw + " AND source_timestamp>=datetime('now',?)"]
        parameters = (*values, durations.get(period, "-1 day"))
    # Both snapshots must use the same time boundary even when validation
    # straddles a bucket or date boundary.
    sql = " UNION ALL ".join(parts).replace("'now'", "(SELECT at FROM graph_clock)")
    cursor = db.execute("WITH graph_clock AS (SELECT ? AS at) " + sql + " ORDER BY source_timestamp LIMIT 2000",
                        (as_of, *parameters))
    return [dict(zip((column[0] for column in cursor.description), row)) for row in cursor]


def stage_reviewed_history(source, staged, output, tables, *, expected_source_sha256,
                           expected_staged_sha256, expected_schema_sha256, kind):
    """Build a new private offline Oracle archive, never a live writer or seal.

    The final quiescent original is the authority. A staged-only row, changed
    overlapping row, or advanced staged sequence stops publication. The three
    existing integer-ID archive families are excluded; their receipts are reused.
    Key-only parents are explicitly limited to the reviewed integer IDs below.
    Source triggers are evidence, not executed during copy or installed on archive.
    """
    import os
    import tempfile
    from raw_history_source import private_output
    source, staged = (pathlib.Path(p).resolve(strict=True) for p in (source, staged))
    output = private_output(output)
    supported = {'switch_snmp_traffic_samples', 'nms_metric_samples',
                 'nms_metric_hourly', 'nms_metric_daily', 'ipam_daily_presence'}
    if (kind != 'monitoring' or not isinstance(tables, (list, tuple)) or not tables
            or len(set(tables)) != len(tables) or not set(tables) <= supported
            or source.samefile(staged)):
        raise ValueError('Expected reviewed nonlegacy monitoring families')
    pins = (expected_source_sha256, expected_staged_sha256)
    if any(not isinstance(p, str) or not re.fullmatch(r'[0-9a-f]{64}', p) for p in (*pins, expected_schema_sha256)):
        raise ValueError('Expected exact independent snapshot and schema pins')
    def identity(p):
        s = p.stat()
        if s.st_mode & 0o077 or any(pathlib.Path(str(p)+x).exists() for x in ('-wal','-shm','-journal')):
            raise ValueError('Private quiescent snapshot required')
        return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns
    before = tuple(map(identity, (source, staged)))
    def verify_inputs():
        if (tuple(map(identity, (source, staged))) != before
                or tuple(map(file_hash, (source, staged))) != pins
                or tuple(map(identity, (source, staged))) != before):
            raise ValueError('Snapshot changed or pin mismatch')
    verify_inputs()
    refs = {'switch_snmp_traffic_samples': {('network_devices','device_id','id')},
            'nms_metric_samples': {('network_devices','device_id','id'), ('nms_agent_registrations','agent_id','id')},
            'nms_metric_hourly': {('network_devices','device_id','id')},
            'nms_metric_daily': {('network_devices','device_id','id')},
            'ipam_daily_presence': set()}
    keys = {'switch_snmp_traffic_samples': ['device_id','if_index','source_timestamp'],
            'nms_metric_samples': ['id'],
            'nms_metric_hourly': ['device_id','entity_kind','entity_key','metric_key','bucket_at'],
            'nms_metric_daily': ['device_id','entity_kind','entity_key','metric_key','bucket_date'],
            'ipam_daily_presence': ['router_id','block','day']}
    with tempfile.TemporaryDirectory(prefix='.expanded-history-', dir=output.parent) as work:
        dest = pathlib.Path(work)/'archive.sqlite'
        dest.touch(mode=0o600, exist_ok=False)
        with closing(open_snapshot(source)) as src, closing(sqlite3.connect(dest)) as db:
            if schema_pin(src) != expected_schema_sha256 or src.execute('PRAGMA integrity_check').fetchall() != [('ok',)] or src.execute('PRAGMA foreign_key_check').fetchone():
                raise ValueError('Original schema or integrity mismatch')
            definitions, columns, parent_keys, triggers = {}, {}, {}, {}
            seq_rows = sequences(src)
            for table in sorted(tables):
                cols = signature(src, table)
                primary = [c[0] for c in sorted((c for c in cols if c[3]), key=lambda c:c[3])]
                fk = list(src.execute('PRAGMA foreign_key_list('+quote(table)+')'))
                if (primary != keys[table] or any(c[4] for c in cols)
                        or any(r[1] != 0 for r in fk) or len(fk) != len(refs[table])
                        or {r[2:5] for r in fk} != refs[table]):
                    raise ValueError('Unqualified key, column or parent contract')
                definitions[table] = list(src.execute("SELECT type,name,sql FROM sqlite_schema WHERE tbl_name=? AND type IN ('table','index') AND sql IS NOT NULL ORDER BY type DESC,name",(table,)))
                if sum(k=='table' and n==table for k,n,_ in definitions[table]) != 1:
                    raise ValueError('Missing original table DDL')
                columns[table] = cols
                triggers[table] = list(src.execute("SELECT name,sql FROM sqlite_schema WHERE tbl_name=? AND type='trigger' ORDER BY name",(table,)))
                for parent,child,key in refs[table]:
                    if not any(c[0]==key and c[1].upper()=='INTEGER' and c[3]==1 for c in signature(src,parent)):
                        raise ValueError('Unqualified integer parent')
                    parent_keys.setdefault(parent, set())
                    for (value,) in src.execute('SELECT DISTINCT '+quote(child)+' FROM '+quote(table)+' WHERE '+quote(child)+' IS NOT NULL'):
                        if type(value) is not int:
                            raise ValueError('Invalid projected key type')
                        parent_keys[parent].add(value)
            db.execute('PRAGMA trusted_schema=OFF')
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('PRAGMA synchronous=FULL')
            db.execute('BEGIN IMMEDIATE')
            for parent, values in sorted(parent_keys.items()):
                db.execute('CREATE TABLE '+quote(parent)+' (id INTEGER PRIMARY KEY)')
                db.executemany('INSERT INTO '+quote(parent)+' VALUES(?)', ((v,) for v in sorted(values)))
            report = {}
            for table in sorted(tables):
                defs, cols = definitions[table], columns[table]
                db.execute(next(sql for k,n,sql in defs if k=='table'))
                rid = rowid_name(src,table,cols)
                if signature(db,table) != cols or rowid_name(db,table,cols) != rid:
                    raise ValueError('Archive column/rowid drift')
                fields = ([rid] if rid else [])+[c[0] for c in cols]
                names = ','.join(map(quote,fields))
                insert = 'INSERT INTO '+quote(table)+'('+names+') VALUES('+','.join('?' for _ in fields)+')'
                cursor = src.execute('SELECT '+names+' FROM '+quote(table))
                while batch := cursor.fetchmany(256):
                    db.executemany(insert,batch)
                for k,n,sql in defs:
                    if k=='index': db.execute(sql)
                seq = [s for n,s in seq_rows if n==table]
                if len(seq)>1 or any(type(s) is not int or s<0 for s in seq):
                    raise ValueError('Invalid original sequence')
                if seq:
                    changed=db.execute('UPDATE sqlite_sequence SET seq=? WHERE name=?',(seq[0],table)).rowcount
                    if changed==0: db.execute('INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)',(table,seq[0]))
                    elif changed!=1: raise ValueError('Ambiguous sequence')
                if [s for n,s in sequences(db) if n==table] != seq:
                    raise ValueError('Archive sequence drift')
                report[table] = {'source_trigger_names':[n for n,_ in triggers[table]],
                    'trigger_sql_sha256':hashlib.sha256(json.dumps(triggers[table],ensure_ascii=False,separators=(',',':')).encode()).hexdigest()}
            db.commit()
        verify_inputs()
        # Independent read-only three-file verification; never resurrect old staged-only data.
        archive_pin=file_hash(dest)
        parity=compare_history_union(source,staged,dest,list(tables),expected_hashes=(*pins,archive_pin),kind=kind)
        if not parity['union_matches'] or parity['staged_only_provenance_required']:
            raise ValueError('Source/staged/archive parity or staged provenance failed')
        if parity['extra_archive_tables_requiring_independent_review'] != sorted(parent_keys):
            raise ValueError('Unexpected archive parent inventory')
        graph_checks = 0
        with closing(open_snapshot(dest)) as check:
            for parent, values in parent_keys.items():
                if {r[0] for r in check.execute('SELECT id FROM '+quote(parent))} != values or signature(check,parent) != [('id','INTEGER',0,1,0)]:
                    raise ValueError('Projected parent parity failed')
            if {'nms_metric_samples','nms_metric_hourly','nms_metric_daily'} <= set(tables):
                with closing(open_snapshot(source)) as original:
                    series = original.execute('SELECT device_id,metric_key,entity_key FROM nms_metric_samples ORDER BY id DESC LIMIT 1').fetchone()
                    if series is not None:
                        as_of = datetime.datetime.now(datetime.timezone.utc).isoformat()
                        for window in (('24h',), ('1y',), ('lifetime',), ('custom','0001-01-01','9999-12-30')):
                            if read_nms_snapshot_graph(original,*series,*window,as_of=as_of) != read_nms_snapshot_graph(check,*series,*window,as_of=as_of):
                                raise ValueError('NMS graph archive parity failed')
                            graph_checks += 1
        verify_inputs()
        if file_hash(dest)!=archive_pin:
            raise ValueError('Archive changed after verification')
        with dest.open('rb') as stream: os.fsync(stream.fileno())
        os.link(dest,output,follow_symlinks=False)
        fd=os.open(output.parent,os.O_RDONLY | os.O_DIRECTORY)
        try: os.fsync(fd)
        finally: os.close(fd)
        return {'archive_sha256':archive_pin,'archive_bytes':output.stat().st_size,'tables':report,
                'parity':parity,'projected_parent_counts':{p:len(v) for p,v in parent_keys.items()},
                'nms_graph_parity_checks':graph_checks,
                'production_ready':False,'pruning_authorized':False,'writer_sealed':False}


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('snapshot',type=pathlib.Path)
    parser.add_argument('--manifest',type=pathlib.Path,help='Module allocation manifest (default: adjacent module_roles.json)')
    parser.add_argument('--provider-objects',type=pathlib.Path,help='Private exact provider schema tuples JSON')
    modes=parser.add_mutually_exclusive_group()
    modes.add_argument('--sql-capture',type=pathlib.Path,help='Private JSON with exact schema pin, explicit read/write allowlists and captured groups')
    modes.add_argument('--stage-output',type=pathlib.Path,help='Create a new private offline monitoring archive; never activates a writer')
    parser.add_argument('--staged-snapshot',type=pathlib.Path)
    parser.add_argument('--archive-table',action='append',help='Explicit reviewed monitoring table; repeat for each table')
    parser.add_argument('--source-sha256')
    parser.add_argument('--staged-sha256')
    parser.add_argument('--schema-sha256')
    args=parser.parse_args(argv)
    stage_inputs=(args.staged_snapshot,args.archive_table,args.source_sha256,args.staged_sha256,args.schema_sha256)
    if args.stage_output is not None:
        if args.manifest is not None or args.provider_objects is not None or not all(stage_inputs):
            parser.error('Archive staging requires --staged-snapshot, --archive-table, and all three independent SHA-256 pins; do not combine with inventory inputs')
        result=stage_reviewed_history(args.snapshot,args.staged_snapshot,args.stage_output,args.archive_table,
            expected_source_sha256=args.source_sha256,expected_staged_sha256=args.staged_sha256,
            expected_schema_sha256=args.schema_sha256,kind='monitoring')
        print(json.dumps(result,indent=2,sort_keys=True))
        return
    if any(value is not None for value in stage_inputs):
        parser.error('Archive staging inputs require --stage-output')
    manifest=args.manifest if args.manifest is not None else pathlib.Path(__file__).with_name('module_roles.json')
    before=file_hash(args.snapshot)
    with closing(open_snapshot(args.snapshot)) as db:
        if args.sql_capture:
            db.execute('ROLLBACK')
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('PRAGMA recursive_triggers=ON')
            db.execute('BEGIN')
        result=inventory(db,json.loads(manifest.read_text()),provider_objects=json.loads(args.provider_objects.read_text()) if args.provider_objects else ())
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

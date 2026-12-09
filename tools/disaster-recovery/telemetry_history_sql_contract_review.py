from telemetry_history_review import *
import sqlite3

# Exact selected CREATE statements from 0127 and 0144 at the pinned review ref.
ddl='''CREATE TABLE IF NOT EXISTS switch_snmp_ports_latest (
 device_id INTEGER NOT NULL REFERENCES network_devices(id),
 if_index INTEGER NOT NULL CHECK(if_index>0),
 if_name TEXT NOT NULL,
 if_alias TEXT,
 port_type TEXT NOT NULL DEFAULT 'GE',
 status TEXT NOT NULL CHECK(status IN ('up','down','unknown')),
 speed_bps INTEGER,
 rx_bytes INTEGER,
 tx_bytes INTEGER,
 rx_bps INTEGER,
 tx_bps INTEGER,
 source_timestamp TEXT NOT NULL,
 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 PRIMARY KEY(device_id,if_index)
);
CREATE TABLE IF NOT EXISTS switch_snmp_traffic_samples (
 device_id INTEGER NOT NULL REFERENCES network_devices(id),
 if_index INTEGER NOT NULL,
 source_timestamp TEXT NOT NULL,
 rx_bytes INTEGER,
 tx_bytes INTEGER,
 rx_bps INTEGER,
 tx_bps INTEGER,
 PRIMARY KEY(device_id,if_index,source_timestamp)
);
CREATE INDEX IF NOT EXISTS idx_switch_traffic_retention ON switch_snmp_traffic_samples(source_timestamp);
CREATE INDEX IF NOT EXISTS idx_switch_traffic_device_time ON switch_snmp_traffic_samples(device_id,source_timestamp DESC);
CREATE TABLE IF NOT EXISTS switch_snmp_fifo_state (
  id INTEGER PRIMARY KEY CHECK (id=1),
  max_samples INTEGER NOT NULL DEFAULT 160000 CHECK (max_samples BETWEEN 100 AND 160000),
  sample_count INTEGER NOT NULL DEFAULT 0 CHECK (sample_count >= 0)
);
CREATE TRIGGER IF NOT EXISTS switch_snmp_fifo_after_delete
AFTER DELETE ON switch_snmp_traffic_samples
BEGIN
  UPDATE switch_snmp_fifo_state
  SET sample_count=MAX(0,sample_count-1)
  WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS switch_snmp_fifo_after_insert
AFTER INSERT ON switch_snmp_traffic_samples
BEGIN
  UPDATE switch_snmp_fifo_state SET sample_count=sample_count+1 WHERE id=1;
  DELETE FROM switch_snmp_traffic_samples
  WHERE rowid IN (
    SELECT rowid FROM switch_snmp_traffic_samples
    ORDER BY source_timestamp ASC, rowid ASC
    LIMIT (
      SELECT MAX(0,sample_count-max_samples)
      FROM switch_snmp_fifo_state WHERE id=1
    )
  );
END;
CREATE TABLE IF NOT EXISTS nms_metric_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES network_devices(id) ON DELETE CASCADE,
  entity_kind TEXT NOT NULL CHECK (entity_kind IN ('device','interface','vlan','pon','onu')),
  entity_key TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  metric_value REAL,
  metric_text TEXT,
  source_timestamp TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  agent_id INTEGER REFERENCES nms_agent_registrations(id) ON DELETE SET NULL,
  UNIQUE(device_id, entity_kind, entity_key, metric_key, source_timestamp)
);
CREATE TABLE IF NOT EXISTS nms_metric_hourly (
  device_id INTEGER NOT NULL REFERENCES network_devices(id) ON DELETE CASCADE,
  entity_kind TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  bucket_at TEXT NOT NULL,
  avg_value REAL,
  min_value REAL,
  max_value REAL,
  sample_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(device_id, entity_kind, entity_key, metric_key, bucket_at)
);
CREATE TABLE IF NOT EXISTS nms_metric_daily (
  device_id INTEGER NOT NULL REFERENCES network_devices(id) ON DELETE CASCADE,
  entity_kind TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  bucket_date TEXT NOT NULL,
  avg_value REAL,
  min_value REAL,
  max_value REAL,
  sample_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(device_id, entity_kind, entity_key, metric_key, bucket_date)
);
CREATE TABLE IF NOT EXISTS ipam_daily_presence (
  router_id INTEGER NOT NULL,
  day INTEGER NOT NULL,
  block INTEGER NOT NULL,
  hosts TEXT NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY(router_id,block,day)
);
CREATE INDEX IF NOT EXISTS idx_ipam_presence_day ON ipam_daily_presence(router_id,day);
CREATE INDEX IF NOT EXISTS idx_ipam_presence_expiry ON ipam_daily_presence(last_seen);'''
rollups=['''INSERT OR IGNORE INTO nms_metric_hourly(device_id,entity_kind,entity_key,metric_key,bucket_at,avg_value,min_value,max_value,sample_count)
    SELECT device_id,entity_kind,entity_key,metric_key,strftime('%Y-%m-%d %H:00:00',source_timestamp),AVG(metric_value),MIN(metric_value),MAX(metric_value),COUNT(*)
    FROM nms_metric_samples WHERE metric_value IS NOT NULL AND source_timestamp<datetime('now','-30 days')
    GROUP BY device_id,entity_kind,entity_key,metric_key,strftime('%Y-%m-%d %H:00:00',source_timestamp)''','''INSERT OR IGNORE INTO nms_metric_daily(device_id,entity_kind,entity_key,metric_key,bucket_date,avg_value,min_value,max_value,sample_count)
    SELECT device_id,entity_kind,entity_key,metric_key,date(source_timestamp),AVG(metric_value),MIN(metric_value),MAX(metric_value),COUNT(*)
    FROM nms_metric_samples WHERE metric_value IS NOT NULL AND source_timestamp<datetime('now','-30 days')
    GROUP BY device_id,entity_kind,entity_key,metric_key,date(source_timestamp)''']
switch_insert='INSERT OR IGNORE INTO switch_snmp_traffic_samples(device_id,if_index,source_timestamp,rx_bytes,tx_bytes,rx_bps,tx_bps) VALUES(?,?,?,?,?,?,?)'
db=sqlite3.connect(':memory:')
db.executescript('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; CREATE TABLE network_devices(id INTEGER PRIMARY KEY); CREATE TABLE nms_agent_registrations(id INTEGER PRIMARY KEY);'+ddl+'PRAGMA query_only=ON;')
report=review_groups(db,[{'name':'actual.switch','statements':[{'sql':switch_insert,'bind_count':7}]},{'name':'actual.rollups','statements':[{'sql':s,'bind_count':0} for s in rollups]}],expected_schema_sha256=schema_pin(db),allowed_reads=['network_devices','nms_agent_registrations','switch_snmp_ports_latest'],allowed_writes=['switch_snmp_ports_latest'])
assert not report['all_pass'] and report['changes']==0
assert all(x['compile_error'] is None and not x['pass'] for x in report['statements']),report
assert set(report['statements'][0]['expanded'])=={'switch_snmp_fifo_after_insert','switch_snmp_fifo_after_delete'}
assert set(report['statements'][0]['writes'])=={'switch_snmp_traffic_samples','switch_snmp_fifo_state'}
assert all('nms_metric_samples' in x['reads'] for x in report['statements'][1:])
assert {x['writes'][0] for x in report['statements'][1:]}=={'nms_metric_hourly','nms_metric_daily'}
keys={n:[c[0] for c in sorted((c for c in signature(db,n) if c[3]),key=lambda c:c[3])] for n in ['switch_snmp_traffic_samples','nms_metric_hourly','nms_metric_daily','ipam_daily_presence']}
assert keys['ipam_daily_presence']==['router_id','block','day'];assert keys['switch_snmp_traffic_samples']==['device_id','if_index','source_timestamp'];assert keys['nms_metric_hourly'][-1]=='bucket_at';assert keys['nms_metric_daily'][-1]=='bucket_date'
print(json.dumps({'statement_review':report,'keys':keys,'sqlite':sqlite3.sqlite_version},indent=2))

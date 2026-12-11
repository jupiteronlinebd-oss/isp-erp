import pathlib
import sqlite3
import tempfile
import unittest
from contextlib import closing
from telemetry_history_review import *

SWITCH='switch_snmp_traffic_samples'
NMS='nms_metric_hourly'
ALERT='nms_alert_events'

class TestHistoryReview(unittest.TestCase):
    def setUp(self):
        self.db=sqlite3.connect(':memory:')
        self.db.executescript('''PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON;
          CREATE TABLE network_devices(id INTEGER PRIMARY KEY);
          CREATE TABLE switch_snmp_ports_latest(device_id INTEGER PRIMARY KEY,value REAL);
          CREATE TABLE switch_snmp_traffic_samples(device_id INTEGER REFERENCES network_devices(id) ON DELETE CASCADE, if_index INTEGER, source_timestamp TEXT, value BLOB, PRIMARY KEY(device_id,if_index,source_timestamp));
          CREATE TABLE nms_metric_hourly(device_id INTEGER, bucket TEXT, val BLOB, PRIMARY KEY(device_id,bucket)) WITHOUT ROWID;
          CREATE TABLE nms_alert_events(id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT);
          CREATE TABLE future_telemetry(id INTEGER PRIMARY KEY);
          CREATE VIEW hist AS SELECT * FROM switch_snmp_traffic_samples;
          CREATE TRIGGER leak AFTER INSERT ON switch_snmp_ports_latest BEGIN INSERT INTO nms_alert_events(status) VALUES('new'); END;
          PRAGMA query_only=ON;''')
    def tearDown(self): self.db.close()
    def groups(self,sql,n=0):return [{'name':'test','statements':[{'sql':sql,'bind_count':n}]}]
    def check(self,sql,n=0,reads=('network_devices','switch_snmp_ports_latest'),writes=('network_devices','switch_snmp_ports_latest')):
        return review_groups(self.db,self.groups(sql,n),expected_schema_sha256=schema_pin(self.db),allowed_reads=reads,allowed_writes=writes)
    def test_read_current(self):self.assertTrue(self.check('SELECT value FROM switch_snmp_ports_latest')['all_pass'])
    def test_write_current(self):self.assertTrue(self.check('UPDATE switch_snmp_ports_latest SET value=? WHERE device_id=?',2)['all_pass'])
    def test_history_read(self):self.assertFalse(self.check('SELECT * FROM '+SWITCH)['all_pass'])
    def test_view_read(self):self.assertFalse(self.check('SELECT * FROM hist')['all_pass'])
    def test_raw_write(self):self.assertFalse(self.check('INSERT INTO '+SWITCH+' VALUES(?,?,?,?)',4)['all_pass'])
    def test_rollup_write(self):self.assertFalse(self.check('INSERT INTO '+NMS+' VALUES(?,?,?)',3)['all_pass'])
    def test_trigger_expansion(self):
        r=self.check('INSERT INTO switch_snmp_ports_latest VALUES(?,?)',2)
        self.assertFalse(r['all_pass']);self.assertIn(ALERT,r['statements'][0]['writes']);self.assertEqual(r['changes'],0)
    def test_cascade(self):
        r=self.check('DELETE FROM network_devices WHERE id=?',1)
        self.assertFalse(r['all_pass']);self.assertIn(SWITCH,r['statements'][0]['writes'])
    def test_unknown(self):self.assertFalse(self.check('INSERT INTO future_telemetry VALUES(?)',1)['all_pass'])
    def test_missing(self):self.assertFalse(self.check('SELECT * FROM nonexistent')['all_pass'])
    def test_history_allowlist_rejected(self):
        with self.assertRaises(ValueError):self.check('SELECT * FROM '+SWITCH,reads=(SWITCH,))
    def test_bad_pin(self):
        with self.assertRaises(ValueError):review_groups(self.db,self.groups('SELECT 1'),expected_schema_sha256='0'*64,allowed_reads=[],allowed_writes=[])
    def test_bad_bind_count(self):self.assertFalse(self.check('UPDATE switch_snmp_ports_latest SET value=?',0)['all_pass'])
    def test_schema_inventory(self):
        self.db.execute('PRAGMA query_only=OFF')
        # Synthetic placeholders for all owner-scope families not exercised by key tests.
        for name in SCOPE-{SWITCH,NMS,ALERT,'switch_snmp_ports_latest'}:self.db.execute('CREATE TABLE '+quote(name)+'(id INTEGER PRIMARY KEY)')
        m={'roles':{f'{i:02}':{'tables':[]} for i in range(1,11)}}
        m['roles']['01']['tables']=sorted(SCOPE|{'network_devices'})
        r=inventory(self.db,m);self.assertEqual(r['unknown_tables'],['future_telemetry']);self.assertFalse(r['inventory_matches'])
        keys={a['table']:a for a in r['families']};self.assertEqual(keys[SWITCH]['primary_key'],['device_id','if_index','source_timestamp']);self.assertIsNone(keys[NMS]['implicit_rowid'])
    def test_exemption(self):
        with self.assertRaises(ValueError): inventory(self.db,{'roles':{f'{i:02}':{'tables':[]} for i in range(1,11)}},provider_objects=[('table','future_telemetry','future_telemetry','CREATE TABLE future_telemetry(id INTEGER PRIMARY KEY)')])
    def test_parity(self):
        with tempfile.TemporaryDirectory() as d:
            a,b=[pathlib.Path(d)/x for x in ('a.sqlite','b.sqlite')]
            for p in (a,b):
                with closing(sqlite3.connect(p)) as c:
                    c.executescript('CREATE TABLE '+SWITCH+'(device_id INTEGER, if_index INTEGER, source_timestamp TEXT, value BLOB, PRIMARY KEY(device_id,if_index,source_timestamp)); CREATE TABLE '+NMS+'(device_id INTEGER,bucket TEXT,val BLOB,PRIMARY KEY(device_id,bucket)) WITHOUT ROWID; CREATE TABLE '+ALERT+'(id INTEGER PRIMARY KEY AUTOINCREMENT,status TEXT);')
                    c.execute('INSERT INTO '+SWITCH+'(rowid,device_id,if_index,source_timestamp,value) VALUES(?,?,?,?,?)',(42,1,2,'stamp','a\x00y'))
                    c.execute('INSERT INTO '+NMS+' VALUES(?,?,?)',(1,'bucket',b'a\x00y'))
                    c.execute('INSERT INTO '+ALERT+'(status) VALUES(?)',('resolved',));c.commit()
                p.chmod(0o600)
            def compare():return compare_family(a,b,[SWITCH,NMS,ALERT],expected_source_sha256=file_hash(a),expected_archive_sha256=file_hash(b),kind='monitoring')
            self.assertTrue(compare()['row_parity'])
            with closing(sqlite3.connect(b)) as c:
                c.execute('UPDATE '+SWITCH+' SET rowid=43');c.commit()
            self.assertFalse(compare()['row_parity'])
            with closing(sqlite3.connect(b)) as c:
                c.execute('UPDATE '+SWITCH+' SET rowid=42,value=?',(b'a\x00y',));c.commit()
            self.assertFalse(compare()['row_parity'])
            with closing(sqlite3.connect(b)) as c:
                c.execute('UPDATE '+SWITCH+' SET value=?',('a\x00y',));c.execute('UPDATE '+ALERT+' SET status=?',('open',));c.commit()
            self.assertFalse(compare()['row_parity'])
            with closing(sqlite3.connect(b)) as c:
                c.execute('UPDATE '+ALERT+' SET status=?',('resolved',));c.execute('UPDATE sqlite_sequence SET seq=10 WHERE name=?',(ALERT,));c.commit()
            self.assertFalse(compare()['row_parity'])
            with closing(sqlite3.connect(b)) as c:
                c.execute('UPDATE sqlite_sequence SET seq=1 WHERE name=?',(ALERT,));c.execute('CREATE TABLE network_flow_records(id INTEGER PRIMARY KEY)');c.commit()
            self.assertFalse(compare()['row_parity'])
            with self.assertRaises(ValueError):compare_family(a,b,['bandwidth_usage'],expected_source_sha256=file_hash(a),expected_archive_sha256=file_hash(b),kind='monitoring')

SW='switch_snmp_traffic_samples';NMS='nms_metric_hourly';AL='nms_alert_events'
class TestUnion(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.paths=[pathlib.Path(self.temp.name)/f'{i}.sqlite' for i in range(3)]
        for p in self.paths:
            with closing(sqlite3.connect(p)) as db:
                db.executescript(f'CREATE TABLE {SW}(device_id INTEGER,if_index INTEGER,source_timestamp TEXT,value BLOB,PRIMARY KEY(device_id,if_index,source_timestamp)); CREATE TABLE {NMS}(device_id INTEGER,bucket TEXT,value BLOB,PRIMARY KEY(device_id,bucket)) WITHOUT ROWID; CREATE TABLE {AL}(id INTEGER PRIMARY KEY AUTOINCREMENT,status TEXT);')
            p.chmod(0o600)
        for i in range(3):
            self.sql(i,f'INSERT INTO {SW}(rowid,device_id,if_index,source_timestamp,value) VALUES(?,?,?,?,?)',(42,1,2,'stamp','a\x00y'))
            self.sql(i,f'INSERT INTO {NMS} VALUES(?,?,?)',(1,'bucket',b'a\x00y'))
            self.sql(i,f'INSERT INTO {AL}(status) VALUES(?)',('resolved',))
    def sql(self,i,sql,args=()):
        with closing(sqlite3.connect(self.paths[i])) as db:db.execute(sql,args);db.commit()
    def compare(self,tables=(SW,NMS,AL),kind='monitoring'):
        return compare_history_union(*self.paths,tables,expected_hashes=list(map(file_hash,self.paths)),kind=kind)
    def test_overlap_once(self):
        r=self.compare();self.assertTrue(r['union_matches']);self.assertFalse(r['production_ready']);self.assertFalse(r['pruning_authorized']);self.assertTrue(all(t['overlap_equal']==1 for t in r['tables']))
    def test_staged_only(self):
        for i in (1,2):self.sql(i,f'INSERT INTO {SW}(rowid,device_id,if_index,source_timestamp,value) VALUES(43,1,2,?,?)',('later',b'x'))
        r=self.compare();self.assertTrue(r['union_matches']);self.assertTrue(r['staged_only_provenance_required'])
    def test_source_only(self):
        for i in (0,2):self.sql(i,f'INSERT INTO {NMS} VALUES(2,?,?)',('later',b'x'))
        r=self.compare();self.assertTrue(r['union_matches']);self.assertFalse(r['staged_only_provenance_required'])
    def test_mutable_conflict(self):
        self.sql(1,f'UPDATE {AL} SET status=?',('open',));self.assertFalse(self.compare()['union_matches'])
    def test_type_mismatch(self):
        self.sql(1,f'UPDATE {SW} SET value=?',(b'a\x00y',));self.assertFalse(self.compare()['union_matches'])
    def test_rowid_mismatch(self):
        self.sql(1,f'UPDATE {SW} SET rowid=43');self.assertFalse(self.compare()['union_matches'])
    def test_archive_missing(self):
        self.sql(2,f'DELETE FROM {NMS}');self.assertFalse(self.compare()['union_matches'])
    def test_archive_extra(self):
        self.sql(2,f'INSERT INTO {NMS} VALUES(2,?,?)',('extra',b'x'));self.assertFalse(self.compare()['union_matches'])
    def test_archive_mismatch(self):
        self.sql(2,f'UPDATE {NMS} SET value=?',('a\x00y',));self.assertFalse(self.compare()['union_matches'])
    def test_sequences(self):
        self.sql(1,'UPDATE sqlite_sequence SET seq=100 WHERE name=?',(AL,));self.assertFalse(self.compare()['union_matches']);self.sql(2,'UPDATE sqlite_sequence SET seq=100 WHERE name=?',(AL,));self.assertTrue(self.compare()['union_matches'])
    def test_bad_sequence(self):
        self.sql(1,'UPDATE sqlite_sequence SET seq=0 WHERE name=?',(AL,));self.assertRaises(ValueError,self.compare)
    def test_null_key(self):
        self.sql(1,f'INSERT INTO {SW}(device_id,if_index,source_timestamp) VALUES(NULL,1,?)',('null',));self.assertRaises(ValueError,self.compare)
    def test_mixed(self):self.assertRaises(ValueError,self.compare,['bandwidth_usage'])
    def test_regulatory_mixed(self):
        self.sql(2,'CREATE TABLE network_flow_records(id INTEGER PRIMARY KEY)');self.assertRaises(ValueError,self.compare)
    def test_wrong_pin(self):self.assertRaises(ValueError,compare_history_union,*self.paths,[SW],expected_hashes=['0'*64]*3,kind='monitoring')
    def test_same_file(self):self.assertRaises(ValueError,compare_history_union,self.paths[0],self.paths[0],self.paths[2],[SW],expected_hashes=list(map(file_hash,self.paths)),kind='monitoring')
    def test_sidecar(self):
        pathlib.Path(str(self.paths[1])+'-wal').touch();self.assertRaises(ValueError,self.compare)
    def test_private(self):
        self.paths[1].chmod(0o644);self.assertRaises(ValueError,self.compare)
    def test_nonbinary(self):
        self.sql(1,f'DROP TABLE {NMS}');self.sql(1,f'CREATE TABLE {NMS}(device_id INTEGER,bucket TEXT COLLATE NOCASE,value BLOB,PRIMARY KEY(device_id,bucket)) WITHOUT ROWID');self.assertRaises(ValueError,self.compare)
    def test_order(self):
        for i in range(3):
            for j in (10,2,-3):self.sql(i,f'INSERT INTO {NMS} VALUES(?,?,?)',(j,'é',0))
        self.assertTrue(self.compare()['union_matches'])


SW='switch_snmp_traffic_samples'; RAW='nms_metric_samples'; H='nms_metric_hourly'; D='nms_metric_daily'; IP='ipam_daily_presence'
DDL='''CREATE TABLE network_devices(id INTEGER PRIMARY KEY, secret TEXT);
CREATE TABLE nms_agent_registrations(id INTEGER PRIMARY KEY, secret TEXT);
INSERT INTO network_devices VALUES(1,'private'),(2,'unused'); INSERT INTO nms_agent_registrations VALUES(9,'private'),(10,'unused');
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
CREATE INDEX IF NOT EXISTS idx_ipam_presence_expiry ON ipam_daily_presence(last_seen);
INSERT INTO switch_snmp_fifo_state VALUES(1,100,0);
INSERT INTO switch_snmp_traffic_samples(rowid,device_id,if_index,source_timestamp,rx_bytes,tx_bytes,rx_bps,tx_bps) VALUES(44,1,2,'2026-01-01',9007199254740993,NULL,0,50);
INSERT INTO nms_metric_samples(id,device_id,entity_kind,entity_key,metric_key,metric_value,metric_text,source_timestamp,received_at,agent_id) VALUES(10,1,'onu','অ','optical',-21.5,NULL,'2026-01-01','2026-01-01',9),(11,1,'device','a','uptime',0,'','2026-01-01','2026-01-01',NULL);
UPDATE sqlite_sequence SET seq=15 WHERE name='nms_metric_samples';
INSERT INTO nms_metric_hourly VALUES(1,'onu','অ','optical','2026-01-01 00:00:00',-21.5,-21.5,-21.5,1);
INSERT INTO nms_metric_daily VALUES(1,'onu','অ','optical','2026-01-01',-21.5,-21.5,-21.5,1);
INSERT INTO ipam_daily_presence VALUES(1,20260101,3,'[1,2]',123);
CREATE TABLE invoices(id INTEGER PRIMARY KEY, amount INTEGER); INSERT INTO invoices VALUES(1,1000);
'''
class TestStage(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.root=pathlib.Path(self.tmp.name)
        self.a,self.b,self.c=[self.root/x for x in ('a.sqlite','b.sqlite','c.sqlite')]
        for p in (self.a,self.b):
            p.touch(mode=0o600)
            with closing(sqlite3.connect(p)) as db:
                db.executescript('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON;'+DDL)
    def tearDown(self): self.tmp.cleanup()
    def sql(self,p,stmt,args=()):
        with closing(sqlite3.connect(p)) as db:
            db.execute(stmt,args);db.commit()
    def stage(self,tables=(SW,RAW,H,D,IP),**kwargs):
        with closing(open_snapshot(self.a)) as db: pin=schema_pin(db)
        opts=dict(expected_source_sha256=file_hash(self.a),expected_staged_sha256=file_hash(self.b),expected_schema_sha256=pin,kind='monitoring');opts.update(kwargs)
        return stage_reviewed_history(self.a,self.b,self.c,tables,**opts)
    def test_actual_schema_and_rows(self):
        hashes=list(map(file_hash,(self.a,self.b))); r=self.stage(); self.assertEqual(hashes,list(map(file_hash,(self.a,self.b))))
        self.assertEqual(r['nms_graph_parity_checks'],4)
        self.assertEqual(r['projected_parent_counts'],{'network_devices':1,'nms_agent_registrations':1});self.assertEqual(len(r['tables'][SW]['source_trigger_names']),2)
        self.assertFalse(r['production_ready']);self.assertFalse(r['writer_sealed']);self.assertEqual(r['archive_sha256'],file_hash(self.c))
        with closing(open_snapshot(self.c)) as db:
            for as_of, expected in (('2026-01-01 12:00:00','2026-01-01'),
                                    ('2026-06-01 00:00:00','2026-01-01 00:00:00'),
                                    ('2027-02-01 00:00:00','2026-01-01')):
                rows = read_nms_snapshot_graph(db,1,'optical','অ','lifetime',as_of=as_of)
                self.assertEqual(rows,[{'source_timestamp':expected,'metric_value':-21.5,'metric_text':None}])
            self.assertEqual(read_nms_snapshot_graph(db,2,'optical','অ','lifetime',as_of='2026-06-01'),[])
            self.assertEqual(db.execute('SELECT rowid,rx_bytes,tx_bytes FROM '+SW).fetchone(),(44,9007199254740993,None))
            self.assertEqual(db.execute("SELECT seq FROM sqlite_sequence WHERE name=?",(RAW,)).fetchone(),(15,))
            self.assertEqual(db.execute('SELECT metric_value,metric_text,agent_id FROM '+RAW+' ORDER BY id').fetchall(),[(-21.5,None,9),(0.0,'',None)])
            self.assertEqual(db.execute('SELECT id FROM network_devices').fetchall(),[(1,)])
            self.assertEqual(db.execute("SELECT name FROM sqlite_schema WHERE type='trigger' OR name IN ('invoices','switch_snmp_fifo_state')").fetchall(),[])
        self.assertEqual(self.c.stat().st_mode&0o777,0o600)
    def test_source_only(self):
        self.sql(self.b,'DELETE FROM '+SW);r=self.stage([SW]);self.assertEqual(r['parity']['tables'][0]['source_only'],1)
    def test_staged_only(self):
        self.sql(self.b,'INSERT INTO '+SW+" VALUES(1,3,'2026-01-02',1,2,3,4)");self.assertRaises(ValueError,self.stage);self.assertFalse(self.c.exists())
    def test_mutable_conflict(self):
        self.sql(self.b,'UPDATE '+IP+" SET hosts='[3]'");self.assertRaises(ValueError,self.stage);self.assertFalse(self.c.exists())
    def test_sequence_ahead(self):
        self.sql(self.b,"UPDATE sqlite_sequence SET seq=16 WHERE name=?",(RAW,));self.assertRaises(ValueError,self.stage);self.assertFalse(self.c.exists())
    def test_wrong_pin(self):self.assertRaises(ValueError,self.stage,expected_source_sha256='0'*64)
    def test_wrong_schema_pin(self):self.assertRaises(ValueError,self.stage,expected_schema_sha256='0'*64)
    def test_no_legacy_archive_repeat(self):self.assertRaises(ValueError,self.stage,['network_router_ping_samples'])
    def test_mixed_and_regulatory(self):
        for t in ('invoices','bandwidth_usage','network_flow_records'):self.assertRaises(ValueError,self.stage,[t])
        self.assertRaises(ValueError,self.stage,kind='regulatory')
    def test_existing_output(self):
        self.c.write_bytes(b'old');self.assertRaises(FileExistsError,self.stage);self.assertEqual(self.c.read_bytes(),b'old')
    def test_sidecar(self):
        pathlib.Path(str(self.b)+'-wal').touch();self.assertRaises(ValueError,self.stage)
    def test_foreign_key_failure(self):
        self.sql(self.a,'UPDATE '+SW+' SET device_id=999');self.assertRaises(ValueError,self.stage);self.assertFalse(self.c.exists())
    def test_zero_rows(self):
        for p in (self.a,self.b):self.sql(p,'DELETE FROM '+SW)
        r=self.stage([SW]);self.assertEqual(r['projected_parent_counts'],{'network_devices':0})
    def test_rowid_mismatch(self):
        self.sql(self.b,'UPDATE '+SW+' SET rowid=99');self.assertRaises(ValueError,self.stage)


    def cli_args(self):
        with closing(open_snapshot(self.a)) as db: pin=schema_pin(db)
        return [str(self.a),'--stage-output',str(self.c),'--staged-snapshot',str(self.b),
                '--archive-table',SW,'--archive-table',RAW,'--source-sha256',file_hash(self.a),
                '--staged-sha256',file_hash(self.b),'--schema-sha256',pin]
    def test_cli_creates_private_archive(self):
        import io
        from contextlib import redirect_stdout
        pins=list(map(file_hash,(self.a,self.b)))
        with redirect_stdout(io.StringIO()) as out: main(self.cli_args())
        receipt=json.loads(out.getvalue())
        self.assertEqual(receipt['archive_sha256'],file_hash(self.c))
        self.assertEqual(set(receipt['tables']),{SW,RAW})
        self.assertFalse(receipt['production_ready'])
        self.assertFalse(receipt['pruning_authorized'])
        self.assertFalse(receipt['writer_sealed'])
        self.assertEqual(pins,list(map(file_hash,(self.a,self.b))))
    def test_cli_requires_explicit_staging_contract(self):
        import io
        from contextlib import redirect_stdout, redirect_stderr
        from unittest.mock import patch
        for flag,extra in [('--staged-snapshot',[]),('--source-sha256',[]),('--staged-sha256',[]),
                           ('--schema-sha256',[]),('--archive-table',[]),('--stage-output',[]),
                           (None,['--sql-capture','capture.json']),(None,['--manifest','roles.json']),
                           (None,['--provider-objects','provider.json'])]:
            args=self.cli_args()
            while flag is not None and flag in args:
                i=args.index(flag);del args[i:i+2]
            with self.subTest(flag=flag,extra=extra):
                with patch('telemetry_history_review.stage_reviewed_history') as stage, redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    with self.assertRaises(SystemExit) as caught: main(args+extra)
                    self.assertEqual(caught.exception.code,2)
                    stage.assert_not_called()
                self.assertFalse(self.c.exists())

if __name__=='__main__':unittest.main()

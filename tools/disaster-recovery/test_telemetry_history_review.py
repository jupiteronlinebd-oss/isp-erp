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

if __name__=='__main__':unittest.main()

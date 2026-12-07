import hashlib
import pathlib
import sqlite3
import tempfile
import unittest
from module_stage import stage, stage_ping_history, PING_TABLES, file_hash


class ModuleStageTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=pathlib.Path(self.tmp.name)
        self.src=self.root/'source.sqlite'
        self.dest=self.root/'staged'
        self.manifest={'roles':{f'{i:02}':{'tables':[]} for i in range(1,11)}}
        self.manifest['roles']['01']['tables']=['customers']
        self.manifest['roles']['05']['tables']=['samples','local_child','without_rowid']
        db=sqlite3.connect(self.src)
        db.executescript("""
        CREATE TABLE customers(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);
        INSERT INTO customers(id,name) VALUES(7,'owner');
        INSERT INTO customers(id,name) VALUES(99,'retired');
        DELETE FROM customers WHERE id=99;
        CREATE TABLE samples(customer_id REFERENCES customers(id), value BLOB, x INTEGER GENERATED ALWAYS AS (length(value)) STORED);
        INSERT INTO samples(rowid,customer_id,value) VALUES(17,7,X'0102'),(42,7,X'0102');
        CREATE INDEX sample_ix ON samples(customer_id);
        CREATE TABLE without_rowid(id TEXT PRIMARY KEY) WITHOUT ROWID;
        INSERT INTO without_rowid VALUES('a');
        CREATE TABLE local_child(id INTEGER PRIMARY KEY, parent TEXT REFERENCES without_rowid(id));
        INSERT INTO local_child VALUES(5,'a');
        CREATE VIEW sample_view AS SELECT * FROM samples;
        CREATE TRIGGER sample_guard BEFORE DELETE ON samples BEGIN SELECT RAISE(ABORT,'protected'); END;
        """)
        db.commit();db.close();self.src.chmod(0o600)

    def test_copy_and_parity(self):
        before=hashlib.sha256(self.src.read_bytes()).digest()
        report=stage(self.src,self.dest,self.manifest)
        self.assertFalse(report['production_ready'])
        self.assertEqual(report['modules']['05']['cross_role_fk_constraints'],1)
        self.assertEqual(report['views_deferred'],1)
        self.assertEqual(report['triggers_deferred'],1)
        self.assertEqual(len(list(self.dest.glob('D1-*.sqlite'))),10)
        self.assertEqual(before,hashlib.sha256(self.src.read_bytes()).digest())
        with sqlite3.connect(self.dest/'D1-05.sqlite') as db:
            self.assertEqual(db.execute('SELECT rowid,x FROM samples ORDER BY rowid').fetchall(),[(17,2),(42,2)])
            self.assertEqual(db.execute('PRAGMA foreign_key_list(samples)').fetchone()[2],'customers')
        with sqlite3.connect(self.dest/'D1-01.sqlite') as db:
            self.assertEqual(db.execute('SELECT seq FROM sqlite_sequence WHERE name=\'customers\'').fetchone(),(99,))

    def test_existing_destination(self):
        self.dest.mkdir()
        with self.assertRaises(FileExistsError): stage(self.src,self.dest,self.manifest)

    def test_unknown_source_table(self):
        self.manifest['roles']['01']['tables']=[]
        with self.assertRaises(ValueError): stage(self.src,self.dest,self.manifest)
        self.assertFalse(self.dest.exists())

    def test_invalid_source_fk(self):
        with sqlite3.connect(self.src) as db: db.execute('UPDATE samples SET customer_id=123')
        with self.assertRaises(ValueError): stage(self.src,self.dest,self.manifest)
        self.assertFalse(self.dest.exists())

class PingHistoryArchiveTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=pathlib.Path(self.tmp.name)
        self.source=self.root/'source.sqlite'
        self.output=self.root/'archive.sqlite'
        self.limits={t:7 for t in PING_TABLES}
        self.fixture('network_ingest_routers')

    def fixture(self, parent):
        with sqlite3.connect(self.source) as db:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute(f'CREATE TABLE {parent}(id INTEGER PRIMARY KEY, private_secret TEXT)')
            db.execute(f'INSERT INTO {parent} VALUES(1,\'synthetic secret not for archive\')')
            db.execute('CREATE TABLE network_ping_targets(target_key TEXT PRIMARY KEY, label TEXT)')
            db.execute("INSERT INTO network_ping_targets VALUES('custom','Synthetic')")
            db.execute('CREATE TABLE customers(id INTEGER PRIMARY KEY, billing_history TEXT)')
            db.execute("INSERT INTO customers VALUES(1,'business data must stay outside archive')")
            for table in PING_TABLES:
                custom = table == 'network_custom_ping_samples'
                fk = 'REFERENCES network_ping_targets(target_key)' if custom else ''
                db.execute(f'''CREATE TABLE {table} (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    router_id INTEGER NOT NULL REFERENCES {parent}(id) ON DELETE CASCADE,
                    event_id TEXT NOT NULL, target_key TEXT NOT NULL {fk}, target_label TEXT NOT NULL,
                    target_address TEXT,status TEXT NOT NULL CHECK(status IN ('online','offline')),
                    latency_ms REAL,packet_loss REAL,source_timestamp TEXT NOT NULL,received_at TEXT NOT NULL,
                    raw_payload TEXT,source_ip TEXT,destination_ip TEXT,wan_interface TEXT,gateway_ip TEXT,
                    UNIQUE(router_id,event_id))''')
                db.execute(f'CREATE INDEX {table}_ix ON {table}(router_id,received_at DESC,id DESC)')
                for id,raw,real in [(1,'unicode বাংলা',1.0000000000000002),(7,b'\x00\xff',None),(11,'hot suffix',7.2)]:
                    db.execute(f'INSERT INTO {table}(id,router_id,event_id,target_key,target_label,status,latency_ms,source_timestamp,received_at,raw_payload) VALUES(?,1,?,?,\'fixture\',\'online\',?,\'2026-11-01 00:00:00\',\'2026-11-01 00:00:01\',?)',(id,str(id),'custom' if custom else 'google',real,raw))
                db.execute('UPDATE sqlite_sequence SET seq=19 WHERE name=?',(table,))
        self.source.chmod(0o600)

    def archive(self, **kw):
        return stage_ping_history(self.source,self.output,kw.get('limits',self.limits),kw.get('pin',file_hash(self.source)))

    def test_archive_exact_prefix(self):
        before=file_hash(self.source)
        report=self.archive()
        self.assertEqual(file_hash(self.source),before)
        self.assertEqual(self.output.stat().st_mode & 0o777,0o600)
        self.assertFalse(report['production_ready']);self.assertFalse(report['deletion_authorized'])
        self.assertEqual(report['archive_sha256'],file_hash(self.output))
        with sqlite3.connect(self.source) as src, sqlite3.connect(self.output) as dst:
            for t in PING_TABLES:
                self.assertEqual(src.execute(f'SELECT _rowid_,* FROM {t} WHERE id<=7 ORDER BY id').fetchall(),dst.execute(f'SELECT _rowid_,* FROM {t} ORDER BY id').fetchall())
                self.assertEqual(dst.execute('SELECT seq FROM sqlite_sequence WHERE name=?',(t,)).fetchone(),(19,))
                self.assertEqual(dst.execute('SELECT through_id,row_count,source_sha256 FROM ping_history_archive_manifest WHERE table_name=?',(t,)).fetchone(),(7,2,before))
                self.assertEqual(src.execute('SELECT sql FROM sqlite_schema WHERE tbl_name=? AND sql IS NOT NULL ORDER BY type,name',(t,)).fetchall(),dst.execute('SELECT sql FROM sqlite_schema WHERE tbl_name=? AND sql IS NOT NULL ORDER BY type,name',(t,)).fetchall())
            self.assertEqual(dst.execute('PRAGMA foreign_key_check').fetchall(),[])
            self.assertEqual(dst.execute('PRAGMA table_info(network_ingest_routers)').fetchall()[0][1],'id')
            self.assertEqual(len(dst.execute('PRAGMA table_info(network_ingest_routers)').fetchall()),1)
            self.assertFalse(dst.execute("SELECT 1 FROM sqlite_schema WHERE name='customers'").fetchone())

    def test_split_parent(self):
        self.source.unlink()
        self.fixture('module_ref_04_network_ingest_routers')
        self.archive()
        with sqlite3.connect(self.output) as db:
            self.assertEqual(db.execute('SELECT id FROM module_ref_04_network_ingest_routers').fetchall(),[(1,)])
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(),[])

    def test_no_overwrite(self):
        self.archive();before=file_hash(self.output)
        with self.assertRaises(FileExistsError):self.archive()
        self.assertEqual(file_hash(self.output),before)

    def test_bad_pin(self):
        with self.assertRaises(ValueError):self.archive(pin='0'*64)
        self.assertFalse(self.output.exists())

    def test_invalid_cutoff(self):
        with self.assertRaises(ValueError):self.archive(limits={t:100 for t in PING_TABLES})
        self.assertFalse(self.output.exists())

    def test_bad_fk(self):
        with sqlite3.connect(self.source) as db:db.execute('UPDATE network_router_ping_samples SET router_id=999 WHERE id=1')
        with self.assertRaises(ValueError):self.archive()
        self.assertFalse(self.output.exists())

    def test_trigger_refused(self):
        with sqlite3.connect(self.source) as db:db.execute('CREATE TRIGGER unexpected AFTER INSERT ON network_router_ping_samples BEGIN SELECT 1; END')
        with self.assertRaises(ValueError):self.archive()
        self.assertFalse(self.output.exists())

    def test_non_private_source(self):
        self.source.chmod(0o644)
        with self.assertRaises(ValueError):self.archive()
        self.assertFalse(self.output.exists())

    def test_hot_suffix_unchanged(self):
        before=file_hash(self.source);self.archive()
        self.assertEqual(file_hash(self.source),before)
        with sqlite3.connect(self.source) as db:
            self.assertEqual(db.execute('SELECT raw_payload FROM network_router_ping_samples WHERE id=11').fetchone(),('hot suffix',))

if __name__=='__main__':
    unittest.main()

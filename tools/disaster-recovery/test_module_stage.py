import hashlib
import pathlib
import sqlite3
import tempfile
import unittest
from contextlib import closing
from module_reconcile import digest, signature
from module_stage import stage, stage_ping_history, stage_graph_history, PING_TABLES, file_hash, read_btrc_daily_partitions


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

class GraphHistoryArchiveTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=pathlib.Path(self.tmp.name)
        self.src=self.root/'source.sqlite'
        self.dst=self.root/'archive.sqlite'
        self.fixture('network_ingest_routers')

    def fixture(self,parent):
        with sqlite3.connect(self.src) as db:
            db.executescript(f"""CREATE TABLE {parent}(id INTEGER PRIMARY KEY, secret TEXT);
            INSERT INTO {parent} VALUES(1,'synthetic secret');
            CREATE TABLE customers(id INTEGER PRIMARY KEY, billing_history TEXT);
            INSERT INTO customers VALUES(1,'retain');
            CREATE TABLE network_traffic_samples (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              router_id INTEGER NOT NULL REFERENCES {parent}(id) ON DELETE CASCADE,
              event_id TEXT NOT NULL,
              interface_name TEXT NOT NULL,
              rx_bps REAL NOT NULL CHECK (rx_bps >= 0),
              tx_bps REAL NOT NULL CHECK (tx_bps >= 0),
              source_timestamp TEXT NOT NULL,
              received_at TEXT NOT NULL DEFAULT (datetime('now')),
              UNIQUE(router_id,event_id)
            );
            CREATE INDEX collector_traffic_ingest ON network_traffic_samples(router_id,received_at DESC);
            INSERT INTO network_traffic_samples(id,router_id,event_id,interface_name,rx_bps,tx_bps,source_timestamp,received_at) VALUES
              (1,1,'e1','বাংলা',1.0000000000000002,0,'2026-11-01','2026-11-01'),
              (7,1,'e7','aggregate',123.5,987.25,'2026-11-02','2026-11-02'),
              (11,1,'e11','aggregate',1,2,'2026-11-03','2026-11-03');
            UPDATE sqlite_sequence SET seq=19 WHERE name='network_traffic_samples';
            """)
        self.src.chmod(0o600)

    def archive(self,**kw):
        return stage_graph_history(self.src,self.dst,kw.get('limits',{'network_traffic_samples':7}),kw.get('pin',file_hash(self.src)))

    def test_exact_prefix(self):
        before=file_hash(self.src);r=self.archive()
        self.assertEqual(file_hash(self.src),before)
        self.assertEqual(self.dst.stat().st_mode&0o777,0o600)
        self.assertFalse(r['production_ready']);self.assertFalse(r['deletion_authorized'])
        self.assertEqual(r['archive_sha256'],file_hash(self.dst))
        with sqlite3.connect(self.src) as a,sqlite3.connect(self.dst) as b:
            self.assertEqual(a.execute('SELECT _rowid_,* FROM network_traffic_samples WHERE id<=7 ORDER BY id').fetchall(),b.execute('SELECT _rowid_,* FROM network_traffic_samples ORDER BY id').fetchall())
            self.assertEqual(a.execute("SELECT sql FROM sqlite_schema WHERE tbl_name='network_traffic_samples' AND sql IS NOT NULL ORDER BY type,name").fetchall(),b.execute("SELECT sql FROM sqlite_schema WHERE tbl_name='network_traffic_samples' AND sql IS NOT NULL ORDER BY type,name").fetchall())
            self.assertEqual(b.execute("SELECT seq FROM sqlite_sequence WHERE name='network_traffic_samples'").fetchone(),(19,))
            self.assertEqual(b.execute('SELECT through_id,row_count,source_sha256 FROM graph_history_archive_manifest').fetchone(),(7,2,before))
            self.assertEqual(b.execute('PRAGMA foreign_key_check').fetchall(),[])
            self.assertEqual(len(b.execute('PRAGMA table_info(network_ingest_routers)').fetchall()),1)
            self.assertEqual(b.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('customers','network_ping_targets')").fetchall(),[])

    def test_btrc_reader_accepts_produced_archive_and_original_tail(self):
        # Put the post-cutoff sample in the same Bangladesh day as the prefix,
        # then compare the real archive producer/reader with the unsplit source.
        with closing(sqlite3.connect(self.src)) as source:
            with source:
                source.execute("UPDATE network_traffic_samples SET source_timestamp=? WHERE id=11",
                               ('2026-11-02T19:00:00+06:00',))
        source_pin = file_hash(self.src)
        receipt = self.archive(pin=source_pin)
        tail = self.root/'tail.sqlite'
        with closing(sqlite3.connect(self.src)) as source, closing(sqlite3.connect(tail)) as hot:
            hot.execute('PRAGMA foreign_keys=ON')
            with hot:
                hot.execute('CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY)')
                hot.executemany('INSERT INTO network_ingest_routers VALUES(?)', source.execute(
                    'SELECT DISTINCT router_id FROM network_traffic_samples WHERE id>7'))
                for (ddl,) in source.execute(
                        "SELECT sql FROM sqlite_schema WHERE tbl_name='network_traffic_samples' "
                        "AND type IN ('table','index') AND sql IS NOT NULL "
                        "ORDER BY CASE WHEN type='table' THEN 0 ELSE 1 END,name"):
                    hot.execute(ddl)
                suffix = source.execute('SELECT * FROM network_traffic_samples WHERE id>7 ORDER BY id').fetchall()
                hot.executemany('INSERT INTO network_traffic_samples VALUES(?,?,?,?,?,?,?,?)', suffix)
                sequence = source.execute("SELECT seq FROM sqlite_sequence WHERE name='network_traffic_samples'").fetchone()[0]
                hot.execute("UPDATE sqlite_sequence SET seq=? WHERE name='network_traffic_samples'", (sequence,))
            # Exact daily SQL contract from the original BTRC loader.
            cursor = source.execute(
                "SELECT strftime('%Y-%m-%d',datetime(source_timestamp,'+6 hours')) AS period, COUNT(*) AS samples, "
                "AVG(rx_bps) AS average_rx_bps,AVG(tx_bps) AS average_tx_bps,MAX(rx_bps) AS peak_rx_bps,MAX(tx_bps) AS peak_tx_bps, "
                "MIN(source_timestamp) AS first_sample,MAX(source_timestamp) AS last_sample "
                "FROM network_traffic_samples WHERE router_id=? AND interface_name=? AND "
                "datetime(source_timestamp)>=datetime(?,'-6 hours') AND datetime(source_timestamp)<datetime(?,'+1 day','-6 hours') "
                "GROUP BY period ORDER BY period LIMIT 366", (1, 'aggregate', '2026-11-02', '2026-11-02'))
            expected = [dict(zip((d[0] for d in cursor.description), row)) for row in cursor]
        tail.chmod(0o600)
        tail_pin = file_hash(tail)
        actual = read_btrc_daily_partitions(
            self.dst, tail, archive_sha256=receipt['archive_sha256'], tail_sha256=tail_pin,
            archive_source_sha256=source_pin, through_id=7, tail_through_id=suffix[-1][0],
            tail_rows=len(suffix), router_id=1, interface='aggregate',
            from_date='2026-11-02', to_date='2026-11-02')
        self.assertEqual(actual, expected)
        self.assertEqual((actual[0]['samples'], actual[0]['average_rx_bps']), (2, 62.25))
        self.assertEqual((file_hash(self.src), file_hash(self.dst), file_hash(tail)),
                         (source_pin, receipt['archive_sha256'], tail_pin))

    def test_split_parent(self):
        self.src.unlink();self.fixture('module_ref_04_network_ingest_routers');self.archive()
        with sqlite3.connect(self.dst) as db:
            self.assertEqual(db.execute('SELECT id FROM module_ref_04_network_ingest_routers').fetchall(),[(1,)])

    def test_no_overwrite(self):
        self.archive();before=file_hash(self.dst)
        with self.assertRaises(FileExistsError):self.archive()
        self.assertEqual(file_hash(self.dst),before)

    def test_bad_pin(self):
        with self.assertRaises(ValueError):self.archive(pin='0'*64)
        self.assertFalse(self.dst.exists())

    def test_bad_cutoff(self):
        with self.assertRaises(ValueError):self.archive(limits={'network_traffic_samples':999})
        self.assertFalse(self.dst.exists())

    def test_non_telemetry_rejected(self):
        with self.assertRaises(ValueError):self.archive(limits={'customers':1})
        self.assertFalse(self.dst.exists())

    def test_bad_fk(self):
        with sqlite3.connect(self.src) as db:db.execute('UPDATE network_traffic_samples SET router_id=999 WHERE id=1')
        with self.assertRaises(ValueError):self.archive()
        self.assertFalse(self.dst.exists())

    def test_trigger_rejected(self):
        with sqlite3.connect(self.src) as db:db.execute('CREATE TRIGGER unexpected AFTER INSERT ON network_traffic_samples BEGIN SELECT 1; END')
        with self.assertRaises(ValueError):self.archive()
        self.assertFalse(self.dst.exists())

    def test_ping_compatibility(self):
        with sqlite3.connect(self.src) as db:
            db.execute('CREATE TABLE network_ping_targets(target_key TEXT PRIMARY KEY)')
            db.execute("INSERT INTO network_ping_targets VALUES('custom')")
            for table in PING_TABLES:
                ref='REFERENCES network_ping_targets(target_key)' if table=='network_custom_ping_samples' else ''
                db.execute(f'CREATE TABLE {table}(id INTEGER PRIMARY KEY AUTOINCREMENT,router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id),event_id TEXT,target_key TEXT {ref},received_at TEXT,source_timestamp TEXT,raw_payload TEXT)')
                db.execute(f"INSERT INTO {table} VALUES(1,1,'x','custom','a','a','raw')")
        stage_ping_history(self.src,self.dst,{t:1 for t in PING_TABLES},file_hash(self.src))
        with sqlite3.connect(self.dst) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM ping_history_archive_manifest').fetchone(),(2,))
            self.assertEqual(db.execute("SELECT name FROM sqlite_schema WHERE name='network_traffic_samples'").fetchall(),[])


class BtrcDailyPartitionTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = pathlib.Path(self.tmp.name)
        self.archive, self.tail = self.root/'archive.sqlite', self.root/'tail.sqlite'
        self.source_pin = '1'*64
        ddl = '''CREATE TABLE network_traffic_samples(id INTEGER PRIMARY KEY AUTOINCREMENT,
          router_id INTEGER NOT NULL,event_id TEXT NOT NULL,interface_name TEXT NOT NULL,
          rx_bps REAL NOT NULL,tx_bps REAL NOT NULL,source_timestamp TEXT NOT NULL,
          received_at TEXT NOT NULL,UNIQUE(router_id,event_id))'''
        rows = [(1,1,'a','wan',10,20,'2026-12-07T18:00:00Z','2026-12-07'),
                (2,1,'b','wan',20,40,'2026-12-07T23:00:00Z','2026-12-07'),
                (3,2,'c','wan',999,999,'2026-12-08T01:00:00Z','2026-12-08'),
                (4,1,'d','other',888,888,'2026-12-08T01:00:00Z','2026-12-08'),
                (7,1,'e','wan',90,180,'2026-12-07T19:00:00Z','2026-12-08'),
                (8,1,'f','wan',400,500,'2026-12-08T18:00:00Z','2026-12-08')]
        for path, subset in ((self.archive,rows[:4]),(self.tail,rows[4:])):
            with sqlite3.connect(path) as db:
                db.execute(ddl)
                db.executemany('INSERT INTO network_traffic_samples VALUES(?,?,?,?,?,?,?,?)',subset)
                if path == self.archive:
                    db.execute("UPDATE sqlite_sequence SET seq=8 WHERE name='network_traffic_samples'")
                    db.execute('CREATE TABLE graph_history_archive_manifest(table_name TEXT PRIMARY KEY,through_id INTEGER,row_count INTEGER,row_sha256 TEXT,source_sha256 TEXT,source_sequence INTEGER)')
                    fields = [('_rowid_', '', 0, 0, 0)] + signature(db, 'network_traffic_samples')
                    count, row_hash = digest(db, 'network_traffic_samples', fields, through_id=4)
                    db.execute('INSERT INTO graph_history_archive_manifest VALUES(?,?,?,?,?,?)',
                               ('network_traffic_samples',4,count,row_hash.hex(),self.source_pin,8))
            path.chmod(0o600)

    def read(self, **overrides):
        args = dict(archive_sha256=file_hash(self.archive),tail_sha256=file_hash(self.tail),
                    archive_source_sha256=self.source_pin,through_id=4,tail_through_id=8,
                    tail_rows=2,router_id=1,interface='wan',from_date='2026-12-08',to_date='2026-12-08')
        args.update(overrides)
        return read_btrc_daily_partitions(self.archive,self.tail,**args)

    def test_raw_union_weighted_scope_and_local_boundary(self):
        before = (file_hash(self.archive),file_hash(self.tail))
        r = self.read()
        self.assertEqual(len(r),1)
        self.assertEqual((r[0]['period'],r[0]['samples'],r[0]['average_rx_bps'],r[0]['average_tx_bps'],r[0]['peak_rx_bps'],r[0]['peak_tx_bps']),('2026-12-08',3,40,80,90,180))
        self.assertEqual((r[0]['first_sample'],r[0]['last_sample']),('2026-12-07T18:00:00Z','2026-12-07T23:00:00Z'))
        self.assertEqual(self.read(router_id=2)[0]['samples'],1)
        self.assertEqual(self.read(interface='other')[0]['average_rx_bps'],888)
        self.assertEqual(self.read(from_date='2026-12-09',to_date='2026-12-09')[0]['average_rx_bps'],400)
        self.assertEqual((file_hash(self.archive),file_hash(self.tail)),before)

    def test_pin_and_scope_rejections(self):
        for kw in ({'archive_sha256':'0'*64},{'tail_sha256':'0'*64},{'archive_source_sha256':'0'*64},
                   {'router_id':0},{'interface':''},{'from_date':'2026-02-30'},{'from_date':'2025-12-01'},
                   {'through_id':3},{'tail_rows':3},{'tail_through_id':9}):
            with self.subTest(kw=kw),self.assertRaises(ValueError): self.read(**kw)

    def test_overlap_refused(self):
        with sqlite3.connect(self.tail) as db:db.execute("UPDATE network_traffic_samples SET id=2 WHERE id=7")
        with self.assertRaises(ValueError):self.read()

    def test_replayed_event_refused(self):
        with sqlite3.connect(self.tail) as db:db.execute("UPDATE network_traffic_samples SET event_id='a' WHERE id=7")
        with self.assertRaises(ValueError):self.read()

    def test_sequence_regression_refused(self):
        with sqlite3.connect(self.tail) as db:db.execute("UPDATE sqlite_sequence SET seq=7 WHERE name='network_traffic_samples'")
        with self.assertRaises(ValueError):self.read()

    def test_archive_sequence_regression_refused(self):
        with sqlite3.connect(self.archive) as db:db.execute("UPDATE sqlite_sequence SET seq=7 WHERE name='network_traffic_samples'")
        with self.assertRaises(ValueError):self.read()

    def test_repin_does_not_hide_stale_archive_count(self):
        with closing(sqlite3.connect(self.archive)) as db:
            with db:
                db.execute('DELETE FROM network_traffic_samples WHERE id=1')
        # read() deliberately recalculates the whole-file pin, but the producer's
        # retained count and typed digest must still reject the missing row.
        with self.assertRaisesRegex(ValueError, 'Graph archive typed row or count mismatch'):
            self.read()

    def test_repin_does_not_hide_same_count_changed_value(self):
        with closing(sqlite3.connect(self.archive)) as db:
            with db:
                db.execute('UPDATE network_traffic_samples SET rx_bps=11 WHERE id=1')
        with self.assertRaisesRegex(ValueError, 'Graph archive typed row or count mismatch'):
            self.read()

    def test_malformed_manifest_digest_refused(self):
        for value in (None, '0'*63, 'G'*64, 'not-a-digest'):
            with self.subTest(value=value):
                with closing(sqlite3.connect(self.archive)) as db:
                    with db:
                        db.execute('UPDATE graph_history_archive_manifest SET row_sha256=?', (value,))
                with self.assertRaisesRegex(ValueError, 'Graph archive coverage mismatch'):
                    self.read()

    def test_duplicate_archive_sequence_refused(self):
        with closing(sqlite3.connect(self.archive)) as db:
            with db:
                db.execute("INSERT INTO sqlite_sequence(name,seq) VALUES('network_traffic_samples',8)")
        with self.assertRaisesRegex(ValueError, 'Graph archive sequence mismatch'):
            self.read()

    def test_duplicate_tail_sequence_refused(self):
        with closing(sqlite3.connect(self.tail)) as db:
            with db:
                db.execute("INSERT INTO sqlite_sequence(name,seq) VALUES('network_traffic_samples',8)")
        with self.assertRaisesRegex(ValueError, 'Graph tail sequence mismatch'):
            self.read()

    def test_matching_rowid_shadows_refused(self):
        for path in (self.archive, self.tail):
            with closing(sqlite3.connect(path)) as db:
                with db:
                    db.execute('ALTER TABLE network_traffic_samples ADD COLUMN _rowid_ INTEGER')
        with self.assertRaisesRegex(ValueError, 'Graph partition rowid mismatch'):
            self.read()

    def test_matching_non_primary_id_columns_refused(self):
        for path in (self.archive, self.tail):
            with closing(sqlite3.connect(path)) as db:
                with db:
                    db.execute('ALTER TABLE network_traffic_samples RENAME COLUMN id TO legacy_id')
                    db.execute('ALTER TABLE network_traffic_samples ADD COLUMN id INTEGER')
        with self.assertRaisesRegex(ValueError, 'Graph partition ID column mismatch'):
            self.read()

    def test_empty_tail_retains_archive(self):
        with sqlite3.connect(self.tail) as db:db.execute('DELETE FROM network_traffic_samples')
        r = self.read(tail_rows=0,tail_through_id=4)
        self.assertEqual((r[0]['samples'],r[0]['average_rx_bps']), (2,15))

    def test_private_tail_required(self):
        self.tail.chmod(0o644)
        with self.assertRaises(ValueError):self.read()


class RetainedParentKeysTest(unittest.TestCase):
    def setUp(self):
        from module_stage import install_retained_parent_keys
        self.install = install_retained_parent_keys
        self.db = sqlite3.connect(':memory:')
        self.db.execute('PRAGMA foreign_keys=ON')
        self.db.executescript('''
            CREATE TABLE parents(id INTEGER PRIMARY KEY AUTOINCREMENT,
                email TEXT UNIQUE COLLATE NOCASE, code TEXT, status TEXT DEFAULT 'active');
            CREATE UNIQUE INDEX normalized_parent_code ON parents(lower(trim(code)))
                WHERE code IS NOT NULL AND trim(code)<>'';
            CREATE TABLE children(id INTEGER PRIMARY KEY,
                parent_id INTEGER REFERENCES parents(id) ON DELETE CASCADE);
            INSERT INTO parents(id,email,code) VALUES(1,'one',' C1 '),(2,'two','C2');
            INSERT INTO children VALUES(1,1),(2,2);
        ''')

    def tearDown(self):
        self.db.close()

    def snapshot(self):
        return (list(self.db.execute('SELECT * FROM parents ORDER BY id')),
                list(self.db.execute('SELECT * FROM children ORDER BY id')),
                list(self.db.execute('SELECT * FROM _erp_retained_key_parents ORDER BY parent_id')))

    def rejected(self, sql):
        before = self.snapshot()
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(sql)
        self.assertEqual(self.snapshot(), before)

    def test_seed_exact_readback_and_ordinary_upserts_preserve_ids(self):
        source_ddl = list(self.db.execute("SELECT name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name"))
        first = self.install(self.db, ['parents'])
        self.assertEqual(first['parents'][0]['keys'], 2)
        self.assertTrue(first['parents'][0]['created'])
        self.assertFalse(first['production_ready'])
        self.assertFalse(first['cross_store_integrity_qualified'])
        changes = self.db.total_changes
        self.assertFalse(self.install(self.db, ['parents'])['parents'][0]['created'])
        self.assertEqual(self.db.total_changes, changes)
        self.assertEqual(source_ddl, list(self.db.execute("SELECT name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_erp_retained_key_%' ORDER BY name")))
        self.db.execute("INSERT OR IGNORE INTO parents(id,email) VALUES(1,'ignored')")
        self.db.execute("INSERT INTO parents(email,code,status) VALUES('ONE','updated','archived') ON CONFLICT(email) DO UPDATE SET code=excluded.code,status=excluded.status")
        self.db.execute("UPDATE parents SET status='inactive' WHERE id=2")
        self.assertEqual(self.db.execute('SELECT id,code,status FROM parents WHERE id=1').fetchone(), (1,'updated','archived'))
        self.assertEqual(list(self.db.execute('SELECT parent_id FROM children ORDER BY id')), [(1,),(2,)])
        self.db.execute("INSERT INTO parents(id,email,code) VALUES(9,'nine','C9')")
        self.assertEqual(self.db.execute('SELECT parent_id FROM _erp_retained_key_parents WHERE parent_id=9').fetchone(), (9,))
        self.rejected('DELETE FROM parents WHERE id=9')

    def test_delete_rowid_and_hidden_replace_preserve_children(self):
        self.install(self.db, ['parents'])
        for recursive in (0, 1):
            self.db.execute('PRAGMA recursive_triggers=' + str(recursive))
            for sql in [
                'DELETE FROM parents WHERE id=1',
                'UPDATE parents SET id=7 WHERE id=1',
                'UPDATE parents SET rowid=7 WHERE id=1',
                'UPDATE parents SET _rowid_=7 WHERE id=1',
                'UPDATE parents SET oid=7 WHERE id=1',
                "INSERT OR REPLACE INTO parents(id,email,code) VALUES(1,'one',' C1 ')",
                "REPLACE INTO parents(id,email,code) VALUES(8,'ONE','C8')",
                "INSERT OR REPLACE INTO parents(id,email,code) VALUES(8,'eight','c1')",
                "UPDATE OR REPLACE parents SET email='ONE' WHERE id=2",
                "UPDATE OR REPLACE parents SET code=' c1 ' WHERE id=2",
                "INSERT INTO parents(id,email) VALUES(8,'one') ON CONFLICT(email) DO UPDATE SET id=excluded.id",
            ]:
                with self.subTest(recursive_triggers=recursive, sql=sql):
                    self.rejected(sql)

    def test_anchor_delete_update_replace_and_ignore_cannot_remove_guard(self):
        self.install(self.db, ['parents'])
        self.db.execute('PRAGMA recursive_triggers=OFF')
        for sql in [
            'DELETE FROM _erp_retained_key_parents WHERE parent_id=1',
            'UPDATE _erp_retained_key_parents SET parent_id=7 WHERE parent_id=1',
            'UPDATE OR REPLACE _erp_retained_key_parents SET parent_id=1 WHERE parent_id=2',
            'INSERT OR REPLACE INTO _erp_retained_key_parents VALUES(1)',
            'REPLACE INTO _erp_retained_key_parents VALUES(1)',
            'INSERT OR IGNORE INTO _erp_retained_key_parents VALUES(1)',
            'INSERT INTO _erp_retained_key_parents VALUES(999)',
        ]:
            with self.subTest(sql=sql):
                self.rejected(sql)

    def test_silently_ignored_new_anchor_aborts_parent_insert(self):
        self.install(self.db, ['parents'])
        self.db.execute("CREATE TRIGGER ignore_new_anchor BEFORE INSERT ON _erp_retained_key_parents WHEN NEW.parent_id=7 BEGIN SELECT RAISE(IGNORE); END")
        self.rejected("INSERT INTO parents(id,email,code) VALUES(7,'seven','C7')")
        self.assertEqual(self.db.execute("SELECT seq FROM sqlite_sequence WHERE name='parents'").fetchone(), (2,))

    def test_foreign_keys_off_and_non_rowid_primary_keys_fail_before_writes(self):
        self.db.execute('PRAGMA foreign_keys=OFF')
        with self.assertRaisesRegex(ValueError, 'foreign_keys=ON'):
            self.install(self.db, ['parents'])
        self.db.execute('PRAGMA foreign_keys=ON')
        self.db.executescript('''CREATE TABLE composite(id INTEGER, other INTEGER, PRIMARY KEY(id,other));
            CREATE TABLE descending(id INTEGER PRIMARY KEY DESC);
            CREATE TABLE without_rowid(id INTEGER PRIMARY KEY) WITHOUT ROWID;''')
        for table in ('missing', 'composite', 'descending', 'without_rowid'):
            with self.subTest(table=table):
                with self.assertRaisesRegex(ValueError, 'INTEGER id rowid primary key'):
                    self.install(self.db, ['parents', table])
                self.assertEqual(self.db.execute("SELECT COUNT(*) FROM sqlite_schema WHERE name LIKE '_erp_retained_key_%'").fetchone()[0], 0)

    def test_missing_modified_guard_or_anchor_is_not_silently_repaired(self):
        self.install(self.db, ['parents'])
        trigger = self.db.execute("SELECT sql FROM sqlite_schema WHERE name='_erp_retained_key_parents_delete'").fetchone()[0]
        self.db.execute('DROP TRIGGER _erp_retained_key_parents_delete')
        with self.assertRaisesRegex(ValueError, 'differs or is incomplete'):
            self.install(self.db, ['parents'])
        self.db.execute('DELETE FROM _erp_retained_key_parents WHERE parent_id=1')
        self.db.execute(trigger)
        self.db.execute('CREATE TABLE aaa(id INTEGER PRIMARY KEY)')
        self.db.execute('INSERT INTO aaa VALUES(1)')
        with self.assertRaisesRegex(ValueError, 'key coverage failed'):
            self.install(self.db, ['aaa','parents'])
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM sqlite_schema WHERE name LIKE '_erp_retained_key_aaa%'").fetchone()[0], 0)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM parents').fetchone()[0], 2)

    def test_unrecognized_anchor_trigger_and_index_fail_readback(self):
        self.install(self.db, ['parents'])
        for kind, sql in [
            ('TRIGGER', 'CREATE TRIGGER extra_anchor_object AFTER INSERT ON _erp_retained_key_parents BEGIN SELECT 1; END'),
            ('INDEX', 'CREATE INDEX extra_anchor_object ON _erp_retained_key_parents(parent_id)'),
        ]:
            with self.subTest(kind=kind):
                self.db.execute(sql)
                with self.assertRaisesRegex(ValueError, 'differs or is incomplete'):
                    self.install(self.db, ['parents'])
                self.db.execute('DROP ' + kind + ' extra_anchor_object')
        self.assertFalse(self.install(self.db, ['parents'])['parents'][0]['created'])

    def test_deferred_foreign_keys_cannot_commit_a_hidden_replace(self):
        self.install(self.db, ['parents'])
        before = self.snapshot()
        self.db.execute('PRAGMA recursive_triggers=OFF')
        self.db.execute('BEGIN')
        self.db.execute('PRAGMA defer_foreign_keys=ON')
        try:
            # SQLite may defer the FK error until commit; no successful durable
            # replacement is permitted, even with hidden DELETE triggers off.
            with self.assertRaises(sqlite3.IntegrityError):
                self.db.execute("INSERT OR REPLACE INTO parents(id,email,code) VALUES(8,'ONE','C8')")
                self.db.commit()
        finally:
            self.db.rollback()
        self.assertEqual(self.snapshot(), before)

    def test_rehearsal_opt_in_preserves_source_and_reports_additive_guards(self):
        from module_stage import stage
        with tempfile.TemporaryDirectory() as root:
            directory = pathlib.Path(root)
            source = directory / 'source.sqlite'
            source.touch(mode=0o600)
            with closing(sqlite3.connect(source)) as target:
                self.db.backup(target)
            before = hashlib.sha256(source.read_bytes()).hexdigest()
            roles = {f'{i:02}': {'label': str(i), 'tables': []} for i in range(1,11)}
            roles['01']['tables'] = ['parents']
            roles['05']['tables'] = ['children']
            result = stage(source, directory / 'modules', {'roles': roles}, ['parents'])
            self.assertFalse(result['production_ready'])
            guard = result['modules']['01']['retained_parent_keys']
            self.assertTrue(guard['parents'][0]['exact_guard_and_key_coverage'])
            self.assertEqual(guard['parents'][0]['keys'], 2)
            self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), before)
            with closing(sqlite3.connect(directory / 'modules/D1-01.sqlite')) as target:
                target.execute('PRAGMA foreign_keys=ON')
                with self.assertRaises(sqlite3.IntegrityError):
                    target.execute("INSERT OR REPLACE INTO parents(id,email,code) VALUES(8,'ONE','C8')")


if __name__=='__main__':
    unittest.main()

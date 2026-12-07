import hashlib
import pathlib
import sqlite3
import tempfile
import unittest
from module_stage import stage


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

if __name__=='__main__':
    unittest.main()

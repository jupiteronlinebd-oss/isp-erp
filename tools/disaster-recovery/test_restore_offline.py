import hashlib
import pathlib
import sqlite3
import tempfile
import unittest
from snapshot import restore_offline

DUMP = """BEGIN TRANSACTION;
CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE staff(id INTEGER PRIMARY KEY);
CREATE TABLE settings(id INTEGER PRIMARY KEY);
-- Original trigger precedes the exported customer and audit rows.
CREATE TRIGGER audit_customer AFTER INSERT ON customers BEGIN INSERT INTO audit VALUES(new.id); END;
INSERT INTO customers VALUES(1,'semicolon; inside');
CREATE TABLE audit(id INTEGER PRIMARY KEY REFERENCES customers(id));
INSERT INTO audit VALUES(1);
CREATE TABLE tenant_installation_state(tenant_id TEXT);
INSERT INTO tenant_installation_state VALUES('test-tenant');
CREATE UNIQUE INDEX customer_name ON customers(name);
CREATE VIEW customer_view AS SELECT id FROM customers;
COMMIT;
"""

class OfflineRestoreTest(unittest.TestCase):
    def setUp(self):
        self.work=tempfile.TemporaryDirectory()
        self.addCleanup(self.work.cleanup)
        self.root=pathlib.Path(self.work.name)
        self.source=self.root/'source.sql'
        self.dest=self.root/'restored.sqlite'
        self.configure(DUMP)

    def configure(self,sql):
        self.source.write_text(sql)
        self.source.chmod(0o600)
        self.cfg={'sql_source':str(self.source),'sql_sha256':hashlib.sha256(self.source.read_bytes()).hexdigest(),'tenant':'test-tenant'}

    def test_preserves_original_rows_and_reinstalls_schema(self):
        before=self.source.read_bytes()
        restore_offline(self.cfg,self.dest)
        self.assertEqual(self.source.read_bytes(),before)
        self.assertEqual(self.dest.stat().st_mode & 0o777,0o600)
        with sqlite3.connect(self.dest) as db:
            self.assertEqual(db.execute('SELECT * FROM customers').fetchall(),[(1,'semicolon; inside')])
            self.assertEqual(db.execute('SELECT * FROM audit').fetchall(),[(1,)])
            self.assertEqual(db.execute('SELECT * FROM customer_view').fetchall(),[(1,)])
            db.execute("INSERT INTO customers VALUES(2,'second')")
            self.assertEqual(db.execute('SELECT * FROM audit ORDER BY id').fetchall(),[(1,),(2,)])

    def test_wrong_hash_refused(self):
        self.cfg['sql_sha256']='0'*64
        with self.assertRaises(ValueError): restore_offline(self.cfg,self.dest)
        self.assertFalse(self.dest.exists())

    def test_wrong_tenant_refused(self):
        self.cfg['tenant']='other'
        with self.assertRaises(ValueError): restore_offline(self.cfg,self.dest)
        self.assertFalse(self.dest.exists())

    def test_existing_destination_preserved(self):
        self.dest.write_bytes(b'unchanged')
        with self.assertRaises(ValueError): restore_offline(self.cfg,self.dest)
        self.assertEqual(self.dest.read_bytes(),b'unchanged')

    def test_bad_foreign_key_refused(self):
        self.configure(DUMP.replace('INSERT INTO audit VALUES(1);','INSERT INTO audit VALUES(9);'))
        with self.assertRaises(ValueError): restore_offline(self.cfg,self.dest)
        self.assertFalse(self.dest.exists())

    def test_attach_refused(self):
        self.configure(DUMP+"\nATTACH DATABASE ':memory:' AS outside;\n")
        with self.assertRaises(sqlite3.DatabaseError): restore_offline(self.cfg,self.dest)
        self.assertFalse(self.dest.exists())

    def test_wal_mode_refused(self):
        self.configure("PRAGMA journal_mode=WAL;\n"+DUMP)
        with self.assertRaises(sqlite3.DatabaseError): restore_offline(self.cfg,self.dest)
        self.assertFalse(self.dest.exists())

    def test_public_source_refused(self):
        self.source.chmod(0o644)
        with self.assertRaises(ValueError): restore_offline(self.cfg,self.dest)
        self.assertFalse(self.dest.exists())

if __name__=='__main__': unittest.main()

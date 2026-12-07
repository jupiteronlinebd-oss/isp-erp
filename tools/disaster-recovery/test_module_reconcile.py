import hashlib
import pathlib
import sqlite3
import tempfile
import unittest
from module_reconcile import reconcile, strict_reconcile


class ReconciliationTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        self.a, self.b = [pathlib.Path(self.root.name)/p for p in ('source.db','staged.db')]
        self.roles = {'roles':{f'{i:02}':{'tables':[]} for i in range(1,11)}}
        self.roles['roles']['05']['tables'] = ['samples']
        self.roles['roles']['01']['tables'] = ['customers']
        for p in (self.a,self.b):
            db = sqlite3.connect(p)
            db.execute('CREATE TABLE samples(value, payload BLOB)')
            rows = [(1,b'a'),('1',b'a'),(None,b''),(1.0,b'a'),(1,b'a'),('a\x00b',b'\x00')]
            db.executemany('INSERT INTO samples VALUES(?,?)', rows if p==self.a else reversed(rows))
            if p==self.a:
                db.execute('CREATE TABLE customers(id INTEGER PRIMARY KEY)')
            db.commit(); db.close(); p.chmod(0o600)

    def report(self):
        return reconcile(self.a,self.b,self.roles,'05')

    def change(self,sql):
        db=sqlite3.connect(self.b); db.execute(sql); db.commit(); db.close()

    def test_equal_and_read_only(self):
        before=[hashlib.sha256(p.read_bytes()).digest() for p in (self.a,self.b)]
        self.assertTrue(self.report()['row_parity'])
        self.assertFalse(self.report()['production_ready'])
        self.assertEqual(before,[hashlib.sha256(p.read_bytes()).digest() for p in (self.a,self.b)])

    def test_same_count_changed_value(self):
        self.change("UPDATE samples SET payload=X'62' WHERE rowid=1")
        self.assertFalse(self.report()['row_parity'])

    def test_duplicate_missing(self):
        self.change('DELETE FROM samples WHERE rowid=1')
        self.assertFalse(self.report()['row_parity'])

    def test_extra_table(self):
        self.change('CREATE TABLE extra(id)')
        self.assertEqual(self.report()['unexpected'],['extra'])
        self.assertFalse(self.report()['row_parity'])

    def test_missing_table(self):
        self.change('DROP TABLE samples')
        self.assertEqual(self.report()['missing'],['samples'])
        self.assertFalse(self.report()['row_parity'])

    def test_public_copy_rejected(self):
        self.b.chmod(0o644)
        with self.assertRaises(ValueError): self.report()

    def test_same_file_rejected(self):
        with self.assertRaises(ValueError): reconcile(self.a,self.a,self.roles,'05')


class StrictStagedReconciliationTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.a=pathlib.Path(self.tmp.name)/'a'
        self.b=pathlib.Path(self.tmp.name)/'b'
        self.m={'roles':{f'{i:02}':{'tables':[]} for i in range(1,11)}}
        self.m['roles']['01']['tables']=['customers','tenant']
        self.m['roles']['05']['tables']=['samples','audit']
        with sqlite3.connect(self.a) as db:
            db.executescript("CREATE TABLE customers(id INTEGER PRIMARY KEY); INSERT INTO customers VALUES(7),(8); CREATE TABLE tenant(tenant_id TEXT PRIMARY KEY); INSERT INTO tenant VALUES('t'); CREATE TABLE samples(id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id REFERENCES customers(id), tenant_id REFERENCES tenant(tenant_id), value BLOB); CREATE INDEX samples_ix ON samples(customer_id); INSERT INTO samples VALUES(5,7,'t',X'FF'); UPDATE sqlite_sequence SET seq=9 WHERE name='samples'; CREATE TABLE audit(value); INSERT INTO audit(rowid,value) VALUES(9,'x'),(17,'x');")
        with sqlite3.connect(self.b) as db:
            db.executescript("CREATE TABLE module_ref_01_customers (id INTEGER PRIMARY KEY); INSERT INTO module_ref_01_customers VALUES(7),(8); CREATE TABLE module_ref_01_tenant (tenant_id TEXT NOT NULL PRIMARY KEY); INSERT INTO module_ref_01_tenant VALUES('t'); CREATE TABLE samples(id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id REFERENCES module_ref_01_customers(id), tenant_id REFERENCES module_ref_01_tenant(tenant_id), value BLOB); CREATE INDEX samples_ix ON samples(customer_id); INSERT INTO samples VALUES(5,7,'t',X'FF'); UPDATE sqlite_sequence SET seq=9 WHERE name='samples'; CREATE TABLE audit(value); INSERT INTO audit(rowid,value) VALUES(9,'x'),(17,'x');")
        self.a.chmod(0o600)
        self.b.chmod(0o600)

    def verify(self):
        return strict_reconcile(self.a,self.b,self.m,'05')

    def change(self,sql):
        with sqlite3.connect(self.b) as db:
            db.executescript(sql)

    def test_good(self):
        self.assertTrue(self.verify()['row_parity'])
        self.assertFalse(self.verify()['production_ready'])

    def test_rowid(self):
        self.change('UPDATE audit SET rowid=19 WHERE rowid=17')
        self.assertFalse(self.verify()['row_parity'])

    def test_seq(self):
        self.change("UPDATE sqlite_sequence SET seq=10 WHERE name='samples'")
        self.assertFalse(self.verify()['row_parity'])

    def test_value(self):
        self.change("UPDATE samples SET value=X'AA'")
        self.assertFalse(self.verify()['row_parity'])

    def test_ref(self):
        self.change('DELETE FROM module_ref_01_customers WHERE id=8')
        self.assertFalse(self.verify()['row_parity'])

    def test_text_ref(self):
        self.change("INSERT INTO module_ref_01_tenant VALUES('u')")
        self.assertFalse(self.verify()['row_parity'])

    def test_index(self):
        self.change('DROP INDEX samples_ix')
        self.assertFalse(self.verify()['row_parity'])

    def test_extra(self):
        self.change('CREATE TABLE extra(id)')
        self.assertFalse(self.verify()['row_parity'])

    def test_private(self):
        self.b.chmod(0o644)
        with self.assertRaises(ValueError):
            self.verify()

    def test_unchanged(self):
        before=[p.read_bytes() for p in (self.a,self.b)]
        self.verify()
        self.assertEqual(before,[p.read_bytes() for p in (self.a,self.b)])


if __name__ == '__main__':
    unittest.main()

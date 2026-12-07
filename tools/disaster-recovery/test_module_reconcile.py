import hashlib
import pathlib
import sqlite3
import tempfile
import unittest
from module_reconcile import reconcile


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


if __name__ == '__main__':
    unittest.main()

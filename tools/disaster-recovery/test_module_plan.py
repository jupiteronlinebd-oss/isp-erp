import hashlib
import pathlib
import sqlite3
import tempfile
import unittest
from module_plan import assess, ROLES

class ModulePlanTest(unittest.TestCase):
    def test_read_only_report(self):
        with tempfile.TemporaryDirectory() as root:
            path=pathlib.Path(root)/'test.sqlite'
            db=sqlite3.connect(path)
            db.executescript("CREATE TABLE staff(id INTEGER PRIMARY KEY); CREATE TABLE employees(id INTEGER PRIMARY KEY,staff_id REFERENCES staff(id)); CREATE INDEX emp_idx ON employees(staff_id); CREATE TABLE inventory(id INTEGER PRIMARY KEY); CREATE VIEW emp_view AS SELECT id FROM employees; CREATE TRIGGER emp_guard BEFORE INSERT ON employees WHEN new.staff_id IS NULL BEGIN SELECT RAISE(ABORT,'invalid'); END; INSERT INTO staff VALUES(1); INSERT INTO employees VALUES(1,1); INSERT INTO inventory VALUES(1);")
            db.close()
            def digest(): return hashlib.sha256(path.read_bytes()).hexdigest()
            before=digest()
            roles={r:{'label':r,'tables':[]} for r in ROLES}
            roles['10']['tables']=['staff']
            roles['02']['tables']=['employees']
            roles['03']['tables']=['inventory']
            manifest={'roles':roles}
            report=assess(path,manifest)
            self.assertTrue(report['integrity_ok'])
            self.assertEqual(report['foreign_key_violations'],0)
            self.assertTrue(report['schema_inventory_matches'])
            self.assertEqual(report['module_totals']['02']['rows'],1)
            self.assertGreater(report['module_totals']['02']['table_index_bytes'],0)
            self.assertEqual(len(report['cross_role_foreign_key_columns']),1)
            self.assertEqual(report['cross_role_foreign_key_columns'][0]['parent'],'staff')
            self.assertEqual(report['views_needing_review'],['emp_view'])
            self.assertEqual(report['triggers_needing_review'],['emp_guard'])
            self.assertFalse(report['production_ready'])
            self.assertEqual(digest(),before)
            roles['03']['tables']=[]
            self.assertEqual(assess(path,manifest)['unassigned_tables'],['inventory'])
            self.assertEqual(digest(),before)
            roles['02']['tables'].append('staff')
            with self.assertRaises(ValueError):
                assess(path,manifest)

if __name__=='__main__':
    unittest.main()

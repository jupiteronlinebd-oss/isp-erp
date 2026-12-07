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

    def test_dependency_review(self):
        with tempfile.TemporaryDirectory() as root:
            path=pathlib.Path(root)/'test.sqlite'
            db=sqlite3.connect(path)
            db.executescript('''CREATE TABLE staff(id INTEGER PRIMARY KEY);
                CREATE TABLE customers(id INTEGER PRIMARY KEY, staff_id INTEGER REFERENCES staff(id) ON DELETE CASCADE);
                CREATE TABLE ledger(id INTEGER PRIMARY KEY);
                CREATE VIEW staff_view AS SELECT id FROM staff;
                CREATE VIEW customer_view AS SELECT customers.id FROM customers JOIN staff_view ON staff_view.id=customers.staff_id;
                CREATE TRIGGER cust_audit AFTER UPDATE OF staff_id ON customers BEGIN INSERT INTO ledger VALUES(new.id); END;
                CREATE TRIGGER cust_guard BEFORE DELETE ON customers BEGIN SELECT RAISE(ABORT,'blocked'); END;
                CREATE VIEW bad_view AS SELECT id FROM missing_table;
                CREATE TRIGGER hidden_event AFTER UPDATE OF absent_column ON customers BEGIN INSERT INTO ledger VALUES(NEW.id); END;
                INSERT INTO staff VALUES(1); INSERT INTO customers VALUES(1,1);''')
            db.close()
            before=hashlib.sha256(path.read_bytes()).hexdigest()
            roles={r:{'label':r,'tables':[]} for r in ROLES}
            roles['10']['tables']=['staff']
            roles['01']['tables']=['customers']
            roles['09']['tables']=['ledger']
            report=assess(path,{'roles':roles},include_dependencies=True)['dependency_review']
            probes={(p['object'],p['operation']):p for p in report['probes']}
            self.assertEqual(probes['customer_view','select']['roles'],['01','10'])
            self.assertIn('staff_view',probes['customer_view','select']['expanded_objects'])
            self.assertEqual(probes['customers','update']['roles'],['01','09','10'])
            self.assertIn('ledger',probes['customers','update']['write_tables'])
            self.assertIn('cust_audit',probes['customers','update']['expanded_objects'])
            self.assertIn('cust_guard',probes['customers','delete']['expanded_objects'])
            self.assertIn('customers',probes['staff','delete']['write_tables'])
            self.assertIsNotNone(probes['bad_view','select']['compile_error'])
            self.assertIn('hidden_event',report['unreached_triggers'])
            self.assertFalse(report['production_ready'])
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(),before)
            db=sqlite3.connect(path.as_uri()+'?mode=ro',uri=True)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM ledger').fetchone()[0],0)
            db.close()

    def test_transaction_group_review(self):
        with tempfile.TemporaryDirectory() as root:
            path=pathlib.Path(root)/'test.sqlite'
            db=sqlite3.connect(path)
            db.executescript("""CREATE TABLE payment(id INTEGER PRIMARY KEY);
                CREATE TABLE ledger(id INTEGER PRIMARY KEY);
                CREATE TABLE staff(id INTEGER PRIMARY KEY);
                CREATE TABLE queue(id INTEGER PRIMARY KEY);
                CREATE TABLE audit(id INTEGER PRIMARY KEY);
                CREATE VIEW allowed AS SELECT id FROM staff;
                CREATE TRIGGER pay_audit AFTER INSERT ON payment BEGIN INSERT INTO audit VALUES(new.id); END;""")
            db.close()
            before=hashlib.sha256(path.read_bytes()).hexdigest()
            roles={r:{'label':r,'tables':[]} for r in ROLES}
            roles['01']['tables']=['payment','ledger']
            roles['10']['tables']=['staff','audit']
            roles['04']['tables']=['queue']
            groups=[
                {'name':'pay','statements':[{'sql':'INSERT INTO payment VALUES(?)','bind_count':1},
                    {'sql':'INSERT INTO ledger VALUES(?)','bind_count':1},
                    {'sql':'SELECT id FROM allowed','bind_count':0}]},
                {'name':'renew','statements':[{'sql':'INSERT INTO queue VALUES(?)','bind_count':1},
                    {'sql':'SELECT id FROM audit','bind_count':0}]},
                {'name':'unresolved','statements':[{'sql':'SELECT ?','bind_count':0}]}]
            result=assess(path,{'roles':roles},transaction_groups=groups)
            review=result['dependency_review']['transaction_groups']
            self.assertEqual(review['groups'][0]['roles'],['01','10'])
            self.assertEqual(review['groups'][0]['write_tables'],['audit','ledger','payment'])
            self.assertIn('pay_audit',review['groups'][0]['expanded_objects'])
            self.assertEqual(review['candidate_atomic_components'],[['audit','ledger','payment','queue','staff']])
            self.assertEqual(review['unresolved_groups'],1)
            self.assertGreater(review['component_table_index_bytes'][0],0)
            self.assertFalse(review['production_ready'])
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(),before)

if __name__=='__main__':
    unittest.main()

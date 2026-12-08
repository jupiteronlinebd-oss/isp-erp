import hashlib
import pathlib
import sqlite3
import tempfile
import unittest
from module_plan import assess, dependency_review, view_trigger_operation, leading_materialized_cte, ROLES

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

    def memory_review(self, sql, assignments, groups=None, rewrite_schema=None):
        """Compile isolated schema fixtures with the same connection safeguards."""
        db = sqlite3.connect(':memory:', cached_statements=0)
        try:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('PRAGMA recursive_triggers=ON')
            db.executescript(sql)
            schema = list(db.execute(
                'SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name'))
            if rewrite_schema is not None:
                schema = rewrite_schema(schema)
            before = db.total_changes
            db.execute('PRAGMA query_only=ON')
            db.execute('PRAGMA trusted_schema=OFF')
            report = dependency_review(db, schema, assignments, groups)
            self.assertEqual(db.total_changes, before)
            self.assertFalse(report['production_ready'])
            return report
        finally:
            db.close()

    def test_json_table_functions_preserve_transaction_dependencies(self):
        with tempfile.TemporaryDirectory() as root:
            path = pathlib.Path(root)/'json.sqlite'
            db = sqlite3.connect(path)
            db.executescript('''CREATE TABLE payments(id INTEGER PRIMARY KEY, payload TEXT);
                CREATE TABLE audit(payment_id INTEGER, item TEXT);
                INSERT INTO payments VALUES(1,'[1,2]');
                CREATE TRIGGER payment_audit AFTER UPDATE OF payload ON payments BEGIN
                  INSERT INTO audit SELECT NEW.id, value FROM json_each(NEW.payload);
                  INSERT INTO audit SELECT NEW.id, atom FROM json_tree(NEW.payload)
                    WHERE type='integer';
                END;''')
            db.close()
            before = hashlib.sha256(path.read_bytes()).hexdigest()
            roles = {r: {'label': r, 'tables': []} for r in ROLES}
            roles['01']['tables'] = ['payments']
            roles['10']['tables'] = ['audit']
            groups = [{'name': 'payment.update', 'statements': [
                {'sql': 'UPDATE payments SET payload=? WHERE id=?', 'bind_count': 2}]}]
            report = assess(path, {'roles': roles}, transaction_groups=groups)['dependency_review']
            probe = next(p for p in report['probes']
                         if (p['object'], p['operation']) == ('payments', 'update'))
            self.assertEqual(probe['table_functions'], ['json_each', 'json_tree'])
            self.assertEqual(probe['unresolved_objects'], [])
            self.assertIsNone(probe['compile_error'])
            self.assertEqual(probe['roles'], ['01', '10'])
            self.assertEqual(probe['write_tables'], ['audit', 'payments'])
            group = report['transaction_groups']['groups'][0]
            self.assertEqual(group['table_functions'], ['json_each', 'json_tree'])
            self.assertEqual(group['write_tables'], ['audit', 'payments'])
            self.assertEqual(group['roles'], ['01', '10'])
            self.assertTrue(group['cross_role'])
            self.assertFalse(group['review_complete'])
            self.assertEqual(report['unresolved_probes'], 0)
            self.assertEqual(report['transaction_groups']['unresolved_groups'], 0)
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), before)
            db = sqlite3.connect(path.as_uri()+'?mode=ro', uri=True)
            try:
                self.assertEqual(db.execute('SELECT payload FROM payments').fetchall(), [('[1,2]',)])
                self.assertEqual(db.execute('SELECT COUNT(*) FROM audit').fetchone()[0], 0)
            finally:
                db.close()

    def test_case_variant_json_table_shadow_is_never_exempted(self):
        sql = '''CREATE TABLE records(id INTEGER PRIMARY KEY);
            CREATE TABLE "Json_Each"(value INTEGER);
            CREATE VIEW shadow_read AS SELECT r.id,j.value FROM records r,"Json_Each" j;'''
        for assigned in (False, True):
            with self.subTest(assigned=assigned):
                assignments = {'records': '01'}
                if assigned:
                    assignments['Json_Each'] = '10'
                report = self.memory_review(sql, assignments)
                probe = next(p for p in report['probes'] if p['object'] == 'shadow_read')
                self.assertEqual(probe['table_functions'], [])
                self.assertIsNone(probe['compile_error'])
                if assigned:
                    self.assertEqual(probe['read_tables'], ['Json_Each', 'records'])
                    self.assertEqual(probe['roles'], ['01', '10'])
                    self.assertEqual(probe['unresolved_objects'], [])
                else:
                    self.assertEqual(probe['unresolved_objects'], ['Json_Each'])

    def test_materialized_cte_count_preserves_real_authority_and_trigger_dependencies(self):
        sql = '''CREATE TABLE payments(id INTEGER PRIMARY KEY,amount INTEGER);
            CREATE TABLE authority(id INTEGER PRIMARY KEY,allowed INTEGER);
            CREATE TABLE audit(id INTEGER);
            CREATE TRIGGER payment_audit AFTER UPDATE ON payments
              BEGIN INSERT INTO audit VALUES(new.id); END;
            INSERT INTO payments VALUES(1,10); INSERT INTO authority VALUES(1,1);'''
        statement = '''WITH eligible AS MATERIALIZED
            (SELECT p.id FROM payments p JOIN authority a ON a.id=p.id WHERE a.allowed=1)
            UPDATE payments SET amount=amount+1 WHERE id IN (SELECT id FROM eligible)
              AND (SELECT COUNT(*) FROM eligible)=1'''
        report = self.memory_review(sql, {'payments':'01','authority':'10','audit':'10'},
            [{'name':'approval','statements':[{'sql':statement,'bind_count':0}]}])
        review = report['transaction_groups']
        self.assertEqual(review['unresolved_groups'], 0)
        group = review['groups'][0]
        self.assertEqual(group['materialized_cte_reads'], ['eligible'])
        self.assertIn('authority', group['read_tables'])
        self.assertEqual(group['write_tables'], ['audit','payments'])
        self.assertIn('payment_audit', group['expanded_objects'])
        self.assertEqual(group['roles'], ['01','10'])
        self.assertTrue(group['cross_role_writes'])
        self.assertFalse(group['review_complete'])

    def test_materialized_cte_does_not_exempt_same_named_persisted_table(self):
        sql = 'CREATE TABLE records(id INTEGER); CREATE TABLE "Eligible"(id INTEGER);'
        statement = 'WITH eligible AS MATERIALIZED (SELECT id FROM main."Eligible") SELECT COUNT(*) FROM eligible'
        for assigned in (False, True):
            with self.subTest(assigned=assigned):
                assignments = {'records':'01', **({'Eligible':'10'} if assigned else {})}
                result = self.memory_review(sql, assignments,
                    [{'name':'shadow','statements':[{'sql':statement,'bind_count':0}]}])['transaction_groups']
                group = result['groups'][0]
                self.assertEqual(group['materialized_cte_reads'], ['eligible'])
                self.assertEqual(result['unresolved_groups'], 0 if assigned else 1)
                if assigned:
                    self.assertEqual(group['read_tables'], ['Eligible'])
                    self.assertEqual(group['roles'], ['10'])

    def test_materialized_cte_foreign_temp_and_unknown_relations_remain_unresolved(self):
        sql = '''CREATE TABLE records(id INTEGER); ATTACH ':memory:' AS outside;
            CREATE TABLE outside.eligible(id INTEGER); CREATE TEMP TABLE eligible(id INTEGER);'''
        statements = [
            'WITH eligible AS MATERIALIZED (SELECT id FROM outside.eligible) SELECT COUNT(*) FROM eligible',
            'WITH eligible AS MATERIALIZED (SELECT id FROM temp.eligible) SELECT COUNT(*) FROM eligible',
            "WITH eligible AS MATERIALIZED (SELECT * FROM pragma_table_info('records')) SELECT COUNT(*) FROM eligible",
            'WITH eligible AS MATERIALIZED (SELECT id FROM absent_table) SELECT COUNT(*) FROM eligible',
            'WITH eligible AS MATERIALIZED (SELECT id FROM records) UPDATE eligible SET id=1',
            'SELECT COUNT(*) FROM eligible',
        ]
        groups = [{'name':'denied.'+str(i),'statements':[{'sql':statement,'bind_count':0}]}
                  for i, statement in enumerate(statements)]
        result = self.memory_review(sql, {'records':'01'}, groups)['transaction_groups']
        self.assertEqual(result['unresolved_groups'], len(groups))
        for group in result['groups']:
            self.assertEqual(group['unresolved_statement_indices'], [0])

    def test_materialized_cte_unsupported_headers_and_bad_binds_fail_closed(self):
        sql = 'CREATE TABLE records(id INTEGER);'
        statements = [
            ('WITH "eligible" AS MATERIALIZED (SELECT id FROM records) SELECT COUNT(*) FROM "eligible"', 0),
            ('WITH RECURSIVE eligible AS MATERIALIZED (SELECT id FROM records) SELECT COUNT(*) FROM eligible', 0),
            ('WITH eligible(id) AS MATERIALIZED (SELECT id FROM records) SELECT COUNT(*) FROM eligible', 0),
            ('WITH eligible AS MATERIALIZED (SELECT id FROM records), other AS MATERIALIZED (SELECT id FROM records) SELECT COUNT(*) FROM eligible', 0),
            ('WITH eligible AS MATERIALIZED (SELECT id FROM records WHERE id=?) SELECT COUNT(*) FROM eligible', 0),
        ]
        groups = [{'name':'unsupported.'+str(i),'statements':[{'sql':statement,'bind_count':count}]}
                  for i, (statement, count) in enumerate(statements)]
        result = self.memory_review(sql, {'records':'01'}, groups)['transaction_groups']
        self.assertEqual(result['unresolved_groups'], len(groups))
        self.assertFalse(result['production_ready'])

    def test_materialized_cte_header_ignores_misleading_comments_and_literals(self):
        for statement in [
            "SELECT 'WITH eligible AS MATERIALIZED (SELECT 1)'",
            '/* WITH eligible AS MATERIALIZED ( */ SELECT 1',
            '-- WITH eligible AS MATERIALIZED (\nSELECT 1',
            'WITH "eligible AS MATERIALIZED (" AS (SELECT 1) SELECT 1',
            'WITH eligible AS MATERIALIZED (SELECT 1',
        ]:
            with self.subTest(statement=statement):
                self.assertEqual(leading_materialized_cte(statement), set())
        self.assertEqual(leading_materialized_cte(
            "WITH eligible AS MATERIALIZED (SELECT ')' AS value /* ) */) SELECT COUNT(*) FROM eligible"),
            {'eligible'})

    def test_case_variant_json_view_shadow_expands_real_dependencies(self):
        sql = '''CREATE TABLE records(id INTEGER PRIMARY KEY);
            CREATE TABLE hidden_values(value INTEGER);
            CREATE VIEW "JSON_TREE" AS SELECT value FROM hidden_values;
            CREATE VIEW shadow_read AS SELECT r.id,j.value FROM records r,"JSON_TREE" j;'''
        for assigned in (False, True):
            with self.subTest(assigned=assigned):
                assignments = {'records': '01'}
                if assigned:
                    assignments['hidden_values'] = '10'
                report = self.memory_review(sql, assignments)
                probe = next(p for p in report['probes'] if p['object'] == 'shadow_read')
                self.assertEqual(probe['table_functions'], [])
                self.assertIn('JSON_TREE', probe['expanded_objects'])
                self.assertIsNone(probe['compile_error'])
                if assigned:
                    self.assertEqual(probe['read_tables'], ['hidden_values', 'records'])
                    self.assertEqual(probe['roles'], ['01', '10'])
                    self.assertEqual(probe['unresolved_objects'], [])
                else:
                    self.assertEqual(probe['unresolved_objects'], ['hidden_values'])

    def test_unknown_modules_foreign_namespaces_and_json_writes_stay_unresolved(self):
        sql = '''CREATE TABLE records(id INTEGER PRIMARY KEY);
            ATTACH ':memory:' AS outside;
            CREATE TABLE outside.json_each(value INTEGER);
            CREATE TEMP TABLE json_tree(value INTEGER);'''
        statements = [
            "SELECT name FROM pragma_table_info('records')",
            'SELECT value FROM outside.json_each',
            'SELECT value FROM temp.json_tree',
            'UPDATE main.json_each SET value=1',
            'SELECT value FROM missing_table',
        ]
        groups = [{'name': 'unresolved.'+str(i),
                   'statements': [{'sql': sql, 'bind_count': 0}]}
                  for i, sql in enumerate(statements)]
        report = self.memory_review(sql, {'records': '01'}, groups)
        review = report['transaction_groups']
        self.assertEqual(review['unresolved_groups'], len(groups))
        for group in review['groups']:
            self.assertEqual(group['unresolved_statement_indices'], [0])
            self.assertEqual(group['table_functions'], [])

    def test_view_probes_follow_events_and_explicit_unsupported_writes_still_fail(self):
        sql = '''CREATE TABLE records(id INTEGER PRIMARY KEY, value TEXT);
            CREATE VIEW insert_only AS SELECT id,value FROM records;
            CREATE TRIGGER "misleading INSTEAD OF DELETE" /* INSTEAD OF UPDATE */
              INSTEAD /* header comment */ OF INSERT ON insert_only BEGIN
                INSERT INTO records VALUES(NEW.id,'INSTEAD OF DELETE');
              END;
            CREATE VIEW all_events AS SELECT id,value FROM records;
            CREATE TRIGGER all_insert INSTEAD OF INSERT ON all_events BEGIN
                INSERT INTO records VALUES(NEW.id,NEW.value); END;
            CREATE TRIGGER all_update INSTEAD OF UPDATE OF value ON all_events BEGIN
                UPDATE records SET value=NEW.value WHERE id=OLD.id; END;
            CREATE TRIGGER all_delete INSTEAD OF DELETE ON all_events BEGIN
                DELETE FROM records WHERE id=OLD.id; END;'''
        groups = [{'name': 'unsupported.view.writes', 'statements': [
            {'sql': 'DELETE FROM insert_only', 'bind_count': 0},
            {'sql': 'UPDATE insert_only SET value=?', 'bind_count': 1}]}]
        report = self.memory_review(sql, {'records': '01'}, groups)
        for name, expected in [('insert_only', {'select', 'insert'}),
                               ('all_events', {'select', 'insert', 'delete', 'update'})]:
            self.assertEqual({p['operation'] for p in report['probes'] if p['object'] == name}, expected)
        self.assertIn({'view': 'insert_only', 'operations': ['delete', 'update']},
                      report['skipped_view_operations'])
        self.assertNotIn('all_events', {x['view'] for x in report['skipped_view_operations']})
        self.assertEqual(report['unresolved_probes'], 0)
        self.assertEqual(report['unresolved_view_triggers'], [])
        self.assertEqual(report['unreached_triggers'], [])
        self.assertEqual(report['transaction_groups']['groups'][0]['unresolved_statement_indices'], [0, 1])

    def test_broken_supported_view_trigger_is_not_hidden(self):
        sql = '''CREATE TABLE records(id INTEGER PRIMARY KEY);
            CREATE VIEW guarded_view AS SELECT id FROM records;
            CREATE TRIGGER guarded_insert INSTEAD OF INSERT ON guarded_view BEGIN
                INSERT INTO missing_table VALUES(NEW.id); END;'''
        report = self.memory_review(sql, {'records': '01'})
        probe = next(p for p in report['probes']
                     if (p['object'], p['operation']) == ('guarded_view', 'insert'))
        self.assertIsNotNone(probe['compile_error'])
        self.assertEqual(report['unresolved_probes'], 1)
        self.assertIn('guarded_insert', report['unreached_triggers'])

    def test_fk_reads_and_cascade_writes_keep_distinct_roles(self):
        sql = '''CREATE TABLE parents(id INTEGER PRIMARY KEY);
            CREATE TABLE children(id INTEGER PRIMARY KEY,
                parent_id INTEGER REFERENCES parents(id) ON DELETE CASCADE);'''
        groups = [{'name': 'read.join', 'statements': [
            {'sql': 'SELECT p.id,c.id FROM parents p JOIN children c ON c.parent_id=p.id',
             'bind_count': 0}]}, {'name': 'parent.delete', 'statements': [
            {'sql': 'DELETE FROM parents WHERE id=?', 'bind_count': 1}]}]
        report = self.memory_review(sql, {'parents': '01', 'children': '06'}, groups)
        probes = {(p['object'], p['operation']): p for p in report['probes']}
        insert = probes['children', 'insert']
        self.assertTrue(insert['cross_role'])
        self.assertIn('01', insert['read_roles'])
        self.assertEqual(insert['write_roles'], ['06'])
        self.assertFalse(insert['cross_role_writes'])
        delete = probes['parents', 'delete']
        self.assertEqual(delete['write_roles'], ['01', '06'])
        self.assertTrue(delete['cross_role_writes'])
        self.assertEqual(report['cross_role_write_probes'], 1)
        read_group, write_group = report['transaction_groups']['groups']
        self.assertTrue(read_group['cross_role'])
        self.assertEqual(read_group['read_roles'], ['01', '06'])
        self.assertEqual(read_group['write_roles'], [])
        self.assertFalse(read_group['cross_role_writes'])
        self.assertTrue(write_group['cross_role_writes'])
        self.assertEqual(write_group['write_roles'], ['01', '06'])
        self.assertEqual(report['transaction_groups']['candidate_atomic_components'],
                         [['children', 'parents']])

    def test_update_of_unknown_column_remains_unreached(self):
        sql = '''CREATE TABLE records(id INTEGER PRIMARY KEY, value TEXT);
            CREATE VIEW column_view AS SELECT id,value FROM records;
            CREATE TRIGGER absent_update INSTEAD OF UPDATE OF absent_column ON column_view BEGIN
                UPDATE records SET value=NEW.value WHERE id=OLD.id; END;'''
        report = self.memory_review(sql, {'records': '01'})
        self.assertIn('absent_update', report['unreached_triggers'])
        self.assertIn(('column_view', 'update'),
                      {(p['object'], p['operation']) for p in report['probes']})

    def test_unrecognized_view_trigger_header_keeps_full_probes_and_explicit_finding(self):
        sql = '''CREATE TABLE records(id INTEGER PRIMARY KEY, value TEXT);
            CREATE VIEW all_events AS SELECT id,value FROM records;
            CREATE TRIGGER all_insert INSTEAD OF INSERT ON all_events BEGIN
                INSERT INTO records VALUES(NEW.id,NEW.value); END;
            CREATE TRIGGER all_update INSTEAD OF UPDATE ON all_events BEGIN
                UPDATE records SET value=NEW.value WHERE id=OLD.id; END;
            CREATE TRIGGER all_delete INSTEAD OF DELETE ON all_events BEGIN
                DELETE FROM records WHERE id=OLD.id; END;'''
        def hide_header(schema):
            # Only the supplied review metadata is altered; SQLite's actual
            # valid trigger remains present and all compilation still occurs.
            return [(kind, name, table, 'unrecognized header' if name == 'all_insert' else ddl)
                    for kind, name, table, ddl in schema]
        report = self.memory_review(sql, {'records': '01'}, rewrite_schema=hide_header)
        self.assertEqual({p['operation'] for p in report['probes'] if p['object'] == 'all_events'},
                         {'select', 'insert', 'delete', 'update'})
        self.assertEqual(report['unresolved_probes'], 0)
        self.assertEqual(report['unresolved_view_triggers'], ['all_insert'])
        self.assertNotIn('all_events', {x['view'] for x in report['skipped_view_operations']})

    def test_trigger_header_parser_respects_comments_quotes_and_operation_boundaries(self):
        examples = [
            ('CREATE TRIGGER t INSTEAD OF INSERT ON v BEGIN SELECT 1; END', 'insert'),
            ('-- INSTEAD OF DELETE\nCREATE /* gap */ TRIGGER "INSTEAD OF UPDATE" '
             'INSTEAD OF INSERT ON v BEGIN SELECT \'INSTEAD OF DELETE\'; END', 'insert'),
            ('CREATE TEMP TRIGGER IF NOT EXISTS main.`odd``name` '
             'INSTEAD OF DELETE ON v BEGIN SELECT 1; END', 'delete'),
            ("CREATE TEMPORARY TRIGGER 'quoted''name' INSTEAD OF UPDATE OF value ON v "
             "BEGIN SELECT 1; END", 'update'),
            ('CREATE TRIGGER [quoted name] INSTEAD\n-- skip\nOF UPDATE ON v BEGIN SELECT 1; END', 'update'),
            ('CREATE TRIGGER t AFTER INSERT ON v BEGIN SELECT \'INSTEAD OF DELETE\'; END', None),
            ('CREATE TRIGGER "INSTEAD OF INSERT" AFTER UPDATE ON v BEGIN SELECT 1; END', None),
            ('CREATE TRIGGER t INSTEAD OF INSERTED ON v BEGIN SELECT 1; END', None),
            ('CREATE TRIGGER t INSTEAD OF INSERT OF value ON v BEGIN SELECT 1; END', None),
            ('/* unclosed comment INSTEAD OF DELETE', None),
            (None, None),
        ]
        for sql, operation in examples:
            with self.subTest(sql=sql):
                self.assertEqual(view_trigger_operation(sql), operation)

if __name__=='__main__':
    unittest.main()


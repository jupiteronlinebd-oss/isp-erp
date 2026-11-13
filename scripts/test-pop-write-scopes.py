#!/usr/bin/env python3
"""Read-only, isolated regression tests for POP branch-scoped writes (#319)."""
import pathlib
import re
import sqlite3
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
ROUTE = ROOT / "app/routes/pop.$section.tsx"


class PopWriteScopeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = ROUTE.read_text(encoding="utf-8")
        match = re.search(r'const scoped=await db\.prepare\("([^"]+)"\)', cls.source)
        if not match:
            raise AssertionError("Scoped POP authorization SQL is missing")
        cls.scope_sql = match.group(1)

    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript("""
          CREATE TABLE pops(id INTEGER PRIMARY KEY, branch_id INTEGER);
          CREATE TABLE staff_branch_scopes(
             id INTEGER PRIMARY KEY, staff_id INTEGER, branch_id INTEGER, pop_id INTEGER);
          INSERT INTO pops VALUES(10,1),(11,1),(20,2),(30,NULL);
          INSERT INTO staff_branch_scopes VALUES(1,101,1,NULL);
          INSERT INTO staff_branch_scopes VALUES(2,102,2,20);
          INSERT INTO staff_branch_scopes VALUES(3,103,1,10);
        """)

    def tearDown(self):
        self.db.close()

    def allowed(self, pop_id, staff_id):
        return bool(self.db.execute(self.scope_sql, (pop_id, staff_id)).fetchone())

    def test_whole_branch_assignment_grants_only_that_branch(self):
        self.assertTrue(self.allowed(10, 101))
        self.assertTrue(self.allowed(11, 101))
        self.assertFalse(self.allowed(20, 101))
        self.assertFalse(self.allowed(30, 101))

    def test_specific_pop_assignment_grants_only_that_pop(self):
        self.assertTrue(self.allowed(20, 102))
        self.assertFalse(self.allowed(10, 102))
        self.assertFalse(self.allowed(11, 102))
        self.assertTrue(self.allowed(10, 103))
        self.assertFalse(self.allowed(11, 103))

    def test_no_assignment_unknown_or_unassigned_pop_denied(self):
        for pop_id, staff_id in ((10, 999), (20, 999), (999, 101), (30, 101)):
            self.assertFalse(self.allowed(pop_id, staff_id))

    def test_all_three_mutations_guarded_before_database_write(self):
        action = self.source.split("export async function action(", 1)[1]
        status = action.split('if(intent==="status")', 1)[1].split('if(!name||!code', 1)[0]
        tariff = action.split('if(section==="tariff-config")', 1)[1].split('}else if(section==="funding")', 1)[0]
        notice = action.split('}else if(section==="notice")', 1)[1].split('}else{return Response.json', 1)[0]
        for name, block, guard, mutation in (
            ("status", status, "canModifyPop(db,actor,id)", "UPDATE pops SET status"),
            ("tariff", tariff, "canModifyPop(db,actor,popId)", "INSERT INTO pop_tariffs"),
            ("notice", notice, "canModifyPop(db,actor,popId)", "INSERT INTO pop_notices"),
        ):
            with self.subTest(operation=name):
                self.assertIn(guard, block)
                self.assertIn(mutation, block)
                self.assertLess(block.index(guard), block.index(mutation))

    def test_payment_invoice_customer_ownership_is_enforced(self):
        """Cross-customer invoice links must be rejected by the POP action."""
        src = self.source
        block = src.split('}else if(section==="payments")', 1)[1].split(
            '}else if(section==="settlement")', 1)[0]
        self.assertIn('SELECT customer_id FROM invoices WHERE id=?', block)
        self.assertIn('if(customer&&customer!==owner)', block)
        self.assertIn('billedCustomerId=owner;', block)
        self.assertIn('.bind(popId,billedCustomerId,invoice,', block)
        self.assertLess(block.index('if(customer&&customer!==owner)'),
                        block.index('INSERT INTO client_pgw_payments'))

        self.db.execute("CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER)")
        self.db.executemany("INSERT INTO invoices VALUES(?,?)", [(1,101),(2,102)])
        self.assertEqual(self.db.execute(
            "SELECT customer_id FROM invoices WHERE id=?", (1,)).fetchone()[0], 101)
        self.assertNotEqual(self.db.execute(
            "SELECT customer_id FROM invoices WHERE id=?", (2,)).fetchone()[0], 101)

    def test_permission_csrf_and_finance_guards_unchanged(self):
        src = self.source
        self.assertIn("getStaffSession(env,request)", src)
        self.assertIn('hasPermission(session,"branches.manage")', src)
        self.assertIn("if(!isSameOrigin(request))", src)
        self.assertIn("if(FINANCIAL_SECTIONS.has(section))", src)
        self.assertIn("sc.pop_id IS NULL OR sc.pop_id=p.id", self.scope_sql)


if __name__ == "__main__":
    unittest.main()

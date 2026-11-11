"""Isolated SQLite regression test for POP write + audit transaction semantics.
Does not connect to production D1; Cloudflare D1 runtime still needs verification.
"""
import sqlite3
import unittest

class PopAuditTransactionTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript("""
            CREATE TABLE pops(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
            CREATE TABLE erp_audit_logs(
                id INTEGER PRIMARY KEY,
                actor_staff_id INTEGER NOT NULL,
                action TEXT NOT NULL,
                module TEXT NOT NULL,
                entity_type TEXT NOT NULL,
                entity_id TEXT NOT NULL,
                after_json TEXT NOT NULL
            );
        """)

    def test_insert_and_audit_share_inserted_id(self):
        with self.db:
            self.db.execute("INSERT INTO pops(name) VALUES(?)", ("POP A",))
            self.db.execute(
                "INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) "
                "VALUES(?,?,?,?,CAST(last_insert_rowid() AS TEXT),?)",
                (1, "pop.create", "pop", "pop", "{}"),
            )
        self.assertEqual(
            self.db.execute("SELECT entity_id FROM erp_audit_logs").fetchone()[0],
            str(self.db.execute("SELECT id FROM pops").fetchone()[0]),
        )

    def test_audit_failure_rolls_back_insert(self):
        with self.assertRaises(sqlite3.IntegrityError):
            with self.db:
                self.db.execute("INSERT INTO pops(name) VALUES(?)", ("POP B",))
                self.db.execute(
                    "INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) "
                    "VALUES(?,?,?,?,CAST(last_insert_rowid() AS TEXT),?)",
                    (None, "pop.create", "pop", "pop", "{}"),
                )
        self.assertEqual(self.db.execute("SELECT count(*) FROM pops").fetchone()[0], 0)
        self.assertEqual(self.db.execute("SELECT count(*) FROM erp_audit_logs").fetchone()[0], 0)

if __name__ == "__main__":
    unittest.main()

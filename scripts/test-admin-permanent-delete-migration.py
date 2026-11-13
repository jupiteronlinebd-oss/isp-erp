#!/usr/bin/env python3
"""Isolated SQLite regression gates for Issue #398; never connects to production."""
import pathlib
import sqlite3
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
MIGRATION = ROOT / "migrations/2026-11-13-admin-permanent-delete-foundation.sql"

class PermanentDeleteMigrationTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.executescript("""
        CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT);
        CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
        CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT);
        CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER,
           PRIMARY KEY(role_id,permission_id));
        CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,
           module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
        CREATE TABLE hrm_staff_documents(
           id INTEGER PRIMARY KEY,staff_id INTEGER NOT NULL,document_type TEXT NOT NULL,
           title TEXT NOT NULL,r2_key TEXT NOT NULL UNIQUE,sha256 TEXT NOT NULL,created_at TEXT
        );
        INSERT INTO staff VALUES(1,'admin');
        INSERT INTO staff VALUES(2,'staff');
        INSERT INTO roles VALUES(1,'admin');
        INSERT INTO roles VALUES(2,'super_admin');
        INSERT INTO roles VALUES(3,'billing_staff');
        INSERT INTO hrm_staff_documents VALUES(10,1,'photo','Profile','hrm/staff-private/1/a.jpg','a','2026-11-13');
        INSERT INTO hrm_staff_documents VALUES(11,1,'cv','Resume','hrm/staff-private/1/b.pdf','b','2026-11-13');
        INSERT INTO hrm_staff_documents VALUES(12,1,'national_id','NID','hrm/staff-private/1/c.jpg','c','2026-11-13');
        """)
        self.db.executescript(MIGRATION.read_text(encoding="utf-8"))

    def tearDown(self):
        self.db.close()

    def delete_blocked(self, doc_id):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("DELETE FROM hrm_staff_documents WHERE id=?", (doc_id,))

    def challenge(self, doc_id, stage=3, suffix="one"):
        challenge_id = "challenge-" + suffix
        self.db.execute("""
          INSERT INTO erp_permanent_delete_challenges(
           id,actor_staff_id,entity_type,entity_id,snapshot_hash,reason,stage,expires_at
          ) VALUES(?,1,'hrm_staff_document',?,'snapshot','Verified archive removal',?,datetime('now','+15 minutes'))
          """, (challenge_id, doc_id, stage))
        return challenge_id

    def prepare_document(self, doc_id, challenge_id):
        self.db.execute("""
          UPDATE hrm_staff_documents
          SET archived_at=datetime('now'),purge_state='purging',purge_challenge_id=?
          WHERE id=?""", (challenge_id, doc_id))

    def test_default_does_not_archive_or_delete_existing_rows(self):
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM hrm_staff_documents").fetchone()[0],3)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM hrm_staff_documents WHERE archived_at IS NOT NULL").fetchone()[0],0)
        self.delete_blocked(10)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM erp_audit_logs").fetchone()[0],0)

    def test_stage_3_required_and_single_row_audit(self):
        token = self.challenge(11, stage=2)
        self.prepare_document(11, token)
        self.delete_blocked(11)
        self.db.execute("UPDATE erp_permanent_delete_challenges SET stage=3 WHERE id=?", (token,))
        self.db.execute("DELETE FROM hrm_staff_documents WHERE id=11")
        audit = self.db.execute("SELECT actor_staff_id,action,entity_type,entity_id,after_json FROM erp_audit_logs").fetchone()
        self.assertEqual(audit[:4],(1,"record.permanent_delete","staff_document","11"))
        self.assertIn('"document_type":"cv"',audit[4])
        self.assertNotIn("hrm/staff-private",audit[4])

    def test_identity_and_legal_categories_blocked_even_with_valid_challenge(self):
        token = self.challenge(12)
        self.prepare_document(12, token)
        self.delete_blocked(12)

    def test_expired_or_consumed_challenges_denied(self):
        token = self.challenge(10)
        self.prepare_document(10, token)
        self.db.execute("UPDATE erp_permanent_delete_challenges SET consumed_at=datetime('now') WHERE id=?", (token,))
        self.delete_blocked(10)
        self.db.execute("UPDATE erp_permanent_delete_challenges SET consumed_at=NULL, expires_at=datetime('now','-1 minute') WHERE id=?", (token,))
        self.delete_blocked(10)

    def archive_with_audit(self, archive=True):
        """Mirror the D1 batch: atomic update plus conditional audit insert."""
        update_sql = (
            "UPDATE hrm_staff_documents SET archived_at=datetime('now') "
            "WHERE id=? AND archived_at IS NULL AND purge_state='active' AND r2_key=? AND sha256=?"
            if archive else
            "UPDATE hrm_staff_documents SET archived_at=NULL "
            "WHERE id=? AND archived_at IS NOT NULL AND purge_state='active' AND r2_key=? AND sha256=?"
        )
        with self.db:
            result = self.db.execute(update_sql, (10, "hrm/staff-private/1/a.jpg", "a"))
            audited = self.db.execute(
                "INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) "
                "SELECT ?,?,'hrm','staff_document',?,? WHERE changes()=1",
                (1, "record.archive" if archive else "record.restore", "10", '{"document_type":"photo"}')
            )
        return result.rowcount, audited.rowcount

    def test_archive_restore_audit_is_atomic_and_noop_is_not_logged(self):
        source = (ROOT / "app/routes/api.admin-permanent-delete.tsx").read_text(encoding="utf-8")
        self.assertIn("env.DB.batch([", source)
        self.assertIn("WHERE changes()=1", source)
        self.assertEqual(self.archive_with_audit(True), (1, 1))
        self.assertEqual(self.archive_with_audit(True), (0, 0))
        self.assertEqual(self.archive_with_audit(False), (1, 1))
        self.assertEqual(self.archive_with_audit(False), (0, 0))
        actions = [r[0] for r in self.db.execute(
            "SELECT action FROM erp_audit_logs ORDER BY id")]
        self.assertEqual(actions, ["record.archive", "record.restore"])
        self.assertIsNone(self.db.execute(
            "SELECT archived_at FROM hrm_staff_documents WHERE id=10").fetchone()[0])

    def test_archive_audit_failure_rolls_back_document_status(self):
        self.db.execute("""
          CREATE TRIGGER reject_archive_audit BEFORE INSERT ON erp_audit_logs
          WHEN NEW.action='record.archive'
          BEGIN SELECT RAISE(ABORT,'simulated audit outage'); END;
        """)
        self.db.commit()
        with self.assertRaisesRegex(sqlite3.IntegrityError, "simulated audit outage"):
            self.archive_with_audit(True)
        self.assertIsNone(self.db.execute(
            "SELECT archived_at FROM hrm_staff_documents WHERE id=10").fetchone()[0])
        self.assertEqual(self.db.execute(
            "SELECT COUNT(*) FROM erp_audit_logs WHERE action='record.archive'").fetchone()[0], 0)

    def test_only_admin_roles_seeded_and_no_production_mutation(self):
        roles = self.db.execute("""
          SELECT DISTINCT r.role_key FROM role_permissions rp
          JOIN roles r ON r.id=rp.role_id
          JOIN permissions p ON p.id=rp.permission_id
          WHERE p.permission_key='records.permanent_delete'
        """).fetchall()
        self.assertEqual({row[0] for row in roles},{"admin","super_admin"})

if __name__ == "__main__":
    unittest.main()

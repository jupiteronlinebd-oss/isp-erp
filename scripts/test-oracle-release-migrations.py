"""Exercise the installed D1 release boundary against local synthetic data."""
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch


path = Path(__file__).resolve().parent / "oracle-deploy/migrate.py"
spec = importlib.util.spec_from_file_location("release_migrations", path)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
sha = "a" * 40


class Database:
    def __init__(self):
        self.cx = sqlite3.connect(":memory:")
        self.cx.execute("PRAGMA foreign_keys=ON")
        for name in ("staff", "pops", "customers", "invoices", "payments"):
            self.cx.execute(f"CREATE TABLE {name}(id INTEGER PRIMARY KEY)")
        for name in ("network_router_ping_samples", "network_traffic_samples", "network_router_link_events", "network_accounting_events"):
            self.cx.execute(f"CREATE TABLE {name}(router_id INTEGER, received_at TEXT)")
        self.cx.execute("CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY)")
        self.cx.execute("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT UNIQUE)")
        self.cx.execute("INSERT INTO customers VALUES(37)")
        self.cx.commit()
        self.cfg = {"d1_token": "fixture"}
        self.batches = 0
        self.failure = None

    def execute(self, sql, params=()):
        return self.cx.execute(sql, params)

    def call(self, method, endpoint, body=None):
        if (method, endpoint) == ("GET", ""):
            return {"uuid": release.database, "name": "isp-erp-db", "file_size": 65536}
        if (method, endpoint) == ("GET", "/time_travel/bookmark"):
            return {"bookmark": "fixture-bookmark"}
        assert (method, endpoint) == ("POST", "/query")
        self.batches += 1
        if self.failure == "denied":
            raise release.ApiRejected()
        with self.cx:
            self.cx.execute("BEGIN")
            for index, item in enumerate(body["batch"]):
                self.cx.execute(item["sql"])
                if self.failure == "rollback" and index == 4:
                    raise RuntimeError("interrupted batch")
        if self.failure == "lost":
            raise TimeoutError()
        return [{"success": True} for _ in body["batch"]]


class MigrationTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.state = Path(tmp.name)
        self.db = Database()
        self.addCleanup(self.db.cx.close)
        self.revision = self.enter(patch.object(release, "check_revision"))
        self.backup = self.enter(patch.object(release, "backup", return_value="fixture-archive"))

    def enter(self, context):
        value = context.start()
        self.addCleanup(context.stop)
        return value

    def run_release(self):
        release.migrate(self.db, self.state, self.state, sha)

    def test_apply_and_repeat(self):
        self.run_release()
        self.run_release()
        self.assertEqual(self.db.batches, 1)
        self.assertEqual(self.backup.call_count, 1)
        self.assertEqual([r[0] for r in self.db.execute("SELECT name FROM d1_migrations ORDER BY id")], list(release.planner.RELEASE))
        self.assertEqual(self.db.execute("SELECT id FROM customers").fetchall(), [(37,)])
        self.assertEqual(json.loads((self.state/"applied.json").read_text())["pre_ddl_bookmark"], "fixture-bookmark")

    def test_backup_failure(self):
        self.backup.side_effect = ValueError("backup failed")
        with self.assertRaises(ValueError):
            self.run_release()
        self.assertEqual(self.db.batches, 0)

    def test_moved_main(self):
        self.revision.side_effect = [None, ValueError("main moved")]
        with self.assertRaises(ValueError):
            self.run_release()
        self.assertEqual(self.db.batches, 0)

    def test_schema_drift(self):
        self.db.execute("CREATE TABLE collector_hosts(id TEXT)")
        with self.assertRaisesRegex(ValueError, "differs"):
            self.run_release()
        self.assertEqual(self.db.batches, 0)

    def test_ambiguous_failure_holds(self):
        self.db.failure = "rollback"
        with self.assertRaises(RuntimeError):
            self.run_release()
        self.assertEqual(self.db.execute("SELECT count(*) FROM d1_migrations").fetchone(), (0,))
        self.assertIsNone(self.db.execute("SELECT 1 FROM sqlite_schema WHERE name='staff_auth_session_records'").fetchone())
        with self.assertRaisesRegex(RuntimeError, "reconciliation"):
            self.run_release()
        self.assertEqual(self.db.batches, 1)

    def test_response_lost_after_commit(self):
        self.db.failure = "lost"
        with self.assertRaises(TimeoutError):
            self.run_release()
        self.run_release()
        self.assertEqual(self.db.batches, 1)
        self.assertFalse((self.state/"submitting.json").exists())

    def test_permission_denial_avoids_repeated_exports(self):
        self.db.failure = "denied"
        for _ in range(2):
            with self.assertRaises(release.ApiRejected):
                self.run_release()
        self.assertEqual(self.db.batches, 1)
        self.assertEqual(self.backup.call_count, 1)
        self.db.cfg["d1_token"] = "replacement"
        self.db.failure = None
        self.run_release()
        self.assertEqual(self.db.batches, 2)


@unittest.skipUnless(os.name == "posix", "uses the Linux host GnuPG and vault")
class EncryptedRestoreTest(unittest.TestCase):
    def test_export_restore_rehearse_twice(self):
        db = Database()
        self.addCleanup(db.cx.close)
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            (directory/"backup-key").write_bytes(b"a" * 64)
            vault = release.load_module("vault_fixture", release.scripts/"mikrotik/collector-vault.py")
            def export_fixture(config, dump):
                dump.write_text("\n".join(db.cx.iterdump()), encoding="utf-8")
                return "export-fixture"
            with patch.object(release, "load_module", return_value=vault), patch.object(vault, "download_sql", export_fixture):
                name = release.backup(db, directory, directory, sha, release.planner.plan_statements(db))
            archive = directory/name
            receipt = json.loads((archive/"receipt.json").read_text())
            self.assertEqual(receipt["restore"]["tables"]["customers"], 1)
            self.assertEqual(receipt["ciphertext_sha256"], vault.hash_file(archive/"database.sql.gpg"))
            self.assertEqual({p.name for p in archive.iterdir()}, {"database.sql.gpg", "receipt.json"})
            self.assertEqual(db.execute("SELECT count(*) FROM d1_migrations").fetchone(), (0,))


if __name__ == "__main__":
    unittest.main()

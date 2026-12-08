"""Real receiver history requests against isolated, producer-built SQLite archives."""
import concurrent.futures
import hashlib
import hmac
import http.client
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
from contextlib import closing
from unittest.mock import patch
from uuid import uuid4


class HistoryRuntimeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.code = tempfile.TemporaryDirectory()
        cls.app = Path(cls.code.name) / "app"
        cls.app.mkdir()
        (cls.app / "recovery").mkdir()
        source = Path(__file__).resolve().parent
        for name in ("receiver.py", "history.py", "history_series.py"):
            shutil.copyfile(source / "app" / name, cls.app / name)
        for name in ("module_stage.py", "module_reconcile.py", "module_plan.py", "snapshot.py"):
            shutil.copyfile(source.parent / "disaster-recovery" / name, cls.app / "recovery" / name)
        spec = importlib.util.spec_from_file_location("history_runtime_fixture", cls.app / "history.py")
        cls.history = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.history)
        cls.stage, cls.reconcile = cls.history.helpers()
        with patch.dict(os.environ, {"COLLECTOR_TOKEN": "fixture-ingestion-token"}):
            spec = importlib.util.spec_from_file_location("history_receiver_fixture", cls.app / "receiver.py")
            cls.receiver = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(cls.receiver)

    @classmethod
    def tearDownClass(cls):
        cls.receiver.HISTORY_SERVICE = None
        for name in ("module_stage", "module_reconcile"):
            module = sys.modules.get(name)
            if module and Path(module.__file__).parent == cls.app / "recovery":
                del sys.modules[name]
        if str(cls.app / "recovery") in sys.path:
            sys.path.remove(str(cls.app / "recovery"))
        cls.code.cleanup()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.archive = self.root / "archive"
        self.runtime = self.root / "runtime"
        self.archive.mkdir(mode=0o700)
        self.runtime.mkdir(mode=0o700)
        self.source = self.root / "source.sqlite"
        target = "custom_" + "a"*24
        with closing(sqlite3.connect(self.source)) as db:
            db.executescript("""
                CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,secret TEXT);
                INSERT INTO network_ingest_routers VALUES(1,'not authorization'),(2,'not authorization');
                CREATE TABLE network_ping_targets(target_key TEXT PRIMARY KEY NOT NULL);
                CREATE TABLE customers(id INTEGER PRIMARY KEY,billing_history TEXT);
                INSERT INTO customers VALUES(1,'preserve');
                CREATE TABLE network_traffic_samples(
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id) ON DELETE CASCADE,
                  event_id TEXT NOT NULL,interface_name TEXT NOT NULL,
                  rx_bps REAL NOT NULL CHECK(rx_bps>=0),tx_bps REAL NOT NULL CHECK(tx_bps>=0),
                  source_timestamp TEXT NOT NULL,received_at TEXT NOT NULL,UNIQUE(router_id,event_id));
                CREATE INDEX idx_traffic_time ON network_traffic_samples(router_id,source_timestamp);
                INSERT INTO network_traffic_samples VALUES
                  (1,1,'g1','wan',10,20,'2026-12-07T18:00:00Z','2026-12-07T18:00:01Z'),
                  (2,2,'g2','wan',999,999,'2026-12-07T18:00:00Z','2026-12-07T18:00:01Z'),
                  (7,1,'g7','wan',90,180,'2026-12-07T19:00:00Z','2026-12-07T19:00:01Z');
                UPDATE sqlite_sequence SET seq=10 WHERE name='network_traffic_samples';
            """)
            db.execute("INSERT INTO network_ping_targets VALUES(?)", (target,))
            for family, table in (("router_ping", "network_router_ping_samples"),
                                  ("custom_ping", "network_custom_ping_samples")):
                reference = " REFERENCES network_ping_targets(target_key)" if family == "custom_ping" else ""
                db.execute("CREATE TABLE " + table + """(
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id) ON DELETE CASCADE,
                  event_id TEXT NOT NULL,target_key TEXT NOT NULL""" + reference + """,
                  target_label TEXT NOT NULL,target_address TEXT,status TEXT NOT NULL,
                  latency_ms REAL,packet_loss REAL,source_timestamp TEXT NOT NULL,received_at TEXT NOT NULL,
                  raw_payload TEXT,source_ip TEXT,destination_ip TEXT,wan_interface TEXT,gateway_ip TEXT,
                  UNIQUE(router_id,event_id))""")
                db.execute("CREATE INDEX idx_" + table + "_time ON " + table + "(router_id,source_timestamp)")
                custom = family == "custom_ping"
                for ident, router, loss in ((1, 1, 50 if custom else 10), (4, 2 if custom else 1, 100 if custom else 30)):
                    db.execute("INSERT INTO " + table + " VALUES(" + ",".join("?" for _ in range(16)) + ")",
                               (ident, router, family+str(ident), target if custom else "google",
                                "বাংলা target" if custom else "Google", "1.1.1.1", "online", 2.5, loss,
                                "2026-12-07T19:00:00Z" if ident == 4 else "2026-12-07T18:00:00Z",
                                "2026-12-07T19:00:01Z", '{"original":"retain"}',
                                "10.0.0.1", "1.1.1.1", "wan", "10.0.0.254"))
            db.commit()
        self.source.chmod(0o600)
        source_hash = self.stage.file_hash(self.source)
        ping = self.stage.stage_ping_history(self.source, self.archive / "ping-history.sqlite",
                                            {table: 1 for table in self.stage.PING_TABLES}, source_hash)
        graph = self.stage.stage_graph_history(self.source, self.archive / "graph-history.sqlite",
                                               {"network_traffic_samples": 2}, source_hash)
        self.key = b"fixture-only-independent-history-key-123456789"
        self.key_file = self.root / "history.key"
        self.key_file.write_bytes(self.key + b"\n")
        self.key_file.chmod(0o600)
        self.config = {"version": 1, "tenant_id": "fixture-tenant", "source_db_id": "fixture-source",
                       "source_sha256": source_hash, "archive_dir": str(self.archive),
                       "runtime_dir": str(self.runtime), "hmac_key_file": str(self.key_file),
                       "ping_archive_sha256": ping["archive_sha256"], "graph_archive_sha256": graph["archive_sha256"],
                       "initialize_empty_tail": True}
        self.config_file = self.root / "history.json"
        self.save_config()
        self.now = int(time.time())
        self.store = self.history.HistoryStore(self.config_file, clock=lambda: self.now)
        self.receiver.HISTORY_SERVICE = self.store
        self.receiver.HISTORY_MODULE = self.history

    def tearDown(self):
        active = self.receiver.HISTORY_SERVICE
        if active is not None and active is not self.store:
            active.close()
        self.receiver.HISTORY_SERVICE = None
        self.store.close()
        self.temp.cleanup()

    def save_config(self):
        self.config_file.write_text(json.dumps(self.config))
        self.config_file.chmod(0o600)

    def request(self, operation, **fields):
        return {"version": 1, "operation": operation, "tenant_id": self.config["tenant_id"],
                "source_db_id": self.config["source_db_id"], **fields}

    def signed(self, body, timestamp=None, nonce=None):
        raw = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
        stamp, nonce = str(self.now if timestamp is None else timestamp), nonce or str(uuid4())
        signed = stamp.encode() + b"\n" + nonce.encode() + b"\nPOST\n/history/v1\n" + raw
        return raw, stamp, nonce, hmac.new(self.key, signed, hashlib.sha256).hexdigest()

    def call(self, request):
        return self.store.execute(*self.signed(request))

    def window(self, family):
        table = self.history.FAMILIES[family][0]
        cutoff = 2 if family == "traffic" else 1
        with closing(sqlite3.connect(self.source)) as db:
            db.row_factory = sqlite3.Row
            rows = [dict(row) for row in db.execute("SELECT * FROM " + table + " WHERE id>? ORDER BY id", (cutoff,))]
            sequence = db.execute("SELECT seq FROM sqlite_sequence WHERE name=?", (table,)).fetchone()[0]
        return self.request("publish_window", family=family, after_id=cutoff, through_id=rows[-1]["id"],
                            source_sequence=sequence, rows=rows)

    def graph(self, minimum=7):
        return self.request("btrc_daily", router_id=1, interface="wan",
                            from_date="2026-12-08", to_date="2026-12-08", minimum_through_id=minimum)

    def packet(self):
        return self.request("packet_loss", router_ids=[1], router_id=0, target="",
                            from_ms=1796666400000, to_ms=1796666400000, limit=100, offset=0,
                            minimum_through_ids={"network_router_ping_samples": 4, "network_custom_ping_samples": 4})

    def assert_error(self, code, request):
        with self.assertRaises(self.history.HistoryError) as captured:
            self.call(request)
        self.assertEqual(captured.exception.code, code)

    def test_archive_bootstrap_is_not_claimed_current_and_publish_is_visible(self):
        before = {path: self.stage.file_hash(path) for path in (self.source, *self.store.archives.values())}
        self.assert_error("history_not_caught_up", self.graph())
        result = self.call(self.window("traffic"))
        self.assertFalse(result["duplicate"])
        self.assertEqual(result["accepted_rows"], 1)
        graph = self.call(self.graph())
        self.assertEqual(graph["coverage"], {"through_id": 7, "source_sequence": 10, "row_count": 3})
        self.assertEqual(len(graph["rows"]), 1)
        self.assertEqual((graph["rows"][0]["samples"], graph["rows"][0]["average_rx_bps"],
                          graph["rows"][0]["average_tx_bps"]), (2, 50, 100))
        self.assertEqual(before, {path: self.stage.file_hash(path) for path in before})
        with closing(sqlite3.connect(self.store.tail)) as db:
            self.assertFalse(db.execute("SELECT 1 FROM sqlite_schema WHERE name='customers'").fetchone())
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_publisher_status_binds_source_prefixes_and_committed_cursor(self):
        body = self.request("publisher_status")
        status = self.call(body)
        self.assertEqual(status["source_sha256"], self.config["source_sha256"])
        self.assertEqual(status["archive_sha256"], {kind: self.config[kind+"_archive_sha256"] for kind in ("ping", "graph")})
        table = "network_traffic_samples"
        prefix = status["prefixes"][table]
        self.assertEqual((prefix["through_id"], prefix["row_count"], prefix["source_sequence"]), (2, 2, 10))
        self.assertEqual(prefix["row_sha256"], self.store.info[table]["row_sha256"])
        self.assertEqual(prefix["columns"], self.store.info[table]["columns"])
        with closing(sqlite3.connect(self.source)) as db:
            self.assertEqual(prefix["table_sql"], db.execute("SELECT sql FROM sqlite_schema WHERE name=?", (table,)).fetchone()[0])
        self.call(self.window("traffic"))
        self.assertEqual(self.call(body)["coverage"][table], {"through_id": 7, "row_count": 3, "source_sequence": 10})
        self.assert_error("invalid_history_request", body | {"table": "customers"})
        self.assert_error("history_scope_mismatch", body | {"source_db_id": "other"})

    def test_ping_families_keep_independent_ids_and_current_scope(self):
        for family in ("router_ping", "custom_ping"):
            self.call(self.window(family))
        packet = self.call(self.packet())
        report = packet["report"]
        self.assertEqual(report["total"], 3)
        self.assertEqual(sorted(row["id"] for row in report["rows"]), [1, 1, 4])
        self.assertTrue(all(row["router_id"] == 1 for row in report["rows"]))
        self.assertEqual(sum(row["incidents"] for row in report["summary"]), 3)
        self.assertEqual(sum(row["samples"] for row in report["hourly"]), 3)
        self.assertTrue(all("raw_payload" not in row for row in report["rows"]))
        self.assertEqual(packet["coverage"]["network_custom_ping_samples"]["row_count"], 2)

    def test_identical_retry_uses_new_nonce_and_does_not_duplicate(self):
        body = self.window("traffic")
        signed = self.signed(body)
        first = self.store.execute(*signed)
        with self.assertRaises(self.history.HistoryError) as replay:
            self.store.execute(*signed)
        self.assertEqual((replay.exception.status, replay.exception.code), (409, "history_replay"))
        second = self.call(body)
        self.assertTrue(second["duplicate"])
        self.assertEqual(second["coverage"], first["coverage"])

    def test_conflicting_retry_and_prefix_event_replay_are_rejected(self):
        body = self.window("traffic")
        original = json.loads(json.dumps(body))
        self.call(body)
        body["rows"][0]["rx_bps"] = 91
        self.assert_error("history_window_conflict", body)
        body = original | {"after_id": 7, "through_id": 11, "source_sequence": 11,
                           "rows": [original["rows"][0] | {"id": 11, "event_id": "g1"}]}
        self.assert_error("history_event_conflict", body)
        self.assertEqual(self.call(self.graph())["coverage"]["row_count"], 3)

    def test_atomic_failure_before_state_commit_rolls_back_rows(self):
        original_save = self.store._save_state
        with patch.object(self.store, "_save_state", side_effect=OSError("fixture interruption")):
            with self.assertRaises(OSError):
                self.call(self.window("traffic"))
        self.assert_error("history_not_caught_up", self.graph())
        self.store._save_state = original_save
        self.assertFalse(self.call(self.window("traffic"))["duplicate"])

    def test_restart_retains_committed_window_and_replay_ledger(self):
        signed = self.signed(self.window("traffic"))
        self.store.execute(*signed)
        self.store.close()
        self.store = self.history.HistoryStore(self.config_file, clock=lambda: self.now)
        self.receiver.HISTORY_SERVICE = self.store
        with self.assertRaises(self.history.HistoryError) as replay:
            self.store.execute(*signed)
        self.assertEqual(replay.exception.code, "history_replay")
        self.assertTrue(self.call(self.window("traffic"))["duplicate"])
        self.assertEqual(self.call(self.graph())["rows"][0]["samples"], 2)

    def test_simultaneous_identical_windows_have_one_publisher(self):
        body = self.window("traffic")
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(lambda _index: self.call(body), (1, 2)))
        self.assertEqual(sorted(result["duplicate"] for result in results), [False, True])

    def test_wrong_scope_path_sql_and_incomplete_window_fail(self):
        for extra in ({"tenant_id": "other"}, {"source_db_id": "other"}):
            self.assert_error("history_scope_mismatch", self.graph(2) | extra)
        self.assert_error("invalid_history_request", self.graph(2) | {"sql": "SELECT * FROM customers"})
        self.assert_error("invalid_history_request", self.graph(2) | {"path": "/etc/passwd"})
        body = self.window("traffic")
        self.assert_error("invalid_history_window", body | {"rows": []})
        self.assert_error("history_window_conflict", body | {"after_id": 3})
        self.assert_error("invalid_history_row", body | {"rows": [body["rows"][0] | {"id": True}]})

    def test_bad_signature_stale_and_duplicate_json_cannot_publish(self):
        raw, stamp, nonce, signature = self.signed(self.window("traffic"))
        for signed in ((raw, stamp, nonce, "0"*64), self.signed(self.window("traffic"), timestamp=self.now-61),
                       self.signed(self.window("traffic"), timestamp=self.now+61)):
            with self.assertRaises(self.history.HistoryError) as error:
                self.store.execute(*signed)
            self.assertEqual(error.exception.status, 401)
        with self.assertRaises(self.history.HistoryError) as duplicate:
            self.store.execute(*self.signed(b'{"version":1,"version":1}'))
        self.assertEqual(duplicate.exception.status, 400)
        self.assert_error("history_not_caught_up", self.graph())

    def test_prefix_and_authenticated_tail_tampering_fail_closed(self):
        self.call(self.window("traffic"))
        with closing(sqlite3.connect(self.store.tail)) as db:
            with db:
                db.execute("UPDATE network_traffic_samples SET rx_bps=91 WHERE id=7")
        self.assert_error("history_tail_mismatch", self.graph())
        self.store.close()
        with self.assertRaises(self.history.HistoryError):
            self.history.HistoryStore(self.config_file, clock=lambda: self.now)

    def test_expired_nonce_capacity_is_reclaimed_and_bound_is_enforced(self):
        with closing(sqlite3.connect(self.store.auth)) as db:
            db.executemany("INSERT INTO history_nonces VALUES(?,?)",
                           [(str(uuid4()), self.now-1) for _ in range(self.history.MAX_NONCES)])
            db.commit()
        self.call(self.graph(2))
        with closing(sqlite3.connect(self.store.auth)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM history_nonces").fetchone()[0], 1)
            db.executemany("INSERT INTO history_nonces VALUES(?,?)",
                           [(str(uuid4()), self.now+60) for _ in range(self.history.MAX_NONCES-1)])
            db.commit()
        self.assert_error("history_request_capacity", self.graph(2))

    def test_no_implicit_new_tail_or_nonprivate_configuration(self):
        self.store.close()
        other = self.root / "other-runtime"
        other.mkdir(mode=0o700)
        self.config["runtime_dir"] = str(other)
        self.config["initialize_empty_tail"] = False
        self.save_config()
        with self.assertRaises(self.history.HistoryError):
            self.history.HistoryStore(self.config_file)
        self.assertFalse((other / "tail.sqlite").exists())
        self.config_file.chmod(0o644)
        with self.assertRaises(self.history.HistoryError):
            self.history.HistoryStore(self.config_file)

    def test_cold_bad_auth_never_initializes_store_or_creates_history_files(self):
        self.store.close()
        cold = self.root / "cold-runtime"
        cold.mkdir(mode=0o700)
        self.config["runtime_dir"] = str(cold)
        self.save_config()
        self.receiver.HISTORY_SERVICE = None
        self.receiver.HISTORY_MODULE = self.history
        raw, stamp, nonce, _signature = self.signed(self.window("traffic"))
        invalid = [(raw, stamp, nonce, "0" * 64),
                   self.signed(self.window("traffic"), timestamp=self.now - 61)]
        with patch.dict(os.environ, {"HISTORY_CONFIG": str(self.config_file)}):
            with patch.object(self.history, "HistoryStore") as constructor:
                for signed in invalid:
                    with self.assertRaises(self.history.HistoryError) as captured:
                        self.receiver.configured_history(*signed)
                    self.assertEqual(captured.exception.status, 401)
                constructor.assert_not_called()
        self.assertIsNone(self.receiver.HISTORY_SERVICE)
        self.assertEqual(list(cold.iterdir()), [])

    def test_http_disabled_by_default_and_real_signed_operation(self):
        receiver = self.receiver
        class QuietHandler(receiver.Handler):
            def log_message(self, *_args):
                pass
        server = receiver.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        def post(body, invalid_signature=False):
            raw, timestamp, nonce, signature = self.signed(body)
            if invalid_signature:
                signature = "0" * 64
            connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=10)
            try:
                connection.request("POST", "/history/v1", raw, {
                    "Content-Type": "application/json", "X-Jupiter-History-Timestamp": timestamp,
                    "X-Jupiter-History-Nonce": nonce, "X-Jupiter-History-Signature": signature})
                response = connection.getresponse()
                return response.status, json.loads(response.read())
            finally:
                connection.close()
        try:
            with patch.dict(os.environ, {}, clear=False):
                os.environ.pop("HISTORY_CONFIG", None)
                self.assertEqual(post(self.graph(2)), (503, {"success": False, "error": "history_disabled"}))
            # Exercise the actual lazy module/config loader used by the receiver,
            # including reacquiring the exclusive publisher lock after restart.
            self.store.close()
            receiver.HISTORY_SERVICE = None
            receiver.HISTORY_MODULE = None
            with patch.dict(os.environ, {"HISTORY_CONFIG": str(self.config_file)}):
                self.assertEqual(post(self.window("traffic"), invalid_signature=True),
                                 (401, {"success": False, "error": "history_authentication_failed"}))
                self.assertIsNone(receiver.HISTORY_SERVICE)
                self.assertEqual(post(self.window("traffic"))[0], 200)
                status, report = post(self.graph())
                self.assertEqual(status, 200)
                self.assertEqual(report["rows"][0]["samples"], 2)
                self.assertNotIn(str(self.root), json.dumps(report))
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


if __name__ == "__main__":
    unittest.main()

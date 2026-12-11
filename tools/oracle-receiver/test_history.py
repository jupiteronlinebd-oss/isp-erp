"""Real receiver history requests against isolated, producer-built SQLite archives."""
import concurrent.futures
import hashlib
import hmac
import http.client
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
from contextlib import closing, contextmanager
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
        for name in ("receiver.py", "history.py", "history_series.py", "history_live.py"):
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
                  source_timestamp TEXT NOT NULL,received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(router_id,event_id));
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
                  latency_ms REAL,packet_loss REAL,source_timestamp TEXT NOT NULL,received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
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

    def gateway_fixture(self):
        # Reuse the real producers for a separate synthetic generation whose
        # first gateway observation is in the pinned prefix and the rest in tail.
        self.store.close()
        with closing(sqlite3.connect(self.source)) as db:
            db.execute("ALTER TABLE network_ingest_routers ADD COLUMN is_active INTEGER DEFAULT 1")
            db.execute("UPDATE network_router_ping_samples SET target_key='gateway',target_label='Gateway',"
                       "source_timestamp=?,latency_ms=10,packet_loss=0 WHERE id=1", ("2026-12-07T00:00:00Z",))
            db.execute("UPDATE network_router_ping_samples SET target_key='gateway',target_label='Gateway',"
                       "source_timestamp=?,status='offline',latency_ms=999,packet_loss=100 WHERE id=4",
                       ("2026-12-07T12:00:00Z",))
            for ident, router, target, label, stamp, status, latency, loss in (
                (5, 1, "gateway", "Gateway", "2026-12-08T00:00:00.999Z", "online", 30, None),
                (6, 1, "gateway", "Other gateway", "2026-12-07T23:00:00Z", "offline", None, None),
                (7, 2, "gateway", "Foreign", "2026-12-07T23:00:00Z", "online", 999, 50),
                (8, 1, "google", "Wrong target", "2026-12-07T23:00:00Z", "online", 999, 50),
                (9, 1, "gateway", "Gateway", "2026-12-06T23:59:59Z", "online", 999, 50),
                (10, 1, "gateway", "Gateway", "2026-12-08T00:00:01Z", "online", 999, 50),
                (11, 1, "gateway", "Gateway", "2026-12-07T06:00:00+06:00", "online", 20, 20),
                (12, 1, "gateway", "Gateway", "2026-12-07T21:00:00Z", "offline", None, None),
            ):
                db.execute("INSERT INTO network_router_ping_samples "
                           "(id,router_id,event_id,target_key,target_label,status,latency_ms,packet_loss,"
                           "source_timestamp,received_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                           (ident, router, "gateway" + str(ident), target, label, status, latency, loss,
                            stamp, "2026-12-08T00:01:00Z"))
            db.commit()
        archive, runtime = self.root / "gateway-archive", self.root / "gateway-runtime"
        archive.mkdir(mode=0o700)
        runtime.mkdir(mode=0o700)
        source_hash = self.stage.file_hash(self.source)
        ping = self.stage.stage_ping_history(self.source, archive / "ping-history.sqlite",
                                            {table: 1 for table in self.stage.PING_TABLES}, source_hash)
        graph = self.stage.stage_graph_history(self.source, archive / "graph-history.sqlite",
                                               {"network_traffic_samples": 2}, source_hash)
        self.config.update(source_sha256=source_hash, archive_dir=str(archive), runtime_dir=str(runtime),
                           ping_archive_sha256=ping["archive_sha256"], graph_archive_sha256=graph["archive_sha256"])
        self.save_config()
        self.store = self.history.HistoryStore(self.config_file, clock=lambda: self.now)
        self.receiver.HISTORY_SERVICE = self.store
        return self.request("gateway_sla", router_ids=[1], minimum_through_id=12,
                            as_of_ms=1796688000000)

    def test_gateway_sla_matches_actual_loader_sql_across_prefix_tail_and_time_boundaries(self):
        request = self.gateway_fixture()
        self.assert_error("history_not_caught_up", request)
        self.call(self.window("router_ping"))
        pins = {path: self.stage.file_hash(path) for path in (self.source, self.store.tail, *self.store.archives.values())}
        report = self.call(request)
        path = Path(__file__).resolve().parents[2] / "app/routes/settings.upstream-failover.tsx"
        original = re.search(r"SELECT s.router_id,s.target_label,COUNT\(\*\) samples,.*?ORDER BY s.router_id",
                             path.read_text(), re.S).group()
        original = original.replace("'now'", "'2026-12-08T00:00:00Z'")
        with closing(sqlite3.connect(self.source)) as db:
            db.row_factory = sqlite3.Row
            expected = [dict(row) for row in db.execute(original) if row["router_id"] == 1]
        self.assertEqual(report["rows"], expected)
        self.assertEqual(expected[0]["samples"], 5)
        self.assertEqual(expected[0]["availability"], 60.0)
        self.assertEqual(expected[0]["latency"], 20.0)
        self.assertEqual(expected[0]["loss"], 40.0)
        self.assertEqual(expected[1]["latency"], None)
        self.assertEqual(expected[1]["loss"], None)
        self.assertEqual(report["coverage"]["through_id"], 12)
        self.assertEqual(pins, {path: self.stage.file_hash(path) for path in pins})

    def test_gateway_sla_rejects_invalid_signed_scope_and_minimum_coverage(self):
        request = self.gateway_fixture()
        self.call(self.window("router_ping"))
        for field, value in (("router_ids", []), ("router_ids", [1, 1]), ("router_ids", [True]),
                             ("router_ids", [0]), ("as_of_ms", -1), ("as_of_ms", 1.5),
                             ("minimum_through_id", -1), ("as_of_ms", 8_000_000_000_000_001)):
            with self.subTest(field=field, value=value):
                self.assert_error("invalid_history_query", request | {field: value})
        self.assert_error("invalid_history_request", request | {"extra": "untrusted"})
        self.assert_error("history_scope_mismatch", request | {"tenant_id": "another-installation"})
        self.assert_error("history_not_caught_up", request | {"minimum_through_id": 13})
        self.assertEqual(self.call(request | {"router_ids": [999]})["rows"], [])

    def target_observation_fixture(self):
        self.store.close()
        target_key = "custom_" + "a"*24
        with closing(sqlite3.connect(self.source)) as db:
            db.executescript("""
              ALTER TABLE network_ingest_routers ADD COLUMN is_active INTEGER DEFAULT 1;
              ALTER TABLE network_ping_targets ADD COLUMN id INTEGER;
              ALTER TABLE network_ping_targets ADD COLUMN address TEXT;
              ALTER TABLE network_ping_targets ADD COLUMN is_enabled INTEGER;
              ALTER TABLE network_ping_targets ADD COLUMN updated_at TEXT;
              UPDATE network_ping_targets SET id=1,address='example.com',is_enabled=1,updated_at='2026-12-07 18:00:00';
              UPDATE network_custom_ping_samples SET received_at='2026-12-07 18:00:00',target_address='example.com';
            """)
            db.execute("UPDATE network_custom_ping_samples SET raw_payload=? WHERE id=1",
                       (json.dumps({"target_address": " EXAMPLE.COM "}),))
            db.execute("UPDATE network_custom_ping_samples SET raw_payload=? WHERE id=4",
                       (json.dumps({"configured_address": "old.example.com", "target_address": "example.com"}),))
            db.execute("INSERT INTO network_ping_targets VALUES(?,?,?,?,?)",
                       ("custom_" + "b"*24, 2, "disabled.example.com", 0, "2026-12-07 18:00:00"))
            db.commit()
        archive, runtime = self.root / "observation-archive", self.root / "observation-runtime"
        archive.mkdir(mode=0o700)
        runtime.mkdir(mode=0o700)
        source_hash = self.stage.file_hash(self.source)
        ping = self.stage.stage_ping_history(self.source, archive / "ping-history.sqlite",
                                            {table: 1 for table in self.stage.PING_TABLES}, source_hash)
        graph = self.stage.stage_graph_history(self.source, archive / "graph-history.sqlite",
                                               {"network_traffic_samples": 2}, source_hash)
        self.config.update(source_sha256=source_hash, archive_dir=str(archive), runtime_dir=str(runtime),
                           ping_archive_sha256=ping["archive_sha256"], graph_archive_sha256=graph["archive_sha256"])
        self.save_config()
        self.store = self.history.HistoryStore(self.config_file, clock=lambda: self.now)
        self.receiver.HISTORY_SERVICE = self.store
        return self.request("ping_target_observations", router_ids=[1, 2], minimum_through_id=4, targets=[
            {"id": 2, "target_key": "custom_" + "b"*24, "address": "disabled.example.com", "is_enabled": 0,
             "updated_at": "2026-12-07 18:00:00", "server_revision": 2, "sample_after_id": 0},
            {"id": 1, "target_key": target_key, "address": "example.com", "is_enabled": 1,
             "updated_at": "2026-12-07 18:00:00", "server_revision": 1, "sample_after_id": 0},
        ])

    def test_ping_target_observations_match_actual_worker_predicate_without_configuration_ack(self):
        request = self.target_observation_fixture()
        self.assert_error("history_not_caught_up", request)
        self.call(self.window("custom_ping"))
        path = Path(__file__).resolve().parents[2] / "workers/app.ts"
        predicate = re.search(r"const allRouterPingDestinationObserved = `(.*?)`;", path.read_text(), re.S).group(1)
        def compare():
            report = self.call(request)
            with closing(sqlite3.connect(self.source)) as db:
                rows = db.execute("""WITH targets AS (
                  SELECT CAST(key AS INTEGER) ordinal,json_extract(value,'$.id') id,
                    json_extract(value,'$.target_key') target_key,json_extract(value,'$.address') address,
                    json_extract(value,'$.is_enabled') is_enabled,json_extract(value,'$.server_revision') server_revision,
                    json_extract(value,'$.sample_after_id') sample_after_id FROM json_each(?)),
                  routers AS (SELECT CAST(value AS INTEGER) id FROM json_each(?))
                  SELECT t.id,t.server_revision,""" + predicate + " FROM targets t ORDER BY t.ordinal",
                  (json.dumps(request["targets"]), json.dumps(request["router_ids"]), request["minimum_through_id"])).fetchall()
            self.assertEqual(report["observations"], [{"target_id": row[0], "server_revision": row[1],
                                                      "destination_observed": bool(row[2])} for row in rows])
            self.assertIs(report["configuration_acknowledged"], False)
            return report["observations"][1]["destination_observed"]
        self.assertFalse(compare(), "One router's prefix observation does not cover the other router")
        with closing(sqlite3.connect(self.source)) as db:
            db.execute("INSERT INTO network_custom_ping_samples SELECT 5,router_id,'observed5',target_key,target_label,"
                       "'different.example.com',status,latency_ms,packet_loss,source_timestamp,received_at,?,"
                       "source_ip,destination_ip,wan_interface,gateway_ip FROM network_custom_ping_samples WHERE id=4",
                       (json.dumps({"configured_address": "example.com", "target_address": "different.example.com"}),))
            db.commit()
            db.row_factory = sqlite3.Row
            row = dict(db.execute("SELECT * FROM network_custom_ping_samples WHERE id=5").fetchone())
        published = self.request("publish_window", family="custom_ping", after_id=4, through_id=5,
                                 source_sequence=5, rows=[row])
        self.call(published)
        request["minimum_through_id"] = 5
        self.assertTrue(compare(), "Configured address takes precedence over the raw destination field")
        # Same-second A -> B -> A is supplied with a new audited server revision
        # and current source fence. No timestamp or old sample can revive it.
        request["targets"][1].update(address="new.example.com", server_revision=3, sample_after_id=5)
        self.assertFalse(compare())
        request["targets"][1].update(address="example.com", server_revision=4)
        self.assertFalse(compare())
        self.call(published)
        self.assertFalse(compare(), "An idempotent publisher replay cannot advance the source fence")
        # A delayed payload still has old source/receipt timestamps. Its newly
        # accepted ID can establish destination observation, never a config ACK.
        with closing(sqlite3.connect(self.source)) as db:
            for ident, router in ((6, 1), (7, 2)):
                db.execute("INSERT INTO network_custom_ping_samples SELECT ?,?,? ,target_key,target_label,target_address,"
                           "status,latency_ms,packet_loss,source_timestamp,received_at,raw_payload,source_ip,"
                           "destination_ip,wan_interface,gateway_ip FROM network_custom_ping_samples WHERE id=5",
                           (ident, router, "delayed"+str(ident)))
            db.commit()
            db.row_factory = sqlite3.Row
            rows = [dict(row) for row in db.execute("SELECT * FROM network_custom_ping_samples WHERE id>5 ORDER BY id")]
        self.call(self.request("publish_window", family="custom_ping", after_id=5, through_id=7, source_sequence=7, rows=rows))
        request["minimum_through_id"] = 7
        self.assertTrue(compare())
        pins = {path: self.stage.file_hash(path) for path in (self.store.tail, *self.store.archives.values())}
        self.assertFalse(self.call(request | {"router_ids": [1, 2, 3]})["observations"][1]["destination_observed"])
        for change in ({"server_revision": 5, "sample_after_id": 7}, {"server_revision": 6, "sample_after_id": 100},
                       {"address": "new.example.com"}, {"is_enabled": 0}, {"server_revision": None, "sample_after_id": None}):
            targets = [request["targets"][0], request["targets"][1] | change]
            self.assertFalse(self.call(request | {"targets": targets})["observations"][1]["destination_observed"])
        self.assertEqual(pins, {path: self.stage.file_hash(path) for path in pins})
        self.assert_error("configuration_ack_unavailable", request | {"operation": "ping_target_acks"})

    def test_ping_target_observations_refuse_incomplete_or_invalid_signed_scope(self):
        request = self.target_observation_fixture()
        self.call(self.window("custom_ping"))
        for change in ({"router_ids": []}, {"router_ids": [1, 1]}, {"router_ids": [True]}, {"targets": []},
                       {"targets": [request["targets"][1], request["targets"][1]]},
                       {"targets": [request["targets"][1] | {"updated_at": "not-a-date"}]},
                       {"targets": [request["targets"][1] | {"address": " bad host "}]},
                       {"targets": [request["targets"][1] | {"is_enabled": True}]},
                       {"targets": [request["targets"][1] | {"server_revision": True}]},
                       {"targets": [request["targets"][1] | {"server_revision": None}]},
                       {"targets": [request["targets"][1] | {"sample_after_id": -1}]},
                       {"minimum_through_id": -1}):
            self.assert_error("invalid_history_query", request | change)
        self.assert_error("history_scope_mismatch", request | {"tenant_id": "other"})
        self.assert_error("history_not_caught_up", request | {"minimum_through_id": 5})
        self.assert_error("invalid_history_request", request | {"raw_payload": "never requested"})

    def assert_error(self, code, request):
        with self.assertRaises(self.history.HistoryError) as captured:
            self.call(request)
        self.assertEqual(captured.exception.code, code)

    def tail_snapshot(self):
        """Compare durable rows, sequences and authenticated coverage together."""
        with closing(sqlite3.connect(self.store.tail)) as db:
            return {
                "rows": {table: db.execute("SELECT * FROM " + table + " ORDER BY id").fetchall()
                         for table in self.store.info},
                "sequences": db.execute("SELECT name,seq FROM sqlite_sequence ORDER BY name").fetchall(),
                "state": db.execute("SELECT singleton,payload,mac FROM jupiter_history_state").fetchall(),
            }

    def nonce_exists(self, nonce):
        with closing(sqlite3.connect(self.store.auth)) as db:
            return db.execute("SELECT 1 FROM history_nonces WHERE nonce=?", (nonce,)).fetchone() is not None

    @contextmanager
    def history_http(self):
        receiver = self.receiver
        completed = {}
        completed_lock = threading.Lock()

        class QuietHandler(receiver.Handler):
            def log_message(self, *_args):
                pass

            def finish(self):
                try:
                    super().finish()
                finally:
                    # HTTP Content-Length can reach the caller before the
                    # handler releases HISTORY_ADMISSION in its finally block.
                    # Observe completion of this connection only; never wait
                    # for the global gate or retry an intentional busy reply.
                    with completed_lock:
                        done = completed.get(self.client_address)
                    if done is not None:
                        done.set()

        server = receiver.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        thread = threading.Thread(target=lambda: server.serve_forever(poll_interval=0.01), daemon=True)
        thread.start()
        def post(body, invalid_signature=False, *, signed=None):
            raw, timestamp, nonce, signature = self.signed(body) if signed is None else signed
            if invalid_signature:
                signature = "0" * 64
            connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=2)
            address = None
            done = threading.Event()
            try:
                connection.connect()
                address = connection.sock.getsockname()
                with completed_lock:
                    if address in completed:
                        raise AssertionError("Duplicate fixture connection")
                    completed[address] = done
                connection.request("POST", "/history/v1", raw, {
                    "Content-Type": "application/json", "X-Jupiter-History-Timestamp": timestamp,
                    "X-Jupiter-History-Nonce": nonce, "X-Jupiter-History-Signature": signature})
                response = connection.getresponse()
                result = response.status, json.loads(response.read())
                if not done.wait(2):
                    raise AssertionError("History fixture handler did not finish")
                return result
            finally:
                connection.close()
                if address is not None:
                    with completed_lock:
                        completed.pop(address, None)
        try:
            yield post
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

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
        self.call(self.request("publisher_status"))
        self.assertIsNotNone(self.store._state_cache)
        with patch.object(self.store, "_save_state", side_effect=OSError("fixture interruption")):
            with self.assertRaises(OSError):
                self.call(self.window("traffic"))
        self.assertIsNone(self.store._state_cache)
        with patch.object(self.store, "_state", wraps=self.store._state) as validation:
            self.call(self.request("publisher_status"))
            self.assertEqual(validation.call_count, 1)
        self.assert_error("history_not_caught_up", self.graph())
        self.store._save_state = original_save
        self.assertFalse(self.call(self.window("traffic"))["duplicate"])
        self.assertIsNone(self.store._state_cache)

    def test_restart_retains_committed_window_and_replay_ledger(self):
        signed = self.signed(self.window("traffic"))
        self.store.execute(*signed)
        self.call(self.request("publisher_status"))
        self.store.close()
        self.assertIsNone(self.store._state_cache)
        original_state = self.history.HistoryStore._state
        with patch.object(self.history.HistoryStore, "_state", autospec=True, side_effect=original_state) as validation:
            self.store = self.history.HistoryStore(self.config_file, clock=lambda: self.now)
            self.assertEqual(validation.call_count, 1)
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
        self.call(self.request("publisher_status"))
        self.assertIsNotNone(self.store._state_cache)
        with closing(sqlite3.connect(self.store.tail)) as db:
            with db:
                db.execute("UPDATE network_traffic_samples SET rx_bps=91 WHERE id=7")
        self.assert_error("history_tail_mismatch", self.graph())
        self.store.close()
        with self.assertRaises(self.history.HistoryError):
            self.history.HistoryStore(self.config_file, clock=lambda: self.now)

    def test_exact_tail_bytes_reuse_validation_but_still_hash_every_operation(self):
        self.call(self.window("traffic"))
        table = "network_traffic_samples"
        with patch.object(self.store, "_state", wraps=self.store._state) as validation, \
                patch.object(self.stage, "file_hash", wraps=self.stage.file_hash) as hashes:
            first = self.call(self.request("publisher_status"))
            first["coverage"][table]["row_count"] = -1
            second = self.call(self.request("publisher_status"))
            self.assertEqual(second["coverage"][table]["row_count"], 3)
            cached = self.store._validated_state()
            cached["tables"][table]["row_count"] = -1
            self.assertEqual(self.store._validated_state()["tables"][table]["row_count"], 1)
            self.assertEqual(validation.call_count, 1)
            paths = [call.args[0] for call in hashes.call_args_list]
            self.assertEqual(paths.count(self.store.tail), 8)
            for archive in self.store.archives.values():
                self.assertEqual(paths.count(archive), 2)

    def test_changed_file_bytes_force_full_validation_even_with_unchanged_mtime(self):
        self.call(self.window("traffic"))
        self.call(self.request("publisher_status"))
        before = self.store.tail.stat()
        with closing(sqlite3.connect(self.store.tail)) as db:
            # This unused header field does not invalidate the authenticated
            # history, but changing it still forbids reuse of the old digest.
            db.execute("PRAGMA user_version=17")
        os.utime(self.store.tail, ns=(before.st_atime_ns, before.st_mtime_ns))
        with patch.object(self.store, "_state", wraps=self.store._state) as validation:
            self.assertEqual(self.call(self.request("publisher_status"))["coverage"]["network_traffic_samples"]["row_count"], 3)
            self.assertEqual(validation.call_count, 1)
            self.call(self.request("publisher_status"))
            self.assertEqual(validation.call_count, 1)

    def test_cached_schema_and_authenticated_state_tampering_are_rejected(self):
        self.call(self.window("traffic"))
        original = self.store.tail.read_bytes()
        for mutation in ("schema", "signed_state"):
            with self.subTest(mutation=mutation):
                self.store.tail.write_bytes(original)
                self.call(self.request("publisher_status"))
                self.assertIsNotNone(self.store._state_cache)
                with closing(sqlite3.connect(self.store.tail)) as db:
                    with db:
                        if mutation == "schema":
                            db.execute("CREATE INDEX unexpected_history_index ON network_traffic_samples(event_id)")
                        else:
                            state = json.loads(db.execute("SELECT payload FROM jupiter_history_state").fetchone()[0])
                            state["tables"]["network_traffic_samples"]["row_count"] += 1
                            # A correct MAC alone must not bypass typed row and
                            # schema/FK validation when the file bytes changed.
                            self.store._save_state(db, state)
                with patch.object(self.store, "_state", wraps=self.store._state) as validation:
                    self.assert_error("history_tail_mismatch", self.request("publisher_status"))
                    self.assertEqual(validation.call_count, 1)
                self.assertIsNone(self.store._state_cache)

    def test_cached_state_still_requires_matching_post_read_tail_hash(self):
        self.call(self.request("publisher_status"))
        original_hash = self.stage.file_hash
        tail_hashes = 0
        def mismatch(path):
            nonlocal tail_hashes
            value = original_hash(path)
            if path == self.store.tail:
                tail_hashes += 1
                if tail_hashes == 2:
                    return "0" * 64
            return value
        with patch.object(self.stage, "file_hash", side_effect=mismatch):
            self.assert_error("history_tail_mismatch", self.request("publisher_status"))
        self.assertEqual(tail_hashes, 2)
        self.assertIsNone(self.store._state_cache)
        with patch.object(self.store, "_state", wraps=self.store._state) as validation:
            self.call(self.request("publisher_status"))
            self.assertEqual(validation.call_count, 1)

    def test_cached_validation_holds_a_sqlite_read_lock_through_both_hashes(self):
        self.call(self.window("traffic"))
        self.call(self.request("publisher_status"))
        original_hash = self.stage.file_hash
        blocked_writers = 0
        def concurrent_writer(path):
            nonlocal blocked_writers
            if path == self.store.tail:
                with closing(sqlite3.connect(self.store.tail, timeout=0)) as outsider:
                    try:
                        outsider.execute("UPDATE network_traffic_samples SET rx_bps=999 WHERE id=7")
                        with self.assertRaisesRegex(sqlite3.OperationalError, "locked"):
                            outsider.commit()
                        blocked_writers += 1
                    finally:
                        outsider.rollback()
            return original_hash(path)
        with patch.object(self.stage, "file_hash", side_effect=concurrent_writer):
            self.assertEqual(self.call(self.request("publisher_status"))["coverage"]["network_traffic_samples"]["row_count"], 3)
        self.assertEqual(blocked_writers, 2)

    def test_report_queries_are_bound_to_the_tail_bytes_that_were_validated(self):
        for family in ("traffic", "router_ping", "custom_ping"):
            self.call(self.window(family))
        original = self.store.tail.read_bytes()
        requests = [self.graph(), self.packet(), self.request(
            "traffic_series", router_id=1, interface="wan", range="day", from_date=None, to_date=None,
            now_ms=self.now * 1000, minimum_through_id=7), self.request(
            "gateway_sla", router_ids=[1], minimum_through_id=4, as_of_ms=self.now * 1000), self.request(
            "ping_target_observations", router_ids=[1], minimum_through_id=4, targets=[{
                "id": 1, "target_key": "custom_"+"a"*24, "address": "example.com", "is_enabled": 1,
                "updated_at": "2026-12-07 18:00:00", "server_revision": 1, "sample_after_id": 0}])]
        validated = self.store._validated_state
        for request in requests:
            with self.subTest(operation=request["operation"]):
                self.store.tail.write_bytes(original)
                self.call(self.request("publisher_status"))
                def change_after_validation():
                    state = validated()
                    with closing(sqlite3.connect(self.store.tail)) as outsider:
                        with outsider:
                            if request["operation"] in ("packet_loss", "gateway_sla", "ping_target_observations"):
                                outsider.execute("""INSERT INTO network_router_ping_samples
                                    SELECT 11,router_id,event_id||'-unverified',target_key,target_label,target_address,
                                    status,latency_ms,packet_loss,source_timestamp,received_at,raw_payload,
                                    source_ip,destination_ip,wan_interface,gateway_ip
                                    FROM network_router_ping_samples WHERE id=4""")
                            else:
                                outsider.execute("UPDATE network_traffic_samples SET rx_bps=999 WHERE id=7")
                    return state
                with patch.object(self.store, "_validated_state", side_effect=change_after_validation):
                    with self.assertRaises(self.history.HistoryError) as error:
                        self.call(request)
                    self.assertEqual((error.exception.status, error.exception.code), (503, "history_tail_mismatch"))
                self.assertIsNone(self.store._state_cache)

    def test_atomic_replacement_cannot_cache_a_different_file_than_the_sqlite_snapshot(self):
        self.call(self.window("traffic"))
        replacement = self.runtime / "replacement.sqlite"
        shutil.copy2(self.store.tail, replacement)
        with closing(sqlite3.connect(replacement)) as db:
            with db:
                db.execute("UPDATE network_traffic_samples SET rx_bps=999 WHERE id=7")
        original_hash = self.stage.file_hash
        replaced = False
        def replace_before_first_hash(path):
            nonlocal replaced
            if path == self.store.tail and not replaced:
                replaced = True
                os.replace(replacement, self.store.tail)
            return original_hash(path)
        with patch.object(self.stage, "file_hash", side_effect=replace_before_first_hash):
            self.assert_error("history_tail_mismatch", self.request("publisher_status"))
        self.assertTrue(replaced)
        self.assertIsNone(self.store._state_cache)
        # The replacement cannot become a cache hit on the next operation.
        self.assert_error("history_tail_mismatch", self.graph())

    def test_tail_rename_aba_around_report_open_cannot_use_original_path_hash(self):
        self.call(self.window("traffic"))
        original_path = self.runtime / "original.sqlite"
        replacement = self.runtime / "replacement.sqlite"
        held = self.runtime / "held-replacement.sqlite"
        shutil.copy2(self.store.tail, replacement)
        with closing(sqlite3.connect(replacement)) as db:
            with db:
                db.execute("UPDATE network_traffic_samples SET rx_bps=999 WHERE id=7")
        original_hash = self.stage.file_hash(self.store.tail)
        open_snapshot = self.reconcile.open_snapshot
        swapped = False
        def open_replacement(path):
            nonlocal swapped
            if path == self.store.tail and not swapped:
                swapped = True
                os.replace(self.store.tail, original_path)
                os.replace(replacement, self.store.tail)
                db = open_snapshot(path)
                os.replace(self.store.tail, held)
                os.replace(original_path, self.store.tail)
                return db
            return open_snapshot(path)
        request = self.request("traffic_series", router_id=1, interface="wan", range="lifetime",
                               from_date=None, to_date=None, now_ms=self.now * 1000, minimum_through_id=7)
        with patch.object(self.reconcile, "open_snapshot", side_effect=open_replacement):
            self.assert_error("history_snapshot_changed", request)
        self.assertTrue(swapped)
        self.assertEqual(self.stage.file_hash(self.store.tail), original_hash)
        self.assertIsNone(self.store._state_cache)

    def test_archive_rename_aba_around_attach_cannot_use_original_path_hash(self):
        self.call(self.window("traffic"))
        archive = self.store.archives["graph"]
        original_path = self.archive / "original.sqlite"
        replacement = self.archive / "replacement.sqlite"
        held = self.archive / "held-replacement.sqlite"
        shutil.copy2(archive, replacement)
        with closing(sqlite3.connect(replacement)) as db:
            with db:
                db.execute("UPDATE network_traffic_samples SET rx_bps=999 WHERE id=1")
        original_hash = self.stage.file_hash(archive)
        open_snapshot = self.reconcile.open_snapshot
        swapped = False
        class AttachReplacement:
            def __init__(self, connection):
                self.connection = connection
            def __getattr__(self, name):
                return getattr(self.connection, name)
            def execute(self, sql, params=()):
                nonlocal swapped
                if sql == "ATTACH DATABASE ? AS archive" and not swapped:
                    swapped = True
                    os.replace(archive, original_path)
                    os.replace(replacement, archive)
                    cursor = self.connection.execute(sql, params)
                    os.replace(archive, held)
                    os.replace(original_path, archive)
                    return cursor
                return self.connection.execute(sql, params)
        def wrapped_open(path):
            db = open_snapshot(path)
            return AttachReplacement(db) if path == self.store.tail else db
        request = self.request("traffic_series", router_id=1, interface="wan", range="lifetime",
                               from_date=None, to_date=None, now_ms=self.now * 1000, minimum_through_id=7)
        with patch.object(self.reconcile, "open_snapshot", side_effect=wrapped_open):
            self.assert_error("history_snapshot_changed", request)
        self.assertTrue(swapped)
        self.assertEqual(self.stage.file_hash(archive), original_hash)
        self.assertIsNone(self.store._state_cache)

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

    def test_invalid_signature_does_not_wait_for_history_lock(self):
        before = self.tail_snapshot()
        raw, stamp, nonce, _signature = self.signed(self.window("traffic"))
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            self.store.lock.acquire()
            try:
                pending = pool.submit(self.store.execute, raw, stamp, nonce, "0" * 64)
                # The holder is a different thread, so RLock reentrancy cannot
                # hide an authentication check placed after lock admission.
                with self.assertRaises(self.history.HistoryError) as captured:
                    pending.result(timeout=1)
                self.assertEqual(captured.exception.code, "history_authentication_failed")
            finally:
                self.store.lock.release()
        self.assertFalse(self.nonce_exists(nonce))
        self.assertEqual(self.tail_snapshot(), before)

    def test_http_expired_lock_wait_cannot_later_publish_or_consume_nonce(self):
        before = self.tail_snapshot()
        request = self.window("traffic")
        signed = self.signed(request)
        with self.history_http() as post, patch.dict(os.environ, {"HISTORY_CONFIG": str(self.config_file)}):
            # Exercise the real HTTP handler and its trusted deadline with a
            # shortened fixture budget; no production-length sleep is needed.
            with patch.object(self.receiver, "HISTORY_REQUEST_SECONDS", 0.05, create=True):
                self.store.lock.acquire()
                try:
                    self.assertEqual(post(request, signed=signed),
                                     (408, {"success": False, "error": "history_request_timeout"}))
                    self.assertFalse(self.nonce_exists(signed[2]))
                    self.assertEqual(self.tail_snapshot(), before)
                finally:
                    self.store.lock.release()
            self.assertEqual(self.tail_snapshot(), before)
            self.assertIsNone(self.store._deadline)
            # Admission never reached the replay ledger. The same signed
            # request is still usable; it produces exactly one durable window.
            status, response = post(request, signed=signed)
            self.assertEqual(status, 200)
            self.assertFalse(response["duplicate"])
            self.assertEqual(response["accepted_rows"], 1)
            self.assertTrue(self.nonce_exists(signed[2]))

    def test_http_busy_rejection_does_not_queue_or_consume_nonce(self):
        admitted, release = threading.Event(), threading.Event()
        original_pins = self.store._archive_pins
        def pause_first_validation():
            if not admitted.is_set():
                admitted.set()
                if not release.wait(5):
                    raise AssertionError("Fixture did not release admitted history request")
            return original_pins()
        request = self.window("traffic")
        second_signed = self.signed(request)
        with self.history_http() as post, patch.dict(os.environ, {"HISTORY_CONFIG": str(self.config_file)}):
            with patch.object(self.store, "_archive_pins", side_effect=pause_first_validation):
                with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                    first = pool.submit(post, request)
                    try:
                        self.assertTrue(admitted.wait(2))
                        self.assertEqual(post(request, signed=second_signed),
                                         (503, {"success": False, "error": "history_busy"}))
                        # The second response arrived while the first request
                        # still owns the gate; it did not wait in a work queue.
                        self.assertFalse(release.is_set())
                        self.assertFalse(first.done())
                        self.assertFalse(self.nonce_exists(second_signed[2]))
                    finally:
                        release.set()
                    self.assertEqual(first.result(timeout=2)[0], 200)
            after_first = self.tail_snapshot()
            status, duplicate = post(request, signed=second_signed)
            self.assertEqual(status, 200)
            self.assertTrue(duplicate["duplicate"])
            self.assertTrue(self.nonce_exists(second_signed[2]))
            self.assertEqual(self.tail_snapshot(), after_first)

    def test_http_response_body_precedes_admission_release(self):
        sent, release = threading.Event(), threading.Event()
        original_reply = self.receiver.Handler.reply
        request = self.window("traffic")
        second_signed = self.signed(request)

        def hold_after_response(handler, status, obj):
            original_reply(handler, status, obj)
            if status == 200 and not sent.is_set():
                sent.set()
                if not release.wait(5):
                    raise AssertionError("Fixture did not release first response")

        with self.history_http() as post, patch.dict(os.environ, {"HISTORY_CONFIG": str(self.config_file)}):
            with patch.object(self.receiver.Handler, "reply", hold_after_response):
                with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                    first = pool.submit(post, request)
                    try:
                        self.assertTrue(sent.wait(2))
                        self.assertEqual(post(request, signed=second_signed),
                                         (503, {"success": False, "error": "history_busy"}))
                        self.assertFalse(first.done())
                        self.assertFalse(self.nonce_exists(second_signed[2]))
                    finally:
                        release.set()
                    self.assertEqual(first.result(timeout=2)[0], 200)
            status, report = post(request, signed=second_signed)
            self.assertEqual(status, 200, report)
            self.assertTrue(report["duplicate"])
            self.assertTrue(self.nonce_exists(second_signed[2]))

    def test_expired_validation_and_precommit_roll_back_rows_sequence_and_coverage(self):
        request = self.window("traffic")
        before = self.tail_snapshot()
        original_validated, original_state = self.store._validated_state, self.store._state
        for boundary in ("validated_snapshot", "validated_uncommitted_state"):
            with self.subTest(boundary=boundary):
                clock, reached = [1000.0], []
                def validated_snapshot():
                    state = original_validated()
                    reached.append("validated_snapshot")
                    clock[0] += 9.0
                    return state
                def validated_uncommitted_state(db):
                    state = original_state(db)
                    if state["tables"]["network_traffic_samples"]["through_id"] == 7:
                        self.assertTrue(db.in_transaction)
                        reached.append("validated_uncommitted_state")
                        clock[0] += 9.0
                    return state
                target = "_validated_state" if boundary == "validated_snapshot" else "_state"
                callback = validated_snapshot if boundary == "validated_snapshot" else validated_uncommitted_state
                signed = self.signed(request)
                with patch.object(self.history.time, "monotonic", side_effect=lambda: clock[0]):
                    with patch.object(self.store, target, side_effect=callback):
                        with self.assertRaises(self.history.HistoryError) as captured:
                            self.store.execute(*signed)
                self.assertEqual(captured.exception.code, "history_request_timeout")
                self.assertEqual(reached, [boundary])
                self.assertEqual(self.tail_snapshot(), before)
                self.assertTrue(self.nonce_exists(signed[2]))
                self.assertIsNone(self.store._state_cache)
                self.assertIsNone(self.store._deadline)
        self.assertFalse(self.call(request)["duplicate"])

    def test_publication_rejects_identical_file_replacement_before_write_open(self):
        request = self.window("traffic")
        before = self.tail_snapshot()
        replacement = self.runtime / "publish-replacement.sqlite"
        shutil.copy2(self.store.tail, replacement)
        open_tail = self.store._tail_connection
        calls = 0
        def replace_at_write_open():
            nonlocal calls
            calls += 1
            if calls == 2:
                os.replace(replacement, self.store.tail)
            return open_tail()
        with patch.object(self.store, "_tail_connection", side_effect=replace_at_write_open):
            self.assert_error("history_snapshot_changed", request)
        self.assertEqual(calls, 2)
        self.assertEqual(self.tail_snapshot(), before)
        self.assertIsNone(self.store._state_cache)

    def test_publication_rejects_valid_previous_file_after_commit(self):
        request = self.window("traffic")
        before = self.tail_snapshot()
        replacement = self.runtime / "publish-previous.sqlite"
        committed = self.runtime / "publish-committed.sqlite"
        shutil.copy2(self.store.tail, replacement)
        original_publish = self.store._publish
        def replace_after_commit(*args):
            result = original_publish(*args)
            os.replace(self.store.tail, committed)
            os.replace(replacement, self.store.tail)
            return result
        with patch.object(self.store, "_publish", side_effect=replace_after_commit):
            self.assert_error("history_snapshot_changed", request)
        self.assertEqual(self.tail_snapshot(), before)
        self.assertIsNone(self.store._state_cache)
        with closing(sqlite3.connect(committed.as_uri()+"?mode=ro", uri=True)) as db:
            self.assertEqual(db.execute("SELECT id FROM network_traffic_samples").fetchall(), [(7,)])

    def test_postcommit_timeout_requires_status_reconciliation_and_idempotent_retry(self):
        request, clock = self.window("traffic"), [1000.0]
        signed = self.signed(request)
        original_publish = self.store._publish
        def expire_after_commit(body, state, validated_identity, validated_sha256):
            response = original_publish(body, state, validated_identity, validated_sha256)
            clock[0] += 9.0
            return response
        with patch.object(self.history.time, "monotonic", side_effect=lambda: clock[0]):
            with patch.object(self.store, "_publish", side_effect=expire_after_commit):
                with self.assertRaises(self.history.HistoryError) as captured:
                    self.store.execute(*signed)
        self.assertEqual(captured.exception.code, "history_request_timeout")
        self.assertIsNone(self.store._deadline)
        after_commit = self.tail_snapshot()
        self.assertEqual(len(after_commit["rows"]["network_traffic_samples"]), 1)
        with self.assertRaises(self.history.HistoryError) as replay:
            self.store.execute(*signed)
        self.assertEqual(replay.exception.code, "history_replay")
        status = self.call(self.request("publisher_status"))
        self.assertEqual(status["coverage"]["network_traffic_samples"],
                         {"through_id": 7, "source_sequence": 10, "row_count": 3})
        duplicate = self.call(request)  # Fresh nonce reconciles the same window.
        self.assertTrue(duplicate["duplicate"])
        self.assertEqual(duplicate["coverage"]["network_traffic_samples"],
                         status["coverage"]["network_traffic_samples"])
        self.assertEqual(self.tail_snapshot(), after_commit)

    def test_deadline_does_not_mask_original_integrity_failure(self):
        before, clock = self.tail_snapshot(), [1000.0]
        original_pins = self.store._archive_pins
        def expire_with_integrity_failure():
            original_pins()
            clock[0] += 9.0
            raise self.history.HistoryError(503, "history_archive_mismatch")
        with patch.object(self.history.time, "monotonic", side_effect=lambda: clock[0]):
            with patch.object(self.store, "_archive_pins", side_effect=expire_with_integrity_failure):
                self.assert_error("history_archive_mismatch", self.window("traffic"))
        self.assertEqual(self.tail_snapshot(), before)
        self.assertIsNone(self.store._state_cache)
        self.assertIsNone(self.store._deadline)

    def test_http_disabled_by_default_and_real_signed_operation(self):
        receiver = self.receiver
        with self.history_http() as post:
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
                self.assertEqual(status, 200, report)
                self.assertEqual(report["rows"][0]["samples"], 2)
                self.assertNotIn(str(self.root), json.dumps(report))


    def test_primary_receipt_codec_shared_vector_and_invalid_inputs(self):
        key = b"fixture-only-key-" + b"a"*40
        before = [[5,3,7],[2,2,2],[0,0,0]]
        after = [[9,4,9],[2,2,3],[1,1,1]]
        results = [[0,0],[0,1],[1,0],[2,1]]
        args = [key,"tenant","source","generation","a"*64,"b"*64,
                "12345678-1234-4abc-8def-123456789abc","c"*64,before,after,results]
        receipt = self.history.primary_receipt(*args)
        self.assertEqual(receipt["receipt_mac"], "14f0b2d4e75c853e9bc8a8b6f4f9097497ec6ec0c49787de62ded69191569bbb")
        self.assertEqual(receipt["receipt_digest"], "7a961bf4fb049c65cdd587db19e050a27427cfa9601e36939d7330633493bde5")
        for index, value in (
            (0,b"short"),(1,"tenant:bad"),(3,"\u2603"),(4,"A"*64),(5,"b"*63),
            (6,"12345678-1234-1abc-8def-123456789abc"),(7,"x"*64),
            (8,[[5,3,True],[2,2,2],[0,0,0]]),(9,[[9,4,10],[2,2,3],[1,1,1]]),
            (10,[[0,False],[0,1],[1,0],[2,1]]),(10,[]),(10,[[3,1]]),
            (8,[[5,3,self.history.SAFE_INTEGER],[2,2,2],[0,0,0]])):
            invalid = list(args)
            invalid[index] = value
            with self.subTest(index=index, value=value):
                with self.assertRaises(self.history.HistoryError) as captured:
                    self.history.primary_receipt(*invalid)
                self.assertEqual(captured.exception.code, "history_primary_receipt_invalid")


    def test_primary_reconciliation_requires_exact_authenticated_anchor(self):
        key=b"fixture-only-key-"+b"a"*40
        before=[[5,3,7],[2,2,2],[0,0,0]]
        after=[[9,4,9],[2,2,3],[1,1,1]]
        seal="a"*64
        predecessor="b"*64
        scope=[key,"tenant","source","generation",seal]
        receipt=self.history.primary_receipt(*scope,predecessor,"12345678-1234-4abc-8def-123456789abc","c"*64,before,after,[[0,0],[0,1],[1,0],[2,1]])
        digest=receipt["receipt_digest"]
        self.assertEqual(digest,"7a961bf4fb049c65cdd587db19e050a27427cfa9601e36939d7330633493bde5")
        for name,cd,cv,ld,lv,p,action in [
            ("initial",predecessor,before,predecessor,before,None,"ready"),
            ("committed",digest,after,digest,after,None,"ready"),
            ("lost before D1 CAS",predecessor,before,digest,after,receipt,"replay_pending"),
            ("lost after D1 CAS",digest,after,digest,after,receipt,"acknowledge_pending"),
            ("restore before commit",digest,after,predecessor,before,None,None),
            ("same numeric vector fork",digest,after,"d"*64,after,None,None),
            ("same digest wrong vector",digest,before,digest,after,None,None),
            ("wrong predecessor vector",predecessor,after,digest,after,receipt,None),
            ("unrelated anchor","d"*64,before,digest,after,receipt,None),
            ("pending local mismatch",predecessor,before,digest,before,receipt,None),
            ("missing pending",predecessor,before,digest,after,None,None),
            ("tampered MAC",predecessor,before,digest,after,{**receipt,"receipt_mac":"0"*64},None),
            ("tampered digest",predecessor,before,digest,after,{**receipt,"receipt_digest":"0"*64},None),
            ("noncanonical payload",predecessor,before,digest,after,{**receipt,"receipt_payload":" "+receipt["receipt_payload"]},None),
            ("invalid vector",predecessor,[[5,True,7],[2,2,2],[0,0,0]],digest,after,receipt,None),
            ("extra pending field",predecessor,before,digest,after,{**receipt,"extra":True},None),
        ]:
            with self.subTest(name=name):
                args=[*scope,cd,cv,ld,lv,p]
                if action is None:
                    with self.assertRaises(self.history.HistoryError):
                        self.history.primary_reconciliation(*args)
                else:
                    self.assertEqual(self.history.primary_reconciliation(*args),action)
        for i in range(1,5):
            other=scope[:]
            other[i]="d"*64
            with self.subTest(scope=i),self.assertRaises(self.history.HistoryError):
                self.history.primary_reconciliation(*other,predecessor,before,digest,after,receipt)


    def test_primary_pending_receipt_shares_raw_transaction_and_survives_restart(self):
        for family in ("router_ping", "custom_ping", "traffic"):
            self.call(self.window(family))
        store = self.store
        # Synthetic journal seed ONLY. No HTTP operation initializes a primary
        # generation, and this fixture does not assert a real handoff seal.
        initial = store._validated_state()
        initial["primary"] = {"generation": "fixture-generation", "seal": "a"*64,
                              "digest": "b"*64, "pending": None}
        with store.lock, closing(store._tail_connection()) as db:
            db.execute("BEGIN IMMEDIATE")
            store._save_state(db, initial)
            self.assertEqual(store._state(db), initial)
            db.commit()
        store._state_cache = None
        before = store._primary_vector(initial)
        table = "network_traffic_samples"
        cutoffs = {name: row["through_id"] for name, row in initial["tables"].items()}
        cutoffs[table] = before[2][2] + 1
        def append(db):
            db.execute("INSERT INTO network_traffic_samples"
                       "(router_id,event_id,interface_name,rx_bps,tx_bps,source_timestamp,received_at)"
                       " VALUES(?,?,?,?,?,?,?)", (1,"primary-event","wan",11,22,"fixture","fixture"))
            store._stage_primary_receipt(db, initial, cutoffs,
                                         "12345678-1234-4abc-8def-123456789abc", "c"*64, [[2,1]])
        # No autocommit or stale transaction context.
        with store.lock, closing(store._tail_connection()) as db:
            with self.assertRaises(self.history.HistoryError):
                store._stage_primary_receipt(db, initial, cutoffs,
                                             "12345678-1234-4abc-8def-123456789abc", "c"*64, [[2,1]])
            db.execute("BEGIN IMMEDIATE")
            append(db)
            self.assertIsNotNone(store._state(db)["primary"]["pending"])
            db.rollback()
        self.assertEqual(store._validated_state(), initial)
        with store.lock, closing(store._tail_connection()) as db:
            db.execute("BEGIN IMMEDIATE")
            append(db)
            db.commit()
        committed = store._validated_state()
        pending = committed["primary"]["pending"]
        self.assertIsNotNone(pending)
        self.assertEqual(committed["primary"]["digest"], pending["receipt_digest"])
        self.assertEqual(store._primary_vector(committed)[2],
                         [before[2][2]+1, before[2][1]+1, before[2][2]+1])
        store.close()
        store = self.store = self.history.HistoryStore(self.config_file, clock=lambda: self.now)
        self.receiver.HISTORY_SERVICE = store
        self.assertEqual(store._validated_state(), committed)
        after = store._primary_vector(committed)
        scope = [self.key, self.config["tenant_id"], self.config["source_db_id"],
                 "fixture-generation", "a"*64]
        self.assertEqual(self.history.primary_reconciliation(
            *scope, "b"*64, before, pending["receipt_digest"], after, pending), "replay_pending")
        with store.lock, closing(store._tail_connection()) as db:
            db.execute("BEGIN IMMEDIATE")
            with self.assertRaises(self.history.HistoryError):
                store._stage_primary_receipt(db, committed, cutoffs,
                                             "12345678-1234-4abc-8def-123456789abc", "d"*64, [[2,1]])
            with self.assertRaises(self.history.HistoryError):
                store._acknowledge_primary_receipt(db, committed, "b"*64, before)
            db.rollback()
        self.assertEqual(store._validated_state(), committed)
        with store.lock, closing(store._tail_connection()) as db:
            db.execute("BEGIN IMMEDIATE")
            store._acknowledge_primary_receipt(db, committed, pending["receipt_digest"], after)
            db.rollback()
        self.assertEqual(store._validated_state(), committed)
        with store.lock, closing(store._tail_connection()) as db:
            db.execute("BEGIN IMMEDIATE")
            store._acknowledge_primary_receipt(db, committed, pending["receipt_digest"], after)
            db.commit()
        acknowledged = store._validated_state()
        self.assertIsNone(acknowledged["primary"]["pending"])
        self.assertEqual(acknowledged["primary"]["digest"], pending["receipt_digest"])
        self.assertEqual(store._primary_vector(acknowledged), after)
        # Old configuration cannot turn a journal-bearing tail into a legacy
        # publisher or expose unanchored reader results.
        for request in (self.window("traffic"), self.request("publisher_status"), self.graph()):
            with self.assertRaises(self.history.HistoryError) as caught:
                self.call(request)
            self.assertEqual(caught.exception.code, "history_primary_dispatch_unavailable")
        self.assertEqual(store._validated_state(), acknowledged)


    def test_primary_admit_allocates_original_sequences_and_deduplicates_lifetime(self):
        for family in ("router_ping", "custom_ping", "traffic"):
            self.call(self.window(family))
        store = self.store
        initial = store._validated_state()
        # Synthetic seed, not an accepted production handoff.
        initial["primary"] = {"generation": "fixture-generation", "seal": "a"*64,
                              "digest": "b"*64, "pending": None}
        with store.lock, closing(store._tail_connection()) as db:
            db.execute("BEGIN IMMEDIATE")
            store._save_state(db, initial)
            self.assertEqual(store._state(db), initial)
            db.commit()
        store._state_cache = None
        expected = self.root / "primary-reference.sqlite"
        shutil.copyfile(self.source, expected)
        families = ("router_ping", "custom_ping", "traffic")
        rows = []
        with closing(sqlite3.connect(expected)) as db:
            db.row_factory = sqlite3.Row
            for family in families:
                table = self.history.FAMILIES[family][0]
                existing = db.execute("SELECT * FROM " + table + " ORDER BY id").fetchall()
                prefix, tail = [dict(existing[index]) for index in (0, -1)]
                for row in (prefix, tail):
                    del row["id"]
                    del row["received_at"]
                fresh = dict(tail, event_id="new-primary-" + family)
                # Prefix duplicate, tail duplicate, first new event, duplicate
                # in the same transaction, and same event on another router.
                other = dict(fresh, router_id=1 if fresh["router_id"] == 2 else 2)
                rows.extend([[family, row] for row in (prefix, tail, fresh, dict(fresh), other)])
            db.row_factory = None
            reference_results = []
            for family, row in rows:
                table = self.history.FAMILIES[family][0]
                result = db.execute("INSERT OR IGNORE INTO " + table + "(" + ",".join(row) +
                                    ") VALUES(" + ",".join("?" for _ in row) + ")", tuple(row.values()))
                reference_results.append([families.index(family), result.rowcount])
            db.commit()
        request = self.request("primary_admit", generation="fixture-generation", seal="a"*64,
                               predecessor="b"*64, before=store._primary_vector(initial),
                               operation_id=str(uuid4()), rows=rows)
        raw = self.signed(request)[0]
        # A late CHECK error rolls back earlier rows and sequence changes.
        bad_row = dict(rows[-1][1], event_id="bad-primary-traffic", rx_bps=-1)
        bad_raw = self.signed(dict(request, rows=[rows[2], ["traffic", bad_row]]))[0]
        with self.assertRaises(self.history.HistoryError):
            self.call(bad_raw)
        self.assertEqual(store._validated_state(), initial)
        signed = self.signed(raw)
        original_hash = store.stage.file_hash(store.tail)
        with self.assertRaises(self.history.HistoryError) as caught:
            store.execute(*signed[:3], "0"*64)
        self.assertEqual(caught.exception.code, "history_authentication_failed")
        with self.assertRaises(self.history.HistoryError) as caught:
            store.execute(*signed, deadline=time.monotonic()-1)
        self.assertEqual(caught.exception.code, "history_request_timeout")
        self.assertEqual(store.stage.file_hash(store.tail), original_hash)
        admit = store._admit_primary
        def replace_snapshot(*args):
            st = store.tail.stat()
            os.utime(store.tail, ns=(st.st_atime_ns, st.st_mtime_ns+1000000))
            return admit(*args)
        with patch.object(store, "_admit_primary", side_effect=replace_snapshot):
            self.assert_error("history_snapshot_changed", request)
        self.assertEqual(store.stage.file_hash(store.tail), original_hash)
        self.assertEqual(store._validated_state(), initial)
        # Exercise the real HTTP handler and wire response, not just the
        # internal store method. The request's raw rows must never echo.
        with patch.dict(os.environ, {"HISTORY_CONFIG": str(self.config_file)}), self.history_http() as post:
            status, response = post(request, signed=signed)
            self.assertEqual(status, 200)
            receipt = response["receipt"]
            self.assertEqual(response, {key: value for key, value in request.items() if key != "rows"}
                             | {"success": True, "receipt": receipt})
            self.assertEqual(post(request, signed=signed),
                             (409, {"success": False, "error": "history_replay"}))
        after = store._validated_state()
        payload = self.history.strict_json(receipt["receipt_payload"])
        self.assertEqual(payload[7], hashlib.sha256(raw).hexdigest())
        self.assertEqual(payload[10], reference_results)
        self.assertEqual(after["primary"]["pending"], receipt)
        # Compare the actual original SQLite allocator and lifetime contents.
        # For new rows received_at is generated by each pinned schema's
        # default; the two independent transactions need not share a second.
        with closing(sqlite3.connect(expected)) as reference, closing(store._tail_connection()) as tail_db:
            for family in families:
                table, kind = self.history.FAMILIES[family]
                columns = [column[0] for column in store.info[table]["columns"] if column[0] != "received_at"]
                select = "SELECT " + ",".join(columns) + " FROM " + table + " ORDER BY id"
                with closing(store.reconcile.open_snapshot(store.archives[kind])) as prefix_db:
                    observed = prefix_db.execute(select).fetchall() + tail_db.execute(select).fetchall()
                self.assertEqual(observed, reference.execute(select).fetchall())
                self.assertEqual(tail_db.execute("SELECT seq FROM sqlite_sequence WHERE name=?", (table,)).fetchone(),
                                 reference.execute("SELECT seq FROM sqlite_sequence WHERE name=?", (table,)).fetchone())
                old = initial["tables"][table]["through_id"]
                for value, in tail_db.execute("SELECT received_at FROM " + table + " WHERE id>?", (old,)):
                    self.assertRegex(value, r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$")
        original_hash = store.stage.file_hash(store.tail)
        self.assertEqual(self.call(raw)["receipt"], receipt)
        self.assertEqual(store.stage.file_hash(store.tail), original_hash)
        # A different operation or changed bytes must never get this receipt.
        for changed in (dict(request, operation_id=str(uuid4())), dict(request, rows=rows[:-1])):
            with self.assertRaises(self.history.HistoryError) as caught:
                self.call(changed)
            self.assertEqual(caught.exception.code, "history_primary_pending")
        self.assertEqual(store._validated_state(), after)
        # The existing primary journal cannot reopen legacy publication.
        self.assert_error("history_primary_dispatch_unavailable", self.window("traffic"))

    def test_primary_authenticated_reconciliation_recovers_lost_receipt_and_ack(self):
        for family in ("router_ping", "custom_ping", "traffic"):
            self.call(self.window(family))
        store = self.store
        before = store._validated_state()
        vector = store._primary_vector(before)
        seal, predecessor = "a"*64, "b"*64
        def request(digest, current, acknowledge=False):
            return self.request("primary_reconcile", generation="fixture-generation", seal=seal,
                                canonical_digest=digest, canonical_vector=current, acknowledge=acknowledge)
        self.assert_error("history_primary_unsealed", request(predecessor, vector))
        self.assert_error("history_primary_unsealed",
                          self.request("primary_admit", generation="fixture-generation", seal=seal,
                                       predecessor=predecessor, before=vector, operation_id=str(uuid4()), rows=[]))
        # Fixture seed only; no endpoint or configuration can create a seal.
        before["primary"] = {"generation": "fixture-generation", "seal": seal,
                             "digest": predecessor, "pending": None}
        with store.lock, closing(store._tail_connection()) as db:
            db.execute("BEGIN IMMEDIATE")
            store._save_state(db, before)
            db.commit()
        store._state_cache = None
        row = dict(self.window("traffic")["rows"][0], event_id="primary-reconcile-new")
        del row["id"]
        del row["received_at"]
        raw = self.signed(self.request("primary_admit", generation="fixture-generation", seal=seal,
                                      predecessor=predecessor, before=vector, operation_id=str(uuid4()),
                                      rows=[["traffic", row]]))[0]
        # Force a real ambiguous failure after the raw rows and receipt commit.
        # The second validation in this request is the post-commit readback.
        validate = store._validated_state
        calls = 0
        def lose_after_commit():
            nonlocal calls
            calls += 1
            if calls == 2:
                self.history.fail(503, "fixture_postcommit_loss")
            return validate()
        with patch.object(store, "_validated_state", side_effect=lose_after_commit):
            self.assert_error("fixture_postcommit_loss", raw)
        self.assertEqual(calls, 2)
        committed = store._validated_state()
        receipt = committed["primary"]["pending"]
        self.assertIsNotNone(receipt)
        after = store._primary_vector(committed)
        digest = receipt["receipt_digest"]
        def checked(body, expected, pending):
            args = self.signed(body)
            response = self.store.execute(*args)
            self.assertTrue(response["success"])
            self.assertEqual({key: response[key] for key in body}, body)
            self.assertEqual(response["pending_receipt"], pending)
            payload = self.history.strict_json(response["status_payload"])
            self.assertEqual(payload, [1, self.config["tenant_id"], self.config["source_db_id"],
                                       "fixture-generation", seal, hashlib.sha256(args[0]).hexdigest(),
                                       args[1], args[2], expected, digest, after, digest if pending else None])
            mac = hmac.new(self.key, b"jupiter-history-primary-reconcile-v1\n" +
                           response["status_payload"].encode("ascii"), hashlib.sha256).hexdigest()
            self.assertEqual(response["status_mac"], mac)
            return response
        def restart():
            self.store.close()
            self.store = self.history.HistoryStore(self.config_file, clock=lambda: self.now)
            self.receiver.HISTORY_SERVICE = self.store
        restart()
        committed_hash = self.stage.file_hash(self.store.tail)
        first = checked(request(predecessor, vector), "replay_pending", receipt)
        repeated = checked(request(predecessor, vector), "replay_pending", receipt)
        self.assertNotEqual(first["status_mac"], repeated["status_mac"])
        checked(request(predecessor, vector, True), "replay_pending", receipt)
        checked(request(digest, after), "acknowledge_pending", receipt)
        for invalid in (request("d"*64, after), request(digest, vector),
                        dict(request(digest, after), seal="e"*64),
                        dict(request(digest, after), generation="another-generation")):
            self.assert_error("history_primary_anchor_conflict", invalid)
        self.assert_error("invalid_history_request", dict(request(digest, after), acknowledge=1))
        bad = self.signed(request(digest, after, True))
        with self.assertRaises(self.history.HistoryError) as caught:
            self.store.execute(*bad[:3], "0"*64)
        self.assertEqual(caught.exception.code, "history_authentication_failed")
        self.assertEqual(self.stage.file_hash(self.store.tail), committed_hash)
        self.assertEqual(self.store._validated_state(), committed)
        save = self.store._save_state
        def failed_save(db, state):
            save(db, state)
            raise RuntimeError("fixture failure before commit")
        with patch.object(self.store, "_save_state", side_effect=failed_save):
            with self.assertRaises(RuntimeError):
                self.call(request(digest, after, True))
        self.assertEqual(self.store._validated_state(), committed)
        # Simulate losing the acknowledgement response too. A restarted host
        # must not rewrite the journal or re-admit an old operation.
        checked(request(digest, after, True), "ready", None)
        restart()
        acknowledged_hash = self.stage.file_hash(self.store.tail)
        checked(request(digest, after, True), "ready", None)
        self.assertEqual(self.stage.file_hash(self.store.tail), acknowledged_hash)
        self.assert_error("history_primary_anchor_conflict", request(predecessor, vector))
        self.assert_error("history_primary_anchor_conflict", raw)
        self.assert_error("history_primary_dispatch_unavailable", self.window("traffic"))
        self.assertIsNone(self.store._validated_state()["primary"]["pending"])
        self.assertEqual(self.store._primary_vector(self.store._validated_state()), after)


if __name__ == "__main__":
    unittest.main()

"""Actual legacy query parity against producer-built history archives and tail."""
from contextlib import closing
import datetime
import json
from pathlib import Path
import re
import sqlite3
import time
import unittest
from unittest.mock import patch

import test_history as fixture


class HistoryLiveTests(unittest.TestCase):
    setUpClass = classmethod(fixture.HistoryRuntimeTests.setUpClass.__func__)
    tearDownClass = classmethod(fixture.HistoryRuntimeTests.tearDownClass.__func__)
    setUp = fixture.HistoryRuntimeTests.setUp
    tearDown = fixture.HistoryRuntimeTests.tearDown
    save_config = fixture.HistoryRuntimeTests.save_config
    request = fixture.HistoryRuntimeTests.request
    signed = fixture.HistoryRuntimeTests.signed
    call = fixture.HistoryRuntimeTests.call
    window = fixture.HistoryRuntimeTests.window
    assert_error = fixture.HistoryRuntimeTests.assert_error
    root_code = Path(__file__).resolve().parents[2]
    instant = "2026-12-08T00:00:00Z"
    now_ms = 1796688000000

    def live_fixture(self, *, traffic_rows=0, large_pings=0):
        self.store.close()
        self.now = self.now_ms // 1000
        self.targets = [{"target_key": "custom_" + "a"*24, "name": "Current probe A", "address": "1.1.1.1", "updated_at": "2026-12-07T23:56:00Z"},
                        {"target_key": "custom_" + "b"*24, "name": "Current probe B", "address": "8.8.8.8", "updated_at": "2026-12-07T23:59:00Z"}]
        self.routers = [{"id": 1, "name": "Alpha", "mikrotik_router_id": 101}, {"id": 2, "name": "Zulu", "mikrotik_router_id": 102}]
        with closing(sqlite3.connect(self.source)) as db:
            db.executescript("""
              ALTER TABLE network_ingest_routers ADD COLUMN name TEXT;
              ALTER TABLE network_ingest_routers ADD COLUMN mikrotik_router_id INTEGER;
              ALTER TABLE network_ingest_routers ADD COLUMN is_active INTEGER DEFAULT 1;
              UPDATE network_ingest_routers SET name=CASE id WHEN 1 THEN 'Alpha' ELSE 'Zulu' END,mikrotik_router_id=100+id;
              UPDATE network_ingest_routers SET is_active=0 WHERE id=2;
              ALTER TABLE network_ping_targets ADD COLUMN name TEXT;
              ALTER TABLE network_ping_targets ADD COLUMN address TEXT;
              ALTER TABLE network_ping_targets ADD COLUMN updated_at TEXT;
              ALTER TABLE network_ping_targets ADD COLUMN is_enabled INTEGER;
              UPDATE network_router_ping_samples SET source_timestamp=CASE id WHEN 1 THEN '2026-12-07T23:58:00Z' ELSE '2026-12-07T23:59:00Z' END,received_at='2026-12-07T23:59:30Z';
              UPDATE network_custom_ping_samples SET source_timestamp='2026-12-07T23:58:00Z',received_at='2026-12-07T23:59:30Z';
              UPDATE network_traffic_samples SET interface_name='aggregate',source_timestamp=CASE id WHEN 1 THEN '2026-12-07T23:58:00Z' ELSE '2026-12-07T23:59:00Z' END,received_at='2026-12-07T23:59:30Z';
              UPDATE network_traffic_samples SET received_at='2026-12-07T22:00:00Z' WHERE id=7;
            """)
            for target in self.targets:
                db.execute("INSERT OR IGNORE INTO network_ping_targets(target_key) VALUES(?)", (target["target_key"],))
                db.execute("UPDATE network_ping_targets SET name=?,address=?,updated_at=?,is_enabled=1 WHERE target_key=?",
                           (target["name"], target["address"], target["updated_at"], target["target_key"]))
            def ping(table, ident, router, key, source, received, latency=0, address="1.1.1.1", destination="1.1.1.1", payload="{}"):
                db.execute("INSERT INTO " + table + " VALUES(" + ",".join("?" for _ in range(16)) + ")",
                           (ident, router, "live"+str(ident), key, "Stored label", address, "online", latency, 0,
                            source, received, payload, "10.0.0.1", destination, "wan", "10.0.0.254"))
            ping("network_router_ping_samples", 5, 1, "gateway", "2026-12-07T23:58:00Z", "2026-12-07T23:59:30Z")
            ping("network_router_ping_samples", 6, 1, "google", "2026-12-07T23:59:00Z", "2026-12-07T23:59:30Z", 6)
            ping("network_router_ping_samples", 7, 1, "google", "2026-12-08T00:01:00Z", "2026-12-08T00:01:00Z", 7)
            ping("network_router_ping_samples", 8, 1, "ntp", "2026-12-07T23:59:00Z", "2026-12-08T00:01:00Z", None, destination=None)
            ping("network_router_ping_samples", 9, 2, "gateway", "2026-12-07T23:59:00Z", "2026-12-07T23:59:30Z", 9)
            ping("network_custom_ping_samples", 5, 1, self.targets[0]["target_key"], "2026-12-08T00:01:00Z", "2026-12-08T00:01:00Z", 55, address="OLD.example")
            ping("network_custom_ping_samples", 6, 1, self.targets[1]["target_key"], "2026-12-07T23:58:30Z", "2026-12-07T23:59:30Z", 66, address="8.8.8.8", destination="8.8.8.8")
            for ident, stamp in ((8, "2026-12-06T23:59:00Z"), (9, "2026-12-07T00:00:00Z"), (10, "2026-12-08T00:01:00Z")):
                db.execute("INSERT INTO network_traffic_samples VALUES(?,?,?,?,?,?,?,?)", (ident, 1, "edge"+str(ident), "wan", ident*10, ident*20, stamp, stamp))
            for index in range(traffic_rows):
                stamp = datetime.datetime.fromtimestamp(self.now - 86000 + index, datetime.timezone.utc).isoformat().replace("+00:00", "Z")
                db.execute("INSERT INTO network_traffic_samples VALUES(?,?,?,?,?,?,?,?)", (100+index, 1, "many"+str(index), "many", index, 2*index, stamp, stamp))
            for index in range(large_pings):
                ping("network_router_ping_samples", 100+index, 1, "bulk_"+str(index).zfill(4), "2026-12-07T23:59:00Z", "2026-12-07T23:59:30Z", payload="ব"*5000)
            db.commit()
        archive, runtime = self.root / "live-archive", self.root / "live-runtime"
        archive.mkdir(mode=0o700)
        runtime.mkdir(mode=0o700)
        source_hash = self.stage.file_hash(self.source)
        ping = self.stage.stage_ping_history(self.source, archive / "ping-history.sqlite", {table: 1 for table in self.stage.PING_TABLES}, source_hash)
        graph = self.stage.stage_graph_history(self.source, archive / "graph-history.sqlite", {"network_traffic_samples": 2}, source_hash)
        self.config.update(source_sha256=source_hash, archive_dir=str(archive), runtime_dir=str(runtime),
                           ping_archive_sha256=ping["archive_sha256"], graph_archive_sha256=graph["archive_sha256"])
        self.save_config()
        self.store = self.history.HistoryStore(self.config_file, clock=lambda: self.now)
        self.receiver.HISTORY_SERVICE = self.store
        self.minima = {}
        # Real bounded append requests, including the archive/tail ID gaps.
        for family in self.history.FAMILIES:
            window = self.window(family)
            rows, after = window["rows"], window["after_id"]
            for start in range(0, len(rows), 20):
                batch = rows[start:start+20]
                self.call(window | {"rows": batch, "after_id": after, "through_id": batch[-1]["id"]})
                after = batch[-1]["id"]
            self.minima[self.history.FAMILIES[family][0]] = window["through_id"]

    def workspace_request(self, **fields):
        return self.request("router_live", router_ids=[1], targets=self.targets, minimum_through_ids=self.minima,
                            now_ms=self.now_ms, ping=True, graph=True) | fields

    def ipam_request(self, **fields):
        return self.request("ipam_probes", router_id=1, targets=self.targets,
                            minimum_through_ids={key: value for key, value in self.minima.items() if key != "network_traffic_samples"},
                            cutoff="2026-12-07T23:55:00.000Z") | fields

    def status_request(self, mode="full", **fields):
        return self.request("ingest_status", routers=self.routers, targets=self.targets if mode == "ping" else [],
                            minimum_through_ids=self.minima, now_ms=self.now_ms, mode=mode, snapshot=None, offset=0, limit=1000) | fields

    def original(self, sql, params=()):
        with closing(sqlite3.connect(self.source)) as db:
            db.row_factory = sqlite3.Row
            return [dict(row) for row in db.execute(sql.replace("'now'", "'"+self.instant+"'"), params)]

    def all_status(self, request):
        rows = {kind: [] for kind in ("pingSamples", "pingHistory", "trafficSamples")}
        pages = []
        initial_offset = request["offset"]
        while True:
            report = self.call(request)
            self.assertLessEqual(len(json.dumps(report, allow_nan=False).encode()), 1024*1024)
            pages.append(report)
            for record in report["records"]:
                rows[record["kind"]].append(record["row"])
            if report["next_offset"] is None:
                break
            request = request | {"offset": report["next_offset"], "snapshot": report["snapshot_through_ids"]}
        self.assertEqual(sum(len(values) for values in rows.values()) + initial_offset, sum(pages[0]["counts"].values()))
        return rows, pages

    def test_workspace_matches_actual_source_sql_with_unknown_target_freshness_and_zero(self):
        self.live_fixture()
        code = (self.root_code / "app/lib/mikrotik-collection.server.ts").read_text()
        sql = re.search(r"db.prepare\(`(WITH owned AS .*?)`\)\.bind\(tenant,id\)", code, re.S).group(1)
        fresh = re.search(r'const fresh="([^"]+)";', code).group(1)
        sql = sql.replace("${sender}", "SELECT 1 AS id").replace("${fresh}", fresh)
        sql = re.sub(r"\$\{fresh\.split.*?join\(\"\"\)\}", re.sub(r"\b(source_timestamp|received_at)\b", r"p.\1", fresh), sql)
        expected = self.original(sql)
        report = self.call(self.workspace_request())
        self.assertEqual(report["pings"], expected)
        self.assertEqual(next(row for row in expected if row["target_key"] == "gateway")["latency_ms"], 0)
        self.assertEqual(next(row for row in expected if row["target_key"] == self.targets[1]["target_key"])["status"], "unknown")
        self.assertEqual(next(row for row in expected if row["target_key"] == "google")["latency_ms"], 6)
        graph = (self.root_code / "app/lib/mikrotik-traffic-read.server.ts").read_text()
        graph_fresh = re.search(r'const fresh="([^"]+)";', graph).group(1)
        queries = re.findall(r"db.prepare\(`(SELECT rx_bps,tx_bps,source_timestamp AS observed_at.*?)`\)", graph, re.S)
        expected_graph = [self.original(query.replace("${sender}", "SELECT 1").replace("${fresh}", graph_fresh)) for query in queries]
        self.assertEqual(report["traffic"], expected_graph[0][0])
        self.assertEqual(report["history"], expected_graph[1][::-1])
        self.assertEqual(report["traffic"]["rx_bps"], 10)
        self.assertEqual(len(report["history"]), 2)
        self.assertNotIn("traffic", self.call(self.workspace_request(graph=False)))
        self.assertNotIn("pings", self.call(self.workspace_request(ping=False)))

    def test_ipam_matches_actual_source_sql_no_received_or_future_ceiling_or_version_filter(self):
        self.live_fixture()
        code = (self.root_code / "app/lib/ipam.server.ts").read_text()
        sql = re.search(r"db.prepare\(`(WITH latest AS \(.*?ORDER BY source_timestamp)`\)", code, re.S).group(1)
        request = self.ipam_request()
        expected = self.original(sql, (1, 1, request["cutoff"]))
        report = self.call(request)
        self.assertEqual(report["rows"], expected)
        self.assertEqual([row["latency_ms"] for row in report["rows"]], [0, 66, 55])
        self.assertGreater(report["rows"][-1]["source_timestamp"], self.instant)
        self.assertEqual(self.call(request | {"router_id": 999})["rows"], [])

    def test_status_both_modes_match_actual_worker_sql_and_boundary_predecessor(self):
        self.live_fixture()
        code = (self.root_code / "workers/app.ts").read_text()
        section = code[code.index("const marks=enabled.map"):code.index("const filteredMappings=", code.index("const marks=enabled.map"))]
        pings = re.findall(r"prepare\(`(WITH RECURSIVE targets.*?)`\)", section, re.S)
        ping_sql = pings[0].replace("${marks}", "1,2")
        rows, _ = self.all_status(self.status_request("ping", limit=2))
        self.assertEqual(rows["pingSamples"], self.original(ping_sql))
        self.assertTrue(all(row["target_label"] != "Current probe A" for row in rows["pingSamples"]))
        self.assertFalse(any(row["router_id"] == 1 and row["target_key"] == self.targets[0]["target_key"] for row in rows["pingSamples"]))
        full, pages = self.all_status(self.status_request(limit=2))
        self.assertEqual(full["pingSamples"], self.original(pings[1].replace("${routerMarks}", "1,2")))
        history = re.search(r"prepare\(`(SELECT p\.\*,r.name AS router_name FROM network_ingest_routers r CROSS JOIN network_router_ping_samples p.*?)`\)", section, re.S).group(1)
        self.assertEqual(full["pingHistory"], self.original(history.replace("${routerMarks}", "1,2")))
        traffic = re.search(r'prepare\("(WITH recent AS .*?)"\)\.bind', section).group(1)
        traffic = traffic.replace('"+routerMarks+"', "1,2")
        self.assertEqual(full["trafficSamples"], self.original(traffic))
        edge = next(row for row in full["trafficSamples"] if row["id"] == 9)
        self.assertEqual(edge["previous_source_timestamp"], "2026-12-06T23:59:00Z")
        self.assertEqual(edge["elapsed_seconds"], 60)
        self.assertTrue(any(row["router_id"] == 2 for row in full["pingHistory"]))
        self.assertGreater(len(pages), 1)
        self.assertTrue(any(row["source_timestamp"] > self.instant for row in full["trafficSamples"]))

    def test_status_keeps_complete_2881_per_interface_without_new_global_truncation(self):
        self.live_fixture(traffic_rows=2890)
        rows, pages = self.all_status(self.status_request(limit=1000))
        many = [row for row in rows["trafficSamples"] if row["interface_name"] == "many"]
        self.assertEqual(len(many), 2881)
        self.assertGreater(len(rows["trafficSamples"]), 2881)
        self.assertEqual(many[-1]["previous_rx_bps"], 8)
        self.assertEqual(many[-1]["rx_bps"], 9)
        self.assertGreater(len(pages), 2)

    def test_status_wire_pages_are_complete_and_fixed_during_append(self):
        self.live_fixture(large_pings=42)
        request = self.status_request("ping")
        first = self.call(request)
        self.assertIsNotNone(first["next_offset"])
        self.assertLess(len(first["records"]), first["counts"]["pingSamples"])
        self.assertLessEqual(len(json.dumps(first).encode()), 1024*1024)
        table = "network_router_ping_samples"
        after = self.minima[table]
        with closing(sqlite3.connect(self.source)) as db:
            db.row_factory = sqlite3.Row
            row = dict(db.execute("SELECT * FROM " + table + " WHERE id=5").fetchone())
        row.update(id=after+1, event_id="append-between-pages", target_key="new-target", latency_ms=777)
        self.call(self.request("publish_window", family="router_ping", after_id=after, through_id=after+1, source_sequence=after+1, rows=[row]))
        rest, pages = self.all_status(request | {"snapshot": first["snapshot_through_ids"], "offset": first["next_offset"]})
        assembled = [item["row"] for item in first["records"]] + rest["pingSamples"]
        self.assertEqual(len(assembled), first["counts"]["pingSamples"])
        self.assertFalse(any(row["event_id"] == "append-between-pages" for row in assembled))
        self.assertTrue(all(page["snapshot_through_ids"] == first["snapshot_through_ids"] for page in pages))
        fresh, _ = self.all_status(request)
        self.assertEqual(len(fresh["pingSamples"]), len(assembled)+1)

    def test_live_rejects_scope_coverage_snapshot_and_ambiguous_ipam(self):
        self.live_fixture()
        request = self.workspace_request()
        for field, value in (("router_ids", []), ("router_ids", [1, 1]), ("router_ids", [True]), ("targets", self.targets*2)):
            self.assert_error("invalid_history_scope", request | {field: value})
        self.assert_error("invalid_history_query", request | {"now_ms": self.now_ms-60001})
        self.assert_error("history_scope_mismatch", request | {"tenant_id": "foreign"})
        self.assert_error("history_not_caught_up", request | {"minimum_through_ids": self.minima | {"network_router_ping_samples": 999999}})
        self.assert_error("history_snapshot_unavailable", self.status_request(snapshot=self.minima | {"network_traffic_samples": 999999}))
        self.assert_error("invalid_history_page", self.status_request(offset=1))
        self.assert_error("invalid_history_page", self.status_request(offset=999999, snapshot=self.minima))
        row = self.window("router_ping")["rows"][0] | {"id": 10, "event_id": "ambiguous-gateway", "target_key": "gateway", "source_timestamp": "2026-12-07T23:58:00Z"}
        self.call(self.request("publish_window", family="router_ping", after_id=9, through_id=10, source_sequence=10, rows=[row]))
        self.assert_error("history_ambiguous_observation", self.ipam_request())

    def test_live_deadline_and_tail_identity_are_still_enforced(self):
        self.live_fixture()
        request = self.workspace_request()
        with self.assertRaises(self.history.HistoryError) as raised:
            self.store.execute(*self.signed(request), deadline=time.monotonic()-1)
        self.assertEqual(raised.exception.code, "history_request_timeout")
        original = self.store.reconcile.open_snapshot
        def replace_after_open(path):
            db = original(path)
            if path == self.store.tail:
                replacement = self.root / "replaced-tail.sqlite"
                replacement.write_bytes(path.read_bytes())
                replacement.chmod(0o600)
                replacement.replace(path)
            return db
        # First validate once so the replacement occurs in the live query seam.
        self.call(request)
        with patch.object(self.store.reconcile, "open_snapshot", side_effect=replace_after_open):
            self.assert_error("history_snapshot_changed", request)

    def test_ipam_keeps_null_destinations_and_ignores_ties_filtered_out_by_original_cutoff(self):
        self.live_fixture()
        base = self.window("router_ping")["rows"][0]
        duplicate = base | {"id": 10, "event_id": "stale-tie", "target_key": "gateway", "source_timestamp": "2026-12-07T23:58:00Z"}
        self.call(self.request("publish_window", family="router_ping", after_id=9, through_id=10, source_sequence=10, rows=[duplicate]))
        request = self.ipam_request(cutoff="2026-12-08T00:00:00.000Z")
        self.assertEqual([row["latency_ms"] for row in self.call(request)["rows"]], [55])
        rows = [base | {"id": 7+index, "event_id": "null-destination"+str(index), "target_key": target["target_key"],
                         "target_address": target["address"], "destination_ip": None, "latency_ms": 70+index,
                         "source_timestamp": "2026-12-08T00:03:00Z"} for index, target in enumerate(self.targets)]
        self.call(self.request("publish_window", family="custom_ping", after_id=6, through_id=8, source_sequence=8, rows=rows))
        probes = self.call(request)["rows"]
        self.assertEqual(len(probes), 2)
        self.assertTrue(all(row["destination_ip"] is None for row in probes))
        self.assertEqual({row["latency_ms"] for row in probes}, {70, 71})

    def test_single_unrepresentable_raw_record_fails_instead_of_disappearing(self):
        self.live_fixture()
        row = self.window("router_ping")["rows"][0] | {"id": 10, "event_id": "large-unicode-record", "target_key": "large", "raw_payload": "ব"*180000}
        self.call(self.request("publish_window", family="router_ping", after_id=9, through_id=10, source_sequence=10, rows=[row]))
        request = self.status_request("ping")
        first = self.call(request)
        self.assertIsNotNone(first["next_offset"])
        self.assert_error("history_record_too_large", request | {"offset": first["next_offset"], "snapshot": first["snapshot_through_ids"]})

    def test_ipam_same_target_latest_null_destination_ties_do_not_ambiguate_an_ip(self):
        self.live_fixture()
        base = self.window("router_ping")["rows"][0]
        for family, after, target in (("router_ping", 9, "gateway"), ("custom_ping", 6, self.targets[0]["target_key"])):
            rows = [base | {"id": after+1+index, "event_id": "same-target-null-"+family+str(index),
                            "target_key": target, "destination_ip": None, "latency_ms": 70+index,
                            "source_timestamp": "2026-12-08T00:03:00Z"} for index in range(2)]
            self.call(self.request("publish_window", family=family, after_id=after, through_id=after+2, source_sequence=after+2, rows=rows))
        request = self.ipam_request(cutoff="2026-12-08T00:00:00.000Z")
        probes = self.call(request)["rows"]
        self.assertEqual(len(probes), 2)
        self.assertTrue(all(row["destination_ip"] is None for row in probes))
        self.assertTrue(all(row["latency_ms"] in (70, 71) for row in probes))
        # If one possible latest winner has an actionable IP, keep rejecting
        # the undefined choice between that row and a NULL-destination row.
        concrete = base | {"id": 9, "event_id": "same-target-concrete", "target_key": self.targets[0]["target_key"],
                           "destination_ip": "1.1.1.1", "latency_ms": 99, "source_timestamp": "2026-12-08T00:03:00Z"}
        self.call(self.request("publish_window", family="custom_ping", after_id=8, through_id=9, source_sequence=9, rows=[concrete]))
        self.assert_error("history_ambiguous_observation", request)


if __name__ == "__main__":
    unittest.main()

"""Generic graph semantics on real producer archives and the durable receiver."""
import datetime
import hashlib
from pathlib import Path
import sqlite3
import unittest
from contextlib import closing

import test_history as fixtures


class HistorySeriesTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixtures.HistoryRuntimeTests.setUpClass()

    @classmethod
    def tearDownClass(cls):
        fixtures.HistoryRuntimeTests.tearDownClass()

    def setUp(self):
        self.fixture = fixtures.HistoryRuntimeTests()
        self.fixture.setUp()

    def tearDown(self):
        self.fixture.tearDown()

    def request(self, **changes):
        values = {"router_id": 1, "interface": "wan", "range": "custom", "from_date": "2026-12-08",
                  "to_date": "2026-12-08", "now_ms": self.fixture.now * 1000, "minimum_through_id": 7}
        values.update(changes)
        return self.fixture.request("traffic_series", **values)

    def publish(self):
        f = self.fixture
        with closing(sqlite3.connect(f.source)) as db:
            db.row_factory = sqlite3.Row
            rows = [dict(row) for row in db.execute("SELECT * FROM network_traffic_samples WHERE id>2 ORDER BY id")]
            sequence = db.execute("SELECT seq FROM sqlite_sequence WHERE name='network_traffic_samples'").fetchone()[0]
        after = 2
        for start in range(0, len(rows), 512):
            window = rows[start:start + 512]
            f.call(f.request("publish_window", family="traffic", after_id=after, through_id=window[-1]["id"],
                             source_sequence=sequence, rows=window))
            after = window[-1]["id"]
        return after

    def pins(self):
        f = self.fixture
        return {str(path): hashlib.sha256(path.read_bytes()).hexdigest()
                for path in [f.source, *f.store.archives.values(), f.store.tail]}

    def test_union_averages_delayed_ids_scope_and_read_only(self):
        f = self.fixture
        with closing(sqlite3.connect(f.source)) as db:
            db.executemany("INSERT INTO network_traffic_samples VALUES(?,?,?,?,?,?,?,?)", [
                (11, 1, "late11", "wan", 30, 60, "2026-12-07T18:10:00Z", "2026-12-08T00:00:00Z"),
                (12, 1, "late12", "wan", 80, 160, "2026-12-07T18:20:00Z", "2026-12-08T00:00:00Z"),
                (13, 2, "foreign", "private-link", 9999, 9999, "2026-12-07T18:20:00Z", "2026-12-08T00:00:00Z")])
            db.commit()
        self.publish()
        before = self.pins()
        reply = f.call(self.request(minimum_through_id=13))
        self.assertEqual(reply["interfaces"], ["wan"])
        self.assertEqual(reply["rows"][0]["bucket"], "2026-12-07T18:00:00")
        self.assertEqual(reply["rows"][0]["rx_bps"], 40)
        self.assertEqual(reply["rows"][0]["sample_count"], 3)
        self.assertEqual(reply["rows"][0]["peak_rx_bps"], 80)
        self.assertEqual(sum(row["sample_count"] for row in reply["rows"]), 4)
        self.assertEqual(self.pins(), before)
        self.assertEqual(Path(f.store._series_module.__file__).parent, f.app)

    def test_discovery_without_selected_interface_and_no_phantom_rows(self):
        f = self.fixture
        self.publish()
        discovery = f.call(self.request(interface=""))
        self.assertEqual(discovery["interfaces"], ["wan"])
        self.assertEqual(discovery["rows"], [])
        unknown = f.call(self.request(interface="not-recorded"))
        self.assertEqual(unknown["rows"], [])

    def test_query_scope_coverage_and_clock_rejected(self):
        f = self.fixture
        with self.assertRaises(f.history.HistoryError) as error:
            f.call(self.request())
        self.assertEqual(error.exception.code, "history_not_caught_up")
        self.publish()
        for changes in ({"router_id": "1 OR 1=1"}, {"interface": "bad\x00name"}, {"range": "__proto__"},
                        {"from_date": "2026-02-30"}, {"to_date": "2028-12-08"}, {"now_ms": (f.now - 61) * 1000},
                        {"table": "customers"}, {"path": str(f.source)}, {"minimum_through_id": -1}):
            with self.subTest(changes=changes), self.assertRaises(f.history.HistoryError) as error:
                f.call(self.request(**changes))
            self.assertEqual(error.exception.status, 400)

    def test_lifetime_bucket_units_and_dhaka_boundaries(self):
        f = self.fixture
        with closing(sqlite3.connect(f.source)) as db:
            ident = 11
            for port, days in (("minute", .01), ("hour", 20), ("day", 100), ("month", 800)):
                for offset in (0, days):
                    stamp = (datetime.datetime(2026, 12, 7, 18, 30, tzinfo=datetime.timezone.utc)
                             - datetime.timedelta(days=offset)).isoformat().replace("+00:00", "Z")
                    db.execute("INSERT INTO network_traffic_samples VALUES(?,?,?,?,?,?,?,?)",
                               (ident, 1, "lifetime" + str(ident), port, 10, 20, stamp, stamp))
                    ident += 1
            db.commit()
        through = self.publish()
        for port in ("minute", "hour", "day", "month"):
            reply = f.call(self.request(interface=port, range="lifetime", from_date=None, to_date=None,
                                        minimum_through_id=through))
            self.assertEqual({row["bucket_unit"] for row in reply["rows"]}, {port})
            self.assertEqual(sum(row["sample_count"] for row in reply["rows"]), 2)
            self.assertTrue(reply["rows"][-1]["bucket"].startswith("2026-12-08" if port != "month" else "2026-12"))

    def test_raw_limit_returns_newest_actual_rows_and_keeps_gaps(self):
        f = self.fixture
        with closing(sqlite3.connect(f.source)) as db:
            for index in range(3005):
                stamp = datetime.datetime.fromtimestamp(f.now - (3005-index)/10,
                    datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
                db.execute("INSERT INTO network_traffic_samples VALUES(?,?,?,?,?,?,?,?)",
                           (11+index, 1, "bounded"+str(index), "bounded", index, index*2, stamp, stamp))
            db.commit()
        through = self.publish()
        reply = f.call(self.request(interface="bounded", range="hour", from_date=None, to_date=None,
                                    minimum_through_id=through))
        self.assertEqual(len(reply["rows"]), 3000)
        self.assertEqual(reply["rows"][0]["id"], 16)
        self.assertEqual(reply["rows"][-1]["id"], 3015)
        self.assertTrue(all(row["sample_count"] == 1 for row in reply["rows"]))
        self.assertTrue(all(row["rx_bps"] == row["peak_rx_bps"] for row in reply["rows"]))


    def test_signed_archive_range_and_pin(self):
        f = self.fixture
        day = (datetime.datetime.fromtimestamp(f.now, datetime.timezone.utc).date()
               - datetime.timedelta(days=2)).isoformat()
        path = f.archive / 'nms-history.sqlite'
        with closing(sqlite3.connect(path)) as db:
            db.executescript('''CREATE TABLE nms_metric_samples(device_id, metric_key, entity_key, source_timestamp, metric_value, metric_text);
              CREATE TABLE nms_metric_hourly(device_id, metric_key, entity_key, bucket_at, avg_value);
              CREATE TABLE nms_metric_daily(device_id, metric_key, entity_key, bucket_date, avg_value);''')
            db.executemany('INSERT INTO nms_metric_samples VALUES(?,?,?,?,?,?)', [
                (1, 'rx', 'onu:1', day + ' 12:00:00', -21.5, None),
                (2, 'rx', 'onu:1', day + ' 12:00:00', -9, None),
                (1, 'rx', 'onu:2', day + ' 12:00:00', -8, None)])
            db.commit()
        path.chmod(0o600)
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        request = f.request('nms_archive_graph', device_id=1, metric_key='rx', entity_key='onu:1',
                            from_date=day, to_date=day, archive_sha256=digest)
        with self.assertRaisesRegex(f.history.HistoryError, 'nms_archive_unavailable'):
            f.call(request)
        f.store.close()
        f.config['nms_archive'] = {'sha256':digest, 'covered_from':day, 'covered_through':day}
        f.save_config()
        f.store = f.history.HistoryStore(f.config_file, clock=lambda: f.now)
        self.assertEqual(f.call(request)['rows'], [
            {'source_timestamp':day + ' 12:00:00', 'metric_value':-21.5, 'metric_text':None}])
        with self.assertRaisesRegex(f.history.HistoryError, 'nms_archive_coverage_unavailable'):
            f.call({**request, 'from_date':'2001-01-01'})
        with self.assertRaisesRegex(f.history.HistoryError, 'history_scope_mismatch'):
            f.call({**request, 'tenant_id':'other-tenant'})
        with self.assertRaisesRegex(f.history.HistoryError, 'nms_archive_coverage_unavailable'):
            f.call({**request, 'archive_sha256':'0'*64})
        with closing(sqlite3.connect(path)) as db:
            db.execute('UPDATE nms_metric_samples SET metric_value=0')
            db.commit()
        with self.assertRaisesRegex(f.history.HistoryError, 'nms_archive_mismatch'):
            f.call(request)


if __name__ == "__main__":
    unittest.main()

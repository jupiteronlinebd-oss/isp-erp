#!/usr/bin/env python3
"""No network or services. Exercise the real collector with isolated SQLite."""
from contextlib import closing
from pathlib import Path
import runpy
import sqlite3
import tempfile
import unittest

noc = runpy.run_path(str(Path(__file__).parent / "mikrotik/oracle-smart-noc.py"))
T = 1800000000


class NocTests(unittest.TestCase):
    def setUp(self):
        self.handle = tempfile.TemporaryDirectory()
        self.addCleanup(self.handle.cleanup)
        self.file = Path(self.handle.name)/"alerts.db"
        self.db = sqlite3.connect(self.file)
        self.addCleanup(self.db.close)
        noc["initialize"](self.db, "site")
        self.sent = []
        self.rules = [{"kind": k, "id": i} for i, k in enumerate(noc["RULES"].values(), 1)]

    def submit(self, body):
        self.sent.append(body)
        return {"state": "sent"}

    def poll(self, tick, optical=(), ping=(), submit=None):
        data = {"rules": self.rules, "optical": optical, "ping": ping}
        noc["cycle"](self.db, data, submit or self.submit, tick)

    @staticmethod
    def onu(identity, stamp, rx=None, pon="1/2", device=11, down=None, status=None):
        return {"device": device, "id": identity, "pon": pon, "splitter": 21, "rx": rx, "stamp": stamp,
                "status": status or ("los" if down is not None else "online"), "down": down}

    @staticmethod
    def ping(stamp, loss):
        return {"device": 8, "target": "gateway", "id": 7, "stamp": stamp, "loss": loss}

    def test_outage_requires_distinct_fresh_transitions_and_recovery_evidence(self):
        a = self.onu(1, T, down=T-10)
        samples = [a, a, self.onu(2, T, down=T-190), self.onu(3, T, pon="2", down=T),
                   self.onu(4, T, device=12, down=T), self.onu(5, T, down=T, status="unknown")]
        self.poll(T, samples)
        self.assertFalse(self.sent)
        b = self.onu(2, T+30, down=T+30)
        self.poll(T+30, [a, b])
        self.poll(T+60, [a, b])
        self.assertEqual([p["kind"] for p in self.sent], ["pon"])
        self.assertIn('"splitter": 21', self.db.execute("SELECT evidence FROM incidents").fetchone()[0])
        self.poll(T+90, [self.onu(1, T+90, -18)])
        self.assertIsNone(self.db.execute("SELECT closed FROM incidents").fetchone()[0])
        self.poll(T+120, [self.onu(i, T+120, -18) for i in (1, 2)])
        self.assertEqual(self.db.execute("SELECT closed FROM incidents").fetchone()[0], T+120)
        self.poll(T+180, [self.onu(i, T+180, down=T+180) for i in (1, 2)])
        self.assertEqual(len(self.sent), 2)

    def test_predictions_and_ambiguous_delivery(self):
        def timeout(body):
            self.sent.append(body)
            raise TimeoutError()
        for i, loss in enumerate((1, 9, 16)):
            tick = T+i*60
            self.poll(tick, [self.onu(1, tick, -22-i)], [self.ping(tick, loss)], timeout)
        self.assertCountEqual([p["kind"] for p in self.sent], ["rx", "ping"])
        self.assertEqual(self.db.execute("SELECT count(*) FROM deliveries WHERE state='unknown'").fetchone()[0], 2)
        with closing(sqlite3.connect(self.file)) as other:
            noc["initialize"](other, "site")
            with self.assertRaises(ValueError):
                noc["initialize"](other, "other-tenant")
            noc["cycle"](other, {"rules": self.rules, "optical": [self.onu(1, T+180, -26)],
                                 "ping": [self.ping(T+180, 19)]}, self.submit, T+180)
        self.assertEqual(len(self.sent), 2)
        self.poll(T+240, [self.onu(1, T+240, -18)], [self.ping(T+240, 0)])
        self.assertEqual(self.db.execute("SELECT count(*) FROM incidents WHERE closed IS NULL").fetchone()[0], 0)

    def test_sparse_invalid_late_and_no_channels(self):
        for t, loss in [(0, 10), (60, None), (120, 17), (60, 99), (600, 90)]:
            self.poll(T+t, ping=[self.ping(T+t, loss)])
        self.assertFalse(self.sent)
        self.rules = []
        self.poll(T+660, ping=[self.ping(T+660, 80)])
        self.assertEqual(self.db.execute("SELECT kind FROM incidents").fetchone()[0], "ping")
        self.assertFalse(self.sent)
        self.poll(T+31*86400)
        self.assertEqual(self.db.execute("SELECT count(*) FROM incidents").fetchone()[0], 0)

    def test_paged_snapshot_requires_unchanged_scope(self):
        frames = iter([{"tenant":"one", "pop":1, "rows":[]},
                       {"tenant":"one", "pop":1, "rows":[{"id":12}], "more":True},
                       {"tenant":"one", "pop":2, "rows":[]}])
        with self.assertRaises(ValueError):
            noc["snapshot"](lambda req: next(frames))
        self.assertIsNone(noc["snapshot"](lambda req: {"paused":True}))


if __name__ == "__main__":
    unittest.main()

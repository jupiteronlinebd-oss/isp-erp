#!/usr/bin/env python3
# JupiterBD Oracle Smart NOC managed component
"""One isolated Smart NOC poll. No direct router, D1 or provider credentials."""
from collections import defaultdict
from contextlib import closing
from pathlib import Path
import hashlib
import json
import math
import os
import runpy
import sqlite3
import sys
import time

RULES = {"pon": "group_power_drop", "rx": "onu_power", "ping": "device_down"}
NODE = "/usr/local/lib/jupiter-collector-node/node.py"


def snapshot(submit):
    policy = submit({"op": "noc-snapshot", "feed": "rules"})
    if policy.get("paused") is True:
        return None
    scope = [policy["tenant"], policy["pop"]]
    if not scope[0] or not scope[1] or not isinstance(policy["rows"], list):
        raise ValueError("Missing scope")
    feeds = {}
    for feed in ("optical", "ping"):
        rows, cursor = [], {}
        for _ in range(128):
            page = submit({"op": "noc-snapshot", "feed": feed, **cursor})
            if page.get("paused") is True:
                return None
            if [page["tenant"], page["pop"]] != scope:
                raise ValueError("Scope changed")
            rows.extend(page["rows"])
            if feed == "optical" and page.get("more"):
                cursor = {"after": rows[-1]["id"]}
            elif feed == "ping" and page.get("next"):
                cursor = dict(zip(("after", "target"), page["next"], strict=True))
            else:
                break
        else:
            raise ValueError("Incomplete observation window")
        feeds[feed] = rows
    return {"scope": scope, "rules": policy["rows"], **feeds}


def initialize(db, binding):
    db.executescript("""
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA max_page_count=16384;
      PRAGMA journal_size_limit=4194304;
      CREATE TABLE IF NOT EXISTS binding(id INTEGER PRIMARY KEY CHECK(id=1), tag TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS signals(k TEXT PRIMARY KEY, stamp INTEGER, value REAL, previous INTEGER, prior REAL);
      CREATE TABLE IF NOT EXISTS incidents(id INTEGER PRIMARY KEY AUTOINCREMENT,
        k TEXT, kind TEXT, opened INTEGER, seen INTEGER, evidence TEXT, closed INTEGER);
      CREATE UNIQUE INDEX IF NOT EXISTS active_alarm ON incidents(k) WHERE closed IS NULL;
      CREATE TABLE IF NOT EXISTS deliveries(incident INTEGER, rule INTEGER, state TEXT, PRIMARY KEY(incident,rule));
    """)
    with db:
        db.execute("INSERT OR IGNORE INTO binding VALUES(1,?)", (binding,))
        if db.execute("SELECT tag FROM binding").fetchone()[0] != binding:
            raise ValueError("Collector binding mismatch")


def trend(db, key, stamp, value, optical):
    """Require three ordered readings, a plausible rate and two adverse intervals.
    A sustained breach is also actionable. Missing values break the sequence."""
    prev = db.execute("SELECT stamp,value,previous,prior FROM signals WHERE k=?", (key,)).fetchone()
    if prev and stamp <= prev[0]:
        return None
    last, old, before, prior = prev or (None,)*4
    if last is None or not 15 <= stamp-last <= 180:
        last = old = None
    db.execute("""INSERT INTO signals VALUES(?,?,?,?,?) ON CONFLICT(k) DO UPDATE SET
        stamp=excluded.stamp,value=excluded.value,previous=excluded.previous,prior=excluded.prior""",
               (key, stamp, value, last, old))
    if value is None:
        return None
    # Canonical preventive Rx boundary -25 dBm. Ping loss is in percent.
    current = -value if optical else value
    boundary, minimum, delta = (25, 21, 1) if optical else (20, 5, 5)
    if current < minimum:
        return False
    if old is None:
        return None
    previous = -old if optical else old
    if min(current, previous) >= boundary:
        return True
    if prior is None or before is None or stamp-before > 300:
        return None
    first = -prior if optical else prior
    projected = current+(current-first)*min(60, stamp-last)/(stamp-before)
    if first < previous < current and current-first >= delta and projected >= boundary:
        return True
    return False if max(current, previous) < boundary and current <= previous else None


def evaluate(db, data, now):
    groups = defaultdict(list)
    fresh_keys = set()

    def signal(kind, identity, row, state, details):
        if state is None:
            return
        key = json.dumps([kind, *identity], separators=(",", ":"))
        stamp = row["stamp"]
        current = db.execute("SELECT id,seen FROM incidents WHERE k=? AND closed IS NULL", (key,)).fetchone()
        if current and stamp <= current[1]:
            return
        if not state:
            if current:
                db.execute("UPDATE incidents SET closed=? WHERE id=?", (stamp, current[0]))
            return
        evidence = {"kind": kind, "device": row["device"], "id": row["id"], "stamp": stamp, **details}
        if current:
            db.execute("UPDATE incidents SET seen=?,evidence=? WHERE id=?",
                       (stamp, json.dumps(evidence), current[0]))
        else:
            incident = db.execute("INSERT INTO incidents(k,kind,opened,seen,evidence) VALUES(?,?,?,?,?)",
                                  (key, kind, stamp, stamp, json.dumps(evidence))).lastrowid
            db.executemany("INSERT INTO deliveries VALUES(?,?,'pending')",
                           [(incident, r["id"]) for r in data["rules"] if r["kind"] == RULES[kind]])
        fresh_keys.add(key)

    for feed, kind in (("optical", "rx"), ("ping", "ping")):
        optical = kind == "rx"
        for row in data[feed]:
            stamp = row["stamp"]
            if type(stamp) is not int or not 0 <= now-stamp <= 180:
                continue
            identity = [row["device"], row["id"], row["pon"] if optical else row["target"]]
            if optical:
                groups[row["device"], row["pon"]].append(row)
            value = row["rx"] if optical else row["loss"]
            if (type(value) not in (int, float) or not math.isfinite(value)
                    or (optical and (row["status"] != "online" or not -80 <= value <= 25))
                    or (not optical and not 0 <= value <= 100)):
                value = None
            active = trend(db, json.dumps([kind, *identity]), stamp, value, optical)
            details = {"rx": value, "pon": row["pon"]} if optical else {"loss": value, "target": row["target"]}
            signal(kind, identity, row, active, details)

    for (device, pon), group in groups.items():
        # The server requires exactly one verified mapping in each direction.
        affected = {r["id"]: r for r in group if r["status"] in ("offline", "los")
                    and type(r.get("down")) is int and now-180 <= r["down"] <= r["stamp"]}
        key = json.dumps(["pon", device, pon], separators=(",", ":"))
        existing = db.execute("SELECT evidence FROM incidents WHERE k=? AND closed IS NULL", (key,)).fetchone()
        prior = set(json.loads(existing[0])["members"]) if existing else set()
        if len(affected) >= 2:
            splitters = {v.get("splitter") for v in affected.values()}
            detail = {"pon": pon, "members": sorted(prior | set(affected)),
                      "splitter": next(iter(splitters)) if len(splitters) == 1 else None}
            signal("pon", [device, pon], max(affected.values(), key=lambda v: v["stamp"]), True, detail)
        elif prior and prior.issubset({r["id"] for r in group if r["status"] == "online"}):
            signal("pon", [device, pon], max(group, key=lambda v: v["stamp"]), False, {})

    # Retention applies only to this dedicated Oracle Smart NOC database.
    db.execute("DELETE FROM signals WHERE stamp<?", (now-3600,))
    db.execute("DELETE FROM incidents WHERE coalesce(closed,seen)<?", (now-30*86400,))
    db.execute("DELETE FROM deliveries WHERE NOT EXISTS(SELECT 1 FROM incidents WHERE id=incident)")
    return fresh_keys


def cycle(db, data, submit, now):
    with db:
        db.execute("BEGIN IMMEDIATE")
        fresh = evaluate(db, data, now)
    rows = db.execute("""SELECT i.id,i.k,i.evidence,d.rule FROM incidents i JOIN deliveries d ON d.incident=i.id
        WHERE i.closed IS NULL AND i.seen>=? AND d.state='pending' ORDER BY i.kind='pon' DESC,i.id""",
                      (now-180,)).fetchall()
    for incident, key, raw, rule in [row for row in rows if row[1] in fresh][:8]:
        evidence = json.loads(raw)
        payload = {k: evidence[k] for k in ("kind", "device", "id", "stamp", "target") if k in evidence}
        # Durable at-most-once claim. Never replay an uncertain HTTP response.
        with db:
            if db.execute("""UPDATE deliveries SET state='claimed'
                 WHERE incident=? AND rule=? AND state='pending'
                 AND EXISTS(SELECT 1 FROM incidents WHERE id=? AND evidence=? AND closed IS NULL)""",
                          (incident, rule, incident, raw)).rowcount != 1:
                continue
        try:
            state = submit({"op": "noc-relay", "rule": rule, **payload}).get("state")
        except Exception:
            state = "unknown"
        if state not in ("sent", "failed", "skipped"):
            state = "unknown"
        with db:
            db.execute("UPDATE deliveries SET state=? WHERE incident=? AND rule=?", (state, incident, rule))


def main():
    probe = sys.argv[1:] == ["--check"]
    if sys.argv[1:] and not probe:
        raise ValueError("Invalid argument")
    cfg = json.loads((Path(os.environ["CREDENTIALS_DIRECTORY"])/"node.json").read_text())
    rpc = runpy.run_path(NODE)["rpc"]

    def submit(body):
        return rpc(cfg, cfg["key"], body)

    data = snapshot(submit)
    if not data:
        if probe:
            print("Smart NOC paused by the current collector policy or source mode.")
        return
    binding = hashlib.sha256(json.dumps([cfg["origin"], cfg["node"], data["scope"]]).encode()).hexdigest()
    state = Path(os.environ["STATE_DIRECTORY"])/"noc.sqlite"
    with closing(sqlite3.connect(":memory:" if probe else state)) as db:
        initialize(db, binding)
        if probe:
            if state.exists():
                with closing(sqlite3.connect(state.as_uri()+"?mode=ro", uri=True)) as installed:
                    if installed.execute("SELECT tag FROM binding").fetchone()[0] != binding:
                        raise ValueError("Collector binding mismatch")
            status = "ready" if data["optical"] or data["ping"] else "idle"
            print("Smart NOC %s. Verified optical rows %d, ping targets %d, configured relays %d." %
                  (status, len(data["optical"]), len(data["ping"]), len(data["rules"])))
        else:
            cycle(db, data, submit, int(time.time()))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Keep receiver credentials, measurements and request parameters out of journald.
        sys.exit("Smart NOC deferred ("+type(error).__name__+").")

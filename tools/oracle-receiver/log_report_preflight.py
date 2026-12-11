#!/usr/bin/env python3
"""Local, read-only Oracle receiver shape check. No event values or network calls.

Run against an authorized receiver.db on its host. Output contains only fixed
schema labels and bounded aggregate counts, never event IDs, addresses, tokens,
source values or raw data. This does not establish live ingestion or identity.
"""
import argparse
from collections import Counter
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile

KEYS = (
    "event_id", "source", "source_id", "event_type", "timestamp", "records",
    "source_ip", "source_port", "destination_ip", "destination_port",
    "translated_source_ip", "translated_source_port", "private_ip",
    "private_port", "public_ip", "public_port", "protocol", "bytes", "packets",
    "first_seen_at", "last_seen_at", "mapping_started_at", "mapping_ended_at",
    "router_ip", "exporter_ip", "mac", "username", "session_id",
)
MAX_PAYLOAD = 1024 * 1024
MAX_RECORDS = 50

def inspect(path, limit):
    if not 1 <= limit <= 100:
        raise ValueError("Invalid sample limit")
    path = Path(path).resolve(strict=True)
    if not path.is_file():
        raise ValueError("Expected database file")
    counts = Counter()
    fields = Counter()
    # URI read-only preserves normal WAL visibility, unlike immutable mode.
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=5)) as db:
        db.execute("PRAGMA query_only=ON")
        columns = {r[1] for r in db.execute("PRAGMA table_info(events)")}
        if not {"event_id", "source", "payload", "received_at"} <= columns:
            raise ValueError("Unexpected receiver schema")
        cursor = db.execute(
            "SELECT CASE WHEN length(CAST(payload AS BLOB)) <= ? THEN payload END "
            "FROM events ORDER BY rowid DESC LIMIT ?", (MAX_PAYLOAD, limit))
        for (raw,) in cursor:
            counts["sampled"] += 1
            if not isinstance(raw, str):
                counts["oversize_or_unreadable"] += 1
                continue
            try:
                event = json.loads(raw)
            except (ValueError, RecursionError):
                counts["invalid_json"] += 1
                continue
            if not isinstance(event, dict):
                counts["non_object"] += 1
                continue
            counts["objects"] += 1
            # Only fixed, known labels; unknown source fields never leave host.
            for label, candidate in (("root", event), ("payload", event.get("payload")),
                                     ("data", event.get("data"))):
                if not isinstance(candidate, dict):
                    continue
                for key in KEYS:
                    if key in candidate:
                        fields[label + "." + key] += 1
                kind = candidate.get("event_type")
                if kind in ("flow_batch", "nat_mapping_batch"):
                    counts[label + "." + kind] += 1
                records = candidate.get("records")
                if not isinstance(records, list):
                    continue
                if len(records) > MAX_RECORDS:
                    counts[label + ".records_capped"] += 1
                for record in records[:MAX_RECORDS]:
                    if not isinstance(record, dict):
                        continue
                    counts[label + ".record_objects"] += 1
                    for key in KEYS:
                        if key in record:
                            fields[label + ".records." + key] += 1
    return {"sample_limit": limit, "counts": dict(counts),
            "known_field_presence": dict(fields),
            "live_verified": False, "values_exported": False}

def self_test():
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / "sample.db"
        event = {"event_id": "PRIVATE_ID", "source": "PRIVATE_SOURCE",
                 "payload": {"event_type": "flow_batch", "records": [
                     {"source_ip": "192.0.2.1", "PRIVATE_UNKNOWN_KEY": "PRIVATE_VALUE"}]}}
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("CREATE TABLE events(event_id TEXT, source TEXT, payload TEXT, received_at TEXT)")
            db.execute("INSERT INTO events VALUES (?, ?, ?, ?)",
                       ("PRIVATE_ID", "PRIVATE_SOURCE", json.dumps(event), "2026-01-01"))
        before = path.read_bytes()
        result = inspect(path, 1)
        assert result["counts"]["payload.flow_batch"] == 1
        assert result["known_field_presence"]["payload.records.source_ip"] == 1
        assert "PRIVATE" not in json.dumps(result) and "192.0.2.1" not in json.dumps(result)
        assert before == path.read_bytes()
        try:
            inspect(Path(d) / "missing.db", 1)
        except FileNotFoundError:
            pass
        else:
            raise AssertionError("Missing database accepted")
        assert not (Path(d) / "missing.db").exists()
    print("Synthetic read-only/privacy checks passed")

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db")
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test and not args.db:
        self_test()
        return
    if not args.db or args.self_test:
        parser.error("Choose --db or --self-test")
    try:
        print(json.dumps(inspect(args.db, args.limit), indent=2, sort_keys=True))
    except (ValueError, OSError, sqlite3.Error):
        print("Preflight failed: check database path, access and schema locally.", file=sys.stderr)
        sys.exit(1)

if __name__ == "__main__":
    main()

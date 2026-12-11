import csv
import io
import os
import json
import hmac
import sqlite3
import socket
import shutil
from contextlib import closing
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DB = "/data/receiver.db"
TOKEN = os.environ["COLLECTOR_TOKEN"]
MAX_BODY = 1024 * 1024
READ_TIMEOUT_SECONDS = 10
TELEMETRY_FAMILIES = {"ping", "bandwidth", "nms", "switch", "btrc", "pppoe"}
TELEMETRY_MAX_BYTES = 120 * 1024 * 1024
TELEMETRY_RETENTION_DAYS = 30
MAX_TELEMETRY_PAYLOAD = 8192
MAX_QUERY_ROWS = 500
MAX_EXPORT_PAYLOAD = 4 * 1024 * 1024
MIN_FREE_BYTES = 256 * 1024 * 1024

class EventConflict(ValueError):
    """An immutable event ID was reused for different event content."""

def reject_nonfinite(value):
    raise ValueError("Non-finite JSON number")

def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON object key")
        result[key] = value
    return result

def parse_event(raw):
    return json.loads(raw, parse_constant=reject_nonfinite, object_pairs_hook=unique_object)

def canonical_event(event):
    return json.dumps(event, sort_keys=True, separators=(",", ":"), allow_nan=False)

def connect():
    db = sqlite3.connect(DB, timeout=30)
    db.execute("PRAGMA journal_mode=WAL")
    # An ACK is emitted only after SQLite has durably committed the event.
    db.execute("PRAGMA synchronous=FULL")
    db.execute("""
        CREATE TABLE IF NOT EXISTS events (
            event_id TEXT PRIMARY KEY,
            source TEXT NOT NULL,
            payload TEXT NOT NULL,
            received_at TEXT NOT NULL
        )
    """)
    db.commit()
    return db

def persist_event(event):
    payload = canonical_event(event)
    now = datetime.now(timezone.utc).isoformat()
    # Connection context managers commit/rollback but do not close connections.
    # Close every request's connection as well as committing before its ACK.
    with closing(connect()) as db:
        with db:
            cursor = db.execute(
                "INSERT OR IGNORE INTO events VALUES (?, ?, ?, ?)",
                (event["event_id"], event["source"], payload, now)
            )
            duplicate = cursor.rowcount != 1
            if duplicate:
                existing = db.execute(
                    "SELECT source, payload FROM events WHERE event_id=?",
                    (event["event_id"],)
                ).fetchone()
                try:
                    same_event = (existing is not None
                                  and existing[0] == event["source"]
                                  and canonical_event(parse_event(existing[1])) == payload)
                except (ValueError, TypeError, RecursionError):
                    same_event = False
                if not same_event:
                    # Never acknowledge a different event that INSERT OR IGNORE
                    # did not retain. Preserve the original and keep the sender's
                    # conflicting event pending for operator reconciliation.
                    raise EventConflict("Event ID conflict")
        return duplicate

def connect_telemetry():
    # A separate database keeps retention independent of the existing event archive.
    db = sqlite3.connect(DB + ".telemetry", timeout=10)
    # Set the mode before creating any tables. Existing databases keep their
    # format and reuse reclaimed pages until migrated with an offline VACUUM.
    db.execute("PRAGMA auto_vacuum=INCREMENTAL")
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA max_page_count=32768")
    db.execute("PRAGMA journal_size_limit=8388608")
    db.execute("""
        CREATE TABLE IF NOT EXISTS telemetry (
            family TEXT NOT NULL, source TEXT NOT NULL, event_id TEXT NOT NULL,
            received_at TEXT NOT NULL, payload TEXT NOT NULL,
            PRIMARY KEY(family, source, event_id)
        )
    """)
    db.execute("CREATE INDEX IF NOT EXISTS telemetry_received ON telemetry(received_at)")
    db.execute("CREATE INDEX IF NOT EXISTS telemetry_family_received ON telemetry(family,received_at)")
    db.execute("""CREATE TABLE IF NOT EXISTS telemetry_policy (
        id INTEGER PRIMARY KEY CHECK(id=1), retention_days INTEGER NOT NULL,
        max_bytes INTEGER NOT NULL, reserve_bytes INTEGER NOT NULL
    )""")
    return db


RAW_SAMPLE = "NOT (family='btrc' AND source='dis-monthly')"


def telemetry_pressure(db, incoming_bytes=0):
    pages = db.execute("PRAGMA page_count").fetchone()[0]
    free_pages = db.execute("PRAGMA freelist_count").fetchone()[0]
    page_size = db.execute("PRAGMA page_size").fetchone()[0]
    settings = db.execute("SELECT max_bytes,reserve_bytes FROM telemetry_policy WHERE id=1").fetchone()
    maximum, reserve = settings or (TELEMETRY_MAX_BYTES, MIN_FREE_BYTES)
    available = shutil.disk_usage(os.path.dirname(os.path.abspath(DB))).free
    # Keep margin for indexes, headers and WAL growth alongside the payload.
    required = incoming_bytes + 8 * page_size if incoming_bytes else 0
    return (pages - free_pages) * page_size + required > maximum or available < reserve


def rotate_telemetry(db, now, incoming_bytes=0):
    policy = db.execute("SELECT retention_days FROM telemetry_policy WHERE id=1").fetchone()
    days = policy[0] if policy else TELEMETRY_RETENTION_DAYS
    cutoff = (now - timedelta(days=days)).isoformat()
    db.execute("DELETE FROM telemetry WHERE received_at < ? AND " + RAW_SAMPLE, (cutoff,))
    # Short transactions bound the work per request. Each deletion is always
    # oldest first, with rowid breaking arrival-time ties deterministically.
    return telemetry_pressure(db, incoming_bytes)


def reclaim_telemetry(db, incoming_bytes):
    # Commit each eviction before checking the filesystem again. A failed
    # incoming write must not roll back the disk-pressure cleanup.
    for _ in range(8):
        with db:
            db.execute("BEGIN IMMEDIATE")
            if not telemetry_pressure(db, incoming_bytes):
                return
            removed = db.execute("DELETE FROM telemetry WHERE rowid IN (SELECT rowid FROM telemetry WHERE "
                                 + RAW_SAMPLE + " ORDER BY received_at,rowid LIMIT 128)").rowcount
            if not removed:
                return
            db.execute("PRAGMA incremental_vacuum(256)")
        db.execute("PRAGMA wal_checkpoint(TRUNCATE)")

def store_telemetry(event):
    family = event.get("family")
    if not isinstance(family, str) or family not in TELEMETRY_FAMILIES:
        raise ValueError("Unknown telemetry family")
    if not isinstance(event.get("payload"), dict):
        raise ValueError("Telemetry payload must be an object")
    payload = canonical_event(event["payload"])
    budget = MAX_TELEMETRY_PAYLOAD if family in {"ping", "bandwidth"} else MAX_BODY
    if len(payload.encode()) > budget:
        raise ValueError("Telemetry payload exceeds limit")
    now = datetime.now(timezone.utc)
    incoming = len(payload.encode())
    with closing(connect_telemetry()) as db:
        with db:
            db.execute("BEGIN IMMEDIATE")
            current = db.execute("SELECT payload FROM telemetry WHERE family=? AND source=? AND event_id=?",
                                 (family, event["source"], event["event_id"])).fetchone()
            if current:
                if current[0] != payload:
                    raise EventConflict("Telemetry ID conflict")
                return True
            pressure = rotate_telemetry(db, now, incoming)
        if pressure:
            reclaim_telemetry(db, incoming)
        with db:
            db.execute("BEGIN IMMEDIATE")
            current = db.execute("SELECT payload FROM telemetry WHERE family=? AND source=? AND event_id=?",
                                 (family, event["source"], event["event_id"])).fetchone()
            if current:
                if current[0] != payload:
                    raise EventConflict("Telemetry ID conflict")
                return True
            if telemetry_pressure(db, incoming):
                raise sqlite3.OperationalError("Telemetry storage limit reached")
            db.execute("INSERT INTO telemetry VALUES (?,?,?,?,?)",
                       (family, event["source"], event["event_id"], now.isoformat(), payload))
    return False


def query_telemetry(family, limit, source=None, event_id=None):
    with closing(connect_telemetry()) as db, db:
        rotate_telemetry(db, datetime.now(timezone.utc))
        condition = "family=?"
        args = [family]
        if source is not None:
            condition += " AND source=?"
            args.append(source)
        if event_id is not None:
            condition += " AND event_id=?"
            args.append(event_id)
        cursor = db.execute("SELECT received_at,source,event_id,payload FROM telemetry WHERE " +
                            condition + " ORDER BY received_at DESC,rowid DESC LIMIT ?", (*args, limit))
        rows = []
        remaining = MAX_EXPORT_PAYLOAD
        for row in cursor:
            remaining -= sum(len(value.encode()) for value in row)
            if remaining < 0:
                break
            rows.append(row)
        return rows


def csv_safe(value):
    return "'" + value if value.lstrip().startswith(("=", "+", "-", "@")) or value.startswith(("\t", "\r", "\n")) else value


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(READ_TIMEOUT_SECONDS)

    def reply(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_telemetry(self, query):
        token = os.environ.get("COLLECTOR_QUERY_TOKEN", "")
        authorization = self.headers.get("Authorization", "").encode()
        if not token or token == TOKEN or not hmac.compare_digest(authorization, ("Bearer " + token).encode()):
            return self.reply(401, {"error": "unauthorized"})
        try:
            values = parse_qs(query, strict_parsing=True, max_num_fields=5, keep_blank_values=True)
            if not values.keys() <= {"family", "format", "limit", "source", "event_id"} or any(len(v) != 1 for v in values.values()):
                raise ValueError()
            family = values.get("family", [""])[0]
            format_name = values.get("format", ["json"])[0]
            limit = int(values.get("limit", ["100"])[0])
            source = values.get("source", [None])[0]
            event_id = values.get("event_id", [None])[0]
            if event_id is not None and (source is None or not 1 <= len(event_id) <= 200):
                raise ValueError()
            if source is not None and not 1 <= len(source) <= 200:
                raise ValueError()
            if family not in TELEMETRY_FAMILIES or format_name not in {"json", "csv"} or not 1 <= limit <= MAX_QUERY_ROWS:
                raise ValueError()
        except ValueError:
            return self.reply(400, {"error": "invalid_query"})
        try:
            rows = query_telemetry(family, limit, source, event_id)
        except sqlite3.Error:
            return self.reply(503, {"error": "storage_unavailable"})
        if format_name == "json":
            return self.reply(200, {"family": family, "rows": [
                {"received_at": at, "source": source, "event_id": event_id, "payload": json.loads(payload)}
                for at, source, event_id, payload in rows
            ]})
        output = io.StringIO(newline="")
        writer = csv.writer(output)
        writer.writerow(("received_at", "source", "event_id", "payload"))
        writer.writerows(map(csv_safe, row) for row in rows)
        body = output.getvalue().encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/csv; charset=utf-8")
        self.send_header("Content-Disposition", 'attachment; filename="collector-' + family + '.csv"')
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def retention(self, update=False):
        token = TOKEN if update else os.environ.get("COLLECTOR_QUERY_TOKEN", "")
        authorization = self.headers.get("Authorization", "").encode()
        if not token or (not update and token == TOKEN) or not hmac.compare_digest(authorization, ("Bearer " + token).encode()):
            return self.reply(401, {"error": "unauthorized"})
        try:
            with closing(connect_telemetry()) as db, db:
                if update:
                    if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
                        return self.reply(400, {"error": "invalid_request_framing"})
                    size = int(self.headers.get("Content-Length", "0"))
                    if not 1 <= size <= 512:
                        return self.reply(413, {"error": "invalid_size"})
                    raw = self.rfile.read(size)
                    if len(raw) != size:
                        return self.reply(400, {"error": "incomplete_request"})
                    policy = parse_event(raw)
                    keys = ("retention_days", "max_mib", "reserve_mib")
                    if not isinstance(policy, dict) or set(policy) != set(keys) or any(type(policy[key]) is not int for key in keys):
                        raise ValueError()
                    days, limit, reserve = (policy[key] for key in keys)
                    if not (1 <= days <= 365 and 16 <= limit <= 120 and 64 <= reserve <= 8192):
                        raise ValueError()
                    db.execute("INSERT OR REPLACE INTO telemetry_policy VALUES (1,?,?,?)", (days, limit * 1048576, reserve * 1048576))
                else:
                    current = db.execute("SELECT retention_days,max_bytes,reserve_bytes FROM telemetry_policy WHERE id=1").fetchone()
                    days, maximum, minimum = current or (TELEMETRY_RETENTION_DAYS, TELEMETRY_MAX_BYTES, MIN_FREE_BYTES)
                    limit, reserve = maximum // 1048576, minimum // 1048576
            return self.reply(200, {"retention_days": days, "max_mib": limit, "reserve_mib": reserve})
        except (ValueError, TypeError, RecursionError):
            return self.reply(400, {"error": "invalid_retention_policy"})
        except (sqlite3.Error, OSError):
            return self.reply(503, {"error": "storage_unavailable"})

    def do_GET(self):
        if self.path == "/retention":
            return self.retention()
        if self.path.startswith("/telemetry?"):
            return self.send_telemetry(urlsplit(self.path).query)
        if self.path == "/health":
            self.reply(200, {"status": "ok"})
        else:
            self.reply(404, {"error": "not_found"})

    def do_POST(self):
        if self.path == "/retention":
            return self.retention(update=True)
        if self.path not in {"/ingest", "/telemetry"}:
            return self.reply(404, {"error": "not_found"})

        auth = self.headers.get("Authorization", "")
        if not hmac.compare_digest(auth.encode("utf-8"), ("Bearer " + TOKEN).encode("utf-8")):
            return self.reply(401, {"error": "unauthorized"})

        try:
            # This endpoint reads a bounded Content-Length body, never a chunked
            # or ambiguously framed request. Do not wait forever for short bodies.
            if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
                return self.reply(400, {"error": "invalid_request_framing"})
            size = int(self.headers.get("Content-Length", "0"))
            max_body = MAX_BODY + 4096 if self.path == "/telemetry" else MAX_BODY
            if size <= 0 or size > max_body:
                return self.reply(413, {"error": "invalid_size"})

            raw = self.rfile.read(size)
            if len(raw) != size:
                return self.reply(400, {"error": "incomplete_request"})
            event = parse_event(raw)
            if not isinstance(event, dict):
                return self.reply(400, {"error": "invalid_event"})

            event_id = event.get("event_id")
            source = event.get("source")

            if not isinstance(event_id, str) or not (1 <= len(event_id) <= 200):
                return self.reply(400, {"error": "invalid_event_id"})
            if not isinstance(source, str) or not (1 <= len(source) <= 200):
                return self.reply(400, {"error": "invalid_source"})

            duplicate = store_telemetry(event) if self.path == "/telemetry" else persist_event(event)

            self.reply(200, {
                "ack": True,
                "event_id": event_id,
                "duplicate": duplicate
            })

        except EventConflict:
            self.reply(409, {"ack": False, "error": "event_id_conflict"})
        except (ValueError, TypeError, UnicodeError, RecursionError):
            self.reply(400, {"error": "invalid_request"})
        except (socket.timeout, TimeoutError):
            self.close_connection = True
            self.reply(408, {"error": "request_timeout"})
        except sqlite3.Error:
            self.reply(503, {"error": "storage_unavailable"})

if __name__ == "__main__":
    os.umask(0o077)
    with closing(connect()):
        pass
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()


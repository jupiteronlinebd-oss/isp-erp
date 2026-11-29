import os
import json
import hmac
import sqlite3
import shutil
from pathlib import Path
import socket
from contextlib import closing
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Keep the existing Docker storage and listener defaults for old installations.
DB = os.environ.get("COLLECTOR_DB_PATH", "/data/receiver.db")
if not Path(DB).is_absolute():
    raise ValueError("COLLECTOR_DB_PATH must be an absolute path")
BIND_HOST = os.environ.get("COLLECTOR_BIND_HOST", "0.0.0.0")
BIND_PORT = int(os.environ.get("COLLECTOR_BIND_PORT", "8080"))
MIN_FREE_BYTES = int(os.environ.get("COLLECTOR_MIN_FREE_BYTES", "0"))
TOKEN = os.environ["COLLECTOR_TOKEN"]
if not 1 <= BIND_PORT <= 65535 or MIN_FREE_BYTES < 0 or not TOKEN.strip():
    raise ValueError("Invalid collector port, storage reserve or credential")
MAX_BODY = 1024 * 1024
READ_TIMEOUT_SECONDS = 10

class EventConflict(ValueError):
    """An immutable event ID was reused for different event content."""

class StorageReserve(ValueError):
    """The selected local volume is at or below its configured free-space reserve."""

def has_storage_reserve():
    return not MIN_FREE_BYTES or shutil.disk_usage(Path(DB).parent).free > MIN_FREE_BYTES

def storage_ready():
    if not has_storage_reserve():
        return False
    path = Path(DB)
    if not path.is_file():
        return False
    # Read-only: never create or repair a missing volume from a health request.
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
        db.execute("SELECT event_id FROM events LIMIT 1").fetchone()
    return True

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
            if has_storage_reserve():
                cursor = db.execute(
                    "INSERT OR IGNORE INTO events VALUES (?, ?, ?, ?)",
                    (event["event_id"], event["source"], payload, now)
                )
                duplicate = cursor.rowcount != 1
            else:
                # A previously committed retry can still receive its exact ACK.
                # Never delete existing records or ACK an unwritten new event.
                if not db.execute("SELECT 1 FROM events WHERE event_id=?", (event["event_id"],)).fetchone():
                    raise StorageReserve("Local storage reserve reached")
                duplicate = True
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

    def authorized(self):
        headers = self.headers.get_all("Authorization", [])
        return len(headers) == 1 and hmac.compare_digest(
            headers[0].encode("utf-8"), ("Bearer " + TOKEN).encode("utf-8")
        )

    def do_GET(self):
        if self.path == "/health":
            return self.reply(200, {"status": "ok"})
        if self.path == "/ready":
            if not self.authorized():
                return self.reply(401, {"error": "unauthorized"})
            try:
                if storage_ready():
                    return self.reply(200, {"status": "ready"})
            except (OSError, sqlite3.Error):
                pass
            return self.reply(503, {"status": "storage_unavailable"})
        return self.reply(404, {"error": "not_found"})

    def do_POST(self):
        if self.path != "/ingest":
            return self.reply(404, {"error": "not_found"})

        if not self.authorized():
            return self.reply(401, {"error": "unauthorized"})

        try:
            # This endpoint reads a bounded Content-Length body, never a chunked
            # or ambiguously framed request. Do not wait forever for short bodies.
            if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
                return self.reply(400, {"error": "invalid_request_framing"})
            size = int(self.headers.get("Content-Length", "0"))
            if size <= 0 or size > MAX_BODY:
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

            duplicate = persist_event(event)

            self.reply(200, {
                "ack": True,
                "event_id": event_id,
                "duplicate": duplicate
            })

        except EventConflict:
            self.reply(409, {"ack": False, "error": "event_id_conflict"})
        except (socket.timeout, TimeoutError):
            self.close_connection = True
            return self.reply(408, {"error": "request_timeout"})
        except (StorageReserve, OSError, sqlite3.Error):
            return self.reply(503, {"ack": False, "error": "storage_unavailable"})
        except (ValueError, TypeError, UnicodeError, RecursionError):
            self.reply(400, {"error": "invalid_request"})

if __name__ == "__main__":
    if not Path(DB).parent.is_dir():
        raise RuntimeError("Collector storage directory does not exist")
    with closing(connect()):
        pass
    ThreadingHTTPServer((BIND_HOST, BIND_PORT), Handler).serve_forever()


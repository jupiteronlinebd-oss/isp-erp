import os
import json
import hmac
import sqlite3
import hashlib
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DB = "/data/receiver.db"
TOKEN = os.environ["COLLECTOR_TOKEN"]
MAX_BODY = 1024 * 1024

def connect():
    db = sqlite3.connect(DB, timeout=30)
    db.execute("PRAGMA journal_mode=WAL")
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

class Handler(BaseHTTPRequestHandler):
    def reply(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            self.reply(200, {"status": "ok"})
        else:
            self.reply(404, {"error": "not_found"})

    def do_POST(self):
        if self.path != "/ingest":
            return self.reply(404, {"error": "not_found"})

        auth = self.headers.get("Authorization", "")
        if not hmac.compare_digest(auth, "Bearer " + TOKEN):
            return self.reply(401, {"error": "unauthorized"})

        try:
            size = int(self.headers.get("Content-Length", "0"))
            if size <= 0 or size > MAX_BODY:
                return self.reply(413, {"error": "invalid_size"})

            event = json.loads(self.rfile.read(size))
            if not isinstance(event, dict):
                return self.reply(400, {"error": "invalid_event"})

            event_id = event.get("event_id")
            source = event.get("source")

            if not isinstance(event_id, str) or not (1 <= len(event_id) <= 200):
                return self.reply(400, {"error": "invalid_event_id"})
            if not isinstance(source, str) or not (1 <= len(source) <= 200):
                return self.reply(400, {"error": "invalid_source"})

            payload = json.dumps(event, separators=(",", ":"))
            now = datetime.now(timezone.utc).isoformat()

            with connect() as db:
                cursor = db.execute(
                    "INSERT OR IGNORE INTO events VALUES (?, ?, ?, ?)",
                    (event_id, source, payload, now)
                )
                inserted = cursor.rowcount == 1

            self.reply(200, {
                "ack": True,
                "event_id": event_id,
                "duplicate": not inserted
            })

        except (ValueError, TypeError, json.JSONDecodeError):
            self.reply(400, {"error": "invalid_request"})
        except sqlite3.Error:
            self.reply(503, {"error": "storage_unavailable"})

if __name__ == "__main__":
    with connect():
        pass
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()

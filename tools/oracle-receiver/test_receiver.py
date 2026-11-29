"""Exercise the real receiver over localhost against an isolated SQLite database."""
import concurrent.futures
import http.client
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch

os.environ["COLLECTOR_TOKEN"] = "receiver-test-token-not-a-production-secret"
spec = importlib.util.spec_from_file_location("receiver", Path(__file__).parent / "app/receiver.py")
receiver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(receiver)


class QuietHandler(receiver.Handler):
    def log_message(self, *_args):
        pass


class ReceiverTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        receiver.DB = str(Path(self.temp.name) / "receiver.db")
        # Match __main__: initialize storage before accepting concurrent calls.
        receiver.connect().close()
        self.server = receiver.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.temp.cleanup()

    def post(self, event, token=receiver.TOKEN, declared_length=None):
        body = event if isinstance(event, bytes) else json.dumps(event).encode()
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            headers = {
                "Authorization": "Bearer " + token,
                "Content-Type": "application/json",
            }
            if declared_length is not None:
                headers["Content-Length"] = str(declared_length)
            connection.request("POST", "/ingest", body, headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()

    def rows(self):
        with sqlite3.connect(receiver.DB) as db:
            return db.execute("SELECT event_id,source,payload FROM events ORDER BY event_id").fetchall()

    def test_commit_and_identical_retry_are_durable_and_idempotent(self):
        event = {"event_id": "record-1", "source": "lan-a", "payload": {"loss": 0, "port": 1}}
        status, ack = self.post(event)
        self.assertEqual(status, 200)
        self.assertEqual(ack, {"ack": True, "event_id": "record-1", "duplicate": False})
        # Reopen the DB independently after HTTP ACK: one committed immutable row.
        self.assertEqual(len(self.rows()), 1)
        reordered = b'{"payload":{"port":1,"loss":0},"source":"lan-a","event_id":"record-1"}'
        status, ack = self.post(reordered)
        self.assertEqual(status, 200)
        self.assertTrue(ack["duplicate"])
        self.assertEqual(len(self.rows()), 1)

    def test_conflicting_source_or_payload_is_not_acknowledged_or_overwritten(self):
        original = {"event_id": "record-1", "source": "lan-a", "payload": {"loss": 0}}
        self.assertEqual(self.post(original)[0], 200)
        for conflict in [{**original, "source": "lan-b"}, {**original, "payload": {"loss": 100}}]:
            status, ack = self.post(conflict)
            self.assertEqual(status, 409)
            self.assertEqual(ack, {"ack": False, "error": "event_id_conflict"})
        self.assertEqual(json.loads(self.rows()[0][2]), original)

    def test_legacy_unsorted_record_is_an_identical_duplicate(self):
        # Earlier receiver versions stored keys in incoming order.
        with receiver.connect() as db:
            db.execute("INSERT INTO events VALUES(?,?,?,?)", (
                "legacy-1", "lan-a", '{"source":"lan-a","event_id":"legacy-1","payload":{"b":2,"a":1}}',
                "2026-11-21T00:00:00+00:00",
            ))
        db.close()
        status, ack = self.post({"event_id": "legacy-1", "source": "lan-a", "payload": {"a": 1, "b": 2}})
        self.assertEqual(status, 200)
        self.assertTrue(ack["duplicate"])

    def test_concurrent_conflicting_events_have_one_winner(self):
        events = [{"event_id": "race-1", "source": "lan-a", "payload": {"value": value}} for value in [1, 2]]
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            replies = list(executor.map(self.post, events))
        self.assertEqual(sorted(status for status, _ in replies), [200, 409])
        self.assertEqual(len(self.rows()), 1)
        winner = next(event for event, (status, _) in zip(events, replies) if status == 200)
        self.assertEqual(json.loads(self.rows()[0][2]), winner)

    def test_unauthorized_invalid_and_oversize_requests_are_not_stored(self):
        event = {"event_id": "record-1", "source": "lan-a"}
        self.assertEqual(self.post(event, token="wrong-test-token")[0], 401)
        for invalid in [b"[]", b"null", b"\xff", b'{"event_id":"a","event_id":"b","source":"lan-a"}',
                        b'{"event_id":"a","source":"lan-a","payload":NaN}', b'{"source":"lan-a"}']:
            self.assertEqual(self.post(invalid)[0], 400)
        # Oversize bodies are rejected from headers; do not keep uploading after
        # the receiver closes the connection (which can race into BrokenPipe).
        self.assertEqual(self.post(b"", declared_length=receiver.MAX_BODY + 1)[0], 413)
        self.assertEqual(self.rows(), [])

    def get(self, path, token=None):
        with_connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            with_connection.request("GET", path, headers={"Authorization": "Bearer " + token} if token else {})
            reply = with_connection.getresponse()
            return reply.status, json.loads(reply.read())
        finally:
            with_connection.close()

    def test_private_readiness_checks_storage_independently_of_liveness(self):
        self.assertEqual(self.get("/health"), (200, {"status": "ok"}))
        self.assertEqual(self.get("/ready")[0], 401)
        self.assertEqual(self.get("/ready", receiver.TOKEN), (200, {"status": "ready"}))
        receiver.DB = str(Path(self.temp.name) / "not-created.db")
        self.assertEqual(self.get("/ready", receiver.TOKEN), (503, {"status": "storage_unavailable"}))
        self.assertFalse(Path(receiver.DB).exists())
        self.assertEqual(self.get("/health")[0], 200)

    def test_storage_reserve_does_not_delete_or_ack_an_unwritten_event(self):
        committed = {"event_id": "retained", "source": "lan-a"}
        self.assertEqual(self.post(committed)[0], 200)
        with patch.object(receiver, "MIN_FREE_BYTES", 10**30):
            self.assertEqual(self.get("/ready", receiver.TOKEN)[0], 503)
            self.assertEqual(self.post(committed), (200, {"ack": True, "event_id": "retained", "duplicate": True}))
            self.assertEqual(self.post({"event_id": "retained", "source": "lan-b"})[0], 409)
            self.assertEqual(self.post({"event_id": "new", "source": "lan-a"}), (503, {"ack": False, "error": "storage_unavailable"}))
        self.assertEqual([r[0] for r in self.rows()], ["retained"])

    def test_storage_failure_never_returns_ack(self):
        receiver.DB = str(Path(self.temp.name) / "missing-directory" / "receiver.db")
        status, body = self.post({"event_id": "record-1", "source": "lan-a"})
        self.assertEqual(status, 503)
        self.assertFalse(body.get("ack", False))


if __name__ == "__main__":
    unittest.main()

"""Typed history operations for the existing receiver; no default installation.

An operator-pinned private configuration is mandatory. The ERP signs a current
canonical scope or a complete source ID window. Archive projections never grant
access. History records and their authenticated coverage commit together.
"""
import fcntl
import datetime
import hashlib
import hmac
import importlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import sys
import threading
import time
from contextlib import closing
from uuid import UUID

MAX_BODY = 1024 * 1024
MAX_REPLY = 1024 * 1024
MAX_ROWS = 512
MAX_NONCES = 4096
REQUEST_SECONDS = 8.0
SAFE_INTEGER = 2**53 - 1
FAMILIES = {
    "traffic": ("network_traffic_samples", "graph"),
    "router_ping": ("network_router_ping_samples", "ping"),
    "custom_ping": ("network_custom_ping_samples", "ping"),
}
STATE_SQL = ("CREATE TABLE jupiter_history_state "
             "(singleton INTEGER PRIMARY KEY CHECK(singleton=1),payload TEXT NOT NULL,mac TEXT NOT NULL)")
COMMON = {"version", "operation", "tenant_id", "source_db_id"}


class HistoryError(ValueError):
    def __init__(self, status, code):
        self.status, self.code = status, code
        super().__init__(code)


def fail(status, code):
    raise HistoryError(status, code)


def strict_json(raw):
    def pairs(items):
        value = {}
        for key, item in items:
            if key in value:
                fail(400, "invalid_history_request")
            value[key] = item
        return value
    def nonfinite(_value):
        fail(400, "invalid_history_request")
    return json.loads(raw, object_pairs_hook=pairs, parse_constant=nonfinite)


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def integer(value, minimum=0):
    return type(value) is int and minimum <= value <= SAFE_INTEGER


def pin(value):
    return isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value) is not None


def identity(value):
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9._:-]{1,128}", value) is not None


def private_path(value, directory=False):
    path = Path(value)
    if not path.is_absolute() or path.resolve(strict=True) != path:
        fail(503, "history_configuration_invalid")
    info = path.stat()
    if info.st_mode & 0o077 or not (stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)):
        fail(503, "history_configuration_invalid")
    return path


def file_identity(path):
    # Continuity binds pathname hashes to the SQLite snapshots opened during an
    # operation. ctime also detects an A->B->A rename around an open/ATTACH. It
    # never replaces a full byte hash or certifies an unvalidated state.
    info = private_path(str(path)).stat()
    return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid,
            info.st_nlink, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def same_file_identities(expected, code):
    if any(file_identity(path) != identity for path, identity in expected.items()):
        fail(503, code)


def load_configuration(config_file):
    """Read only small private configuration/key files before authentication."""
    path = private_path(config_file)
    if path.stat().st_size > 16384:
        fail(503, "history_configuration_invalid")
    try:
        config = strict_json(path.read_bytes())
    except (HistoryError, json.JSONDecodeError, UnicodeError):
        fail(503, "history_configuration_invalid")
    keys = {"version", "tenant_id", "source_db_id", "source_sha256", "archive_dir",
            "runtime_dir", "hmac_key_file", "ping_archive_sha256", "graph_archive_sha256",
            "initialize_empty_tail"}
    if (not isinstance(config, dict) or not keys <= set(config) <= keys | {"nms_archive"} or type(config["version"]) is not int or config["version"] != 1
            or not identity(config["tenant_id"]) or not identity(config["source_db_id"])
            or any(not pin(config[key]) for key in ("source_sha256", "ping_archive_sha256", "graph_archive_sha256"))
            or type(config["initialize_empty_tail"]) is not bool
            or any(not isinstance(config[key], str) for key in ("archive_dir", "runtime_dir", "hmac_key_file"))):
        fail(503, "history_configuration_invalid")
    if "nms_archive" in config:
        nms = config["nms_archive"]
        if (not isinstance(nms, dict) or set(nms) != {"sha256", "covered_from", "covered_through"}
                or not pin(nms["sha256"]) or not ordered_days(nms["covered_from"], nms["covered_through"])):
            fail(503, "history_configuration_invalid")
    key_path = private_path(config["hmac_key_file"])
    if key_path.stat().st_size > 258:
        fail(503, "history_configuration_invalid")
    key = key_path.read_bytes().rstrip(b"\r\n")
    if not 32 <= len(key) <= 256:
        fail(503, "history_configuration_invalid")
    return config, key


def ordered_days(first, last):
    if not all(isinstance(day, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", day) for day in (first, last)):
        return False
    try:
        return datetime.date.fromisoformat(first) <= datetime.date.fromisoformat(last)
    except ValueError:
        return False


def verify_signature(key, raw, timestamp, nonce, signature, clock=time.time):
    """Authenticate raw bytes without opening archives or creating state."""
    if not isinstance(raw, bytes) or not 0 < len(raw) <= MAX_BODY:
        fail(413, "history_request_too_large")
    now = int(clock())
    try:
        if (not isinstance(timestamp, str) or not re.fullmatch(r"[0-9]{1,12}", timestamp)
                or abs(now - int(timestamp)) > 60 or str(UUID(nonce)) != nonce or not pin(signature)):
            fail(401, "history_authentication_failed")
        message = timestamp.encode() + b"\n" + nonce.encode() + b"\nPOST\n/history/v1\n" + raw
        expected = hmac.new(key, message, hashlib.sha256).hexdigest()
        if not hmac.compare_digest(expected, signature):
            fail(401, "history_authentication_failed")
    except (TypeError, AttributeError, ValueError) as exc:
        if isinstance(exc, HistoryError):
            raise
        fail(401, "history_authentication_failed")
    return now


def helpers():
    # Only the fixed code bundle shipped with this receiver may provide helpers.
    root = Path(__file__).resolve().parent / "recovery"
    if not root.is_dir():
        fail(503, "history_code_unavailable")
    if str(root) not in sys.path:
        sys.path.insert(0, str(root))
    stage = importlib.import_module("module_stage")
    reconcile = importlib.import_module("module_reconcile")
    if any(Path(module.__file__).resolve().parent != root for module in (stage, reconcile)):
        fail(503, "history_code_unavailable")
    return stage, reconcile


# Primary receipt codec: source-only foundation, not an admission endpoint.
PRIMARY_RECEIPT_DOMAIN = b"jupiter-history-primary-receipt-v1\n"


def primary_receipt(key, tenant, source, generation, seal, predecessor,
                    operation_id, request_digest, before, after, results):
    """Encode an outcome; never release the receipt before durable commit.

    No state changes, source allocation, or authorization occur here. A writer
    may persist the receipt inside the same transaction as its raw rows.
    """
    def primary_identity(value):
        return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value) is not None
    def uuid4(value):
        return isinstance(value, str) and re.fullmatch(
            r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", value) is not None
    def vector(value):
        return (type(value) is list and len(value) == 3 and
                all(type(row) is list and len(row) == 3 and
                    all(integer(item) for item in row) and row[1] <= row[0] <= row[2]
                    for row in value))
    if (not isinstance(key, bytes) or not 32 <= len(key) <= 256
            or not all(primary_identity(value) for value in (tenant, source, generation))
            or not all(pin(value) for value in (seal, predecessor, request_digest))
            or not uuid4(operation_id) or not vector(before) or not vector(after)
            or type(results) is not list or not 1 <= len(results) <= MAX_ROWS):
        fail(503, "history_primary_receipt_invalid")
    expected = [row[:] for row in before]
    for result in results:
        if (type(result) is not list or len(result) != 2 or
                not integer(result[0]) or result[0] > 2 or
                not integer(result[1]) or result[1] > 1):
            fail(503, "history_primary_receipt_invalid")
        family, changes = result
        row = expected[family]
        if row[2] == SAFE_INTEGER:
            fail(503, "history_primary_receipt_invalid")
        row[2] += 1
        if changes:
            row[0] = row[2]
            row[1] += 1
    if expected != after:
        fail(503, "history_primary_receipt_invalid")
    payload = canonical([1, tenant, source, generation, seal, predecessor,
                         operation_id, request_digest, before, after, results])
    signed = PRIMARY_RECEIPT_DOMAIN + payload.encode("ascii")
    return {"receipt_payload": payload,
            "receipt_mac": hmac.new(key, signed, hashlib.sha256).hexdigest(),
            "receipt_digest": hashlib.sha256(signed).hexdigest()}


def primary_reconciliation(key, tenant, source, generation, seal,
                           canonical_digest, canonical_vector,
                           local_digest, local_vector, pending):
    """Classify a validated local tail against a fresh authenticated D1 anchor.

    The caller must obtain both vectors from independently validated state,
    keep the existing serialized writer lock, and bind the request to the
    accepted handoff seal. This function neither changes state nor authorizes
    admission. Replay returns the exact pending receipt only; clearing pending
    requires a separate durable transaction before another write is admitted.
    """
    def vector(value):
        return (type(value) is list and len(value) == 3 and
                all(type(row) is list and len(row) == 3 and
                    all(integer(item) for item in row) and row[1] <= row[0] <= row[2]
                    for row in value))
    if (not isinstance(key, bytes) or not 32 <= len(key) <= 256
            or not all(isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value)
                       for value in (tenant, source, generation))
            or not all(pin(value) for value in (seal, canonical_digest, local_digest))
            or not vector(canonical_vector) or not vector(local_vector)):
        fail(503, "history_primary_anchor_invalid")
    matches_local = (hmac.compare_digest(canonical_digest, local_digest)
                     and canonical_vector == local_vector)
    if pending is None:
        if not matches_local:
            fail(409, "history_primary_anchor_conflict")
        return "ready"
    if (type(pending) is not dict or set(pending) != {"receipt_payload", "receipt_mac", "receipt_digest"}
            or not isinstance(pending["receipt_payload"], str) or len(pending["receipt_payload"]) > 16384
            or not pin(pending["receipt_mac"]) or not pin(pending["receipt_digest"])):
        fail(503, "history_primary_receipt_invalid")
    try:
        data = strict_json(pending["receipt_payload"])
    except (ValueError, UnicodeError, TypeError):
        fail(503, "history_primary_receipt_invalid")
    if (type(data) is not list or len(data) != 11 or type(data[0]) is not int
            or data[:5] != [1, tenant, source, generation, seal]):
        fail(503, "history_primary_receipt_invalid")
    verified = primary_receipt(key, *data[1:])
    if (verified["receipt_payload"] != pending["receipt_payload"]
            or not hmac.compare_digest(verified["receipt_mac"], pending["receipt_mac"])
            or not hmac.compare_digest(verified["receipt_digest"], pending["receipt_digest"])
            or not hmac.compare_digest(verified["receipt_digest"], local_digest)
            or data[9] != local_vector):
        fail(503, "history_primary_receipt_invalid")
    if matches_local:
        return "acknowledge_pending"
    if hmac.compare_digest(data[5], canonical_digest) and data[8] == canonical_vector:
        return "replay_pending"
    fail(409, "history_primary_anchor_conflict")


class HistoryStore:
    """Single-process serialized publisher and reader of private history files."""
    def __init__(self, config_file, clock=time.time, *, configuration=None):
        self.clock, self.lock, self.owner = clock, threading.RLock(), None
        self._state_cache = None
        self._deadline = None
        config, self.key = load_configuration(config_file) if configuration is None else configuration
        self.stage, self.reconcile = helpers()
        self.config = config
        self.archive_dir = private_path(config["archive_dir"], directory=True)
        self.runtime_dir = private_path(config["runtime_dir"], directory=True)
        if self.archive_dir == self.runtime_dir or self.archive_dir.stat().st_dev != self.runtime_dir.stat().st_dev:
            fail(503, "history_configuration_invalid")
        self.archives = {kind: private_path(str(self.archive_dir / (kind + "-history.sqlite")))
                         for kind in ("ping", "graph")}
        self.tail = self.runtime_dir / "tail.sqlite"
        self.auth = self.runtime_dir / "auth.sqlite"
        self.info, self.parents, self.ddl = {}, {}, {}
        try:
            fd = os.open(self.runtime_dir / "publisher.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
            self.owner = os.fdopen(fd, "rb+")
            fcntl.flock(self.owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self._prefixes()
            if not self.tail.exists():
                if not config["initialize_empty_tail"]:
                    fail(503, "history_tail_unavailable")
                self._initialize_tail()
            private_path(str(self.tail))
            self._validated_state()
            self._prepare_auth()
        except BaseException:
            self.close()
            raise

    def close(self):
        self._state_cache = None
        if self.owner is not None:
            self.owner.close()
            self.owner = None

    def _remaining(self):
        if self._deadline is None:
            return 10.0  # Private startup/recovery, outside an admitted request.
        remaining = self._deadline - time.monotonic()
        if remaining <= 0:
            fail(408, "history_request_timeout")
        return remaining

    def _limit_sqlite(self, db):
        remaining = self._remaining()
        db.execute("PRAGMA busy_timeout=" + str(max(1, int(remaining * 1000))))
        if self._deadline is not None:
            db.set_progress_handler(lambda: int(time.monotonic() >= self._deadline), 1000)

    def _archive_pins(self):
        for kind, path in self.archives.items():
            self._remaining()
            identity = file_identity(path)
            if self.stage.file_hash(path) != self.config[kind + "_archive_sha256"]:
                fail(503, "history_archive_mismatch")
            same_file_identities({path: identity}, "history_archive_mismatch")
            self._remaining()

    def _prefixes(self):
        identities = {path: file_identity(path) for path in self.archives.values()}
        self._archive_pins()
        for kind, path in self.archives.items():
            with closing(self.reconcile.open_snapshot(path)) as db:
                records = db.execute("SELECT table_name,through_id,row_count,row_sha256,source_sha256,source_sequence "
                                     "FROM " + kind + "_history_archive_manifest").fetchall()
                expected = {table for table, family_kind in FAMILIES.values() if family_kind == kind}
                if len(records) != len(expected) or {row[0] for row in records} != expected:
                    fail(503, "history_archive_mismatch")
                for table, cutoff, count, row_hash, source_hash, sequence in records:
                    columns = self.reconcile.signature(db, table)
                    if (not integer(cutoff, 1) or not integer(count, 1) or not integer(sequence, cutoff)
                            or not pin(row_hash) or source_hash != self.config["source_sha256"]
                            or columns[0][0:2] != ("id", "INTEGER") or columns[0][3] != 1
                            or any(c[4] or c[1].upper() not in ("INTEGER", "REAL", "TEXT") for c in columns)
                            or self.stage.rowid_name(db, table, columns) != "_rowid_"):
                        fail(503, "history_archive_mismatch")
                    seqs = [seq for name, seq in self.stage.sequences(db) if name == table]
                    if seqs != [sequence] or db.execute(
                            "SELECT 1 FROM " + table + " WHERE id<=0 OR id>? OR id IS NOT _rowid_ LIMIT 1",
                            (cutoff,)).fetchone():
                        fail(503, "history_archive_mismatch")
                    actual = self.reconcile.digest(db, table, [("_rowid_", "", 0, 0, 0)] + columns, through_id=cutoff)
                    if actual[0] != count or actual[1].hex() != row_hash:
                        fail(503, "history_archive_mismatch")
                    definitions = list(db.execute(
                        "SELECT type,name,sql FROM sqlite_schema WHERE tbl_name=? AND sql IS NOT NULL ORDER BY type,name",
                        (table,)))
                    if any(row[0] not in ("table", "index") for row in definitions):
                        fail(503, "history_archive_mismatch")
                    references = list(db.execute("PRAGMA foreign_key_list(" + table + ")"))
                    for reference in references:
                        parent, child, parent_key = reference[2:5]
                        if not ((child, parent_key) == ("router_id", "id") and parent in
                                ("network_ingest_routers", "module_ref_04_network_ingest_routers")
                                or (child, parent_key, parent) == ("target_key", "target_key", "network_ping_targets")):
                            fail(503, "history_archive_mismatch")
                        parent_columns = self.reconcile.signature(db, parent)
                        required = [("id", "INTEGER", 0, 1, 0)] if parent_key == "id" else [("target_key", "TEXT", 1, 1, 0)]
                        if parent_columns != required:
                            fail(503, "history_archive_mismatch")
                        parent_ddl = db.execute("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?", (parent,)).fetchone()[0]
                        if parent in self.parents and self.parents[parent] != parent_ddl:
                            fail(503, "history_archive_mismatch")
                        self.parents[parent] = parent_ddl
                    self.info[table] = {"kind": kind, "cutoff": cutoff, "prefix_rows": count,
                                        "sequence": sequence, "row_sha256": row_hash,
                                        "columns": columns, "references": references}
                    self.ddl[table] = definitions
        self._archive_pins()
        same_file_identities(identities, "history_archive_mismatch")

    def _tail_connection(self):
        db = sqlite3.connect(self.tail.as_uri() + "?mode=rw", uri=True, timeout=self._remaining())
        try:
            self._limit_sqlite(db)
            if db.execute("PRAGMA journal_mode").fetchone() != ("delete",):
                fail(503, "history_tail_mismatch")
            db.execute("PRAGMA synchronous=FULL")
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("PRAGMA foreign_keys=ON")
            return db
        except BaseException:
            db.close()
            raise

    def _initialize_tail(self):
        # Explicit bootstrap covers only the verified archive cutoffs, never a
        # claim that current source history has already been synchronized.
        fd = os.open(self.tail, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        os.close(fd)
        try:
            with closing(self._tail_connection()) as db:
                with db:
                    for ddl in self.parents.values():
                        db.execute(ddl)
                    for table, definitions in self.ddl.items():
                        for kind, _name, ddl in sorted(definitions, key=lambda row: row[0] != "table"):
                            db.execute(ddl)
                        db.execute("INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)", (table, self.info[table]["sequence"]))
                    db.execute(STATE_SQL)
                    state = self._make_state(db, {table: spec["cutoff"] for table, spec in self.info.items()})
                    self._save_state(db, state)
            directory = os.open(self.runtime_dir, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        except BaseException:
            # A partial file is retained for operator inspection; never silently
            # recreate, reset a cursor, or overwrite an existing tail.
            raise

    def _schema(self, db):
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")
                  if not row[0].startswith("sqlite_")}
        if tables != set(self.info) | set(self.parents) | {"jupiter_history_state"}:
            fail(503, "history_tail_mismatch")
        if db.execute("SELECT 1 FROM sqlite_schema WHERE type IN ('view','trigger') LIMIT 1").fetchone():
            fail(503, "history_tail_mismatch")
        for table, expected in self.ddl.items():
            if list(db.execute("SELECT type,name,sql FROM sqlite_schema WHERE tbl_name=? AND sql IS NOT NULL ORDER BY type,name",
                               (table,))) != expected:
                fail(503, "history_tail_mismatch")
        for name, ddl in self.parents.items():
            if db.execute("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?", (name,)).fetchone() != (ddl,):
                fail(503, "history_tail_mismatch")
        if db.execute("SELECT sql FROM sqlite_schema WHERE name='jupiter_history_state'").fetchone() != (STATE_SQL,):
            fail(503, "history_tail_mismatch")

    def _make_state(self, db, cutoffs):
        state = {"version": 1, "tenant_id": self.config["tenant_id"], "source_db_id": self.config["source_db_id"],
                 "source_sha256": self.config["source_sha256"],
                 "prefix_pins": {kind: self.config[kind + "_archive_sha256"] for kind in self.archives}, "tables": {}}
        for table, spec in self.info.items():
            self._remaining()
            count, digest = self.reconcile.digest(db, table, [("_rowid_", "", 0, 0, 0)] + spec["columns"],
                                                  through_id=cutoffs[table])
            seqs = [seq for name, seq in self.stage.sequences(db) if name == table]
            if len(seqs) != 1 or not integer(seqs[0], max(cutoffs[table], spec["sequence"])):
                fail(503, "history_tail_mismatch")
            state["tables"][table] = {"through_id": cutoffs[table], "row_count": count,
                                      "source_sequence": seqs[0], "row_sha256": digest.hex()}
        return state

    def _state_mac(self, payload):
        return hmac.new(self.key, b"jupiter-history-state-v1\n" + payload.encode(), hashlib.sha256).hexdigest()

    def _save_state(self, db, state):
        payload = canonical(state)
        db.execute("INSERT INTO jupiter_history_state VALUES(1,?,?) ON CONFLICT(singleton) "
                   "DO UPDATE SET payload=excluded.payload,mac=excluded.mac", (payload, self._state_mac(payload)))

    def _primary_vector(self, state):
        # Wire order is shared with the canonical Worker frontier, not dict order.
        vector = []
        for family in ("router_ping", "custom_ping", "traffic"):
            table = FAMILIES[family][0]
            entry = state["tables"][table]
            vector.append([entry["through_id"], entry["row_count"] + self.info[table]["prefix_rows"],
                           entry["source_sequence"]])
        return vector

    def _validate_primary_record(self, state):
        record = state.get("primary")
        if type(record) is not dict or set(record) != {"generation", "seal", "digest", "pending"}:
            fail(503, "history_primary_anchor_invalid")
        vector = self._primary_vector(state)
        # This checks the authenticated local journal only. A matching local
        # vector is NOT an independent canonical D1 anchor.
        primary_reconciliation(self.key, self.config["tenant_id"], self.config["source_db_id"],
                               record["generation"], record["seal"], record["digest"], vector,
                               record["digest"], vector, record["pending"])
        return record

    def _require_primary_previous(self, db, previous):
        # Internal transaction seam only: the caller must hold the existing
        # writer lock and have validated previous before mutating any raw row.
        # The caller owns BEGIN IMMEDIATE, rollback, commit and post-commit
        # identity/byte verification. This method cannot authorize admission.
        if not db.in_transaction or db.execute("PRAGMA synchronous").fetchone() != (2,):
            fail(503, "history_primary_transaction_required")
        record = self._validate_primary_record(previous)
        payload = canonical(previous)
        if db.execute("SELECT singleton,payload,mac FROM jupiter_history_state").fetchall() != [
                (1, payload, self._state_mac(payload))]:
            fail(409, "history_primary_anchor_conflict")
        return record

    def _stage_primary_receipt(self, db, previous, cutoffs, operation_id, request_digest, results):
        # Raw writes and the pending receipt MUST share the same SQLite
        # transaction. Never return the receipt from this uncommitted seam.
        record = self._require_primary_previous(db, previous)
        if record["pending"] is not None:
            fail(409, "history_primary_pending")
        after = self._make_state(db, cutoffs)
        receipt = primary_receipt(self.key, self.config["tenant_id"], self.config["source_db_id"],
                                  record["generation"], record["seal"], record["digest"],
                                  operation_id, request_digest, self._primary_vector(previous),
                                  self._primary_vector(after), results)
        after["primary"] = dict(record, digest=receipt["receipt_digest"], pending=receipt)
        self._save_state(db, after)
        if self._state(db) != after:
            fail(503, "history_tail_mismatch")
        self._state_cache = None

    def _acknowledge_primary_receipt(self, db, previous, canonical_digest, canonical_vector):
        # The caller must authenticate the fresh external D1 anchor; this
        # transaction never derives acknowledgement from a numeric MAX alone.
        record = self._require_primary_previous(db, previous)
        if self._state(db) != previous:
            fail(409, "history_primary_anchor_conflict")
        action = primary_reconciliation(
            self.key, self.config["tenant_id"], self.config["source_db_id"],
            record["generation"], record["seal"], canonical_digest, canonical_vector,
            record["digest"], self._primary_vector(previous), record["pending"])
        if action != "acknowledge_pending":
            fail(409, "history_primary_pending")
        after = dict(previous, primary=dict(record, pending=None))
        self._save_state(db, after)
        if self._state(db) != after:
            fail(503, "history_tail_mismatch")
        self._state_cache = None

    def _state(self, db):
        self._schema(db)
        saved = db.execute("SELECT singleton,payload,mac FROM jupiter_history_state").fetchall()
        if len(saved) != 1 or saved[0][0] != 1 or not hmac.compare_digest(self._state_mac(saved[0][1]), saved[0][2]):
            fail(503, "history_tail_mismatch")
        state = strict_json(saved[0][1])
        if not isinstance(state, dict) or set(state.get("tables", {})) != set(self.info):
            fail(503, "history_tail_mismatch")
        cutoffs = {}
        for table, spec in self.info.items():
            saved_table = state["tables"][table]
            cutoff = saved_table.get("through_id") if isinstance(saved_table, dict) else None
            if not integer(cutoff, spec["cutoff"]):
                fail(503, "history_tail_mismatch")
            if db.execute("SELECT 1 FROM " + table + " WHERE id<=? OR id>? OR id IS NOT _rowid_ LIMIT 1",
                          (spec["cutoff"], cutoff)).fetchone():
                fail(503, "history_tail_mismatch")
            count, high = db.execute("SELECT COUNT(*),MAX(id) FROM " + table).fetchone()
            if (count and high != cutoff) or (not count and cutoff != spec["cutoff"]):
                fail(503, "history_tail_mismatch")
            cutoffs[table] = cutoff
        actual = self._make_state(db, cutoffs)
        if "primary" in state:
            actual["primary"] = self._validate_primary_record(state)
        if state != actual or db.execute("PRAGMA foreign_key_check").fetchone():
            fail(503, "history_tail_mismatch")
        return state

    def _validated_state(self):
        # Full file hashes remain mandatory. Reuse the expensive typed-row,
        # schema/MAC/FK result only for those exact already-validated bytes.
        # A SQLite read transaction holds a shared lock through both hashes;
        # no timestamp, inode or size shortcut can certify an unchanged tail.
        try:
            identity = file_identity(self.tail)
            with closing(self._tail_connection()) as db:
                db.execute("BEGIN")
                db.execute("SELECT name FROM sqlite_schema LIMIT 1").fetchone()
                before = self.stage.file_hash(self.tail)
                self._remaining()
                if self._state_cache is not None and self._state_cache[0] == before:
                    state = strict_json(self._state_cache[1])
                else:
                    state = self._state(db)
                if self.stage.file_hash(self.tail) != before:
                    fail(503, "history_tail_mismatch")
                self._remaining()
                # SQLite locks do not prevent replacement/renaming of its open
                # file. Never cache a state read from A under a hash of B.
                same_file_identities({self.tail: identity}, "history_tail_mismatch")
                self._state_cache = (before, canonical(state))
                return state
        except BaseException:
            self._state_cache = None
            raise

    def _prepare_auth(self):
        if not self.auth.exists():
            fd = os.open(self.auth, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(fd)
        private_path(str(self.auth))
        with closing(sqlite3.connect(self.auth)) as db:
            db.execute("PRAGMA journal_mode=DELETE")
            db.execute("PRAGMA synchronous=FULL")
            db.execute("CREATE TABLE IF NOT EXISTS history_nonces(nonce TEXT PRIMARY KEY,expires INTEGER NOT NULL)")
            db.commit()

    def _authenticate(self, raw, timestamp, nonce, signature):
        now = verify_signature(self.key, raw, timestamp, nonce, signature, self.clock)
        with closing(sqlite3.connect(self.auth, timeout=self._remaining())) as db:
            self._limit_sqlite(db)
            db.execute("PRAGMA synchronous=FULL")
            db.execute("BEGIN IMMEDIATE")
            db.execute("DELETE FROM history_nonces WHERE expires<?", (now,))
            if db.execute("SELECT 1 FROM history_nonces WHERE nonce=?", (nonce,)).fetchone():
                fail(409, "history_replay")
            if db.execute("SELECT COUNT(*) FROM history_nonces").fetchone()[0] >= MAX_NONCES:
                fail(503, "history_request_capacity")
            db.execute("INSERT INTO history_nonces VALUES(?,?)", (nonce, int(timestamp) + 60))
            self._remaining()
            db.commit()

    def _coverage(self, state, tables):
        return {table: {key: values[key] for key in ("through_id", "source_sequence")} |
                {"row_count": values["row_count"] + self.info[table]["prefix_rows"]}
                for table in tables for values in (state["tables"][table],)}

    def execute(self, raw, timestamp, nonce, signature, *, deadline=None):
        if not isinstance(raw, bytes) or not 0 < len(raw) <= MAX_BODY:
            fail(413, "history_request_too_large")
        now = time.monotonic()
        deadline = now + REQUEST_SECONDS if deadline is None else min(deadline, now + REQUEST_SECONDS)
        if deadline <= now:
            fail(408, "history_request_timeout")
        # Reject invalid signatures before waiting on serialized history IO.
        # The durable replay check still runs after acquiring the lock.
        verify_signature(self.key, raw, timestamp, nonce, signature, self.clock)
        if not self.lock.acquire(timeout=max(0.0, deadline - time.monotonic())):
            fail(408, "history_request_timeout")
        previous_deadline = self._deadline
        self._deadline = deadline
        try:
            self._remaining()
            self._authenticate(raw, timestamp, nonce, signature)
            try:
                request = strict_json(raw)
                if (not isinstance(request, dict) or type(request.get("version")) is not int or request["version"] != 1
                        or not COMMON <= set(request)):
                    fail(400, "invalid_history_request")
                if any(request[key] != self.config[key] for key in ("tenant_id", "source_db_id")):
                    fail(403, "history_scope_mismatch")
                identities = {path: file_identity(path) for path in (*self.archives.values(), self.tail)}
                self._archive_pins()
                state = self._validated_state()
                self._remaining()
                tail_sha256 = self._state_cache[0]
                # A journal-bearing tail must never fall back to legacy reads
                # or publication. Only authenticated primary operations may
                # use an existing journal; no request can initialize a seal.
                operation = request["operation"]
                if "primary" in state and operation not in ("primary_reconcile", "primary_admit", "primary_read"):
                    fail(503, "history_primary_dispatch_unavailable")
                if operation == "primary_admit":
                    if "primary" not in state:
                        fail(409, "history_primary_unsealed")
                    receipt = self._admit_primary(request, raw, state, identities, tail_sha256)
                    response = {key: value for key, value in request.items() if key != "rows"}
                    response.update(success=True, receipt=receipt)
                elif operation == "primary_read":
                    if "primary" not in state:
                        fail(409, "history_primary_unsealed")
                    response = self._read_primary(request, raw, timestamp, nonce, state, identities, tail_sha256)
                elif operation == "primary_reconcile":
                    if "primary" not in state:
                        fail(409, "history_primary_unsealed")
                    response, identities[self.tail] = self._reconcile_primary(
                        request, raw, timestamp, nonce, state, identities, tail_sha256)
                elif operation == "publish_window":
                    response, identities[self.tail] = self._publish(
                        request, state, identities[self.tail], tail_sha256)
                elif operation == "publisher_status":
                    response = self._publisher_status(request, state)
                elif operation == "btrc_daily":
                    response = self._btrc(request, state, tail_sha256)
                elif operation == "packet_loss":
                    response = self._packet_loss(request, state, tail_sha256)
                elif operation == "gateway_sla":
                    response = self._gateway_sla(request, state, tail_sha256)
                elif operation == "ping_target_acks":
                    fail(409, "configuration_ack_unavailable")
                elif operation == "ping_target_observations":
                    response = self._ping_target_observations(request, state, tail_sha256)
                elif operation == "traffic_series":
                    response = self._traffic_series(request, state, tail_sha256)
                elif operation == "nms_archive_graph":
                    response = self._nms_archive_graph(request)
                elif operation in ("router_live", "ipam_probes", "ingest_status", "collection_evidence"):
                    response = self._live_readings(request, state, tail_sha256)
                else:
                    fail(400, "invalid_history_operation")
                # Match Handler.reply's actual JSON encoding, including escaped
                # non-ASCII text, so the ERP's wire-size limit cannot be exceeded.
                if len(json.dumps(response, allow_nan=False).encode()) > MAX_REPLY:
                    fail(413, "history_response_too_large")
                # Keep one identity set across validation, query/ATTACH and the
                # final pins. In particular, restoring A's pathname after
                # opening B must not permit B's rows to use A's coverage.
                # Publication supplies the post-commit validated tail identity;
                # reads retain their original pre-query identity.
                same_file_identities(identities, "history_snapshot_changed")
                # A commit begun before its deadline can still lose its HTTP
                # response. The publisher must reconcile persisted coverage;
                # an unavailable/timeout response never proves rollback.
                self._remaining()
                return response
            except BaseException as exc:
                self._state_cache = None
                if isinstance(exc, sqlite3.OperationalError) and time.monotonic() >= deadline:
                    fail(408, "history_request_timeout")
                raise
        finally:
            self._deadline = previous_deadline
            self.lock.release()

    def _live_readings(self, request, state, tail_sha256):
        module = getattr(self, "_live_module", None)
        if module is None:
            path = Path(__file__).resolve().with_name("history_live.py")
            spec = importlib.util.spec_from_file_location("jupiter_history_live", path)
            if spec is None or spec.loader is None:
                fail(503, "history_code_unavailable")
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            self._live_module = module
        return module.read_live(self, request, state, COMMON, fail, tail_sha256=tail_sha256)

    def _series_reader(self):
        # Resolve only the adjacent deployed code after authentication and state
        # validation. A request can never select Python modules or paths.
        module = getattr(self, "_series_module", None)
        if module is None:
            path = Path(__file__).resolve().with_name("history_series.py")
            spec = importlib.util.spec_from_file_location("jupiter_history_series", path)
            if spec is None or spec.loader is None:
                fail(503, "history_code_unavailable")
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            self._series_module = module
        return module

    def _traffic_series(self, request, state, tail_sha256):
        return self._series_reader().read_series(self, request, state, COMMON, fail, tail_sha256=tail_sha256)

    def _nms_archive_graph(self, request):
        fields = {"device_id", "metric_key", "entity_key", "from_date", "to_date", "archive_sha256"}
        if set(request) != COMMON | fields or not integer(request["device_id"], 1):
            fail(400, "invalid_history_request")
        metric, entity = request["metric_key"], request["entity_key"]
        if (not isinstance(metric, str) or not 1 <= len(metric) <= 80
                or entity is not None and (not isinstance(entity, str) or not 1 <= len(entity) <= 120)
                or not ordered_days(request["from_date"], request["to_date"]) or not pin(request["archive_sha256"])):
            fail(400, "invalid_history_query")
        archive = self.config.get("nms_archive")
        if archive is None:
            fail(503, "nms_archive_unavailable")
        now = datetime.datetime.fromtimestamp(self.clock(), datetime.timezone.utc)
        if (not hmac.compare_digest(archive["sha256"], request["archive_sha256"])
                or request["from_date"] < archive["covered_from"] or request["to_date"] > archive["covered_through"]
                or request["to_date"] >= now.date().isoformat()):
            fail(409, "nms_archive_coverage_unavailable")
        path = private_path(str(self.archive_dir / "nms-history.sqlite"))
        identities = {path: file_identity(path)}
        if self.stage.file_hash(path) != archive["sha256"]:
            fail(503, "nms_archive_mismatch")
        same_file_identities(identities, "nms_archive_mismatch")
        with closing(self.reconcile.open_snapshot(path)) as db:
            self._limit_sqlite(db)
            rows = self._series_reader().read_nms_snapshot_graph(
                db, request["device_id"], metric, entity, "custom", request["from_date"], request["to_date"], as_of=now.isoformat())
        same_file_identities(identities, "nms_archive_mismatch")
        return request | {"success": True, "rows": rows}

    def _publisher_status(self, request, state):
        if set(request) != COMMON:
            fail(400, "invalid_history_request")
        # Only the dedicated authenticated publisher receives cursor/schema
        # metadata. Prefix projections still confer no user/router authority.
        return request | {"success": True, "source_sha256": self.config["source_sha256"],
                          "archive_sha256": {kind: self.config[kind + "_archive_sha256"] for kind in self.archives},
                          "prefixes": {table: {"through_id": spec["cutoff"], "row_count": spec["prefix_rows"],
                                               "source_sequence": spec["sequence"], "row_sha256": spec["row_sha256"],
                                               "columns": spec["columns"],
                                               "table_sql": next(ddl for kind, _name, ddl in self.ddl[table] if kind == "table")}
                                       for table, spec in self.info.items()},
                          "coverage": self._coverage(state, self.info)}

    def _row(self, row, table):
        columns = self.info[table]["columns"]
        if not isinstance(row, dict) or set(row) != {column[0] for column in columns}:
            fail(400, "history_row_schema_mismatch")
        values = []
        for name, declared, not_null, _pk, _generated in columns:
            value = row[name]
            if value is None:
                if not_null or name in ("id", "router_id"):
                    fail(400, "invalid_history_row")
            elif declared.upper() == "INTEGER":
                if type(value) is not int or abs(value) > SAFE_INTEGER:
                    fail(400, "invalid_history_row")
            elif declared.upper() == "REAL":
                if type(value) not in (int, float) or not math.isfinite(value):
                    fail(400, "invalid_history_row")
                value = float(value)
            elif not isinstance(value, str):
                fail(400, "invalid_history_row")
            values.append(value)
        if not integer(row["id"], 1) or not integer(row["router_id"], 1):
            fail(400, "invalid_history_row")
        return tuple(values)

    def _reconcile_primary(self, request, raw, timestamp, nonce, state, identities, validated_sha256):
        """Authenticated status and durable acknowledgement of an existing journal.

        execute owns authentication, the serialized lock, archive verification
        and the shared deadline. The signed request's canonical anchor must be
        obtained independently by the ERP. No request can seed a generation,
        change a seal, insert raw rows or reopen the legacy publisher.
        """
        fields = COMMON | {"generation", "seal", "canonical_digest", "canonical_vector", "acknowledge"}
        if set(request) != fields or type(request["acknowledge"]) is not bool:
            fail(400, "invalid_history_request")
        record = self._validate_primary_record(state)
        if request["generation"] != record["generation"] or request["seal"] != record["seal"]:
            fail(409, "history_primary_anchor_conflict")
        vector = self._primary_vector(state)
        action = primary_reconciliation(
            self.key, self.config["tenant_id"], self.config["source_db_id"],
            record["generation"], record["seal"], request["canonical_digest"],
            request["canonical_vector"], record["digest"], vector, record["pending"])
        tail_identity = identities[self.tail]
        if request["acknowledge"] and action == "acknowledge_pending":
            intended = dict(state, primary=dict(record, pending=None))
            self._state_cache = None
            with closing(self._tail_connection()) as db:
                try:
                    db.execute("BEGIN IMMEDIATE")
                    same_file_identities(identities, "history_snapshot_changed")
                    if self.stage.file_hash(self.tail) != validated_sha256 or self._state(db) != state:
                        fail(409, "history_primary_anchor_conflict")
                    self._acknowledge_primary_receipt(db, state, request["canonical_digest"],
                                                      request["canonical_vector"])
                    self._remaining()
                    same_file_identities({p: i for p, i in identities.items() if p != self.tail},
                                         "history_snapshot_changed")
                    if file_identity(self.tail)[:6] != tail_identity[:6]:
                        fail(503, "history_snapshot_changed")
                    db.commit()
                except BaseException:
                    db.set_progress_handler(None, 0)
                    db.rollback()
                    raise
            # A lost response after this commit is not a rollback. Retrying
            # with the same canonical anchor returns ready, without rewriting.
            committed_identity = file_identity(self.tail)
            if committed_identity[:6] != tail_identity[:6] or self._validated_state() != intended:
                fail(503, "history_tail_mismatch")
            tail_identity = committed_identity
            record = intended["primary"]
            action = "ready"
        # Old canonical anchor: even acknowledge=true cannot clear pending.
        # Return the exact durable receipt so the caller can verify and CAS it.
        pending = record["pending"]
        self._archive_pins()
        same_file_identities(identities | {self.tail: tail_identity},
                             "history_snapshot_changed")
        self._remaining()
        payload = canonical([1, self.config["tenant_id"], self.config["source_db_id"],
                             record["generation"], record["seal"], hashlib.sha256(raw).hexdigest(),
                             timestamp, nonce, action, record["digest"], vector,
                             pending["receipt_digest"] if pending is not None else None])
        mac = hmac.new(self.key, b"jupiter-history-primary-reconcile-v1\n" + payload.encode("ascii"),
                       hashlib.sha256).hexdigest()
        return ({**request, "success": True, "status_payload": payload, "status_mac": mac,
                 "pending_receipt": pending}, tail_identity)

    def _read_primary(self, request, raw, timestamp, nonce, state, identities, tail_sha256):
        """Read an existing sealed journal at the exact canonical acknowledged anchor.

        No implicit recovery, new seal, publication or write is permitted. The
        caller supplies its independently read canonical frontier; all existing
        report scope, coverage, pagination and snapshot checks still apply.
        """
        fields = COMMON | {"generation", "seal", "canonical_digest", "canonical_vector", "read"}
        if set(request) != fields or type(request["read"]) is not dict:
            fail(400, "invalid_history_request")
        record = self._validate_primary_record(state)
        if request["generation"] != record["generation"] or request["seal"] != record["seal"]:
            fail(409, "history_primary_anchor_conflict")
        vector = self._primary_vector(state)
        action = primary_reconciliation(
            self.key, self.config["tenant_id"], self.config["source_db_id"],
            record["generation"], record["seal"], request["canonical_digest"],
            request["canonical_vector"], record["digest"], vector, record["pending"])
        if action != "ready":
            fail(409, "history_primary_pending")
        read = request["read"]
        if (COMMON - {"operation"}) & set(read):
            fail(400, "invalid_history_request")
        op = read.get("operation")
        if not isinstance(op, str):
            fail(400, "invalid_history_operation")
        inner = {**{key: request[key] for key in COMMON if key != "operation"}, **read}
        handlers = {
            "btrc_daily": self._btrc, "packet_loss": self._packet_loss,
            "gateway_sla": self._gateway_sla,
            "ping_target_observations": self._ping_target_observations,
            "traffic_series": self._traffic_series,
            "router_live": self._live_readings, "ipam_probes": self._live_readings,
            "ingest_status": self._live_readings, "collection_evidence": self._live_readings,
        }
        if op not in handlers:
            fail(400, "invalid_history_operation")
        self._remaining()
        same_file_identities(identities, "history_snapshot_changed")
        result = handlers[op](inner, state, tail_sha256)
        if type(result) is not dict or result.get("success") is not True:
            fail(503, "history_primary_read_invalid")
        # Authenticate exact serialized response bytes, not a cross-language
        # reserialization of floats or Unicode. The outer reply's existing
        # wire-size check still applies, including the payload escaping.
        payload = json.dumps(result, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
        if len(payload.encode("ascii")) > MAX_REPLY:
            fail(413, "history_response_too_large")
        proof = canonical([1, self.config["tenant_id"], self.config["source_db_id"],
                           record["generation"], record["seal"], hashlib.sha256(raw).hexdigest(),
                           timestamp, nonce, record["digest"], vector,
                           hashlib.sha256(payload.encode("ascii")).hexdigest()])
        mac = hmac.new(self.key, b"jupiter-history-primary-read-v1\n" + proof.encode("ascii"),
                       hashlib.sha256).hexdigest()
        self._archive_pins()
        same_file_identities(identities, "history_snapshot_changed")
        self._remaining()
        return {**request, "success": True, "read_payload": payload, "read_proof": proof, "read_mac": mac}

    def _admit_primary(self, request, raw, state, identities, validated_sha256):
        """Admit only within execute's authenticated, serialized request.

        The Worker establishes current canonical router/target permission scope
        and supplies the independently obtained external anchor. No request
        initializes a generation or authorizes a handoff. Keep the original
        validated snapshot and shared deadline across mutation and response;
        never recapture a different snapshot after authentication.
        """
        fields = COMMON | {"generation", "seal", "predecessor", "before", "operation_id", "rows"}
        if (type(request) is not dict or set(request) != fields or type(request["version"]) is not int
                or request["version"] != 1 or request["operation"] != "primary_admit"):
            fail(400, "invalid_history_request")
        if any(request[key] != self.config[key] for key in ("tenant_id", "source_db_id")):
            fail(403, "history_scope_mismatch")
        rows = request["rows"]
        if type(rows) is not list or not 1 <= len(rows) <= MAX_ROWS:
            fail(400, "invalid_history_request")
        family_order = ("router_ping", "custom_ping", "traffic")
        prepared = []
        for item in rows:
            if (type(item) is not list or len(item) != 2 or not isinstance(item[0], str)
                    or item[0] not in family_order or type(item[1]) is not dict):
                fail(400, "invalid_history_row")
            family, row = item
            table, kind = FAMILIES[family]
            columns = self.info[table]["columns"]
            names = [column[0] for column in columns if column[0] not in ("id", "received_at")]
            if set(row) != set(names) or not isinstance(row.get("event_id"), str) or not row["event_id"]:
                fail(400, "invalid_history_row")
            # Reuse the strict original typed-row validator. These two
            # placeholders are validation-only; neither is bound to INSERT.
            try:
                typed = dict(zip((column[0] for column in columns),
                                 self._row(dict(row, id=1, received_at=""), table)))
            except (OverflowError, UnicodeError):
                fail(400, "invalid_history_row")
            prepared.append((family, table, kind, names, typed))
        request_digest = hashlib.sha256(raw).hexdigest()
        self._remaining()
        same_file_identities(identities, "history_snapshot_changed")
        validated_identity = identities[self.tail]
        record = self._validate_primary_record(state)
        if (request["generation"] != record["generation"] or request["seal"] != record["seal"]):
            fail(409, "history_primary_anchor_conflict")
        action = primary_reconciliation(
            self.key, self.config["tenant_id"], self.config["source_db_id"], record["generation"],
            record["seal"], request["predecessor"], request["before"],
            record["digest"], self._primary_vector(state), record["pending"])
        if action == "replay_pending":
            pending = record["pending"]
            payload = strict_json(pending["receipt_payload"])
            if payload[6:8] != [request["operation_id"], request_digest]:
                fail(409, "history_primary_pending")
            self._archive_pins()
            same_file_identities(identities, "history_snapshot_changed")
            self._remaining()
            return pending
        if action != "ready":
            fail(409, "history_primary_pending")
        if shutil.disk_usage(self.runtime_dir).free < 64 * 1024 * 1024 + 2 * MAX_BODY:
            fail(503, "history_storage_capacity")
        self._state_cache = None
        cutoffs = {name: entry["through_id"] for name, entry in state["tables"].items()}
        results = []
        with closing(self._tail_connection()) as db, \
                closing(self.reconcile.open_snapshot(self.archives["ping"])) as ping, \
                closing(self.reconcile.open_snapshot(self.archives["graph"])) as graph:
            try:
                self._limit_sqlite(ping)
                self._limit_sqlite(graph)
                db.execute("BEGIN IMMEDIATE")
                same_file_identities(identities, "history_snapshot_changed")
                if self.stage.file_hash(self.tail) != validated_sha256 or self._state(db) != state:
                    fail(409, "history_primary_anchor_conflict")
                self._require_primary_previous(db, state)
                for family, table, kind, names, typed in prepared:
                    self._remaining()
                    sequences = db.execute("SELECT seq FROM sqlite_sequence WHERE name=?", (table,)).fetchall()
                    if len(sequences) != 1 or not integer(sequences[0][0], cutoffs[table]) or sequences[0][0] == SAFE_INTEGER:
                        fail(503, "history_tail_mismatch")
                    seq = sequences[0][0]
                    prefix = ping if kind == "ping" else graph
                    lookup = "SELECT id FROM " + table + " WHERE router_id=? AND event_id=?"
                    key = (typed["router_id"], typed["event_id"])
                    archived = prefix.execute(lookup, key).fetchall()
                    live = db.execute(lookup, key).fetchall()
                    if len(archived) + len(live) > 1:
                        fail(503, "history_event_conflict")
                    if archived or live:
                        # INSERT OR IGNORE on the original AUTOINCREMENT
                        # table consumes a sequence even for a duplicate.
                        # An archive hit cannot be reinserted into the tail.
                        # Preserve the first lifetime event's exact values.
                        if db.execute("UPDATE sqlite_sequence SET seq=? WHERE name=? AND seq=?",
                                      (seq+1, table, seq)).rowcount != 1:
                            fail(503, "history_tail_mismatch")
                        changes = 0
                    else:
                        # Only canonical, prevalidated inputs reach this
                        # seam. Unexpected constraints fail closed rather
                        # than being silently classified as duplicate.
                        info = db.execute("PRAGMA table_info(" + table + ")").fetchall()
                        if not any(column[1] == "received_at" and column[4] is not None for column in info):
                            fail(503, "history_tail_mismatch")
                        for reference in self.info[table]["references"]:
                            parent, child, parent_key = reference[2:5]
                            db.execute("INSERT OR IGNORE INTO " + self.reconcile.quote(parent) + "(" +
                                       self.reconcile.quote(parent_key) + ") VALUES(?)", (typed[child],))
                        sql_names = ",".join(self.reconcile.quote(name) for name in names)
                        insert = db.execute("INSERT INTO " + table + "(" + sql_names + ") VALUES(" +
                                            ",".join("?" for _ in names) + ")", tuple(typed[name] for name in names))
                        if insert.rowcount != 1 or insert.lastrowid != seq+1:
                            fail(503, "history_tail_mismatch")
                        actual = db.execute("SELECT " + sql_names + ",received_at FROM " + table + " WHERE id=?",
                                            (seq+1,)).fetchone()
                        if actual is None or actual[:-1] != tuple(typed[name] for name in names) or not isinstance(actual[-1], str):
                            fail(503, "history_tail_mismatch")
                        cutoffs[table] = seq+1
                        changes = 1
                    if db.execute("SELECT seq FROM sqlite_sequence WHERE name=?", (table,)).fetchall() != [(seq+1,)]:
                        fail(503, "history_tail_mismatch")
                    results.append([family_order.index(family), changes])
                self._stage_primary_receipt(db, state, cutoffs, request["operation_id"], request_digest, results)
                intended = self._state(db)
                self._remaining()
                same_file_identities({path: identity for path, identity in identities.items() if path != self.tail},
                                     "history_snapshot_changed")
                if file_identity(self.tail)[:6] != validated_identity[:6]:
                    fail(503, "history_snapshot_changed")
                db.commit()
            except sqlite3.IntegrityError:
                db.set_progress_handler(None, 0)
                db.rollback()
                fail(409, "history_event_conflict")
            except BaseException:
                db.set_progress_handler(None, 0)
                db.rollback()
                raise
        # A failure after this point is an uncertain commit. The caller
        # must reconcile, never fall back to another writer.
        committed_identity = file_identity(self.tail)
        if committed_identity[:6] != validated_identity[:6] or self._validated_state() != intended:
            fail(503, "history_tail_mismatch")
        identities[self.tail] = committed_identity
        self._archive_pins()
        same_file_identities(identities, "history_snapshot_changed")
        self._remaining()
        return intended["primary"]["pending"]

    def _publish(self, request, state, validated_identity, validated_sha256):
        # An attempted transaction, including a duplicate or rolled-back write,
        # must be followed by full validation before a read cache can be reused.
        self._state_cache = None
        if "primary" in state:
            fail(409, "history_primary_sealed")
        if set(request) != COMMON | {"family", "after_id", "through_id", "source_sequence", "rows"}:
            fail(400, "invalid_history_request")
        if request["family"] not in FAMILIES:
            fail(400, "invalid_history_family")
        table, kind = FAMILIES[request["family"]]
        spec = self.info[table]
        after, through, sequence = (request[key] for key in ("after_id", "through_id", "source_sequence"))
        rows = request["rows"]
        if (not integer(after, spec["cutoff"]) or not integer(through, after)
                or not integer(sequence, through) or not isinstance(rows, list) or len(rows) > MAX_ROWS):
            fail(400, "invalid_history_window")
        values = [self._row(row, table) for row in rows]
        ids = [row["id"] for row in rows]
        if (ids != sorted(set(ids)) or any(not after < value <= through for value in ids)
                or (ids[-1] if ids else after) != through):
            fail(400, "invalid_history_window")
        current = state["tables"][table]
        duplicate = after < current["through_id"] or (after == through == current["through_id"]
                                                      and sequence <= current["source_sequence"])
        if (not duplicate and (after != current["through_id"] or sequence < current["source_sequence"])
                or duplicate and (through > current["through_id"] or sequence > current["source_sequence"])):
            fail(409, "history_window_conflict")
        if shutil.disk_usage(self.runtime_dir).free < 64 * 1024 * 1024 + 2 * MAX_BODY:
            fail(503, "history_storage_capacity")
        names = ",".join(self.reconcile.quote(column[0]) for column in spec["columns"])
        with closing(self._tail_connection()) as db:
            try:
                self._remaining()
                db.execute("BEGIN IMMEDIATE")
                same_file_identities({self.tail: validated_identity}, "history_snapshot_changed")
                if self.stage.file_hash(self.tail) != validated_sha256:
                    fail(503, "history_tail_mismatch")
                if self._state(db) != state:
                    fail(409, "history_window_conflict")
                same_file_identities({self.tail: validated_identity}, "history_snapshot_changed")
                if duplicate:
                    actual = db.execute("SELECT " + names + " FROM " + table + " WHERE id>? AND id<=? ORDER BY id",
                                        (after, through)).fetchall()
                    if actual != values:
                        fail(409, "history_window_conflict")
                else:
                    with closing(self.reconcile.open_snapshot(self.archives[kind])) as prefix:
                        self._limit_sqlite(prefix)
                        for row in rows:
                            self._remaining()
                            if prefix.execute("SELECT 1 FROM " + table + " WHERE router_id=? AND event_id=? LIMIT 1",
                                              (row["router_id"], row["event_id"])).fetchone():
                                fail(409, "history_event_conflict")
                    for row in rows:
                        self._remaining()
                        for reference in spec["references"]:
                            parent, child, key = reference[2:5]
                            db.execute("INSERT OR IGNORE INTO " + self.reconcile.quote(parent) + "(" +
                                       self.reconcile.quote(key) + ") VALUES(?)", (row[child],))
                    db.executemany("INSERT INTO " + table + "(" + names + ") VALUES(" +
                                   ",".join("?" for _ in spec["columns"]) + ")", values)
                    if db.execute("UPDATE sqlite_sequence SET seq=? WHERE name=?", (sequence, table)).rowcount != 1:
                        fail(503, "history_tail_mismatch")
                    cutoffs = {name: entry["through_id"] for name, entry in state["tables"].items()}
                    cutoffs[table] = through
                    state = self._make_state(db, cutoffs)
                    self._save_state(db, state)
                    self._state(db)
                self._remaining()
                # A legitimate write can change size, mtime and ctime. Keep
                # stable inode/ownership/mode/link identity through commit.
                if file_identity(self.tail)[:6] != validated_identity[:6]:
                    fail(503, "history_snapshot_changed")
                db.commit()
            except sqlite3.IntegrityError:
                db.set_progress_handler(None, 0)
                db.rollback()
                fail(409, "history_event_conflict")
            except BaseException:
                db.set_progress_handler(None, 0)
                db.rollback()
                raise
        # After commit an unavailable response is uncertain, never proof of
        # rollback. Verify the actual canonical file and entire intended state.
        committed_identity = file_identity(self.tail)
        if committed_identity[:6] != validated_identity[:6]:
            fail(503, "history_snapshot_changed")
        if duplicate and committed_identity != validated_identity:
            fail(503, "history_snapshot_changed")
        if self._validated_state() != state:
            fail(503, "history_tail_mismatch")
        same_file_identities({self.tail: committed_identity}, "history_snapshot_changed")
        # Preserve the existing publication cache invalidation contract.
        self._state_cache = None
        return ({key: value for key, value in request.items() if key != "rows"} | {
            "success": True, "accepted_rows": len(rows), "duplicate": duplicate,
            "coverage": self._coverage(state, [table])}, committed_identity)

    def _btrc(self, request, state, tail_sha256):
        if set(request) != COMMON | {"router_id", "interface", "from_date", "to_date", "minimum_through_id"}:
            fail(400, "invalid_history_request")
        table = "network_traffic_samples"
        minimum = request["minimum_through_id"]
        if not integer(minimum):
            fail(400, "invalid_history_coverage")
        current = state["tables"][table]
        if current["through_id"] < minimum:
            fail(409, "history_not_caught_up")
        try:
            dates = [datetime.date.fromisoformat(request[key]) for key in ("from_date", "to_date")]
            valid_dates = all(isinstance(request[key], str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", request[key])
                              for key in ("from_date", "to_date")) and 0 <= (dates[1] - dates[0]).days <= 365
        except (ValueError, TypeError):
            valid_dates = False
        if (not valid_dates or not integer(request["router_id"], 1) or not isinstance(request["interface"], str)
                or not 1 <= len(request["interface"]) <= 128 or any(ord(c) < 32 for c in request["interface"])):
            fail(400, "invalid_history_query")
        if self.stage.file_hash(self.tail) != tail_sha256:
            fail(503, "history_tail_mismatch")
        rows = self.stage.read_btrc_daily_partitions(
            self.archives["graph"], self.tail,
            archive_sha256=self.config["graph_archive_sha256"], tail_sha256=tail_sha256,
            archive_source_sha256=self.config["source_sha256"], through_id=self.info[table]["cutoff"],
            tail_through_id=current["through_id"], tail_rows=current["row_count"],
            router_id=request["router_id"], interface=request["interface"],
            from_date=request["from_date"], to_date=request["to_date"])
        return request | {"success": True, "coverage": self._coverage(state, [table])[table], "rows": rows}

    def _ping_target_observations(self, request, state, tail_sha256):
        if set(request) != COMMON | {"router_ids", "targets", "minimum_through_id"}:
            fail(400, "invalid_history_request")
        ids, targets, minimum = request["router_ids"], request["targets"], request["minimum_through_id"]
        if (not isinstance(ids, list) or not 1 <= len(ids) <= 5000 or any(not integer(value, 1) for value in ids)
                or len(set(ids)) != len(ids) or not isinstance(targets, list) or not 1 <= len(targets) <= 256
                or len(ids)*len(targets) > 50000 or not integer(minimum)):
            fail(400, "invalid_history_query")
        target_ids, target_keys = set(), set()
        for target in targets:
            if (not isinstance(target, dict) or set(target) != {"id", "target_key", "address", "is_enabled", "updated_at", "server_revision", "sample_after_id"}
                    or not integer(target["id"], 1) or target["id"] in target_ids
                    or not isinstance(target["target_key"], str) or not re.fullmatch(r"custom_[0-9a-f]{24}", target["target_key"])
                    or target["target_key"] in target_keys or not isinstance(target["address"], str)
                    or not 1 <= len(target["address"]) <= 253 or re.search(r"[\x00-\x20\x7f]", target["address"])
                    or type(target["is_enabled"]) is not int or target["is_enabled"] not in (0, 1)
                    or not isinstance(target["updated_at"], str) or not 1 <= len(target["updated_at"]) <= 64
                    or not (target["server_revision"] is None and target["sample_after_id"] is None
                            or integer(target["server_revision"], 1) and integer(target["sample_after_id"]))):
                fail(400, "invalid_history_query")
            target_ids.add(target["id"])
            target_keys.add(target["target_key"])
        table = "network_custom_ping_samples"
        current, cutoff = state["tables"][table], self.info[table]["cutoff"]
        if current["through_id"] < minimum:
            fail(409, "history_not_caught_up")
        if self.stage.file_hash(self.tail) != tail_sha256:
            fail(503, "history_tail_mismatch")
        with closing(self.reconcile.open_snapshot(self.tail)) as db:
            self._limit_sqlite(db)
            db.execute("ATTACH DATABASE ? AS archive", (self.archives["ping"].as_uri() + "?mode=ro",))
            if any(db.execute("SELECT datetime(?)", (target["updated_at"],)).fetchone()[0] is None for target in targets):
                fail(400, "invalid_history_query")
            # The server revision is supplied by authenticated ERP after its
            # canonical audit validation. A matching raw address above the
            # recorded source fence is only an observation, never a config ACK.
            cursor = db.execute("""WITH targets AS (
              SELECT CAST(key AS INTEGER) ordinal,json_extract(value,'$.id') id,
                json_extract(value,'$.target_key') target_key,json_extract(value,'$.address') address,
                json_extract(value,'$.is_enabled') is_enabled,json_extract(value,'$.server_revision') server_revision,
                json_extract(value,'$.sample_after_id') sample_after_id
              FROM json_each(?)), routers AS (SELECT CAST(value AS INTEGER) id FROM json_each(?)), samples AS (
              SELECT id,router_id,target_key,raw_payload FROM archive.network_custom_ping_samples WHERE id<=?
              UNION ALL SELECT id,router_id,target_key,raw_payload FROM main.network_custom_ping_samples WHERE id>? AND id<=?)
              SELECT t.id AS target_id,t.server_revision,CASE WHEN t.is_enabled=1
                AND t.server_revision IS NOT NULL AND t.sample_after_id IS NOT NULL AND NOT EXISTS(
                SELECT 1 FROM routers router WHERE NOT EXISTS(
                  SELECT 1 FROM samples sample WHERE sample.router_id=router.id AND sample.target_key=t.target_key
                    AND sample.id>t.sample_after_id
                    AND lower(trim(coalesce(nullif(json_extract(sample.raw_payload,'$.configured_address'),''),
                      json_extract(sample.raw_payload,'$.target_address'),'')))=lower(t.address)
                )) THEN 1 ELSE 0 END AS destination_observed FROM targets t ORDER BY t.ordinal""",
                (json.dumps(targets), json.dumps(ids), cutoff, cutoff, current["through_id"]))
            rows = [{"target_id": row[0], "server_revision": row[1], "destination_observed": bool(row[2])} for row in cursor]
        if self.stage.file_hash(self.tail) != tail_sha256:
            fail(503, "history_tail_mismatch")
        self._archive_pins()
        return request | {"success": True, "coverage": self._coverage(state, [table])[table],
                          "configuration_acknowledged": False, "observations": rows}

    def _gateway_sla(self, request, state, tail_sha256):
        if set(request) != COMMON | {"router_ids", "minimum_through_id", "as_of_ms"}:
            fail(400, "invalid_history_request")
        ids, minimum, as_of = request["router_ids"], request["minimum_through_id"], request["as_of_ms"]
        if (not isinstance(ids, list) or not 1 <= len(ids) <= 5000 or any(not integer(value, 1) for value in ids)
                or len(set(ids)) != len(ids) or not integer(minimum) or not integer(as_of)
                or as_of > 8_000_000_000_000_000):
            fail(400, "invalid_history_query")
        table = "network_router_ping_samples"
        current = state["tables"][table]
        if current["through_id"] < minimum:
            fail(409, "history_not_caught_up")
        columns = "router_id,target_key,target_label,status,latency_ms,packet_loss,source_timestamp"
        union = ("SELECT " + columns + " FROM archive." + table + " WHERE id<=? UNION ALL SELECT " +
                 columns + " FROM main." + table + " WHERE id>? AND id<=?")
        cutoff = self.info[table]["cutoff"]
        if self.stage.file_hash(self.tail) != tail_sha256:
            fail(503, "history_tail_mismatch")
        with closing(self.reconcile.open_snapshot(self.tail)) as db:
            db.execute("ATTACH DATABASE ? AS archive", (self.archives["ping"].as_uri() + "?mode=ro",))
            self._limit_sqlite(db)
            # Preserve the original 24-hour gateway aggregation over the raw
            # disjoint union; never average partition averages or infer gaps.
            cursor = db.execute("SELECT s.router_id,s.target_label,COUNT(*) samples,"
                "ROUND(100.0*SUM(s.status='online')/COUNT(*),2) availability,"
                "ROUND(AVG(CASE WHEN s.status='online' THEN s.latency_ms END),2) latency,"
                "ROUND(AVG(s.packet_loss),2) loss,MAX(s.source_timestamp) last_seen FROM (" + union + ") s "
                "WHERE s.router_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?)) AND s.target_key='gateway' "
                "AND datetime(s.source_timestamp) BETWEEN datetime(?,'unixepoch','-1 day') AND datetime(?,'unixepoch') "
                "GROUP BY s.router_id,s.target_label ORDER BY s.router_id LIMIT 4097",
                (cutoff, cutoff, current["through_id"], json.dumps(ids), as_of // 1000, as_of // 1000))
            names = [column[0] for column in cursor.description]
            rows = [dict(zip(names, row)) for row in cursor]
        if len(rows) > 4096 or any(row["target_label"] is not None and
                                 len(row["target_label"].encode()) > 8192 for row in rows):
            fail(413, "history_response_too_large")
        if self.stage.file_hash(self.tail) != tail_sha256:
            fail(503, "history_tail_mismatch")
        self._archive_pins()
        return request | {"success": True, "coverage": self._coverage(state, [table])[table], "rows": rows}

    def _packet_loss(self, request, state, tail_sha256):
        fields = {"router_ids", "router_id", "target", "from_ms", "to_ms", "limit", "offset", "minimum_through_ids"}
        if set(request) != COMMON | fields:
            fail(400, "invalid_history_request")
        ids, selected, target = request["router_ids"], request["router_id"], request["target"]
        tables = ("network_router_ping_samples", "network_custom_ping_samples")
        minimum = request["minimum_through_ids"]
        if (not isinstance(ids, list) or not 1 <= len(ids) <= 5000 or any(not integer(value, 1) for value in ids)
                or len(set(ids)) != len(ids) or not integer(selected) or selected and selected not in ids
                or not isinstance(target, str) or target and not re.fullmatch(
                    r"google|facebook|youtube|whatsapp|imo|cloudflare|gateway|custom_[0-9a-f]{24}", target)
                or not integer(request["limit"], 1) or request["limit"] > 200
                or not integer(request["offset"]) or request["offset"] > 100000
                or not isinstance(minimum, dict) or set(minimum) != set(tables)
                or any(not integer(value) for value in minimum.values())):
            fail(400, "invalid_history_query")
        if any(state["tables"][table]["through_id"] < minimum[table] for table in tables):
            fail(409, "history_not_caught_up")
        first, last = request["from_ms"], request["to_ms"]
        if (any(value is not None and (type(value) not in (int, float) or not math.isfinite(value)
                                      or abs(value) > 8_000_000_000_000_000) for value in (first, last))
                or first is not None and last is not None and first > last):
            fail(400, "invalid_history_query")
        selected_dates = first is not None or last is not None
        projected = ("id,router_id,event_id,target_key,target_label,target_address,status,latency_ms,packet_loss,"
                     "source_timestamp,received_at,source_ip,destination_ip,wan_interface,gateway_ip")
        union = " UNION ALL ".join(
            "SELECT " + projected + " FROM " + database + "." + table + " WHERE id" +
            ("<=" if database == "archive" else ">") + str(self.info[table]["cutoff"]) +
            ("" if database == "archive" else " AND id<=" + str(state["tables"][table]["through_id"]))
            for table in tables for database in ("archive", "main"))
        base = "( " + union + " )"
        where = ["p.router_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))", "p.packet_loss>=1"]
        params = [json.dumps([selected] if selected else ids)]
        if target:
            where.append("p.target_key=?")
            params.append(target)
        if first is not None:
            where.append("julianday(p.source_timestamp)>=julianday(?,'unixepoch')")
            params.append(first / 1000)
        if last is not None:
            where.append("julianday(p.source_timestamp)<julianday(?,'unixepoch')")
            params.append(last / 1000 + 86400)
        clause = " AND ".join(where)
        hourly_where = [part for part in where if part != "p.packet_loss>=1"] + ["p.packet_loss IS NOT NULL"]
        if not selected_dates:
            hourly_where.append("julianday(p.source_timestamp)>=julianday('now','-7 days')")
        row_cols = ("p.id,p.router_id,p.target_key,p.target_label,p.target_address,p.source_ip,p.destination_ip,"
                    "p.wan_interface,p.gateway_ip,p.packet_loss,p.latency_ms,p.source_timestamp,p.received_at,p.event_id")
        if self.stage.file_hash(self.tail) != tail_sha256:
            fail(503, "history_tail_mismatch")
        with closing(self.reconcile.open_snapshot(self.tail)) as db:
            db.execute("ATTACH DATABASE ? AS archive", (self.archives["ping"].as_uri() + "?mode=ro",))
            self._limit_sqlite(db)
            # Reject excessive strings/cardinality instead of returning a partial report.
            for column in ("target_key", "target_label", "target_address", "source_ip", "destination_ip",
                           "wan_interface", "gateway_ip", "source_timestamp", "received_at", "event_id"):
                if db.execute("SELECT 1 FROM " + base + " p WHERE " + clause +
                              " AND length(CAST(p." + column + " AS BLOB))>8192 LIMIT 1", params).fetchone():
                    fail(413, "history_response_too_large")
            def query(sql, bindings=params):
                cursor = db.execute(sql, bindings)
                return [dict(zip((column[0] for column in cursor.description), row)) for row in cursor]
            rows = query("SELECT " + row_cols + " FROM " + base + " p WHERE " + clause +
                         " ORDER BY julianday(p.source_timestamp) DESC,p.id DESC LIMIT ? OFFSET ?",
                         params + [request["limit"], request["offset"]])
            summary = query("SELECT p.target_key,p.target_label,COUNT(*) AS incidents,ROUND(AVG(p.packet_loss),2) AS average_loss,"
                            "MAX(p.packet_loss) AS maximum_loss,MAX(p.source_timestamp) AS last_occurrence FROM " + base +
                            " p WHERE " + clause + " GROUP BY p.target_key,p.target_label ORDER BY incidents DESC LIMIT 4097")
            if len(summary) > 4096:
                fail(413, "history_response_too_large")
            coverage = query("SELECT COUNT(*) AS records,SUM(CASE WHEN NULLIF(TRIM(p.source_ip),'') IS NOT NULL THEN 1 ELSE 0 END) AS source_ips,"
                             "SUM(CASE WHEN NULLIF(TRIM(p.gateway_ip),'') IS NOT NULL THEN 1 ELSE 0 END) AS gateway_ips,"
                             "SUM(CASE WHEN NULLIF(TRIM(p.destination_ip),'') IS NOT NULL OR (p.target_address GLOB '[0-9]*.[0-9]*.[0-9]*.[0-9]*' "
                             "AND p.target_address NOT GLOB '*[^0-9.]*') THEN 1 ELSE 0 END) AS destination_ips,"
                             "SUM(CASE WHEN NULLIF(TRIM(p.wan_interface),'') IS NOT NULL THEN 1 ELSE 0 END) AS wan_interfaces FROM " +
                             base + " p WHERE " + clause)[0]
            hourly = query("SELECT CAST(strftime('%H',p.source_timestamp,'+6 hours') AS INTEGER) AS hour,COUNT(*) AS samples,"
                           "SUM(CASE WHEN p.packet_loss>=1 THEN 1 ELSE 0 END) AS loss_events,ROUND(AVG(p.packet_loss),2) AS average_loss,"
                           "ROUND(MAX(p.packet_loss),2) AS peak_loss FROM " + base + " p WHERE " +
                           " AND ".join(hourly_where) + " GROUP BY hour ORDER BY hour")
        if self.stage.file_hash(self.tail) != tail_sha256:
            fail(503, "history_tail_mismatch")
        self._archive_pins()
        metadata = {key: int(value or 0) for key, value in coverage.items()}
        report = {"success": True, "rows": rows, "summary": summary, "total": metadata["records"],
                  "hourly": hourly, "hourlyPeriod": "selected_dates" if selected_dates else "last_7_days",
                  "metadata": metadata, "limit": request["limit"], "offset": request["offset"]}
        return request | {"success": True, "coverage": self._coverage(state, tables), "report": report}

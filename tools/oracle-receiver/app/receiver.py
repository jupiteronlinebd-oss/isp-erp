import os
import gzip
import io
import zlib
import hashlib
import re
import json
import hmac
import sqlite3
import socket
import importlib.util
import threading
import time
from pathlib import Path
from contextlib import closing
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DB = "/data/receiver.db"
TOKEN = os.environ["COLLECTOR_TOKEN"]
MAX_BODY = 1024 * 1024
READ_TIMEOUT_SECONDS = 10
HISTORY_SERVICE = None
HISTORY_MODULE = None
HISTORY_INIT_LOCK = threading.Lock()
HISTORY_ADMISSION = threading.BoundedSemaphore(1)
HISTORY_REQUEST_SECONDS = 8.0


def history_remaining(deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError("history_request_timeout")
    return remaining


def configured_history(raw, timestamp, nonce, signature, *, deadline=None):
    """No config means no history capability; never infer installation identity."""
    global HISTORY_SERVICE, HISTORY_MODULE
    config = os.environ.get("HISTORY_CONFIG")
    if not config:
        return None
    deadline = time.monotonic() + HISTORY_REQUEST_SECONDS if deadline is None else deadline
    if not HISTORY_INIT_LOCK.acquire(timeout=history_remaining(deadline)):
        raise TimeoutError("history_request_timeout")
    try:
        if HISTORY_SERVICE is None:
            if HISTORY_MODULE is None:
                spec = importlib.util.spec_from_file_location(
                    "jupiter_receiver_history", Path(__file__).with_name("history.py"))
                HISTORY_MODULE = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(HISTORY_MODULE)
            configuration = HISTORY_MODULE.load_configuration(config)
            HISTORY_MODULE.verify_signature(configuration[1], raw, timestamp, nonce, signature)
            history_remaining(deadline)
            HISTORY_SERVICE = HISTORY_MODULE.HistoryStore(config, configuration=configuration)
        history_remaining(deadline)
        HISTORY_MODULE.verify_signature(HISTORY_SERVICE.key, raw, timestamp, nonce, signature, HISTORY_SERVICE.clock)
        return HISTORY_SERVICE
    finally:
        HISTORY_INIT_LOCK.release()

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


# Offline archive preparation only. Scope must be supplied from an independently
# authorized, immutable source snapshot, never the generic /ingest envelope.
PING_ARCHIVE_COLUMNS = frozenset((
    "id", "router_id", "event_id", "target_key", "target_label", "target_address",
    "status", "latency_ms", "packet_loss", "source_timestamp", "received_at",
))
PING_ARCHIVE_TARGETS = frozenset(("google", "facebook", "youtube", "whatsapp", "imo", "cloudflare", "gateway"))

def prepare_router_ping_archive(tenant_id, source_db_id, router_id, rows):
    """Prepare one bounded tenant/router/target/hour batch; no IO or cursor advance."""
    for scope in (tenant_id, source_db_id):
        if not isinstance(scope, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", scope):
            raise ValueError("Invalid trusted archive scope")
    if type(router_id) is not int or router_id < 1 or not isinstance(rows, (list, tuple)) or not 1 <= len(rows) <= 512:
        raise ValueError("Invalid archive batch")
    ordered = []
    ids = set()
    event_ids = set()
    partition = None
    for row in rows:
        if not isinstance(row, dict) or set(row) != PING_ARCHIVE_COLUMNS:
            raise ValueError("Unreconciled source schema")
        if type(row["router_id"]) is not int or row["router_id"] != router_id:
            raise ValueError("Archive device mismatch")
        row_id, event_id, target = row["id"], row["event_id"], row["target_key"]
        if type(row_id) is not int or row_id < 1 or row_id in ids or not isinstance(event_id, str) or not event_id or event_id in event_ids:
            raise ValueError("Invalid or duplicate archive identity")
        if target not in PING_ARCHIVE_TARGETS or row["status"] not in ("online", "offline"):
            raise ValueError("Invalid source measurement")
        if not isinstance(row["source_timestamp"], str) or not isinstance(row["received_at"], str):
            raise ValueError("Invalid source timestamp")
        stamp = datetime.fromisoformat(row["source_timestamp"])
        if stamp.tzinfo is None or stamp.utcoffset() is None:
            raise ValueError("Source timezone must be reconciled")
        hour = stamp.astimezone(timezone.utc).strftime("%Y/%m/%d/%H")
        if partition is not None and partition != (target, hour):
            raise ValueError("Mixed archive partitions")
        partition = (target, hour)
        ids.add(row_id)
        event_ids.add(event_id)
        ordered.append(row)
    ordered.sort(key=lambda row: row["id"])
    # Never rewrite raw timestamps, nulls, zero values or legacy identifiers.
    # Include the source scope in the checksummed bytes, not just object metadata.
    header = {"format": "router-ping-v1", "tenant_id": tenant_id, "source_db_id": source_db_id,
              "router_id": router_id, "target_key": partition[0], "utc_hour": partition[1]}
    pieces = [canonical_event(header).encode("utf-8") + b"\n"]
    total = len(pieces[0])
    for row in ordered:
        encoded = canonical_event(row).encode("utf-8") + b"\n"
        total += len(encoded)
        if total > 4 * 1024 * 1024:
            raise ValueError("Archive batch exceeds byte budget")
        pieces.append(encoded)
    raw = b"".join(pieces)
    content_sha = hashlib.sha256(raw).hexdigest()
    body = gzip.compress(raw, mtime=0)
    manifest = {**header, "rows": len(ordered), "first_id": ordered[0]["id"], "last_id": ordered[-1]["id"],
                "raw_bytes": len(raw), "raw_sha256": content_sha, "stored_bytes": len(body),
                "stored_sha256": hashlib.sha256(body).hexdigest(),
                "object_key": f"telemetry/private/v1/{tenant_id}/{source_db_id}/router/{router_id}/ping/{partition[0]}/{partition[1]}/{content_sha}.jsonl.gz"}
    return manifest, body

def verify_router_ping_archive_readback(manifest, downloaded):
    """Compare actual downloaded bytes with a locally prepared trusted manifest."""
    return (isinstance(downloaded, bytes) and len(downloaded) == manifest["stored_bytes"]
            and hmac.compare_digest(hashlib.sha256(downloaded).hexdigest(), manifest["stored_sha256"]))


def read_verified_router_ping_archive(manifest, downloaded, *, tenant_id, source_db_id, router_id, target_key, utc_hour):
    """Decode one offline archive against independently authorized scope and a trusted manifest.

    Returns original rows only. This neither restores into a database nor proves
    that the archive covers all source rows in the requested interval.
    """
    limit = 4 * 1024 * 1024
    scope = {"format": "router-ping-v1", "tenant_id": tenant_id, "source_db_id": source_db_id,
             "router_id": router_id, "target_key": target_key, "utc_hour": utc_hour}
    try:
        if (not isinstance(manifest, dict) or type(router_id) is not int or router_id < 1
                or any(type(manifest.get(k)) is not type(v) or manifest.get(k) != v for k, v in scope.items())
                or type(manifest.get("raw_bytes")) is not int or not 1 <= manifest["raw_bytes"] <= limit
                or type(manifest.get("stored_bytes")) is not int or not 1 <= manifest["stored_bytes"] <= limit + 65536
                or not verify_router_ping_archive_readback(manifest, downloaded)):
            raise ValueError("Archive scope or stored bytes mismatch")
        # Bound decompression before parsing, even if a manifest/hash is corrupt.
        with gzip.GzipFile(fileobj=io.BytesIO(downloaded)) as compressed:
            raw = compressed.read(manifest["raw_bytes"] + 1)
        if (len(raw) != manifest["raw_bytes"]
                or not hmac.compare_digest(hashlib.sha256(raw).hexdigest(), manifest["raw_sha256"])
                or not raw.endswith(b"\n")):
            raise ValueError("Archive raw bytes mismatch")
        # At most 512 records plus the scope header; avoid unbounded record lists.
        lines = raw[:-1].split(b"\n", 513)
        if not 2 <= len(lines) <= 513 or parse_event(lines[0]) != scope:
            raise ValueError("Archive header or record count mismatch")
        rows = [parse_event(line) for line in lines[1:]]
        # Reuse the canonical producer's schema, identity and partition checks.
        # Compare raw content, not newly compressed bytes (gzip versions may differ).
        checked, _ = prepare_router_ping_archive(tenant_id, source_db_id, router_id, rows)
        for key in (*scope, "rows", "first_id", "last_id", "raw_bytes", "raw_sha256", "object_key"):
            if type(manifest.get(key)) is not type(checked[key]) or manifest.get(key) != checked[key]:
                raise ValueError("Archive manifest reconciliation failed")
        return rows
    except (KeyError, TypeError, UnicodeError, OverflowError, EOFError, OSError, RecursionError, zlib.error) as exc:
        raise ValueError("Invalid archive data") from exc



def prepare_router_ping_snapshot_window(db, *, tenant_id, source_db_id, router_id, after_id, through_id):
    """Read one bounded ID window of an independently authorized offline snapshot.

    The caller owns the immutable source copy and its read-only transaction.
    A successful result covers only existing rows for this router and window;
    gaps in global IDs are not proof of lost measurements. No cursor advances.
    """
    for scope in (tenant_id, source_db_id):
        if not isinstance(scope, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", scope):
            raise ValueError("Invalid trusted snapshot scope")
    if (type(router_id) is not int or router_id < 1
            or type(after_id) is not int or type(through_id) is not int
            or not 0 <= after_id <= through_id <= 2**63-1):
        raise ValueError("Invalid snapshot ID window")
    if not db.in_transaction:
        raise ValueError("An explicit offline read transaction is required")
    cursor = db.cursor()
    cursor.row_factory = None
    try:
        if cursor.execute("PRAGMA query_only").fetchone() != (1,):
            raise ValueError("Snapshot connection must be query-only")
        table = cursor.execute("SELECT type FROM main.sqlite_schema WHERE name=?", ("network_router_ping_samples",)).fetchone()
        columns = cursor.execute("PRAGMA main.table_xinfo(network_router_ping_samples)").fetchall()
        if (table != ("table",) or {c[1] for c in columns} != PING_ARCHIVE_COLUMNS
                or len(columns) != len(PING_ARCHIVE_COLUMNS)
                or any(c[6] != 0 for c in columns)
                or [(c[1], c[2].upper()) for c in columns if c[5]] != [("id", "INTEGER")]):
            raise ValueError("Unreconciled snapshot schema")
        # Bound the source bytes before Python materializes any row. A row cap
        # alone does not bound legacy TEXT/BLOB values. Count bytes (not text
        # characters, which stop at embedded NUL) in the same read transaction.
        # The identifiers below come only from the fixed reconciled schema.
        byte_expr = " + ".join(
            'COALESCE(length(CAST("' + name + '" AS BLOB)),0)'
            for name in sorted(PING_ARCHIVE_COLUMNS)
        )
        count, source_bytes = cursor.execute(
            f"""SELECT COUNT(*), COALESCE(SUM(source_bytes),0) FROM (
                SELECT {byte_expr} AS source_bytes
                FROM main.network_router_ping_samples
                WHERE router_id=? AND id>? AND id<=? ORDER BY id LIMIT 513
            )""", (router_id, after_id, through_id)
        ).fetchone()
        if count > 512:
            raise ValueError("Split the snapshot ID window; row limit exceeded")
        if source_bytes > 4 * 1024 * 1024:
            raise ValueError("Split or reconcile the snapshot ID window; source byte budget exceeded")
        cursor.execute("SELECT * FROM main.network_router_ping_samples WHERE router_id=? AND id>? AND id<=? ORDER BY id LIMIT 513",
                       (router_id, after_id, through_id))
        names = [c[0] for c in cursor.description]
        rows = [dict(zip(names, values)) for values in cursor.fetchall()]
    finally:
        cursor.close()
    if len(rows) > 512:
        raise ValueError("Split the snapshot ID window; row limit exceeded")
    partitions = {}
    for row in rows:
        # Reject malformed timestamps instead of filtering them out in SQL.
        stamp = row["source_timestamp"]
        if not isinstance(stamp, str):
            raise ValueError("Invalid source timestamp")
        parsed = datetime.fromisoformat(stamp)
        if parsed.tzinfo is None or parsed.utcoffset() is None:
            raise ValueError("Source timezone must be reconciled")
        hour = parsed.astimezone(timezone.utc).strftime("%Y/%m/%d/%H")
        if not isinstance(row["target_key"], str) or row["target_key"] not in PING_ARCHIVE_TARGETS:
            raise ValueError("Invalid source target")
        partitions.setdefault((row["target_key"], hour), []).append(row)
    archives = [prepare_router_ping_archive(tenant_id, source_db_id, router_id, partitions[k])
                for k in sorted(partitions)]
    coverage = {"format": "router-ping-window-v1", "tenant_id": tenant_id,
                "source_db_id": source_db_id, "router_id": router_id,
                "after_id": after_id, "through_id": through_id, "rows": len(rows),
                "archives": [manifest for manifest, _ in archives]}
    return coverage, archives


def reconcile_router_ping_snapshot_window(coverage, downloaded_by_key, *, tenant_id, source_db_id, router_id, after_id, through_id):
    """Verify the exact archive set for one trusted offline source window.

    This is a bounded readback report, not a durable ACK or cursor update.
    The caller must independently authenticate and retain the source coverage.
    """
    for scope in (tenant_id, source_db_id):
        if not isinstance(scope, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", scope):
            raise ValueError("Invalid trusted snapshot scope")
    if (type(router_id) is not int or router_id < 1
            or type(after_id) is not int or type(through_id) is not int
            or not 0 <= after_id <= through_id <= 2**63-1):
        raise ValueError("Invalid snapshot ID window")
    expected = {"format":"router-ping-window-v1", "tenant_id":tenant_id,
                "source_db_id":source_db_id, "router_id":router_id,
                "after_id":after_id, "through_id":through_id}
    if (not isinstance(coverage, dict) or set(coverage) != {*expected, "rows", "archives"}
            or any(type(coverage[k]) is not type(v) or coverage[k] != v for k,v in expected.items())
            or type(coverage["rows"]) is not int or not 0 <= coverage["rows"] <= 512
            or not isinstance(coverage["archives"], list) or len(coverage["archives"]) > 512
            or not isinstance(downloaded_by_key, dict) or len(downloaded_by_key) > 512):
        raise ValueError("Invalid trusted window coverage")
    keys, partitions = set(), set()
    total = 0
    for manifest in coverage["archives"]:
        if not isinstance(manifest, dict):
            raise ValueError("Invalid archive manifest")
        key, target, hour, count = (manifest.get(k) for k in ("object_key", "target_key", "utc_hour", "rows"))
        if (not isinstance(key, str) or not key or key in keys
                or not isinstance(target, str) or not isinstance(hour, str) or (target, hour) in partitions
                or type(count) is not int or not 1 <= count <= 512):
            raise ValueError("Duplicate or invalid archive partition")
        keys.add(key)
        partitions.add((target, hour))
        total += count
        if total > coverage["rows"]:
            raise ValueError("Archive count exceeds trusted coverage")
    if total != coverage["rows"] or keys != set(downloaded_by_key):
        raise ValueError("Incomplete or unexpected archive set")
    seen = set()
    for manifest in coverage["archives"]:
        rows = read_verified_router_ping_archive(manifest, downloaded_by_key[manifest["object_key"]],
            tenant_id=tenant_id, source_db_id=source_db_id, router_id=router_id,
            target_key=manifest["target_key"], utc_hour=manifest["utc_hour"])
        if len(rows) != manifest["rows"]:
            raise ValueError("Archive count mismatch")
        for row in rows:
            row_id = row["id"]
            if type(row_id) is not int or not after_id < row_id <= through_id or row_id in seen:
                raise ValueError("Duplicate or out-of-window source ID")
            seen.add(row_id)
    if len(seen) != coverage["rows"]:
        raise ValueError("Source ID count mismatch")
    return {**expected, "rows":len(seen), "verified_archives":len(keys),
            "coverage_sha256":hashlib.sha256(canonical_event(coverage).encode("utf-8")).hexdigest()}


PING_WINDOW_TRANSFER_MAX_BYTES = 16 * 1024 * 1024


def transfer_verified_router_ping_window(coverage, prepared_by_key, *, create_if_absent, read_bounded, **scope):
    """Coordinate a private conditional-create transport; never ACK or advance a cursor.

    The independently authorized adapter must atomically create only if absent,
    return True (created) or False (already exists), and enforce the read byte
    limit before allocation. It must not treat auth or network failure as absence.
    On uncertainty propagate failure; retry with the exact retained prepared bytes.
    """
    if (not isinstance(prepared_by_key, dict) or len(prepared_by_key) > 512
            or any(not isinstance(body, bytes) for body in prepared_by_key.values())
            or sum(len(body) for body in prepared_by_key.values()) > PING_WINDOW_TRANSFER_MAX_BYTES):
        raise ValueError("Split the snapshot window; transfer byte budget exceeded")
    # Validate the entire prepared set and independent scope before any remote IO.
    report = reconcile_router_ping_snapshot_window(coverage, prepared_by_key, **scope)
    plan = [(manifest["object_key"], prepared_by_key[manifest["object_key"]])
            for manifest in coverage["archives"]]
    for key, body in plan:
        created = create_if_absent(key, body)
        if type(created) is not bool:
            raise ValueError("Unconfirmed conditional archive create")
        # Both a new object and an existing object require actual exact readback.
        # Read at most one extra byte to detect an oversized response. No metadata
        # match or conditional-create response alone proves the stored bytes.
        downloaded = read_bounded(key, len(body) + 1)
        if not isinstance(downloaded, bytes) or downloaded != body:
            raise ValueError("Archive remote readback mismatch")
    return {**report, "verified_remote_archives": len(plan)}



class PingArchiveR2Transport:
    """Offline wiring for an independently enrolled, TLS-verified S3 client.

    Client creation, endpoint/credential pinning and durable grant authorization
    remain the responsibility of the existing central host controller.
    No automatic configuration or network activity occurs at construction.
    """
    def __init__(self, client, *, bucket, destination_id, tenant_id, source_db_id,
                 router_id, authorize):
        for value in (destination_id, tenant_id, source_db_id):
            if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value):
                raise ValueError("Invalid trusted archive destination scope")
        if (not isinstance(bucket, str) or not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,61}[a-z0-9]", bucket)
                or type(router_id) is not int or not 1 <= router_id <= 2**63-1 or not callable(authorize)):
            raise ValueError("Invalid trusted archive transport configuration")
        self._client = client
        self._bucket = bucket
        self._authorize = authorize
        self._binding = (destination_id, tenant_id, source_db_id, router_id, bucket)
        self._prefix = f"telemetry/private/v1/{tenant_id}/{source_db_id}/router/{router_id}/ping/"

    def _check(self, key, operation):
        if not isinstance(key, str) or not key.startswith(self._prefix):
            raise ValueError("Archive object outside authorized scope")
        suffix = key[len(self._prefix):]
        match = re.fullmatch(r"([a-z]+)/[0-9]{4}/[0-9]{2}/[0-9]{2}/[0-9]{2}/[a-f0-9]{64}\.jsonl\.gz", suffix)
        if not match or match[1] not in PING_ARCHIVE_TARGETS:
            raise ValueError("Invalid archive object key")
        if self._authorize(self._binding, operation, key) is not True:
            raise PermissionError("Archive destination grant unavailable")

    def create_if_absent(self, key, body):
        if not isinstance(body, bytes) or not 1 <= len(body) <= 4 * 1024 * 1024 + 65536:
            raise ValueError("Invalid bounded archive payload")
        self._check(key, "create")
        try:
            result = self._client.put_object(Bucket=self._bucket, Key=key, Body=body,
                ContentType="application/gzip", IfNoneMatch="*")
        except Exception as exc:
            response = getattr(exc, "response", None)
            if (isinstance(response, dict)
                    and response.get("ResponseMetadata", {}).get("HTTPStatusCode") == 412
                    and response.get("Error", {}).get("Code") == "PreconditionFailed"):
                return False
            raise RuntimeError("Archive conditional upload unconfirmed") from None
        if result.get("ResponseMetadata", {}).get("HTTPStatusCode") != 200:
            raise RuntimeError("Archive conditional upload unconfirmed")
        return True

    def read_bounded(self, key, limit):
        if type(limit) is not int or not 1 <= limit <= 4 * 1024 * 1024 + 65537:
            raise ValueError("Invalid archive read budget")
        self._check(key, "read")
        stream = None
        try:
            result = self._client.get_object(Bucket=self._bucket, Key=key)
            stream = result["Body"]
            length = result.get("ContentLength")
            if (result.get("ResponseMetadata", {}).get("HTTPStatusCode") != 200
                    or type(length) is not int or not 0 <= length <= limit):
                raise ValueError("Invalid archive read response")
            data = stream.read(limit)
            if not isinstance(data, bytes) or len(data) != length or stream.read(1) != b"":
                raise ValueError("Incomplete or oversized archive read")
            return data
        except Exception:
            raise RuntimeError("Archive exact readback unconfirmed") from None
        finally:
            if stream is not None:
                stream.close()

    def deliver_staged_window(self, db, *, after_id, through_id, authorize_window):
        """Bind delivery to this enrolled destination; separately authorize the exact window."""
        if not callable(authorize_window):
            raise PermissionError("Archive window grant unavailable")
        destination_id, tenant_id, source_db_id, router_id, _ = self._binding
        return deliver_staged_ping_archive_window(db, destination_id=destination_id,
            tenant_id=tenant_id, source_db_id=source_db_id, router_id=router_id,
            after_id=after_id, through_id=through_id,
            create_if_absent=self.create_if_absent, read_bounded=self.read_bounded,
            authorize_window=lambda key: authorize_window(self._binding, key))


def _ping_spool_ready(db):
    if db.in_transaction or db.execute("PRAGMA synchronous").fetchone()[0] < 2:
        raise ValueError("Archive spool requires an idle FULL-synchronous connection")
    if db.execute("PRAGMA journal_mode").fetchone()[0].lower() in ("off", "memory"):
        raise ValueError("Archive spool requires a durable journal")
    if not db.execute("PRAGMA database_list").fetchone()[2]:
        raise ValueError("Archive spool requires a persistent private database")


def initialize_ping_archive_spool(db):
    """Explicit offline schema preparation only; never called by connect or /ingest."""
    _ping_spool_ready(db)
    db.execute("""CREATE TABLE IF NOT EXISTS main.ping_archive_windows (
        scope_key TEXT PRIMARY KEY, coverage TEXT NOT NULL, prepared BLOB NOT NULL,
        receipt TEXT
    )""")
    db.commit()


def _ping_window_key(scope, destination_id):
    if not isinstance(destination_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", destination_id):
        raise ValueError("Independently authorized destination identity required")
    if set(scope) != {"tenant_id", "source_db_id", "router_id", "after_id", "through_id"}:
        raise ValueError("Exact archive window scope required")
    for name in ("tenant_id", "source_db_id"):
        if not isinstance(scope[name], str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", scope[name]):
            raise ValueError("Invalid archive window scope")
    if (type(scope["router_id"]) is not int or scope["router_id"] < 1
            or type(scope["after_id"]) is not int or type(scope["through_id"]) is not int
            or not 0 <= scope["after_id"] <= scope["through_id"] <= 2**63-1):
        raise ValueError("Invalid archive window scope")
    return canonical_event({**scope, "destination_id": destination_id})


def list_pending_ping_archive_windows(db, *, tenant_id, source_db_id, router_id, destination_id, limit):
    """Discover retained pending windows after restart; never authorize or advance them."""
    _ping_spool_ready(db)
    scope = {"tenant_id": tenant_id, "source_db_id": source_db_id, "router_id": router_id}
    _ping_window_key({**scope, "after_id": 0, "through_id": 0}, destination_id)
    if type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError("Bounded archive retry limit required")
    # The existing spool admits at most 10,000 windows. Read only bounded keys,
    # never compressed payloads, and reject corruption instead of silently losing
    # a pending window. The caller still independently authorizes each delivery.
    rows = db.execute("""SELECT CASE WHEN length(CAST(scope_key AS BLOB))<=1024
        THEN scope_key END FROM main.ping_archive_windows
        WHERE receipt IS NULL LIMIT 10001""").fetchall()
    if len(rows) > 10000:
        raise ValueError("Archive spool window budget exceeded")
    pending = []
    for (key,) in rows:
        if not isinstance(key, str):
            raise ValueError("Invalid pending archive scope key")
        value = parse_event(key)
        if not isinstance(value, dict):
            raise ValueError("Invalid pending archive scope key")
        stored_destination = value.pop("destination_id", None)
        if _ping_window_key(value, stored_destination) != key:
            raise ValueError("Invalid pending archive scope key")
        if stored_destination == destination_id and all(value[k] == v for k, v in scope.items()):
            pending.append(value)
    pending.sort(key=lambda window: (window["after_id"], window["through_id"]))
    return pending[:limit]


def stage_ping_archive_window(db, coverage, prepared_by_key, *, destination_id, max_windows, max_bytes, **scope):
    """Persist exact retry bytes in the existing receiver's private DB, with explicit budgets."""
    _ping_spool_ready(db)
    key = _ping_window_key(scope, destination_id)
    if (type(max_windows) is not int or not 1 <= max_windows <= 10000
            or type(max_bytes) is not int or not 1 <= max_bytes <= 2**63-1):
        raise ValueError("Explicit archive spool capacity required")
    if (not isinstance(prepared_by_key, dict) or len(prepared_by_key) > 512
            or any(not isinstance(body, bytes) for body in prepared_by_key.values())
            or sum(len(body) for body in prepared_by_key.values()) > PING_WINDOW_TRANSFER_MAX_BYTES):
        raise ValueError("Split the snapshot window; transfer byte budget exceeded")
    reconcile_router_ping_snapshot_window(coverage, prepared_by_key, **scope)
    manifest = canonical_event(coverage)
    if len(manifest.encode("utf-8")) > 1024 * 1024:
        raise ValueError("Archive coverage exceeds spool budget")
    packed = b"".join(prepared_by_key[m["object_key"]] for m in coverage["archives"])
    db.execute("BEGIN IMMEDIATE")
    try:
        prior = db.execute("SELECT coverage, prepared FROM main.ping_archive_windows WHERE scope_key=?", (key,)).fetchone()
        if prior is not None:
            if tuple(prior) != (manifest, packed):
                raise EventConflict("Archive window reused with different bytes")
            db.execute("COMMIT")
            return False
        count, used = db.execute("SELECT COUNT(*), COALESCE(SUM(length(CAST(coverage AS BLOB))+length(prepared)),0) FROM main.ping_archive_windows").fetchone()
        if count >= max_windows or used + len(manifest.encode("utf-8")) + len(packed) > max_bytes:
            raise ValueError("Archive spool capacity reached; retain source window")
        db.execute("INSERT INTO main.ping_archive_windows(scope_key, coverage, prepared) VALUES(?,?,?)", (key, manifest, packed))
        db.execute("COMMIT")
    except BaseException:
        if db.in_transaction:
            db.execute("ROLLBACK")
        raise
    return True


def deliver_staged_ping_archive_window(db, *, destination_id, create_if_absent, read_bounded, authorize_window, **scope):
    """Revalidate retained bytes, transfer and durably commit the exact window receipt."""
    _ping_spool_ready(db)
    key = _ping_window_key(scope, destination_id)
    def require_grant():
        if not callable(authorize_window) or authorize_window(key) is not True:
            raise PermissionError("Archive window grant unavailable")
    def authorized_create(object_key, body):
        require_grant()
        return create_if_absent(object_key, body)
    def authorized_read(object_key, limit):
        require_grant()
        return read_bounded(object_key, limit)
    require_grant()
    row = db.execute("SELECT coverage, prepared, receipt FROM main.ping_archive_windows WHERE scope_key=? AND length(CAST(coverage AS BLOB))<=1048576 AND length(prepared)<=? AND (receipt IS NULL OR length(CAST(receipt AS BLOB))<=4096)", (key, PING_WINDOW_TRANSFER_MAX_BYTES)).fetchone()
    if row is None:
        raise ValueError("No bounded staged window for this scope")
    manifest, packed, saved_receipt = row
    coverage = parse_event(manifest)
    if (not isinstance(coverage, dict) or not isinstance(coverage.get("archives"), list)
            or len(coverage["archives"]) > 512 or not isinstance(packed, bytes)):
        raise ValueError("Invalid retained archive window")
    prepared, offset = {}, 0
    for m in coverage["archives"]:
        if (not isinstance(m, dict) or not isinstance(m.get("object_key"), str)
                or m["object_key"] in prepared or type(m.get("stored_bytes")) is not int
                or not 1 <= m["stored_bytes"] <= 4 * 1024 * 1024 + 65536
                or offset + m["stored_bytes"] > len(packed)):
            raise ValueError("Invalid retained archive object")
        end = offset + m["stored_bytes"]
        prepared[m["object_key"]] = packed[offset:end]
        offset = end
    if offset != len(packed):
        raise ValueError("Invalid retained archive length")
    expected = reconcile_router_ping_snapshot_window(coverage, prepared, **scope)
    expected_report = {**expected, "verified_remote_archives": len(prepared)}
    receipt = canonical_event({**expected_report, "destination_id": destination_id})
    if saved_receipt is not None:
        if saved_receipt != receipt:
            raise ValueError("Stored archive receipt mismatch")
        require_grant()
        return parse_event(receipt)
    # No network operation under a database transaction. A crash/lost response
    # leaves the same immutable bytes pending; the transport never overwrites.
    report = transfer_verified_router_ping_window(coverage, prepared,
        create_if_absent=authorized_create, read_bounded=authorized_read, **scope)
    if canonical_event(report) != canonical_event(expected_report):
        raise ValueError("Archive transfer receipt mismatch")
    # Recheck outside the transaction; the external grant and SQLite cannot be
    # committed atomically. A later revocation must withhold receipt delivery.
    require_grant()
    db.execute("BEGIN IMMEDIATE")
    try:
        changed = db.execute("UPDATE main.ping_archive_windows SET receipt=? WHERE scope_key=? AND coverage=? AND prepared=? AND receipt IS NULL", (receipt, key, manifest, packed)).rowcount
        if changed != 1:
            current = db.execute("SELECT coverage, prepared, receipt FROM main.ping_archive_windows WHERE scope_key=?", (key,)).fetchone()
            if current is None or tuple(current) != (manifest, packed, receipt):
                raise EventConflict("Staged archive changed before receipt commit")
        db.execute("COMMIT")
    except BaseException:
        if db.in_transaction:
            db.execute("ROLLBACK")
        raise
    require_grant()
    return parse_event(receipt)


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

    def do_GET(self):
        if self.path == "/health":
            self.reply(200, {"status": "ok"})
        else:
            self.reply(404, {"error": "not_found"})

    def do_POST(self):
        if self.path == "/history/v1":
            return self.history_request()
        if self.path != "/ingest":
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
        except (ValueError, TypeError, UnicodeError, RecursionError):
            self.reply(400, {"error": "invalid_request"})
        except (socket.timeout, TimeoutError):
            self.close_connection = True
            self.reply(408, {"error": "request_timeout"})
        except sqlite3.Error:
            self.reply(503, {"error": "storage_unavailable"})

    def history_request(self):
        if not os.environ.get("HISTORY_CONFIG"):
            return self.reply(503, {"success": False, "error": "history_disabled"})
        # HistoryStore already serializes this workload. Do not accumulate
        # authenticated publications behind a slow hash/query after their ERP
        # caller has timed out. Unread busy bodies require a closed connection.
        if not HISTORY_ADMISSION.acquire(blocking=False):
            self.close_connection = True
            return self.reply(503, {"success": False, "error": "history_busy"})
        deadline = time.monotonic() + HISTORY_REQUEST_SECONDS
        try:
            self.connection.settimeout(min(READ_TIMEOUT_SECONDS, history_remaining(deadline)))
            return self._admitted_history_request(deadline)
        finally:
            HISTORY_ADMISSION.release()

    def _admitted_history_request(self, deadline):
        try:
            if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
                return self.reply(400, {"success": False, "error": "invalid_request_framing"})
            if self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower() != "application/json":
                return self.reply(415, {"success": False, "error": "history_json_required"})
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_BODY:
                return self.reply(413, {"success": False, "error": "history_request_too_large"})
            names = ("X-Jupiter-History-Timestamp", "X-Jupiter-History-Nonce", "X-Jupiter-History-Signature")
            if any(len(self.headers.get_all(name, [])) != 1 for name in names):
                return self.reply(401, {"success": False, "error": "history_authentication_failed"})
            raw = self.rfile.read(size)
            if len(raw) != size:
                return self.reply(400, {"success": False, "error": "incomplete_request"})
            history_remaining(deadline)
        except (socket.timeout, TimeoutError):
            self.close_connection = True
            return self.reply(408, {"success": False, "error": "request_timeout"})
        except (ValueError, TypeError):
            return self.reply(400, {"success": False, "error": "invalid_history_request"})
        try:
            service = configured_history(raw, *(self.headers[name] for name in names), deadline=deadline)
        except TimeoutError:
            return self.reply(408, {"success": False, "error": "history_request_timeout"})
        except Exception as exc:
            if isinstance(exc, getattr(HISTORY_MODULE, "HistoryError", ())):
                return self.reply(exc.status, {"success": False, "error": exc.code})
            return self.reply(503, {"success": False, "error": "history_unavailable"})
        try:
            result = service.execute(raw, *(self.headers[name] for name in names), deadline=deadline)
            return self.reply(200, result)
        except HISTORY_MODULE.HistoryError as exc:
            return self.reply(exc.status, {"success": False, "error": exc.code})
        except (json.JSONDecodeError, UnicodeError, TypeError, OverflowError):
            return self.reply(400, {"success": False, "error": "invalid_history_request"})
        except (sqlite3.Error, OSError, ValueError):
            return self.reply(503, {"success": False, "error": "history_unavailable"})

if __name__ == "__main__":
    with closing(connect()):
        pass
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()


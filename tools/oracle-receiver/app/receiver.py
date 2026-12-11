import csv
import io
import ipaddress
import os
import json
import hmac
import hashlib
import logging
import stat
import threading
import sqlite3
import socket
import shutil
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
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
    db.execute("""CREATE TABLE IF NOT EXISTS pppoe_session_facts (
        router_id INTEGER NOT NULL, session_id TEXT NOT NULL, customer_id INTEGER NOT NULL,
        started_at TEXT NOT NULL, observed_until TEXT NOT NULL,
        PRIMARY KEY(router_id,session_id,started_at)
    ) WITHOUT ROWID""")
    db.execute("""CREATE TABLE IF NOT EXISTS cef_import_cursor (
        name TEXT PRIMARY KEY, device INTEGER NOT NULL, inode INTEGER NOT NULL, offset INTEGER NOT NULL
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS pppoe_ip_facts (
        router_id INTEGER NOT NULL, session_id TEXT NOT NULL, customer_id INTEGER NOT NULL,
        remote_ip TEXT NOT NULL, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL,
        PRIMARY KEY(router_id,session_id,customer_id,remote_ip,first_seen)
    ) WITHOUT ROWID""")
    db.execute("CREATE INDEX IF NOT EXISTS pppoe_ip_lookup ON pppoe_ip_facts(router_id,remote_ip,last_seen)")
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

def session_timestamp(value):
    try:
        stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if stamp.tzinfo is not None:
            return stamp.astimezone(timezone.utc).isoformat(timespec="milliseconds")
    except (AttributeError, ValueError, OverflowError):
        pass
    return None


def record_pppoe_sessions(db, source, payload):
    prefix, _, router = source.partition(":")
    is_agent = prefix == "agent-router" and payload.get("event_type") == "agent_accounting_snapshot"
    if not (is_agent or (prefix == "router-accounting" and payload.get("event_type") == "pppoe_session")):
        return
    if not router.isascii() or not router.isdecimal() or len(router) > 15:
        return
    if is_agent and payload.get("session_enabled") is not True:
        return
    records = payload.get("records")
    if not isinstance(records, list):
        return
    observed = session_timestamp(payload.get("source_timestamp"))
    for row in records:
        if not isinstance(row, dict):
            continue
        nested = row.get("customer") if is_agent else row
        customer = nested.get("id" if is_agent else "customer_id") if isinstance(nested, dict) else None
        session = row.get("sessionId" if is_agent else "session_id")
        start = session_timestamp(row.get("sessionStartedAt" if is_agent else "started_at"))
        end = session_timestamp(row.get("ended_at")) if row.get("ended_at") else observed
        if type(customer) is not int or not 0 < customer < 2 ** 53 or not isinstance(session, str) or not 1 <= len(session) <= 128:
            continue
        if not start or not end or end < start:
            continue
        db.execute("""INSERT INTO pppoe_session_facts VALUES (?,?,?,?,?)
            ON CONFLICT(router_id,session_id,started_at) DO UPDATE SET
              observed_until=max(pppoe_session_facts.observed_until,excluded.observed_until)
            WHERE pppoe_session_facts.customer_id=excluded.customer_id""",
                   (int(router), session, customer, start, end))
        # A snapshot can establish presence at sampling time. Never guess that
        # an IP reported by the agent covered the session's entire history.
        remote = row.get("remoteIp" if is_agent else "remote_ip")
        try:
            remote = str(ipaddress.ip_address(remote))
        except ValueError:
            continue
        # Agent observations are intentionally point-in-time. Explicit session
        # records can describe a full observed address binding.
        first = end if is_agent else start
        db.execute("""INSERT INTO pppoe_ip_facts VALUES (?,?,?,?,?,?)
            ON CONFLICT(router_id,session_id,customer_id,remote_ip,first_seen) DO UPDATE
              SET last_seen=max(last_seen,excluded.last_seen)""",
                   (int(router),session,customer,remote,first,end))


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
            if family == "pppoe":
                record_pppoe_sessions(db, event["source"], event["payload"])
                cutoff = (now - timedelta(days=90)).isoformat(timespec="milliseconds")
                db.execute("DELETE FROM pppoe_session_facts WHERE observed_until < ?", (cutoff,))
                db.execute("DELETE FROM pppoe_ip_facts WHERE last_seen < ?", (cutoff,))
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
        order = "json_extract(payload,'$.source_timestamp') DESC," if family == "switch" and source is not None else ""
        cursor = db.execute("SELECT received_at,source,event_id,payload FROM telemetry WHERE " +
                            condition + " ORDER BY " + order + "received_at DESC,rowid DESC LIMIT ?", (*args, limit))
        rows = []
        remaining = MAX_EXPORT_PAYLOAD
        for row in cursor:
            if family == "btrc" and row[1].startswith("router-accounting:"):
                row = (*row[:3], correlate_accounting(db,row[1],row[3]))
            remaining -= sum(len(value.encode()) for value in row)
            if remaining < 0:
                break
            rows.append(row)
        return rows


def csv_safe(value):
    return "'" + value if value.lstrip().startswith(("=", "+", "-", "@")) or value.startswith(("\t", "\r", "\n")) else value


def pppoe_usage(customer, days, now=None):
    now = now or datetime.now(timezone.utc)
    bd_day = (now + timedelta(hours=6)).date()
    cutoff = (bd_day - timedelta(days=days - 1)).isoformat()
    with closing(connect_telemetry()) as db:
        rows = db.execute("""
            WITH counters AS (
              SELECT CAST(substr(source,instr(source,':')+1) AS INTEGER) AS router,
                coalesce(json_extract(r.value,'$.sessionId'),json_extract(r.value,'$.session_id')) AS session,
                julianday(coalesce(json_extract(r.value,'$.sampled_at'),json_extract(t.payload,'$.source_timestamp'))) AS stamp,
                coalesce(json_extract(r.value,'$.upload'),json_extract(r.value,'$.upload_bytes_total')) AS up,
                coalesce(json_extract(r.value,'$.download'),json_extract(r.value,'$.download_bytes_total')) AS down,
                t.rowid AS order_id
              FROM telemetry t, json_each(t.payload,'$.records') r
              WHERE t.family='pppoe'
                AND ((source GLOB 'agent-router:*' AND json_extract(t.payload,'$.event_type')='agent_accounting_snapshot'
                       AND json_extract(t.payload,'$.usage_enabled')=1)
                     OR (source GLOB 'router-accounting:*' AND json_extract(t.payload,'$.event_type')='pppoe_usage_sample'))
                AND coalesce(json_extract(r.value,'$.customer.id'),json_extract(r.value,'$.customer_id'))=?
            ), dedup AS (
              SELECT *,row_number() OVER(PARTITION BY router,session,stamp ORDER BY order_id DESC) AS duplicate
              FROM counters WHERE router>0 AND session IS NOT NULL AND stamp IS NOT NULL
               AND typeof(up)='integer' AND typeof(down)='integer' AND up>=0 AND down>=0
            )
            SELECT date(stamp,'+6 hours'),up,down,
                lag(up) OVER session_time,lag(down) OVER session_time
            FROM dedup WHERE duplicate=1
            WINDOW session_time AS (PARTITION BY router,session ORDER BY stamp)
            ORDER BY stamp
        """, (customer,))
        totals = {}
        for day, up, down, previous_up, previous_down in rows:
            if day is None or previous_up is None or not cutoff <= day <= bd_day.isoformat():
                continue
            daily = totals.setdefault(day, {"date":day,"upload_bytes":0,"download_bytes":0})
            # The first retained counter establishes the baseline. A genuine
            # reset contributes the bytes measured since the reset.
            daily["upload_bytes"] += up - previous_up if up >= previous_up else up
            daily["download_bytes"] += down - previous_down if down >= previous_down else down
    return [{**row,"total_bytes":row["upload_bytes"]+row["download_bytes"]} for row in totals.values()]


def pppoe_ip_match(db, router, remote, at):
    matches = db.execute("""SELECT DISTINCT session_id,customer_id FROM pppoe_ip_facts
      WHERE router_id=? AND remote_ip=? AND first_seen<=? AND last_seen>=? LIMIT 2""",
                         (router,remote,at,at)).fetchall()
    if len(matches) != 1:
        return None
    return {"session_id":matches[0][0],"customer_id":matches[0][1]}


def correlate_accounting(db, source, raw_payload):
    prefix, _, router = source.partition(":")
    if prefix != "router-accounting" or not router.isascii() or not router.isdecimal() or len(router) > 15:
        return raw_payload
    payload = json.loads(raw_payload)
    fields = {
        "flow_batch": ("source_ip","first_seen_at"),
        "nat_mapping_batch": ("private_ip","mapping_started_at"),
        "dns_activity_batch": ("client_ip","queried_at"),
    }.get(payload.get("event_type"))
    records = payload.get("records")
    if fields is None or not isinstance(records,list):
        return raw_payload
    for record in records:
        if not isinstance(record,dict) or record.get("customer_id") is not None:
            continue
        at = session_timestamp(record.get(fields[1]))
        if not at:
            continue
        try:
            ip = str(ipaddress.ip_address(record.get(fields[0])))
        except ValueError:
            continue
        match = pppoe_ip_match(db,int(router),ip,at)
        if match:
            record["session_match"] = match
    return canonical_event(payload)


def import_cef(root, now=None, limit=100):
    """Import complete lines from the WireGuard syslog receiver's daily spool."""
    root = Path(root).resolve(strict=True)
    now = now or datetime.now(timezone.utc)
    imported = 0
    active_days = [(now.date() - timedelta(days=age)).strftime("%Y/%m/%d") for age in range(30, -1, -1)]
    for day in active_days:
        name = day + "/jupiter-r5.cef.log"
        candidate = root / name
        if not candidate.exists() or candidate.resolve() != candidate:
            continue
        fd = os.open(candidate, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as spool:
            meta = os.fstat(spool.fileno())
            if not stat.S_ISREG(meta.st_mode):
                continue
            with closing(connect_telemetry()) as db:
                saved = db.execute("SELECT device,inode,offset FROM cef_import_cursor WHERE name=?", (name,)).fetchone()
            if saved and saved[:2] == (meta.st_dev, meta.st_ino) and saved[2] <= meta.st_size:
                spool.seek(saved[2])
            while imported < limit:
                offset = spool.tell()
                line = spool.readline(16385)
                if not line:
                    break
                oversized = len(line) > 16384
                if oversized:
                    # Drain a malformed oversized line without loading it into memory.
                    for _ in range(64):
                        if not line or line.endswith(b"\n"):
                            break
                        line = spool.readline(16385)
                if not line.endswith(b"\n"):
                    break
                if oversized:
                    logging.warning("Oversized CEF record retained only in source archive")
                else:
                    digest = hashlib.sha256(f"{name}:{meta.st_dev}:{meta.st_ino}:{offset}:".encode() + line).hexdigest()
                    store_telemetry({"family":"btrc","source":"wireguard-cef","event_id":digest,
                                     "payload":{"archive_date":day.replace("/", "-"),
                                                "line":line.rstrip(b"\r\n").decode("utf-8",errors="replace")}})
                with closing(connect_telemetry()) as db, db:
                    db.execute("INSERT OR REPLACE INTO cef_import_cursor VALUES(?,?,?,?)",
                               (name,meta.st_dev,meta.st_ino,spool.tell()))
                imported += 1
        if imported >= limit:
            break
    oldest = active_days[0]
    with closing(connect_telemetry()) as db, db:
        db.execute("DELETE FROM cef_import_cursor WHERE name < ?", (oldest,))
    return imported


def poll_cef(root):
    tick = threading.Event()
    while True:
        try:
            import_cef(root)
        except (OSError,sqlite3.Error,ValueError):
            logging.warning("CEF ingestion unavailable; source archive retained")
        tick.wait(5)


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

    def dis_participants(self, query):
        token = os.environ.get("COLLECTOR_QUERY_TOKEN", "")
        authorization = self.headers.get("Authorization", "").encode()
        if not token or token == TOKEN or not hmac.compare_digest(authorization, ("Bearer " + token).encode()):
            return self.reply(401, {"error": "unauthorized"})
        try:
            params = parse_qs(query, strict_parsing=True, max_num_fields=3)
            if set(params) != {"start", "end", "after"} or any(len(values) != 1 for values in params.values()):
                raise ValueError()
            start, end = (session_timestamp(params[key][0]) for key in ("start", "end"))
            after = int(params["after"][0])
            if not start or not end or not start < end or not 0 <= after < 2 ** 53:
                raise ValueError()
            with closing(connect_telemetry()) as db:
                rows = db.execute("""SELECT customer_id,count(DISTINCT printf('%d:%d:%s',router_id,length(session_id),session_id))
                    FROM pppoe_session_facts WHERE started_at < ? AND observed_until >= ? AND customer_id > ?
                    GROUP BY customer_id ORDER BY customer_id LIMIT 250""", (end,start,after)).fetchall()
            return self.reply(200, {"rows": [{"customer_id": customer, "session_count": count} for customer,count in rows]})
        except (ValueError, TypeError):
            return self.reply(400, {"error": "invalid_query"})
        except sqlite3.Error:
            return self.reply(503, {"error": "storage_unavailable"})

    def pppoe_query(self, path, query):
        token = os.environ.get("COLLECTOR_QUERY_TOKEN", "")
        authorization = self.headers.get("Authorization", "").encode()
        if not token or token == TOKEN or not hmac.compare_digest(authorization, ("Bearer " + token).encode()):
            return self.reply(401, {"error": "unauthorized"})
        try:
            params = parse_qs(query, strict_parsing=True, max_num_fields=3)
            if any(len(value) != 1 for value in params.values()):
                raise ValueError()
            if path == "/pppoe-usage" and set(params) == {"customer", "days"}:
                customer, days = (int(params[key][0]) for key in ("customer","days"))
                if not 0 < customer < 2 ** 53 or not 1 <= days <= 90:
                    raise ValueError()
                return self.reply(200, {"rows":pppoe_usage(customer,days)})
            if path == "/pppoe-session" and set(params) == {"router", "ip", "at"}:
                router = int(params["router"][0])
                remote = str(ipaddress.ip_address(params["ip"][0]))
                at = session_timestamp(params["at"][0])
                if not 0 < router < 2 ** 53 or not at:
                    raise ValueError()
                with closing(connect_telemetry()) as db:
                    return self.reply(200, {"match":pppoe_ip_match(db,router,remote,at)})
            raise ValueError()
        except (ValueError, TypeError):
            return self.reply(400, {"error":"invalid_query"})
        except sqlite3.Error:
            return self.reply(503, {"error":"storage_unavailable"})

    def do_GET(self):
        route = self.path.partition("?")
        if route[0] in {"/pppoe-usage","/pppoe-session"}:
            return self.pppoe_query(route[0],route[2])
        if self.path.startswith("/dis-participants?"):
            return self.dis_participants(urlsplit(self.path).query)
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
    cef_root = os.environ.get("COLLECTOR_CEF_DIR")
    if cef_root:
        threading.Thread(target=poll_cef,args=(cef_root,),daemon=True).start()
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()


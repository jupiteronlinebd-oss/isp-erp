#!/usr/bin/env python3
"""Optional fixed-egress transport. It never authenticates or settles a payment."""
import base64
from contextlib import contextmanager
import hashlib
import hmac
import http.client
import http.server
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import sqlite3
import ssl
import stat
import struct
import sys
import threading
import time
from urllib.parse import urlsplit

MAX_REQUEST = 32768
MAX_PROVIDER_REPLY = 131072
CLOCK_WINDOW = 90
TOKEN = re.compile(r"[A-Za-z0-9_-]{1,64}\Z")
OPERATION = re.compile(r"[a-z][a-z0-9_-]{0,47}\Z")
REQUEST_ID = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\Z")
HEX = re.compile(r"[a-f0-9]{64}\Z")
HEADER = re.compile(r"[A-Za-z][A-Za-z0-9-]{0,63}\Z")
FORBIDDEN_HEADERS = {
    "host", "content-length", "transfer-encoding", "connection", "upgrade",
    "proxy-authorization", "proxy-connection", "te", "trailer", "cookie",
    "content-type", "accept", "expect", "accept-encoding",
}


class RelayError(Exception):
    def __init__(self, status, code, uncertain=False):
        super().__init__(code)
        self.status, self.code, self.uncertain = status, code, uncertain


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def strict_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError("duplicate JSON key")
            result[key] = value
        return result
    def constant(_):
        raise ValueError("invalid JSON number")
    return json.loads(raw, object_pairs_hook=pairs, parse_constant=constant)


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


def endpoint(value):
    if not isinstance(value, str) or len(value) > 2048:
        raise ValueError("configured HTTPS endpoint required")
    url = urlsplit(value)
    if (url.scheme != "https" or not url.hostname or url.username is not None
            or url.password is not None or url.fragment or url.query
            or not url.path.startswith("/") or "\\" in value
            or not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?", url.hostname)
            or "." not in url.hostname or url.hostname.endswith(".")
            or any(ord(c) < 33 or ord(c) > 126 for c in value)):
        raise ValueError("configured exact HTTPS endpoint required")
    try:
        ipaddress.ip_address(url.hostname)
    except ValueError:
        pass
    else:
        raise ValueError("provider TLS hostname required")
    if url.port is not None and not 1 <= url.port <= 65535:
        raise ValueError("invalid endpoint port")
    return url


def validate_policy(policy):
    if (not isinstance(policy, dict)
            or set(policy) != {"schema", "installation_id", "listen", "merchants"}
            or type(policy["schema"]) is not int or policy["schema"] != 1
            or not isinstance(policy["installation_id"], str)
            or not TOKEN.fullmatch(policy["installation_id"])):
        raise ValueError("invalid relay policy")
    listen = policy["listen"]
    if (not isinstance(listen, dict) or set(listen) != {"host", "port"}
            or not isinstance(listen["host"], str)
            or not ipaddress.ip_address(listen["host"]).is_loopback
            or type(listen["port"]) is not int or not 1024 <= listen["port"] <= 65535):
        raise ValueError("a configured unprivileged loopback listener is required")
    merchants = policy["merchants"]
    if not isinstance(merchants, list) or not 1 <= len(merchants) <= 100:
        raise ValueError("explicit fixed-IP merchants required")
    identities, key_ids, secrets = set(), set(), set()
    for merchant in merchants:
        if (not isinstance(merchant, dict)
                or set(merchant) != {"tenant_id", "merchant_id", "key_id", "hmac_key", "fixed_ip_required", "operations"}
                or merchant["fixed_ip_required"] is not True
                or any(not isinstance(merchant[k], str) or not TOKEN.fullmatch(merchant[k])
                       for k in ("tenant_id", "merchant_id", "key_id"))
                or not isinstance(merchant["hmac_key"], str) or not HEX.fullmatch(merchant["hmac_key"])):
            raise ValueError("explicit merchant identity and fixed-IP approval required")
        identity = (merchant["tenant_id"], merchant["merchant_id"])
        if identity in identities or merchant["key_id"] in key_ids or merchant["hmac_key"] in secrets:
            raise ValueError("merchant identities and authentication keys must be distinct")
        identities.add(identity)
        key_ids.add(merchant["key_id"])
        secrets.add(merchant["hmac_key"])
        operations = merchant["operations"]
        if not isinstance(operations, dict) or not 1 <= len(operations) <= 20:
            raise ValueError("named provider operations required")
        for name, operation in operations.items():
            if (not OPERATION.fullmatch(name) or not isinstance(operation, dict)
                    or set(operation) != {"url", "method", "headers"} or operation["method"] != "POST"):
                raise ValueError("exact configured POST operation required")
            endpoint(operation["url"])
            headers = operation["headers"]
            if not isinstance(headers, dict) or len(headers) > 16:
                raise ValueError("invalid configured headers")
            seen = set()
            for name, value in headers.items():
                if (not HEADER.fullmatch(name) or name.lower() in FORBIDDEN_HEADERS
                        or name.lower() in seen or not isinstance(value, str) or not value
                        or len(value) > 4096 or any(ord(c) < 32 or ord(c) > 126 for c in value)):
                    raise ValueError("invalid configured header")
                seen.add(name.lower())
    return policy


def private_credential_mode(path, info, fd):
    mode, uid = stat.S_IMODE(info.st_mode), os.geteuid()
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 262144:
        return False
    if mode in (0o400, 0o600):
        return info.st_uid in (0, uid)
    directory = Path("/run/credentials/jupiter-payment-relay.service")
    if (mode != 0o440 or info.st_uid != 0 or uid == 0
            or path != directory / "policy.json"
            or os.environ.get("CREDENTIALS_DIRECTORY") != str(directory)):
        return False
    # Use the existing Oracle launcher's exact systemd ACL boundary. Only root
    # and this service UID may read; ordinary group-readable files stay denied.
    try:
        raw = os.getxattr(fd, "system.posix_acl_access")
    except OSError:
        return False
    undefined = 0xffffffff
    expected = struct.pack("<I" + "HHI" * 5, 2,
                           1, 4, undefined, 2, 4, uid,
                           4, 0, undefined, 16, 4, undefined,
                           32, 0, undefined)
    return raw == expected


def credential_policy():
    # systemd, not the unprivileged HTTP process, opens the root-controlled
    # /etc policy. LoadCredential makes a private copy for this service UID.
    directory = Path(os.environ["CREDENTIALS_DIRECTORY"])
    path = directory / "policy.json"
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        if not private_credential_mode(path, os.fstat(fd), fd):
            raise ValueError("private systemd policy credential required")
        with os.fdopen(fd, "rb", closefd=False) as handle:
            raw = handle.read(262145)
        if not 0 < len(raw) <= 262144:
            raise ValueError("private systemd policy credential required")
    finally:
        os.close(fd)
    return validate_policy(strict_json(raw))


def public_destination(host, port):
    # Resolve once; validate every answer, then connect to that exact sockaddr.
    # Never pass the hostname to a second resolver after this check.
    answers = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    if not answers or len(answers) > 32:
        raise ValueError("provider DNS unavailable")
    for family, kind, proto, _, address in answers:
        ip = ipaddress.ip_address(address[0])
        if (family not in (socket.AF_INET, socket.AF_INET6) or kind != socket.SOCK_STREAM
                or not ip.is_global or ip.is_multicast
                or (ip.version == 6 and (ip.ipv4_mapped or ip.sixtofour or ip.teredo or ip.is_site_local))):
            raise ValueError("provider address outside public network")
    return answers[0]


class PinnedHTTPSConnection(http.client.HTTPSConnection):
    def remaining(self):
        value = self.deadline - time.monotonic()
        if value <= 0:
            raise TimeoutError("provider deadline elapsed")
        return min(15, value)

    def connect(self):
        family, kind, proto, _, address = public_destination(self.host, self.port)
        raw = socket.socket(family, kind, proto)
        try:
            raw.settimeout(self.remaining())
            raw.connect(address)
            raw.settimeout(self.remaining())
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
            self.sock.settimeout(self.remaining())
        except BaseException:
            raw.close()
            raise

    def send(self, data):
        if self.sock is not None:
            self.sock.settimeout(self.remaining())
        super().send(data)


def provider_call(operation, payload):
    url = endpoint(operation["url"])
    connection = PinnedHTTPSConnection(url.hostname, port=url.port, timeout=15,
                                      context=ssl.create_default_context())
    connection.deadline = time.monotonic() + 20
    response = None
    try:
        # No URLs or headers from HTTP JSON enter this path. No redirects,
        # proxy environment variables, connection retries or second address.
        connection.request("POST", url.path, body=json_bytes(payload),
                           headers={**operation["headers"], "Content-Type": "application/json",
                                    "Accept": "application/json", "Accept-Encoding": "identity"})
        wire = connection.sock
        wire.settimeout(connection.remaining())
        response = connection.getresponse()
        if 300 <= response.status < 400:
            raise RelayError(502, "provider_redirect_denied", True)
        if not 200 <= response.status <= 599:
            raise RelayError(502, "provider_reply_invalid", True)
        pieces, total = [], 0
        # getresponse() detaches connection.sock for Connection: close; the
        # response still owns its file reference until the body is exhausted.
        while not response.isclosed():
            wire.settimeout(connection.remaining())
            piece = response.read1(min(16384, MAX_PROVIDER_REPLY + 1 - total))
            if not piece:
                break
            total += len(piece)
            if total > MAX_PROVIDER_REPLY:
                raise RelayError(502, "provider_reply_too_large", True)
            pieces.append(piece)
        if response.length not in (None, 0):
            raise RelayError(502, "provider_reply_incomplete", True)
        raw = b"".join(pieces)
        content_type = response.getheader("Content-Type", "").split(";")[0].strip().lower()
        if not re.fullmatch(r"application/(?:json|[a-z0-9.-]+\+json)", content_type):
            content_type = "application/octet-stream"
        return response.status, content_type, raw
    finally:
        if response is not None:
            response.close()
        connection.close()


class Ledger:
    """Durable one-attempt reservations; never stores payloads, tokens or replies."""
    def __init__(self, directory, installation):
        info = directory.lstat()
        # DynamicUser StateDirectory uses a root-created symlink into
        # /var/lib/private. Resolve that trusted manager-supplied path, then
        # enforce the private directory and ledger checks on its real target.
        if stat.S_ISLNK(info.st_mode):
            if info.st_uid not in (0, os.geteuid()):
                raise ValueError("untrusted state directory link")
            directory = directory.resolve(strict=True)
            info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise ValueError("private service state directory required")
        self.path = directory / "requests.sqlite3"
        if self.path.exists() or self.path.is_symlink():
            info = self.path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
                raise ValueError("private relay ledger required")
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS binding(id INTEGER PRIMARY KEY CHECK(id=1),installation TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS attempts(
                    tenant TEXT NOT NULL,merchant TEXT NOT NULL,id TEXT NOT NULL,fingerprint TEXT NOT NULL,
                    operation TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','responded','unknown')),
                    provider_status INTEGER,created INTEGER NOT NULL,
                    PRIMARY KEY(tenant,merchant,id));
            """)
            db.execute("INSERT OR IGNORE INTO binding VALUES(1,?)", (installation,))
            if db.execute("SELECT installation FROM binding WHERE id=1").fetchone()[0] != installation:
                raise ValueError("relay ledger belongs to another installation")

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=3)
        try:
            os.chmod(self.path, 0o600)
            db.execute("PRAGMA synchronous=FULL")
            with db:
                yield db
        finally:
            db.close()

    def reserve(self, request, fingerprint):
        identity = (request["tenant_id"], request["merchant_id"], request["request_id"])
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT fingerprint,state FROM attempts WHERE tenant=? AND merchant=? AND id=?",
                             identity).fetchone()
            if row:
                code = ("request_conflict" if row[0] != fingerprint else
                        "already_attempted" if row[1] == "responded" else "outcome_unknown")
                raise RelayError(409, code, True)
            db.execute("INSERT INTO attempts VALUES(?,?,?,?,?,'pending',NULL,?)",
                       (*identity, fingerprint, request["operation"], int(time.time())))

    def finish(self, request, state, status=None):
        with self.connect() as db:
            db.execute("UPDATE attempts SET state=?,provider_status=? WHERE tenant=? AND merchant=? AND id=? AND state='pending'",
                       (state, status, request["tenant_id"], request["merchant_id"], request["request_id"]))


def request_signature(key, timestamp, request_id, raw):
    message = "\n".join(("jupiter-payment-relay/request/v1", timestamp, request_id, digest(raw)))
    return hmac.new(bytes.fromhex(key), message.encode(), hashlib.sha256).hexdigest()


def response_signature(key, timestamp, request_id, request_hash, status, raw):
    message = "\n".join(("jupiter-payment-relay/response/v1", timestamp, request_id,
                         request_hash, str(status), digest(raw)))
    return hmac.new(bytes.fromhex(key), message.encode(), hashlib.sha256).hexdigest()


class Relay:
    def __init__(self, policy, ledger, transport=provider_call):
        self.policy = validate_policy(policy)
        self.merchants = {m["key_id"]: m for m in policy["merchants"]}
        self.ledger, self.transport = ledger, transport

    def authenticate(self, raw, headers, now):
        try:
            body = strict_json(raw)
            if (not isinstance(body, dict)
                    or set(body) != {"schema", "tenant_id", "merchant_id", "operation", "request_id", "payload"}
                    or type(body["schema"]) is not int or body["schema"] != 1
                    or not isinstance(body["request_id"], str) or not REQUEST_ID.fullmatch(body["request_id"])
                    or not isinstance(body["operation"], str) or not OPERATION.fullmatch(body["operation"])
                    or not isinstance(body["payload"], dict)
                    or any(not isinstance(body[k], str) or not TOKEN.fullmatch(body[k])
                           for k in ("tenant_id", "merchant_id"))):
                raise ValueError("invalid request")
            key_id, stamp, signature = (headers[k] for k in ("key", "timestamp", "signature"))
            merchant = self.merchants.get(key_id)
            if (not merchant or not re.fullmatch(r"[0-9]{10,12}", stamp)
                    or abs(now - int(stamp)) > CLOCK_WINDOW or not HEX.fullmatch(signature)
                    or body["tenant_id"] != merchant["tenant_id"] or body["merchant_id"] != merchant["merchant_id"]
                    or not hmac.compare_digest(signature, request_signature(
                        merchant["hmac_key"], stamp, body["request_id"], raw))):
                raise ValueError("authentication failed")
            return body, merchant
        except (ValueError, TypeError, KeyError, RecursionError):
            raise RelayError(401, "authentication_failed") from None

    def handle(self, raw, headers, now=None):
        now = int(time.time()) if now is None else now
        body, merchant = self.authenticate(raw, headers, now)
        status = 200
        try:
            operation = merchant["operations"].get(body["operation"])
            if operation is None:
                raise RelayError(403, "operation_not_configured")
            self.ledger.reserve(body, digest(raw))
            try:
                provider_status, content_type, response = self.transport(operation, body["payload"])
                self.ledger.finish(body, "responded", provider_status)
            except BaseException:
                # A crash before this update leaves 'pending', also never resent.
                self.ledger.finish(body, "unknown")
                raise
            envelope = {"schema": 1, "request_id": body["request_id"], "outcome": "responded",
                        "provider_status": provider_status, "content_type": content_type,
                        "body_base64": base64.b64encode(response).decode("ascii")}
        except RelayError as error:
            status = error.status
            envelope = {"schema": 1, "request_id": body["request_id"], "outcome": error.code,
                        "uncertain": error.uncertain}
        except (OSError, ValueError, TypeError, http.client.HTTPException, sqlite3.Error):
            status = 502
            envelope = {"schema": 1, "request_id": body["request_id"], "outcome": "outcome_unknown",
                        "uncertain": True}
        reply = json_bytes(envelope)
        stamp = str(int(time.time()) if now is None else now)
        signed = {"X-Jupiter-Relay-Key": merchant["key_id"], "X-Jupiter-Relay-Timestamp": stamp,
                  "X-Jupiter-Relay-Request": body["request_id"],
                  "X-Jupiter-Relay-Signature": response_signature(merchant["hmac_key"], stamp,
                      body["request_id"], digest(raw), status, reply)}
        return status, signed, reply


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "PaymentRelay"

    def log_message(self, *_):
        # No request URLs, authorization, provider bodies or secrets in logs.
        pass

    def send(self, status, raw, extra=None):
        self.close_connection = True
        self.send_response(status)
        for key, value in {"Content-Type": "application/json", "Cache-Control": "no-store",
                           "Connection": "close", "Content-Length": str(len(raw)),
                           **(extra or {})}.items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path != "/health":
            return self.send(404, b'{"error":"not_found"}')
        self.send(200, b'{"service":"payment-relay","status":"running","ready":false}')

    def do_POST(self):
        try:
            if self.path != "/v1/relay":
                raise RelayError(404, "not_found")
            if self.headers.get_all("Transfer-Encoding"):
                raise RelayError(400, "invalid_framing")
            def one(name):
                values = self.headers.get_all(name, [])
                if len(values) != 1:
                    raise RelayError(400, "invalid_headers")
                return values[0]
            if one("Content-Type").split(";")[0].strip().lower() != "application/json":
                raise RelayError(415, "json_required")
            length = one("Content-Length")
            if not re.fullmatch(r"[0-9]{1,6}", length) or not 1 <= int(length) <= MAX_REQUEST:
                raise RelayError(413, "request_too_large")
            headers = {key: one("X-Jupiter-Relay-" + suffix)
                       for key, suffix in (("key", "Key"), ("timestamp", "Timestamp"), ("signature", "Signature"))}
            self.connection.settimeout(5)
            raw = self.rfile.read(int(length))
            if len(raw) != int(length):
                raise RelayError(400, "incomplete_request")
            status, signed, response = self.server.relay.handle(raw, headers)
            self.send(status, response, signed)
        except RelayError as error:
            self.send(error.status, json_bytes({"error": error.code}))
        except (OSError, ValueError, RecursionError):
            self.close_connection = True


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, policy, relay):
        host, port = policy["listen"]["host"], policy["listen"]["port"]
        self.address_family = socket.AF_INET6 if ipaddress.ip_address(host).version == 6 else socket.AF_INET
        self.relay = relay
        self.slots = threading.BoundedSemaphore(8)
        super().__init__((host, port), Handler)

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(5)
        return connection, address

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, *_):
        print("Payment relay request failed; inspect authenticated operation receipt", file=sys.stderr, flush=True)


def main():
    os.umask(0o077)
    policy = credential_policy()
    ledger = Ledger(Path(os.environ["STATE_DIRECTORY"]), policy["installation_id"])
    with Server(policy, Relay(policy, ledger)) as server:
        print("Payment relay transport running; provider readiness unverified", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, sqlite3.Error):
        sys.exit("Payment relay configuration or local state unavailable")

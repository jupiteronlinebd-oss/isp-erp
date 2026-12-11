#!/usr/bin/env python3
"""Optional fixed-destination HTTP landing listener. No proxy or merchant IO."""
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import signal
import socket
import socketserver
import stat
import struct
import sys
import threading
import time
from typing import NamedTuple
from urllib.parse import urlsplit

UNIT = "jupiter-billing-landing.service"
CREDENTIAL_DIRECTORY = Path("/run/credentials") / UNIT
MAX_CONFIG_BYTES = 16384
MAX_HEADER_BYTES = 8192
MAX_LINE_BYTES = 2048
MAX_HEADERS = 32
TOKEN = re.compile(rb"[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}\Z")
HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\Z")


class Config(NamedTuple):
    host: str
    port: int
    location: str
    networks: tuple
    timeout: float
    connections: int


def strict_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError("Duplicate configuration field")
            result[key] = value
        return result

    def constant(_):
        raise ValueError("Invalid configuration number")

    return json.loads(raw, object_pairs_hook=pairs, parse_constant=constant)


def destination(value):
    if (not isinstance(value, str) or not 1 <= len(value) <= 512
            or any(ord(c) < 33 or ord(c) > 126 for c in value) or "\\" in value):
        raise ValueError("A trusted HTTPS ERP origin is required")
    try:
        url = urlsplit(value)
        host, port = url.hostname, url.port
    except ValueError:
        raise ValueError("Invalid ERP origin") from None
    if (url.scheme != "https" or not host or url.username is not None
            or url.password is not None or url.query or url.fragment
            or url.path not in ("", "/") or url.netloc.endswith(":")
            or port is not None and not 1 <= port <= 65535):
        raise ValueError("A trusted HTTPS ERP origin is required")
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        if (len(host) > 253 or "." not in host
                or not all(HOST_LABEL.fullmatch(label) for label in host.split("."))):
            raise ValueError("Invalid ERP origin hostname") from None
        authority = host
    else:
        if address.is_unspecified or address.is_multicast or "%" in host:
            raise ValueError("Invalid ERP origin address")
        authority = "[" + str(address) + "]" if address.version == 6 else str(address)
    if port is not None:
        authority += ":" + str(port)
    return "https://" + authority + "/internet-expired"


def validate_config(value):
    fields = {"schema", "listen", "erp_origin", "allowed_client_networks",
              "request_timeout_seconds", "max_connections"}
    if (not isinstance(value, dict) or set(value) != fields
            or type(value["schema"]) is not int or value["schema"] != 1):
        raise ValueError("Invalid listener configuration")
    listen = value["listen"]
    if (not isinstance(listen, dict) or set(listen) != {"host", "port"}
            or not isinstance(listen["host"], str) or "%" in listen["host"]
            or type(listen["port"]) is not int or not 1024 <= listen["port"] <= 65535):
        raise ValueError("An explicit unprivileged listening address is required")
    address = ipaddress.ip_address(listen["host"])
    if address.is_unspecified or address.is_multicast or address.is_link_local:
        raise ValueError("An explicit unicast listening address is required")
    raw_networks = value["allowed_client_networks"]
    if not isinstance(raw_networks, list) or not 1 <= len(raw_networks) <= 16:
        raise ValueError("Explicit client networks are required")
    networks = []
    for raw in raw_networks:
        if not isinstance(raw, str) or len(raw) > 64 or "/" not in raw or "%" in raw:
            raise ValueError("Invalid client network")
        network = ipaddress.ip_network(raw, strict=True)
        if (network.version != address.version or network.prefixlen == 0
                or network.network_address.is_multicast or network in networks):
            raise ValueError("Invalid client network")
        networks.append(network)
    timeout, connections = value["request_timeout_seconds"], value["max_connections"]
    if (type(timeout) not in (int, float) or not math.isfinite(timeout)
            or not 0.1 <= timeout <= 5 or type(connections) is not int
            or not 1 <= connections <= 32):
        raise ValueError("Invalid listener resource limits")
    return Config(str(address), listen["port"], destination(value["erp_origin"]),
                  tuple(networks), float(timeout), connections)


def private_credential_mode(path, info, fd):
    """Same bounded systemd credential/ACL contract as the existing host services."""
    mode, uid = stat.S_IMODE(info.st_mode), os.geteuid()
    if (not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_CONFIG_BYTES
            or path != CREDENTIAL_DIRECTORY / "config.json"
            or os.environ.get("CREDENTIALS_DIRECTORY") != str(CREDENTIAL_DIRECTORY)):
        return False
    if mode in (0o400, 0o600):
        return info.st_uid in (0, uid)
    if mode != 0o440 or info.st_uid != 0 or uid == 0:
        return False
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


def credential_config():
    path = CREDENTIAL_DIRECTORY / "config.json"
    if os.environ.get("CREDENTIALS_DIRECTORY") != str(CREDENTIAL_DIRECTORY):
        raise ValueError("The systemd configuration credential is required")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        if not private_credential_mode(path, os.fstat(fd), fd):
            raise ValueError("A private listener configuration is required")
        with os.fdopen(fd, "rb", closefd=False) as handle:
            raw = handle.read(MAX_CONFIG_BYTES + 1)
        if not 0 < len(raw) <= MAX_CONFIG_BYTES:
            raise ValueError("Invalid listener configuration size")
    finally:
        os.close(fd)
    return validate_config(strict_json(raw))


class Rejected(Exception):
    def __init__(self, status):
        self.status = status


def read_request(connection, timeout):
    deadline, data = time.monotonic() + timeout, bytearray()
    while b"\r\n\r\n" not in data:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise Rejected(408)
        connection.settimeout(remaining)
        chunk = connection.recv(min(2048, MAX_HEADER_BYTES + 1 - len(data)))
        if not chunk:
            raise Rejected(400)
        data.extend(chunk)
        if len(data) > MAX_HEADER_BYTES:
            raise Rejected(431)
    header, trailing = bytes(data).split(b"\r\n\r\n", 1)
    lines = header.split(b"\r\n")
    if trailing or not lines or len(lines[0]) > MAX_LINE_BYTES:
        raise Rejected(400)
    parts = lines[0].split(b" ")
    if (len(parts) != 3 or parts[2] not in (b"HTTP/1.0", b"HTTP/1.1")
            or not parts[1].startswith(b"/") or parts[1].startswith(b"//")
            or any(c < 33 or c > 126 for c in parts[0] + parts[1])):
        raise Rejected(400)
    if parts[0] not in (b"GET", b"HEAD"):
        raise Rejected(405)
    if len(lines) - 1 > MAX_HEADERS:
        raise Rejected(431)
    headers = {}
    for line in lines[1:]:
        if len(line) > MAX_LINE_BYTES:
            raise Rejected(431)
        name, separator, value = line.partition(b":")
        if (not separator or not TOKEN.fullmatch(name)
                or any(c != 9 and (c < 32 or c > 126) for c in value)):
            raise Rejected(400)
        name, value = name.lower(), value.strip(b" \t")
        if name in (b"host", b"content-length", b"transfer-encoding", b"expect") and name in headers:
            raise Rejected(400)
        headers[name] = value
    if (parts[2] == b"HTTP/1.1" and not headers.get(b"host")
            or b"transfer-encoding" in headers or b"expect" in headers
            or headers.get(b"content-length", b"0") != b"0"):
        raise Rejected(400)
    # No request value leaves this function. The fixed response cannot reflect
    # a URL, Host, cookie, authorization field, client address or request body.


def reply(connection, status, location=None):
    reasons = {302: "Found", 400: "Bad Request", 403: "Forbidden", 405: "Method Not Allowed",
               408: "Request Timeout", 431: "Request Header Fields Too Large", 503: "Service Unavailable"}
    lines = ["HTTP/1.1 " + str(status) + " " + reasons[status],
             "Content-Length: 0", "Connection: close", "Cache-Control: private, no-store",
             "Pragma: no-cache", "Referrer-Policy: no-referrer", "X-Content-Type-Options: nosniff"]
    if status == 302:
        lines.append("Location: " + location)
    if status == 405:
        lines.append("Allow: GET, HEAD")
    try:
        connection.settimeout(0.2)
        connection.sendall(("\r\n".join(lines) + "\r\n\r\n").encode("ascii"))
    except OSError:
        pass


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        try:
            read_request(self.request, self.server.config.timeout)
        except Rejected as error:
            reply(self.request, error.status)
        except TimeoutError:
            reply(self.request, 408)
        except OSError:
            pass
        else:
            reply(self.request, 302, self.server.config.location)


class Server(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 16

    def __init__(self, config):
        self.config = config
        self.slots = threading.BoundedSemaphore(config.connections)
        self.address_family = socket.AF_INET6 if ipaddress.ip_address(config.host).version == 6 else socket.AF_INET
        super().__init__((config.host, config.port), Handler)

    def server_bind(self):
        if self.address_family == socket.AF_INET6:
            self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
        super().server_bind()

    def process_request(self, request, address):
        try:
            allowed = any(ipaddress.ip_address(address[0]) in network for network in self.config.networks)
        except ValueError:
            allowed = False
        if not allowed or not self.slots.acquire(blocking=False):
            reply(request, 503 if allowed else 403)
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self.slots.release()

    def handle_error(self, request, address):
        # socketserver's default exception logger exposes the client address.
        # The listener stores no request or client diagnostics.
        pass


def stop(_signal, _frame):
    raise KeyboardInterrupt


def main():
    if len(sys.argv) != 1 or os.geteuid() == 0:
        print("Run the configured unprivileged systemd service", file=sys.stderr)
        return 2
    try:
        config = credential_config()
        with Server(config) as server:
            signal.signal(signal.SIGTERM, stop)
            try:
                server.serve_forever(poll_interval=0.2)
            except KeyboardInterrupt:
                pass
    except (OSError, ValueError):
        print("Billing landing listener configuration or socket unavailable", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

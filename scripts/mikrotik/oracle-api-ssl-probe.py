#!/usr/bin/env python3
"""Explicit, one-shot Oracle RouterOS API-SSL readiness probe.

Uses the existing optional config shape. No scheduler, ERP writes, customer
identity output or device configuration changes. Never use as a PPPoE control
path. Requires operator-provisioned private routing, trusted certificate and
dedicated read-only credentials.
"""
import argparse
import ipaddress
import io
import json
import os
from pathlib import Path
import re
import socket
import ssl
import sys
import time

MAX_WORD = 65536
MAX_ROWS = 25000
MAX_RESPONSE_BYTES = 8 * 1024 * 1024
MAX_SECONDS = 45
NETWORKS = tuple(map(ipaddress.ip_network, (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
    "100.64.0.0/10", "fc00::/7",
)))
RESOURCE = ("/system/resource/print", "=.proplist=uptime,cpu-load,free-memory,total-memory")
PPP = ("/ppp/active/print", "=.proplist=.id")
INTERFACES = ("/interface/print", "=.proplist=.id,running,rx-byte,tx-byte")
PING = ("/ping", "=address=1.1.1.1", "=count=3", "=interval=1s")
COMMANDS = (RESOURCE, PPP, INTERFACES, PING)

def encode_length(n):
    if not 0 <= n <= MAX_WORD:
        raise ValueError("word limit")
    if n < 0x80:
        return bytes([n])
    if n < 0x4000:
        return (n | 0x8000).to_bytes(2, "big")
    return (n | 0xc00000).to_bytes(3, "big")

def sentence(words):
    encoded = [w.encode("utf-8") for w in words]
    return b"".join(encode_length(len(w)) + w for w in encoded) + b"\0"

class Reader:
    def __init__(self, stream, timeout=MAX_SECONDS):
        self.stream = stream
        self.deadline = time.monotonic() + timeout
        self.remaining = MAX_RESPONSE_BYTES

    def exact(self, n):
        if n > self.remaining:
            raise ValueError("response limit")
        chunks = bytearray()
        while len(chunks) < n:
            left = self.deadline - time.monotonic()
            if left <= 0:
                raise TimeoutError("response deadline")
            if hasattr(self.stream, "settimeout"):
                self.stream.settimeout(min(left, 8))
                part = self.stream.recv(n - len(chunks))
            else:
                part = self.stream.read(n - len(chunks))
            if not part:
                raise EOFError("truncated response")
            chunks.extend(part)
        self.remaining -= n
        return bytes(chunks)

    def word(self):
        first = self.exact(1)[0]
        if first < 0x80:
            n = first
        elif first < 0xc0:
            n = ((first & 0x3f) << 8) | self.exact(1)[0]
        elif first < 0xe0:
            n = ((first & 0x1f) << 16) | int.from_bytes(self.exact(2), "big")
        else:
            raise ValueError("unsupported length")
        if n > MAX_WORD:
            raise ValueError("word limit")
        return self.exact(n).decode("utf-8", errors="strict") if n else None

    def response(self, login=False):
        rows = []
        for _ in range(MAX_ROWS + 1):
            words = []
            for _ in range(32):
                w = self.word()
                if w is None:
                    break
                words.append(w)
            else:
                raise ValueError("sentence limit")
            if not words:
                raise ValueError("empty response")
            if words[0] in ("!trap", "!fatal"):
                raise ValueError("router rejected request")
            if words[0] == "!done":
                if login and (rows or len(words) != 1):
                    raise ValueError("unexpected login response")
                return rows
            if words[0] not in ("!re", "!empty") or len(rows) >= MAX_ROWS:
                raise ValueError("invalid or oversized response")
            if words[0] == "!empty":
                continue
            row = {}
            for word in words[1:]:
                if word.startswith("="):
                    key, sep, value = word[1:].partition("=")
                    if sep:
                        row[key] = value
            rows.append(row)
        raise ValueError("row limit")

def validate(config):
    if (config.get("enabled") is not True or config.get("mode") != "read-only"
            or config.get("transport") != "api-ssl" or config.get("tls_verify") is not True):
        raise ValueError("explicit private read-only configuration required")
    routers = config.get("routers")
    if not isinstance(routers, list) or not 1 <= len(routers) <= 20:
        raise ValueError("router count")
    ids = set()
    telemetry = set()
    checked = []
    for r in routers:
        if not isinstance(r, dict):
            raise ValueError("invalid router")
        if r.get("enabled") is not True:
            continue
        if r.get("allow_pppoe_changes") is not False:
            raise ValueError("PPPoE writes forbidden")
        inv, tid = r.get("erp_inventory_router_id"), r.get("telemetry_router_id")
        if any(type(x) is not int or x <= 0 for x in (inv, tid)) or inv in ids or tid in telemetry:
            raise ValueError("unique explicit mappings required")
        ids.add(inv)
        telemetry.add(tid)
        ip = ipaddress.ip_address(r["management_host"])
        if not any(ip in n for n in NETWORKS):
            raise ValueError("private routed address required")
        if r.get("port", config.get("default_port")) != 8729:
            raise ValueError("API-SSL port required")
        for key in ("username_env", "password_env"):
            if not isinstance(r.get(key), str) or not re.fullmatch(r"JUPITER_[A-Z0-9_]{1,80}", r[key]):
                raise ValueError("protected env reference required")
        ca = r.get("ca_certificate_path")
        if not isinstance(ca, str) or not Path(ca).is_absolute():
            raise ValueError("trusted CA file required")
        for key in ("read_router_health", "read_pppoe_active", "read_interface_traffic"):
            if type(r.get(key)) is not bool:
                raise ValueError("explicit read flags required")
        checked.append((r, str(ip), ca))
    if not checked:
        raise ValueError("no enabled router")
    return checked

def probe(r, ip, ca, ping):
    user, password = os.environ.get(r["username_env"]), os.environ.get(r["password_env"])
    if not user or not password or len(user) > 256 or len(password) > 1024:
        raise ValueError("credentials unavailable")
    context = ssl.create_default_context(cafile=ca)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    result = {"inventory_router_id": r["erp_inventory_router_id"],
              "telemetry_router_id": r["telemetry_router_id"],
              "api_ssl_authenticated": False, "erp_ingest_verified": False}
    with socket.create_connection((ip, 8729), timeout=8) as tcp:
        with context.wrap_socket(tcp, server_hostname=ip) as conn:
            reader = Reader(conn)
            conn.sendall(sentence(("/login", "=name=" + user, "=password=" + password)))
            # v7 login returns !done on success; a challenge/extra data is not accepted.
            if reader.response(login=True):
                raise ValueError("unexpected login response")
            result["api_ssl_authenticated"] = True
            for key, flag, cmd in (
                ("health_records", "read_router_health", RESOURCE),
                ("active_pppoe_records", "read_pppoe_active", PPP),
                ("interface_records", "read_interface_traffic", INTERFACES),
                ("ping_reply_records", None, PING),
            ):
                if (flag and not r[flag]) or (not flag and not ping):
                    continue
                if cmd not in COMMANDS:
                    raise ValueError("command denied")
                conn.sendall(sentence(cmd))
                rows = reader.response()
                if cmd == PING:
                    result[key] = sum("time" in row and "host" in row for row in rows)
                else:
                    result[key] = len(rows)
    return result

def self_test():
    for n in (0, 1, 127, 128, 16383, 16384, 65536):
        word = b"x" * n
        assert Reader(io.BytesIO(encode_length(n) + word)).word() == ("x" * n if n else None)
    assert Reader(io.BytesIO(sentence(("!re", "=name=PRIVATE")) + sentence(("!done",)))).response() == [{"name": "PRIVATE"}]
    for bad in (sentence(("!trap", "=message=PRIVATE")), b"\xff", b"\x05x"):
        try:
            Reader(io.BytesIO(bad)).response()
        except (ValueError, EOFError):
            pass
        else:
            raise AssertionError("invalid response accepted")
    assert all(c[0] in ("/system/resource/print", "/ppp/active/print", "/interface/print", "/ping") for c in COMMANDS)
    try:
        validate({"enabled": False})
    except ValueError:
        pass
    else:
        raise AssertionError("disabled configuration accepted")
    print("Oracle API-SSL offline framing and read-only allowlist checks passed")

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--config")
    p.add_argument("--probe", action="store_true")
    p.add_argument("--ping", action="store_true", help="explicitly request three router-originated pings to 1.1.1.1")
    p.add_argument("--self-test", action="store_true")
    args = p.parse_args()
    if args.self_test and not (args.config or args.probe or args.ping):
        self_test()
        return
    if not args.config or not args.probe or args.self_test:
        p.error("choose --self-test or --config with --probe")
    try:
        path = Path(args.config)
        if not path.is_file() or path.stat().st_mode & 0o077:
            raise ValueError("private config file required")
        config = json.loads(path.read_text())
        if not isinstance(config, dict):
            raise ValueError("invalid configuration")
        checked = validate(config)
    except (OSError, ValueError, TypeError, KeyError):
        print("Invalid private API-SSL configuration", file=sys.stderr)
        sys.exit(2)
    failed = False
    for r, ip, ca in checked:
        try:
            print(json.dumps(probe(r, ip, ca, args.ping)))
        except (OSError, ValueError, EOFError):
            # Never print remote error strings, addresses or auth details.
            print(json.dumps({"inventory_router_id": r["erp_inventory_router_id"],
                              "probe": "failed_or_incomplete"}))
            failed = True
    if failed:
        sys.exit(2)

if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Explicit, one-shot Oracle RouterOS API / API-SSL readiness probe.

Uses the existing optional config shape. No scheduler, ERP writes, customer
identity output or device configuration changes. Never use as a PPPoE control
path. Plain API requires an operator-verified protected private route; TLS
requires a trusted certificate. Public DST-NAT requires TLS and source restriction.
Use dedicated read-only credentials.
"""
import argparse
from contextlib import nullcontext
from unittest.mock import patch
import errno
import hmac
import ipaddress
import http.client
from urllib.parse import urlsplit, urlencode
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
IDENTITY = ("/system/routerboard/print", "=.proplist=serial-number")
PPPOE_ONLY = ("/ppp/active/print", "=.proplist=.id,service", "?service=pppoe")
MEASURE_SECONDS = 3
UINT64_MAX = (1 << 64) - 1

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
                if login or len(words) != 1:
                    raise ValueError("unexpected empty response")
                continue
            row = {}
            for word in words[1:]:
                if word.startswith("="):
                    key, sep, value = word[1:].partition("=")
                    if not sep or not key or key in row:
                        raise ValueError("ambiguous router response attribute")
                    row[key] = value
            rows.append(row)
        raise ValueError("row limit")

def private_paths(r, primary):
    # Optional single alternative, never a public endpoint or new credential.
    # All paths use the same private TLS trust and explicit identity binding.
    alternatives = r.get("alternate_management_hosts", [])
    if not isinstance(alternatives, list) or len(alternatives) > 1:
        raise ValueError("at most one private alternate path")
    hosts = [str(ipaddress.ip_address(primary))]
    for host in alternatives:
        if not isinstance(host, str) or "%" in host:
            raise ValueError("private literal alternate IP required")
        addr = ipaddress.ip_address(host)
        if not any(addr in n for n in NETWORKS) or str(addr) in hosts:
            raise ValueError("invalid or duplicate private alternate path")
        hosts.append(str(addr))
    return hosts

def expected_serial(r):
    serial = r.get("expected_routerboard_serial")
    if not isinstance(serial, str) or not re.fullmatch(r"[A-Za-z0-9-]{3,64}", serial):
        raise ValueError("verified RouterBOARD serial required")
    return serial


def optional_test_serial(r):
    # Only ERP connection tests permit an unpinned RouterBOARD identity.
    serial = r.get("expected_routerboard_serial")
    if serial is None:
        return None
    if not isinstance(serial, str):
        raise ValueError("invalid optional RouterBOARD serial")
    serial = serial.strip()
    if not serial:
        return None
    return expected_serial({"expected_routerboard_serial": serial})


def connection_plan(r, primary, *, test_only=False):
    transport = r.get("transport", "api-ssl")
    access = r.get("access_mode", "private")
    if transport not in ("api", "api-ssl"):
        raise ValueError("unsupported router transport")
    port = r.get("port", 8728 if transport == "api" else 8729)
    if type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("invalid RouterOS API port")
    if not isinstance(primary, str) or "%" in primary:
        raise ValueError("literal IP required")
    addr = ipaddress.ip_address(primary)
    if access == "private":
        if not any(addr in network for network in NETWORKS):
            raise ValueError("private routed address required")
        paths = private_paths(r, str(addr))
        if transport == "api" and r.get("private_route_confirmed") is not True:
            raise ValueError("operator-confirmed protected private route required")
    elif access == "dst_nat":
        if (addr.version != 4 or not addr.is_global
                or addr.is_multicast or addr.is_reserved or addr.is_loopback
                or addr.is_link_local or r.get("source_restriction_confirmed") is not True
                or r.get("alternate_management_hosts", []) != []):
            raise ValueError("public DST-NAT requires a valid public IPv4 and explicit source restriction")
        if transport == "api" and (not test_only or r.get("allow_public_plain_api") is not True
                                   or r.get("public_plain_api_confirmed") is not True):
            raise ValueError("public plain API permitted only for explicitly authorized read-only connection tests")
        paths = [str(addr)]
    else:
        raise ValueError("unsupported access mode")
    if test_only:
        optional_test_serial(r)
    elif transport == "api" or access == "dst_nat":
        expected_serial(r)
    server_name = r.get("tls_server_name")
    if server_name is not None:
        if (transport != "api-ssl" or not isinstance(server_name, str)
                or len(server_name) > 253 or "." not in server_name
                or any(not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", x)
                       for x in server_name.split("."))):
            raise ValueError("invalid explicit certificate DNS name")
    return transport, port, paths


class ConnectUnavailable(OSError):
    """Only a recognized TCP connect failure, before TLS or credentials."""

def connect_tcp(ip, dial=socket.create_connection, *, port=8729):
    try:
        return dial((ip, port), timeout=8)
    except OSError as error:
        if isinstance(error, TimeoutError) or error.errno in (
                errno.ETIMEDOUT, errno.EHOSTUNREACH, errno.ENETUNREACH,
                errno.ECONNREFUSED):
            raise ConnectUnavailable("configured TCP path unavailable") from None
        raise

def validate(config):
    transport = config.get("transport")
    if (config.get("enabled") is not True or config.get("mode") != "read-only"
            or transport not in ("api", "api-ssl")
            or config.get("tls_verify") is not (transport == "api-ssl")):
        raise ValueError("explicit read-only transport configuration required")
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
        if "transport" in r and r["transport"] != transport:
            raise ValueError("router transport cannot override config transport")
        r = {**r, "transport": transport,
             "port": r.get("port", config.get("default_port", 8728 if transport == "api" else 8729))}
        _, _, paths = connection_plan(r, r["management_host"])
        ip = paths[0]
        for key in ("username_env", "password_env"):
            if not isinstance(r.get(key), str) or not re.fullmatch(r"JUPITER_[A-Z0-9_]{1,80}", r[key]):
                raise ValueError("protected env reference required")
        ca = r.get("ca_certificate_path")
        if transport == "api-ssl":
            if not isinstance(ca, str) or not Path(ca).is_absolute():
                raise ValueError("trusted CA file required")
        elif ca is not None:
            raise ValueError("plain API must not contain TLS configuration")
        for key in ("read_router_health", "read_pppoe_active", "read_interface_traffic"):
            if type(r.get(key)) is not bool:
                raise ValueError("explicit read flags required")
        checked.append((r, str(ip), ca))
    if not checked:
        raise ValueError("no enabled router")
    return checked

def unsigned(value, maximum=UINT64_MAX):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{1,20}", value):
        raise ValueError("invalid counter")
    n = int(value)
    if n > maximum:
        raise ValueError("counter out of range")
    return n

def measurement_config(r):
    serial = expected_serial(r)
    interface = r.get("bandwidth_interface")
    if (not isinstance(interface, str) or not 1 <= len(interface) <= 128 or
            interface != interface.strip() or any(ord(c) < 32 or ord(c) == 127 for c in interface)):
        raise ValueError("verified interface name required")
    if not all(r.get(k) is True for k in
               ("read_router_health", "read_pppoe_active", "read_interface_traffic")):
        raise ValueError("explicit metric read flags required")
    return serial, interface

def interface_query(name):
    # Only the value of an exact RouterOS query word is configurable, never a
    # command, proplist, operation or additional query expression.
    return ("/interface/print", "=.proplist=.id,name,running,rx-byte,tx-byte", "?name=" + name)

def counters(rows, name):
    if len(rows) != 1 or rows[0].get("name") != name or rows[0].get("running") != "true":
        raise ValueError("interface identity or running state unavailable")
    row = rows[0]
    identifier = row.get(".id", "")
    if not re.fullmatch(r"\*[0-9a-fA-F]{1,16}", identifier):
        raise ValueError("interface ID unavailable")
    return identifier, unsigned(row.get("rx-byte")), unsigned(row.get("tx-byte"))

def health_metrics(rows):
    if len(rows) != 1:
        raise ValueError("resource row unavailable")
    row = rows[0]
    total = unsigned(row.get("total-memory"))
    free = unsigned(row.get("free-memory"))
    if not total or free > total:
        raise ValueError("invalid memory readings")
    return {"cpu_load_percent": unsigned(row.get("cpu-load"), 100),
            "memory_total_bytes": total, "memory_free_bytes": free}

def pppoe_count(rows):
    ids = set()
    for row in rows:
        identifier = row.get(".id", "")
        if row.get("service") != "pppoe" or not re.fullmatch(r"\*[0-9a-fA-F]{1,16}", identifier) or identifier in ids:
            raise ValueError("invalid or duplicate PPPoE record")
        ids.add(identifier)
    return len(ids)

def measured_metrics(r, request, pause=time.sleep, clock=time.monotonic):
    serial, name = measurement_config(r)
    identity = request(IDENTITY)
    if len(identity) != 1 or identity[0].get("serial-number") != serial:
        raise ValueError("RouterBOARD identity mismatch")
    metrics = health_metrics(request(RESOURCE))
    metrics["active_pppoe_sessions"] = pppoe_count(request(PPPOE_ONLY))
    query = interface_query(name)
    # Time each complete read, reject slow/ambiguous observations, compare the
    # same exact interface ID and do not interpret counter resets as traffic.
    def sample():
        start = clock()
        values = counters(request(query), name)
        end = clock()
        if not 0 <= end - start <= 2:
            raise ValueError("slow counter sample")
        return values, (start + end) / 2
    first, t1 = sample()
    pause(MEASURE_SECONDS)
    second, t2 = sample()
    elapsed = t2 - t1
    if not 2 <= elapsed <= 8 or first[0] != second[0] or any(b < a for a, b in zip(first[1:], second[1:])):
        raise ValueError("counter discontinuity")
    # Integer bit/s estimates over the actual observed interval, not configured
    # interface link speed, not a sum across interfaces (which double counts).
    metrics.update({"rx_bps": round((second[1] - first[1]) * 8 / elapsed),
                    "tx_bps": round((second[2] - first[2]) * 8 / elapsed),
                    "sample_seconds": round(elapsed, 3)})
    return metrics

def ping_duration_us(value):
    # Conservative explicit-unit forms and legacy hh:mm:ss[.ffffff].
    # No unitless guesses or unbounded arithmetic from remote values.
    if not isinstance(value, str) or len(value) > 32:
        raise ValueError("invalid ping duration")
    clock = re.fullmatch(r"00:00:([0-9]{2})(?:\.([0-9]{1,6}))?", value)
    compact = re.fullmatch(r"(?:([0-9]{1,2})s)?(?:([0-9]{1,4})ms)?(?:([0-9]{1,6})us)?", value)
    if clock:
        duration = int(clock[1]) * 1000000 + int((clock[2] or "").ljust(6, "0"))
    elif compact and any(part is not None for part in compact.groups()):
        duration = sum(int(part or 0) * scale for part, scale in zip(compact.groups(), (1000000, 1000, 1)))
    else:
        raise ValueError("unsupported ping duration")
    if duration > 10000000:
        raise ValueError("ping duration out of range")
    return duration

def approved_ping_target(value):
    # Canonical IPv4 only: never accept DNS, CLI fragments or additional words.
    if not isinstance(value, str):
        raise ValueError("invalid ping target")
    address = ipaddress.IPv4Address(value)
    first = address.packed[0]
    if str(address) != value or first == 0 or first == 127 or first >= 224:
        raise ValueError("invalid ping target")
    return value


def measured_ping_command(target):
    return ("/ping", "=address=" + approved_ping_target(target), "=count=3", "=interval=1s")


def measured_ping(rows, target="1.1.1.1"):
    target = approved_ping_target(target)
    # The bounded command sends exactly three unicast requests. A partial,
    # unsupported or contradictory reply is not evidence of packet loss.
    if len(rows) != 3:
        raise ValueError("incomplete ping observation")
    times = []
    for seq, row in enumerate(rows):
        if row.get("seq") != str(seq):
            raise ValueError("unexpected ping sequence")
        status = row.get("status", "")
        host = row.get("host")
        if status == "timeout":
            if row.get("time") not in (None, "") or host not in (None, "", target):
                raise ValueError("contradictory timeout")
        elif status in ("", "echo reply") and host == target:
            times.append(ping_duration_us(row.get("time")))
        else:
            raise ValueError("unsupported ping reply")
        if "sent" in row or "received" in row:
            if row.get("sent") != str(seq + 1) or row.get("received") != str(len(times)):
                raise ValueError("contradictory cumulative ping counts")
    return {"target": target, "sent": 3, "received": len(times),
            "packet_loss_percent": round((3 - len(times)) * 100 / 3, 2),
            "min_rtt_us": min(times) if times else None,
            "avg_rtt_us": round(sum(times) / len(times), 3) if times else None,
            "max_rtt_us": max(times) if times else None}

class RouterTestPhaseError(ValueError):
    """Sanitized phase failure for the ERP one-shot test; never include remote text."""
    def __init__(self, reason):
        if reason not in ("api_login_failed", "api_identity_failed", "api_resource_failed"):
            raise ValueError("invalid test failure phase")
        super().__init__(reason)
        self.reason = reason


def probe(r, ip, ca, ping, measure=False, *, dial=socket.create_connection,
          tls_context=ssl.create_default_context, credential=None, test_only=False):
    # Revalidate the selected path before reading or transmitting credentials.
    if test_only and (measure or ping):
        raise ValueError("connection test cannot request measurements or ping")
    transport, port, _ = connection_plan({**r, "alternate_management_hosts": []}, ip, test_only=test_only)
    if measure:
        measurement_config(r)
        if ping:
            target = approved_ping_target(r.get("ping_target", "1.1.1.1"))
    user, password = credential if credential is not None else (os.environ.get(r["username_env"]), os.environ.get(r["password_env"]))
    if not user or not password or len(user) > 256 or len(password) > 1024:
        raise ValueError("credentials unavailable")
    context = None
    if transport == "api-ssl":
        if not isinstance(ca, str) or not Path(ca).is_absolute():
            raise ValueError("trusted CA file required")
        context = tls_context(cafile=ca)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        if not context.check_hostname or context.verify_mode != ssl.CERT_REQUIRED:
            raise ValueError("TLS certificate verification required")
    elif ca is not None:
        raise ValueError("plain API must not contain TLS configuration")
    result = {"inventory_router_id": r["erp_inventory_router_id"],
              "telemetry_router_id": r["telemetry_router_id"],
              "transport": transport, "api_authenticated": False,
              "api_ssl_authenticated": False, "erp_ingest_verified": False}
    with connect_tcp(ip, dial, port=port) as tcp:
        channel = (context.wrap_socket(tcp, server_hostname=r.get("tls_server_name") or ip)
                   if context is not None else nullcontext(tcp))
        with channel as conn:
            reader = Reader(conn)
            try:
                conn.sendall(sentence(("/login", "=name=" + user, "=password=" + password)))
                # v7 login returns !done on success; a challenge/extra data is not accepted.
                if reader.response(login=True):
                    raise ValueError("unexpected login response")
            except ssl.SSLError:
                raise
            except (OSError, ValueError, EOFError, TypeError, KeyError):
                if test_only:
                    raise RouterTestPhaseError("api_login_failed") from None
                raise
            result["api_authenticated"] = True
            result["api_ssl_authenticated"] = transport == "api-ssl"
            if test_only:
                serial = optional_test_serial(r)
                result["identity_verified"] = False
                if serial is not None:
                    try:
                        conn.sendall(sentence(IDENTITY))
                        identity = reader.response()
                        if len(identity) != 1 or identity[0].get("serial-number") != serial:
                            raise ValueError("RouterBOARD identity mismatch")
                    except ssl.SSLError:
                        raise
                    except (OSError, ValueError, EOFError, TypeError, KeyError):
                        raise RouterTestPhaseError("api_identity_failed") from None
                    result["identity_verified"] = True
                try:
                    conn.sendall(sentence(RESOURCE))
                    health_metrics(reader.response())
                except ssl.SSLError:
                    raise
                except (OSError, ValueError, EOFError, TypeError, KeyError):
                    raise RouterTestPhaseError("api_resource_failed") from None
                result["resource_verified"] = True
                return result
            # New transport modes never interpret measurements for an unpinned router.
            if not measure and (transport == "api" or r.get("access_mode") == "dst_nat"):
                conn.sendall(sentence(IDENTITY))
                identity = reader.response()
                if len(identity) != 1 or identity[0].get("serial-number") != expected_serial(r):
                    raise ValueError("RouterBOARD identity mismatch")
            if measure:
                allowed = (IDENTITY, RESOURCE, PPPOE_ONLY, interface_query(r["bandwidth_interface"]))
                def read_metric(cmd):
                    if cmd not in allowed:
                        raise ValueError("metric command denied")
                    conn.sendall(sentence(cmd))
                    return reader.response()
                result["measured"] = measured_metrics(r, read_metric)
                # Do not duplicate full-table health/PPP/interface polls.
                if ping:
                    conn.sendall(sentence(measured_ping_command(target)))
                    rows = reader.response()
                    result["ping"] = measured_ping(rows, target)
                    result["ping_reply_records"] = result["ping"]["received"]
                return result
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


# Staged Oracle execution primitive. The deployed read-only controller cannot
# reach this function. A future machine route MUST provide an exact,
# device-scoped, attempt-specific durable claim and authorization callback.
# Never use this as an arbitrary RouterOS API proxy or retry an uncertain write.
def execute_pppoe_sync(r, ip, ca, credential, command, authorize, *,
                       consume_authorization, state_only=True, dial=socket.create_connection,
                       tls_context=ssl.create_default_context, permit_clock=time.monotonic):
    attempted = False
    base = {}
    try:
        if (type(command) is not dict or not callable(authorize)
                or not callable(consume_authorization) or not callable(permit_clock)):
            raise ValueError("explicit command, current claim check and one-shot permit required")
        command = dict(command)
        expected_keys = {"id", "customer_id", "username", "password", "service",
                         "profile", "profile_warning", "enabled", "force_password", "control_version"}
        if set(command) != expected_keys:
            raise ValueError("unsupported command shape")
        for key in ("id", "customer_id"):
            if type(command[key]) is not int or not 1 <= command[key] <= (1 << 53) - 1:
                raise ValueError("invalid command identity")
        version = command["control_version"]
        if version is not None and (type(version) is not int or not 1 <= version <= (1 << 53) - 1):
            raise ValueError("invalid control version")
        base = {"id": command["id"], "control_version": version}
        def field(value, limit, required=False):
            if (not isinstance(value, str) or len(value) > limit or
                    (required and (not value or value.strip() != value)) or
                    any(ord(ch) < 32 or ord(ch) == 127 for ch in value)):
                raise ValueError("invalid command field")
            return value
        username = field(command["username"], 128, True)
        profile = field(command["profile"], 128)
        password = field(command["password"], 1024)
        warning = field(command["profile_warning"], 240)
        enabled, force = command["enabled"], command["force_password"]
        if (command["service"] != "pppoe" or type(enabled) is not bool or
                type(force) is not bool or (force and not password) or type(state_only) is not bool):
            raise ValueError("invalid PPPoE command")
        # The current ERP approval is pppoe_state only. Provisioning, profile
        # and password changes require a separate future capability grant.
        if state_only and (force or password or profile or warning):
            raise ValueError("state-only capability cannot provision or change credentials/profile")
        if r.get("allow_pppoe_changes") is not True:
            raise ValueError("local PPPoE management not enabled")
        serial = expected_serial(r)
        # Public plain API is test-only, even with a source-IP restriction.
        transport, port, _ = connection_plan(
            {**r, "alternate_management_hosts": []}, ip, test_only=False)
        if r.get("access_mode", "private") == "private" and r.get("private_route_confirmed") is not True:
            raise ValueError("protected private path required")
        if not isinstance(credential, tuple) or len(credential) != 2:
            raise ValueError("dedicated management credential required")
        user = field(credential[0], 128, True)
        secret = field(credential[1], 1024)
        if not secret:
            raise ValueError("management credential unavailable")
        context = None
        if transport == "api-ssl":
            if not isinstance(ca, str) or not Path(ca).is_absolute():
                raise ValueError("trusted CA required")
            context = tls_context(cafile=ca)
            context.minimum_version = ssl.TLSVersion.TLSv1_2
            if not context.check_hostname or context.verify_mode != ssl.CERT_REQUIRED:
                raise ValueError("TLS certificate verification required")
        elif ca is not None:
            raise ValueError("unexpected TLS configuration")
        permit_deadline = None

        def check_claim():
            # Current authorization is a non-consuming check, not the
            # one-shot server permit. Check expiry on both sides of the
            # network call so a slow response cannot extend a permit.
            if permit_deadline is not None and permit_clock() >= permit_deadline:
                raise ValueError("management permit expired")
            if authorize() is not True:
                raise ValueError("command authorization changed")
            if permit_deadline is not None and permit_clock() >= permit_deadline:
                raise ValueError("management permit expired")
        check_claim()
        with connect_tcp(ip, dial, port=port) as tcp:
            channel = (context.wrap_socket(tcp, server_hostname=r.get("tls_server_name") or ip)
                       if context is not None else nullcontext(tcp))
            with channel as conn:
                reader = Reader(conn)
                conn.sendall(sentence(("/login", "=name=" + user, "=password=" + secret)))
                reader.response(login=True)
                def read(words):
                    conn.sendall(sentence(words))
                    return reader.response()
                identity = read(IDENTITY)
                if len(identity) != 1 or identity[0].get("serial-number") != serial:
                    raise ValueError("management router identity mismatch")
                # The ERP issues the immutable permit only once, after the
                # authenticated device identity matches. Never retry this
                # callback, even after a timeout or a lost response.
                permit_deadline = permit_clock() + MAX_SECONDS
                if consume_authorization() is not True:
                    raise ValueError("management permit unavailable")
                check_claim()
                def write(words):
                    nonlocal attempted
                    check_claim()
                    attempted = True  # before I/O; lost responses are uncertain
                    conn.sendall(sentence(words))
                    if reader.response():
                        raise ValueError("unexpected mutation response")
                def valid_id(value):
                    return isinstance(value, str) and re.fullmatch(r"\*[0-9A-Fa-f]+", value)
                def lookup():
                    rows = read(("/ppp/secret/print", "=.proplist=.id,name,service,disabled,profile",
                                 "?name=" + username))
                    if len(rows) > 1:
                        raise ValueError("ambiguous PPP secret")
                    if not rows:
                        return None
                    row = rows[0]
                    if (row.get("name") != username or row.get("service") not in ("pppoe", "any") or
                            not valid_id(row.get(".id")) or row.get("disabled") not in ("true", "false", "yes", "no") or
                            not isinstance(row.get("profile"), str)):
                        raise ValueError("invalid PPP secret readback")
                    return row
                def active():
                    rows = read(("/ppp/active/print", "=.proplist=.id,name,service",
                                 "?name=" + username))
                    ids = []
                    for row in rows:
                        if row.get("name") != username or not valid_id(row.get(".id")):
                            raise ValueError("unexpected session identity")
                        if row.get("service") == "pppoe":
                            ids.append(row[".id"])
                    if len(ids) != len(set(ids)):
                        raise ValueError("ambiguous active session")
                    return ids
                desired_disabled = "no" if enabled else "yes"
                initial = lookup()
                if state_only and (initial is None or initial["service"] != "pppoe"):
                    raise ValueError("state-only capability requires existing exact PPPoE secret")
                kick = not enabled
                if initial is None:
                    if not password or not profile:
                        raise ValueError("missing provisioning data")
                    write(("/ppp/secret/add", "=name=" + username, "=password=" + password,
                           "=service=pppoe", "=profile=" + profile, "=disabled=" + desired_disabled))
                else:
                    updates = []
                    if force:
                        updates.append("=password=" + password)
                    if profile and initial["profile"] != profile:
                        updates.append("=profile=" + profile)
                        kick = True
                    if initial["service"] != "pppoe":
                        updates.append("=service=pppoe")
                        kick = True
                    if (initial["disabled"] in ("false", "no")) != enabled:
                        updates.append("=disabled=" + desired_disabled)
                    if updates:
                        write(("/ppp/secret/set", "=.id=" + initial[".id"], *updates))
                final = lookup()
                if (final is None or final["service"] != "pppoe" or
                        (final["disabled"] in ("false", "no")) != enabled or
                        (profile and final["profile"] != profile) or
                        (initial is not None and initial[".id"] != final[".id"])):
                    raise ValueError("PPP secret readback mismatch")
                # An accepted add/set response and metadata readback alone do
                # not prove a new password was stored. Read only the exact
                # target, only after an explicitly authorized password write.
                # Never return or persist the secret. If the RouterOS account
                # cannot read it (e.g. sensitive permission is absent), the
                # mutation is uncertain and must not be automatically replayed.
                if initial is None or force:
                    check_claim()
                    password_rows = read(("/ppp/secret/print", "=.proplist=.id,name,password",
                                          "?name=" + username))
                    if len(password_rows) != 1:
                        raise ValueError("PPP password readback unavailable")
                    password_row = password_rows[0]
                    observed = password_row.get("password")
                    if (password_row.get(".id") != final[".id"] or password_row.get("name") != username
                            or not isinstance(observed, str) or not observed
                            or all(ch in "*•" for ch in observed)
                            or not hmac.compare_digest(observed.encode("utf-8"), password.encode("utf-8"))):
                        raise ValueError("PPP password readback unconfirmed")
                if kick:
                    for session_id in active():
                        # Recheck exact username/session immediately before removal.
                        if session_id not in active():
                            continue
                        write(("/ppp/active/remove", "=.id=" + session_id))
                sessions = active()
                if not enabled and sessions:
                    raise ValueError("disabled PPPoE still active")
                check_claim()
                return {**base, "success": True, "outcome": "verified",
                        "username": username, "service": "pppoe", "profile": final["profile"],
                        "profile_synced": not bool(warning), "profile_warning": warning,
                        "enabled": enabled, "online": bool(sessions), "error": ""}
    except (OSError, ValueError, EOFError, TypeError, KeyError, RuntimeError):
        # No raw RouterOS text, credentials, or customer details in errors.
        return {**base, "success": False,
                "outcome": "write_outcome_unconfirmed" if attempted else "rejected_before_write",
                "error": "Router write outcome unconfirmed; reconcile before retry" if attempted
                         else "Oracle PPPoE command rejected before write"}


def probe_paths(r, primary, ca, ping, measure=False, run=probe):
    transport, _, paths = connection_plan(r, primary)
    if len(paths) > 1:
        if not measure:
            raise ValueError("alternate path requires identity-pinned measured mode")
        measurement_config(r)
    for index, host in enumerate(paths):
        try:
            result = run(r, host, ca, ping, measure)
            if len(paths) > 1:
                result["api_ssl_path_index" if transport == "api-ssl" else "api_path_index"] = index
            return result
        except ConnectUnavailable:
            if index == len(paths) - 1:
                raise
    raise ValueError("no verified configured path")

def sync_endpoint(value):
    if not isinstance(value, str) or not value.startswith("https://") or any(c.isspace() for c in value):
        raise ValueError("explicit ERP HTTPS endpoint required")
    u = urlsplit(value)
    if not u.hostname or u.username is not None or u.password is not None or u.query or u.fragment or u.path != "/api/nms/agent-config":
        raise ValueError("invalid ERP configuration endpoint")
    return u

def strict_json(raw):
    def unique(pairs):
        out = {}
        for k, v in pairs:
            if k in out:
                raise ValueError("duplicate response field")
            out[k] = v
        return out
    def reject(_):
        raise ValueError("nonfinite JSON")
    result = json.loads(raw.decode("utf-8", errors="strict"), object_pairs_hook=unique, parse_constant=reject)
    if not isinstance(result, dict):
        raise ValueError("response object required")
    return result

def sync_request(endpoint, router_id, token, body=None, connect=http.client.HTTPSConnection):
    u = sync_endpoint(endpoint)
    if not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{64}", token):
        raise ValueError("protected Oracle configuration key required")
    path = u.path + "?" + urlencode({"collector": "oracle-router", "router_id": router_id})
    conn = connect(u.hostname, port=u.port or 443, timeout=12)
    try:
        data = json.dumps(body, separators=(",", ":")).encode() if body is not None else None
        conn.request("POST" if data is not None else "GET", path, body=data,
                     headers={"Authorization": "Bearer " + token, "Accept": "application/json", "Content-Type": "application/json"})
        response = conn.getresponse()
        # No redirects or alternate origin, even when a response suggests one.
        if response.status != 200:
            raise ValueError("Oracle configuration/ACK unavailable")
        raw = response.read(16385)
        if len(raw) > 16384:
            raise ValueError("response limit")
        result = strict_json(raw)
        if result.get("success") is not True or type(result.get("router_id")) is not int or result["router_id"] != router_id:
            raise ValueError("Oracle receipt mismatch")
        return result
    finally:
        conn.close()

def enrollment(config):
    if config.get("enabled") is not True or config.get("mode") != "read-only" or config.get("oracle_sync") != "test":
        raise ValueError("explicit enabled read-only Oracle test enrollment required")
    sync_endpoint(config.get("endpoint"))
    interval = config.get("poll_interval_seconds", 60)
    if type(interval) is not int or not 30 <= interval <= 3600:
        raise ValueError("invalid sync interval")
    entries = config.get("routers")
    if not isinstance(entries, list) or not 1 <= len(entries) <= 20:
        raise ValueError("bounded enrollment required")
    selected, ids, tids = [], set(), set()
    for local in entries:
        if not isinstance(local, dict):
            raise ValueError("invalid enrollment")
        if local.get("enabled") is not True:
            continue
        inv, tid = local.get("erp_inventory_router_id"), local.get("telemetry_router_id")
        if any(type(x) is not int or x < 1 for x in (inv, tid)) or inv in ids or tid in tids or local.get("allow_pppoe_changes") is not False:
            raise ValueError("unique router mapping and no PPPoE writes required")
        ids.add(inv)
        tids.add(tid)
        serial = optional_test_serial(local)
        transport = local.get("allowed_transport")
        if transport not in ("api", "api-ssl") or type(local.get("allow_public_dst_nat")) is not bool:
            raise ValueError("explicit transport/public policy required")
        if type(local.get("allow_public_plain_api", False)) is not bool:
            raise ValueError("invalid public plain API policy")
        if transport == "api" and local["allow_public_dst_nat"] and local.get("allow_public_plain_api") is not True:
            raise ValueError("public plaintext API requires explicit local opt-in")
        networks = local.get("private_networks")
        if not isinstance(networks, list) or len(networks) > 32:
            raise ValueError("bounded private CIDR policy required")
        for value in networks:
            n = ipaddress.ip_network(value, strict=True)
            if not any(n.version == allowed.version and n.subnet_of(allowed) for allowed in NETWORKS):
                raise ValueError("private CIDR outside approved address classes")
        if transport == "api-ssl" and (not isinstance(local.get("ca_certificate_path"), str) or not Path(local["ca_certificate_path"]).is_absolute()):
            raise ValueError("local trusted CA required")
        selected.append({**local, "expected_routerboard_serial": serial})
    if not selected:
        raise ValueError("no enabled enrollment")
    return selected, interval

def candidate_for_local(local, grant):
    serial = optional_test_serial(local)
    if (grant.get("router_id") != local["erp_inventory_router_id"] or grant.get("telemetry_router_id") != local["telemetry_router_id"]
            or optional_test_serial(grant) != serial
            or grant.get("transport") != local["allowed_transport"]):
        raise ValueError("local identity or transport mismatch")
    ip = ipaddress.ip_address(grant.get("host"))
    if ip.version != 4:
        raise ValueError("IPv4 required")
    mode = grant.get("access_mode")
    if mode == "dst_nat":
        if local["allow_public_dst_nat"] is not True:
            raise ValueError("local public-path permission missing")
        if grant.get("source_restriction_confirmed") is not True:
            raise ValueError("explicit source restriction required")
    elif mode == "private":
        if grant.get("private_route_confirmed") is not True:
            raise ValueError("explicit protected private route required")
        if not any(ip in ipaddress.ip_network(n) for n in local["private_networks"]):
            raise ValueError("outside locally verified private CIDRs")
    else:
        raise ValueError("invalid path")
    public_plain = mode == "dst_nat" and grant["transport"] == "api"
    if public_plain and (local.get("allow_public_plain_api") is not True
                         or grant.get("public_plain_api_confirmed") is not True
                         or grant.get("source_restriction_confirmed") is not True):
        raise ValueError("missing public plain API authorization")
    r = {**local, "expected_routerboard_serial": serial, "transport": grant["transport"], "management_host": str(ip), "port": grant["port"], "access_mode": mode,
         "private_route_confirmed": mode == "private" and grant.get("private_route_confirmed") is True,
         "source_restriction_confirmed": mode == "dst_nat" and grant.get("source_restriction_confirmed") is True,
         "alternate_management_hosts": []}
    if public_plain:
        r["public_plain_api_confirmed"] = True
    connection_plan(r, str(ip), test_only=True)
    c = grant.get("credential")
    if not isinstance(c, dict) or any(not isinstance(c.get(k), str) or not 1 <= len(c[k]) <= limit or any(ord(ch)<32 or ord(ch)==127 for ch in c[k]) for k,limit in (("username",128),("password",256))):
        raise ValueError("invalid read-only credential")
    return r, str(ip), local.get("ca_certificate_path") if r["transport"] == "api-ssl" else None, (c["username"],c["password"])

def oracle_test_mapping_matches(value, inv, tid):
    # Match the native HTTPS receipt contract even for injected transports.
    # Python numeric equality must not coerce JSON floats or booleans to IDs.
    return (type(value) is dict and value.get("success") is True
            and all(type(n) is int and 1 <= n <= 9007199254740991 for n in (inv, tid))
            and type(value.get("router_id")) is int and value["router_id"] == inv
            and type(value.get("telemetry_router_id")) is int and value["telemetry_router_id"] == tid)


def sync_test_once(endpoint, local, token, request=sync_request, run=probe):
    inv = local["erp_inventory_router_id"]
    grant = request(endpoint, inv, token)
    if not oracle_test_mapping_matches(grant, inv, local["telemetry_router_id"]):
        raise ValueError("invalid Oracle candidate receipt")
    revision = grant.get("revision")
    if (not isinstance(revision, str) or not re.fullmatch(r"[0-9a-f]{64}", revision)
            or grant.get("result") not in ("pending","passed","failed")
            or grant.get("collection_active") is not False or grant.get("erp_ingest_verified") is not False):
        raise ValueError("invalid Oracle candidate receipt")
    if grant["result"] != "pending":
        return {"router_id":inv,"result":grant["result"],"reason":grant.get("reason")}
    reason = "local_policy_rejected"
    try:
        r, ip, ca, credential = candidate_for_local(local, grant)
    except (ValueError, TypeError, KeyError):
        pass
    else:
        try:
            result = run(r, ip, ca, False, credential=credential, test_only=True)
            verified = (result.get("resource_verified") is True
                        and (optional_test_serial(r) is None or result.get("identity_verified") is True))
            reason = "verified" if verified else "api_identity_or_resource_failed"
        except ConnectUnavailable:
            reason = "tcp_unreachable"
        except ssl.SSLError:
            reason = "tls_verification_failed"
        except RouterTestPhaseError as failure:
            reason = failure.reason
        except (OSError, ValueError, EOFError, TypeError, KeyError):
            reason = "api_identity_or_resource_failed"
    outcome = "passed" if reason == "verified" else "failed"
    ack = request(endpoint, inv, token, {"revision":revision,"result":outcome,"reason":reason})
    if (not oracle_test_mapping_matches(ack, inv, local["telemetry_router_id"])
            or ack.get("revision") != revision or ack.get("result") != outcome or ack.get("reason") != reason
            or ack.get("collection_active") is not False or ack.get("erp_ingest_verified") is not False):
        raise ValueError("Oracle test ACK mismatch")
    return {"router_id":inv,"result":outcome,"reason":reason}

def sync_self_test():
    endpoint="https://erp.example.net:8443/api/nms/agent-config"
    local={"enabled":True,"erp_inventory_router_id":7,"telemetry_router_id":8,"expected_routerboard_serial":"TEST-SERIAL",
           "allowed_transport":"api-ssl","allow_public_dst_nat":True,"private_networks":["10.1.0.0/24"],
           "allow_pppoe_changes":False,"ca_certificate_path":"/fixture/ca.pem","tls_server_name":"router.example.net"}
    config={"enabled":True,"mode":"read-only","oracle_sync":"test","endpoint":endpoint,"routers":[local]}
    assert enrollment(config)[0] == [local]
    for value in (None, "", " \t "):
        unpinned = {**local, "expected_routerboard_serial": value}
        assert enrollment({**config, "routers": [unpinned]})[0][0]["expected_routerboard_serial"] is None
    missing = {k:v for k,v in local.items() if k != "expected_routerboard_serial"}
    assert enrollment({**config, "routers": [missing]})[0][0]["expected_routerboard_serial"] is None
    assert optional_test_serial({"expected_routerboard_serial":" TEST-SERIAL "}) == "TEST-SERIAL"
    for value in (False, 12, [], "AB", "A"*65, "bad/serial", "BAD\nSERIAL"):
        try:
            enrollment({**config, "routers": [{**local, "expected_routerboard_serial": value}]})
        except ValueError:
            pass
        else:
            raise AssertionError("malformed optional serial accepted")
    for invalid in ({**config,"enabled":False},{**config,"endpoint":"http://erp.example.net/api/nms/agent-config"},
                    {**config,"endpoint":endpoint+"?x=1"},{**config,"routers":[{**local,"private_networks":["0.0.0.0/0"]}]}):
        try:
            enrollment(invalid)
        except ValueError:
            pass
        else:
            raise AssertionError("unsafe enrollment accepted")
    token="a"*64
    grant={"success":True,"router_id":7,"telemetry_router_id":8,"revision":"b"*64,"result":"pending",
           "collection_active":False,"erp_ingest_verified":False,"host":"8.8.8.8","port":2208,"access_mode":"dst_nat",
           "transport":"api-ssl","source_restriction_confirmed":True,"expected_routerboard_serial":"TEST-SERIAL","credential":{"username":"fixture-user","password":"fixture-password"}}
    calls=[]
    def request(url, inv, key, body=None):
        assert (url,inv,key)==(endpoint,7,token)
        calls.append(body)
        return grant if body is None else {**grant,**body}
    def run(r, ip, ca, ping, *, credential, test_only):
        assert ip==grant["host"] and r["port"]==grant["port"] and ca=="/fixture/ca.pem"
        assert not ping and test_only and credential==("fixture-user","fixture-password")
        return {"resource_verified":True,"identity_verified":True}
    assert sync_test_once(endpoint,local,token,request,run)["result"]=="passed"
    assert calls[-1]=={"revision":"b"*64,"result":"passed","reason":"verified"}
    # A transport may return the right numeric value with the wrong JSON type,
    # or a failed response carrying an otherwise matching terminal result.
    for changed in ({"router_id":7.0}, {"telemetry_router_id":8.0}, {"router_id":True},
                    {"telemetry_router_id":True}, {"success":False}, {"success":1},
                    {"router_id":"7"}, {"telemetry_router_id":None}):
        def bad_grant(url, inv, key, body=None):
            assert body is None, "invalid grant must not be ACKed"
            return {**grant, **changed}
        def no_dial(*args, **kwargs):
            raise AssertionError("invalid grant must not dial")
        try:
            sync_test_once(endpoint,local,token,bad_grant,no_dial)
        except ValueError as exc:
            assert str(exc)=="invalid Oracle candidate receipt"
        else:
            raise AssertionError("invalid grant mapping accepted")
        def bad_ack(url, inv, key, body=None):
            return grant if body is None else {**grant, **body, **changed}
        try:
            sync_test_once(endpoint,local,token,bad_ack,run)
        except ValueError as exc:
            assert str(exc)=="Oracle test ACK mismatch"
        else:
            raise AssertionError("invalid test ACK mapping accepted")
    def resource_only(*args, **kwargs):
        return {"resource_verified":True,"identity_verified":False}
    assert sync_test_once(endpoint,local,token,request,resource_only)["reason"]=="api_identity_or_resource_failed"
    for phase in ("api_login_failed", "api_identity_failed", "api_resource_failed"):
        def phase_failure(*args, **kwargs):
            raise RouterTestPhaseError(phase)
        assert sync_test_once(endpoint,local,token,request,phase_failure)["reason"]==phase
        assert calls[-1]=={"revision":"b"*64,"result":"failed","reason":phase}
    # A changed public IP/port comes from the ERP, not the enrollment file.
    grant.update(host="1.1.1.1",port=3329,revision="c"*64)
    assert sync_test_once(endpoint,local,token,request,run)["result"]=="passed"
    assert calls[-1]["revision"]=="c"*64
    def forbidden(*args,**kwargs):
        raise AssertionError("unexpected device connection")
    for wrong in ({**local,"allow_public_dst_nat":False},{**local,"allowed_transport":"api"},
                  {**local,"expected_routerboard_serial":"OTHER"},{**local,"expected_routerboard_serial":None}):
        assert sync_test_once(endpoint,wrong,token,request,forbidden)["reason"]=="local_policy_rejected"
    grant.pop("source_restriction_confirmed")
    grant.update(host="10.2.0.1",access_mode="private",private_route_confirmed=True)
    assert sync_test_once(endpoint,local,token,request,forbidden)["reason"]=="local_policy_rejected"
    grant.update(host="10.1.0.2")
    assert sync_test_once(endpoint,local,token,request,run)["result"]=="passed"
    grant.update(result="passed",reason="verified")
    assert sync_test_once(endpoint,local,token,request,forbidden)["result"]=="passed" and calls[-1] is None
    class Reply:
        status=200
        def read(self,n):
            assert n==16385
            return json.dumps(grant).encode()
    class Connection:
        def __init__(self,host,port,timeout):
            assert (host,port,timeout)==("erp.example.net",8443,12)
        def request(self,method,path,body,headers):
            assert method=="GET" and path=="/api/nms/agent-config?collector=oracle-router&router_id=7"
            assert headers["Authorization"]=="Bearer "+token and body is None
        def getresponse(self):return Reply()
        def close(self):pass
    assert sync_request(endpoint,7,token,connect=Connection)["result"]=="passed"
    # A private API connection may omit the serial in both local policy and ERP.
    plain_local={**missing,"allowed_transport":"api","allow_public_dst_nat":False,"ca_certificate_path":None}
    plain_local.pop("tls_server_name")
    plain_grant={**grant,"result":"pending","transport":"api","port":8728,"expected_routerboard_serial":None}
    def plain_request(url, inv, key, body=None):
        assert (url,inv,key)==(endpoint,7,token)
        calls.append(body)
        return plain_grant if body is None else {**plain_grant,**body}
    assert sync_test_once(endpoint,plain_local,token,plain_request,resource_only)["result"]=="passed"
    assert calls[-1]=={"revision":"c"*64,"result":"passed","reason":"verified"}
    for value in ("TEST-SERIAL", "bad/serial", False):
        plain_grant["expected_routerboard_serial"]=value
        assert sync_test_once(endpoint,plain_local,token,plain_request,forbidden)["reason"]=="local_policy_rejected"
    plain_grant.pop("expected_routerboard_serial")
    assert sync_test_once(endpoint,{**plain_local,"expected_routerboard_serial":"TEST-SERIAL"},token,plain_request,forbidden)["reason"]=="local_policy_rejected"
    assert sync_test_once(endpoint,plain_local,token,plain_request,resource_only)["result"]=="passed"
    assert sync_test_once(endpoint,plain_local,token,plain_request,lambda *a,**k:{"resource_verified":False})["result"]=="failed"
    sync_probe_self_test()
    print("Oracle router dynamic IP/port, optional serial, local enrollment and exact ACK synthetic checks passed")

def sync_probe_self_test():
    # Real binary request/response framing with in-memory sockets; no device dial.
    done=sentence(("!done",))
    resource=sentence(("!re","=cpu-load=20","=free-memory=1000","=total-memory=2000"))+done
    login=sentence(("/login","=name=fixture-user","=password=fixture-password"))
    for transport in ("api","api-ssl"):
        host="10.1.0.2" if transport=="api" else "8.8.8.8"
        ca=None if transport=="api" else "/fixture/ca.pem"
        router={"erp_inventory_router_id":7,"telemetry_router_id":8,"transport":transport,"port":2208,
                "access_mode":"private" if transport=="api" else "dst_nat",
                "private_route_confirmed":True,"source_restriction_confirmed":True}
        if transport=="api-ssl":router["tls_server_name"]="router.example.net"
        events=[]
        class FakeSocket:
            def __init__(self):self.incoming=io.BytesIO(incoming)
            def __enter__(self):return self
            def __exit__(self,*args):return False
            def settimeout(self,seconds):pass
            def recv(self,n):return self.incoming.read(n)
            def sendall(self,data):events.append(("send",data))
        def dial(address,timeout):
            assert address==(host,2208) and timeout==8
            events.append(("dial",address))
            return FakeSocket()
        class FakeTLS:
            check_hostname=True
            verify_mode=ssl.CERT_REQUIRED
            def wrap_socket(self,tcp,server_hostname):
                assert server_hostname=="router.example.net"
                return tcp
        def tls(cafile):
            assert cafile=="/fixture/ca.pem"
            return FakeTLS()
        def run(item, **kwargs):
            return probe(item,host,ca,False,dial=dial,tls_context=tls,
                         credential=("fixture-user","fixture-password"),**kwargs)
        for serial in (None,"TEST-SERIAL"):
            events.clear()
            incoming=done+(sentence(("!re","=serial-number=TEST-SERIAL"))+done if serial else b"")+resource
            observed=run({**router,"expected_routerboard_serial":serial},test_only=True)
            assert observed["api_authenticated"] and observed["resource_verified"]
            assert observed["identity_verified"] is (serial is not None)
            assert [value for event,value in events if event=="send"] == [login]+([sentence(IDENTITY)] if serial else [])+[sentence(RESOURCE)]
            assert "fixture-password" not in json.dumps(observed)
        # A provided pin still stops before reading resources when it mismatches.
        # Classify each phase, including malformed or rejected login; never copy
        # the router's error text or credentials into an ERP receipt.
        for response, serial, phase, sent in (
                (sentence(("!trap","=message=PRIVATE-REMOTE-DETAIL"))+done, None,
                 "api_login_failed", [login]),
                (b"", None, "api_login_failed", [login]),
                (done+sentence(("!re","=serial-number=OTHER"))+done+resource,
                 "TEST-SERIAL", "api_identity_failed", [login,sentence(IDENTITY)]),
                (done+done, None, "api_resource_failed", [login,sentence(RESOURCE)]),
                (done+sentence(("!trap","=message=PRIVATE-REMOTE-DETAIL"))+done,
                 None, "api_resource_failed", [login,sentence(RESOURCE)])):
            events.clear()
            incoming=response
            try:
                run({**router,"expected_routerboard_serial":serial},test_only=True)
            except RouterTestPhaseError as failure:
                assert str(failure)==phase and failure.reason==phase
                assert [value for event,value in events if event=="send"]==sent
            else:
                raise AssertionError("failed test phase accepted")
        # A JSON field cannot relax legacy probe requirements or path policy.
        for item, options in (({**router,"test_only":True},{}),
                              ({**router,"expected_routerboard_serial":"bad/serial"},{"test_only":True}),
                              ({**router,"private_route_confirmed":False,"source_restriction_confirmed":False},{"test_only":True}),
                              ({**router,"transport":"api","access_mode":"dst_nat"},{"test_only":True})):
            events.clear()
            try:run(item,**options)
            except ValueError:assert not events
            else:raise AssertionError("test mode bypassed a required policy")

def self_test():
    for n in (0, 1, 127, 128, 16383, 16384, 65536):
        word = b"x" * n
        assert Reader(io.BytesIO(encode_length(n) + word)).word() == ("x" * n if n else None)
    assert Reader(io.BytesIO(sentence(("!re", "=name=PRIVATE")) + sentence(("!done",)))).response() == [{"name": "PRIVATE"}]
    # Duplicate attributes must never let a second serial, counter, service
    # or ping field override the first. '=' inside a value remains legitimate.
    done = sentence(("!done",))
    assert Reader(io.BytesIO(sentence(("!re", "=name=test=port")) + done)).response() == [{"name": "test=port"}]
    for key, first, second in (
            ("serial-number", "OTHER", "TEST-SERIAL"), ("rx-byte", "999", "1600"),
            ("service", "pptp", "pppoe"), ("seq", "9", "0"),
            ("cpu-load", "99", "20")):
        try:
            Reader(io.BytesIO(sentence(("!re", f"={key}={first}", f"={key}={second}")) + done)).response()
        except ValueError:
            pass
        else:
            raise AssertionError("ambiguous metric field accepted")
    for bad_login in (sentence(("!empty",)) + done, sentence(("!done", "=ret=challenge"))):
        try:
            Reader(io.BytesIO(bad_login)).response(login=True)
        except ValueError:
            pass
        else:
            raise AssertionError("unexpected login response accepted")
    for bad in (sentence(("!trap", "=message=PRIVATE")), b"\xff", b"\x05x",
                sentence(("!re", "=bad")) + done, sentence(("!re", "==value")) + done,
                sentence(("!empty", "=message=unexpected")) + done):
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
    router = {"expected_routerboard_serial": "TEST-SERIAL", "bandwidth_interface": "test uplink",
              "read_router_health": True, "read_pppoe_active": True, "read_interface_traffic": True}
    def fixture(*, serial="TEST-SERIAL", second_rx="1600", second_id="*A",
                ppp_service="pppoe", second_name="test uplink", running="true",
                timing=(0, 0.1, 3.0, 3.1)):
        commands = []
        samples = iter([{"rx-byte": "1000", "tx-byte": "2000", ".id": "*A",
                         "running": "true", "name": "test uplink"},
                        {"rx-byte": second_rx, "tx-byte": "2300", ".id": second_id,
                         "running": running, "name": second_name}])
        times = iter(timing)
        def request(cmd):
            commands.append(cmd)
            if cmd == IDENTITY:
                return [{"serial-number": serial}]
            if cmd == RESOURCE:
                return [{"cpu-load": "20", "free-memory": "1000", "total-memory": "2000"}]
            if cmd == PPPOE_ONLY:
                return [{".id": "*1", "service": ppp_service}]
            assert cmd == interface_query("test uplink")
            return [next(samples)]
        return commands, lambda: measured_metrics(router, request, pause=lambda n: None, clock=lambda: next(times))
    commands, read = fixture()
    measured = read()
    assert measured == {"cpu_load_percent": 20, "memory_total_bytes": 2000,
                        "memory_free_bytes": 1000, "active_pppoe_sessions": 1,
                        "rx_bps": 1600, "tx_bps": 800, "sample_seconds": 3.0}
    assert commands == [IDENTITY, RESOURCE, PPPOE_ONLY, interface_query("test uplink"), interface_query("test uplink")]
    assert "TEST-SERIAL" not in json.dumps(measured) and "test uplink" not in json.dumps(measured)
    for bad in ({"serial": "OTHER"}, {"second_rx": "999"}, {"second_id": "*B"},
                {"ppp_service": "pptp"}, {"second_name": "other"}, {"running": "false"},
                {"second_rx": "18446744073709551616"}, {"timing": (0, 3, 4, 4.1)}):
        commands, read = fixture(**bad)
        try:
            read()
        except ValueError:
            if "serial" in bad:
                assert commands == [IDENTITY]
        else:
            raise AssertionError("invalid metric sample accepted")
    assert pppoe_count([]) == 0
    for rows in ([{".id": "*1", "service": "pppoe"}]*2, [{"service": "pppoe"}]):
        try:
            pppoe_count(rows)
        except ValueError:
            pass
        else:
            raise AssertionError("invalid PPPoE count")
    for value, expected in (("0ms", 0), ("453us", 453), ("1ms45us", 1045),
                            ("1s2ms3us", 1002003), ("00:00:00.001045", 1045)):
        assert ping_duration_us(value) == expected
    for value in ("", "1", "-1ms", "1ns", "NaN", "11s", "00:00:99", None):
        try:
            ping_duration_us(value)
        except ValueError:
            pass
        else:
            raise AssertionError("invalid ping duration accepted")
    replies = [
        {"seq": "0", "host": "1.1.1.1", "time": "453us", "sent": "1", "received": "1"},
        {"seq": "1", "host": "1.1.1.1", "status": "timeout", "sent": "2", "received": "1"},
        {"seq": "2", "host": "1.1.1.1", "time": "1ms45us", "sent": "3", "received": "2"},
    ]
    assert measured_ping(replies) == {"target": "1.1.1.1", "sent": 3, "received": 2,
                                      "packet_loss_percent": 33.33, "min_rtt_us": 453,
                                      "avg_rtt_us": 749.0, "max_rtt_us": 1045}
    # An approved dynamic target changes both the exact wire command and
    # the reply identity. Legacy diagnostic calls keep their prior behavior.
    dynamic = "192.0.2.9"
    assert measured_ping_command(dynamic) == ("/ping", "=address=" + dynamic, "=count=3", "=interval=1s")
    assert measured_ping_command("1.1.1.1") == PING
    dynamic_replies = [{**row, "host": dynamic} for row in replies]
    assert measured_ping(dynamic_replies, dynamic) == {**measured_ping(replies), "target": dynamic}
    for bad in ("127.0.0.1", "224.0.0.1", "192.0.02.9", "192.0.2.256", "192.0.2.9\n", "example.test", None):
        try:
            measured_ping_command(bad)
        except ValueError:
            pass
        else:
            raise AssertionError("invalid ping command target accepted")
    try:
        measured_ping(replies, dynamic)
    except ValueError:
        pass
    else:
        raise AssertionError("wrong ping reply identity accepted")
    lost = measured_ping([{"seq": str(i), "status": "timeout"} for i in range(3)])
    assert lost["received"] == 0 and lost["packet_loss_percent"] == 100
    assert all(lost[k] is None for k in ("min_rtt_us", "avg_rtt_us", "max_rtt_us"))
    for invalid in (replies[:2], [replies[0]]*3,
                    [{**replies[0], "host": "OTHER"}, *replies[1:]],
                    [replies[0], {**replies[1], "time": "1ms"}, replies[2]],
                    [replies[0], replies[1], {**replies[2], "received": "3"}],
                    [replies[0], replies[1], {**replies[2], "status": "unreachable"}]):
        try:
            measured_ping(invalid)
        except ValueError:
            pass
        else:
            raise AssertionError("invalid ping observation accepted")
    # Offline alternate-path fixtures: only a TCP dial failure may move
    # to the other explicitly authorized path; identity/TLS/auth errors
    # and incomplete measurements are terminal.
    alternate = {**router, "alternate_management_hosts": ["10.1.0.2"]}
    assert private_paths(alternate, "10.1.0.1") == ["10.1.0.1", "10.1.0.2"]
    for bad in (["8.8.8.8"], ["10.1.0.1"], ["10.1.0.2", "10.1.0.3"],
                "10.1.0.2", ["not-an-ip"], ["fc00::1%eth0"]):
        try:
            private_paths({**router, "alternate_management_hosts": bad}, "10.1.0.1")
        except ValueError:
            pass
        else:
            raise AssertionError("invalid alternate path accepted")
    def denied_dial(*args, **kwargs):
        raise ConnectionRefusedError(errno.ECONNREFUSED, "PRIVATE")
    try:
        connect_tcp("10.1.0.1", denied_dial)
    except ConnectUnavailable:
        pass
    else:
        raise AssertionError("TCP refusal not classified")
    calls = []
    def fake(r, host, ca, ping, measure):
        calls.append(host)
        if host == "10.1.0.1":
            raise ConnectUnavailable("fixture")
        return {"measured": {"active_pppoe_sessions": 1}}
    assert probe_paths(alternate, "10.1.0.1", "test CA", False, True, fake) == {
        "measured": {"active_pppoe_sessions": 1}, "api_ssl_path_index": 1}
    assert calls == ["10.1.0.1", "10.1.0.2"]
    for terminal in (ssl.SSLError("TLS"), ValueError("identity mismatch"),
                     EOFError("incomplete"), TimeoutError("after login")):
        calls.clear()
        def fail(r, host, ca, ping, measure):
            calls.append(host)
            raise terminal
        try:
            probe_paths(alternate, "10.1.0.1", "test CA", False, True, fail)
        except type(terminal):
            assert calls == ["10.1.0.1"]
        else:
            raise AssertionError("unexpected fallback")
    calls.clear()
    try:
        probe_paths(alternate, "10.1.0.1", "test CA", False, False, fake)
    except ValueError:
        assert not calls
    else:
        raise AssertionError("unverified fallback enabled")
    assert probe_paths(router, "10.1.0.2", "test CA", False, False, fake) == {
        "measured": {"active_pppoe_sessions": 1}}
    # Offline transport fixtures: no real address is dialed. The caller supplies
    # an explicit private route confirmation; a global public path cannot use API.
    local = {**router, "enabled": True, "erp_inventory_router_id": 1,
             "telemetry_router_id": 2, "management_host": "10.1.0.1",
             "allow_pppoe_changes": False, "username_env": "JUPITER_TEST_USER",
             "password_env": "JUPITER_TEST_PASSWORD", "read_pppoe_active": False,
             "read_interface_traffic": False}
    plain = {**local, "port": 8728, "private_route_confirmed": True}
    tls = {**local, "port": 2208, "ca_certificate_path": "/fixture/ca.pem"}
    public = {**tls, "management_host": "8.8.8.8", "access_mode": "dst_nat",
              "source_restriction_confirmed": True, "tls_server_name": "router.example.com"}
    def config(transport, item):
        return {"enabled": True, "mode": "read-only", "transport": transport,
                "tls_verify": transport == "api-ssl", "routers": [item]}
    for transport, item in (("api", plain), ("api-ssl", tls), ("api-ssl", public)):
        item_checked, host, ca = validate(config(transport, item))[0]
        assert connection_plan(item_checked, host)[1] == item["port"]
        assert item_checked["transport"] == transport
    for transport, item in (
            ("api", {**plain, "management_host": "8.8.8.8"}),
            ("api", {**plain, "private_route_confirmed": False}),
            ("api", {**plain, "access_mode": "dst_nat", "management_host": "8.8.8.8",
                     "source_restriction_confirmed": True}),
            ("api", {**plain, "expected_routerboard_serial": None}),
            ("api-ssl", {**public, "source_restriction_confirmed": False}),
            ("api-ssl", {**public, "alternate_management_hosts": ["10.1.0.2"]}),
            ("api-ssl", {**public, "tls_server_name": "bad/name"}),
            ("api-ssl", {**public, "expected_routerboard_serial": None}),
            ("api-ssl", {**tls, "port": True}),
            ("api-ssl", {**tls, "port": 65536})):
        try:
            validate(config(transport, item))
        except ValueError:
            pass
        else:
            raise AssertionError("unsafe transport configuration accepted")
    for transport, item in (("api", plain), ("api-ssl", public)):
        checked_item, host, ca = validate(config(transport, item))[0]
        incoming = (sentence(("!done",)) +
                    sentence(("!re", "=serial-number=TEST-SERIAL")) + done +
                    sentence(("!re", "=uptime=1d")) + done)
        events = []
        class FakeSocket:
            def __init__(self):
                self.incoming = io.BytesIO(incoming)
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
            def settimeout(self, seconds):
                pass
            def recv(self, n):
                return self.incoming.read(n)
            def sendall(self, data):
                events.append(("send", data))
        def fake_dial(address, timeout):
            assert address == (host, item["port"]) and timeout == 8
            events.append(("dial", address))
            return FakeSocket()
        class FakeContext:
            check_hostname = True
            verify_mode = ssl.CERT_REQUIRED
            def wrap_socket(self, tcp, server_hostname):
                assert server_hostname == "router.example.com"
                events.append(("tls", server_hostname))
                return tcp
        def fake_tls(cafile):
            assert transport == "api-ssl" and cafile == "/fixture/ca.pem"
            return FakeContext()
        with patch.dict(os.environ, {"JUPITER_TEST_USER": "fixture-user",
                                     "JUPITER_TEST_PASSWORD": "fixture-password"}):
            observed = probe(checked_item, host, ca, False, dial=fake_dial, tls_context=fake_tls)
        assert observed["api_authenticated"] and observed["api_ssl_authenticated"] == (transport == "api-ssl")
        assert observed["health_records"] == 1 and observed["erp_ingest_verified"] is False
        assert len([event for event in events if event[0] == "tls"]) == (transport == "api-ssl")
        sent = [data for event, data in events if event == "send"]
        assert sent == [sentence(("/login", "=name=fixture-user", "=password=fixture-password")),
                        sentence(IDENTITY), sentence(RESOURCE)]
        assert "fixture-password" not in json.dumps(observed)
        incoming = sentence(("!done",)) + sentence(("!re", "=serial-number=OTHER")) + done
        events.clear()
        with patch.dict(os.environ, {"JUPITER_TEST_USER": "fixture-user",
                                     "JUPITER_TEST_PASSWORD": "fixture-password"}):
            try:
                probe(checked_item, host, ca, False, dial=fake_dial, tls_context=fake_tls)
            except ValueError:
                assert len([e for e in events if e[0] == "send"]) == 2
            else:
                raise AssertionError("wrong RouterBOARD accepted")
    print("Oracle API/API-SSL offline framing, measured metric/ping and private failover checks passed")

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--config")
    p.add_argument("--probe", action="store_true")
    p.add_argument("--measure", action="store_true", help="explicitly measure aggregate PPPoE/health and one identity-pinned interface")
    p.add_argument("--ping", action="store_true", help="explicitly request three router-originated pings to 1.1.1.1")
    p.add_argument("--self-test", action="store_true")
    p.add_argument("--sync-test", action="store_true", help="read-only ERP candidate test using one-time local enrollment")
    p.add_argument("--watch", action="store_true", help="poll approved ERP test candidates at configured interval")
    args = p.parse_args()
    if args.self_test and not (args.config or args.probe or args.ping or args.measure or args.sync_test or args.watch):
        self_test()
        sync_self_test()
        return
    if args.sync_test:
        if not args.config or args.probe or args.measure or args.ping or args.self_test:
            p.error("choose --config with --sync-test [--watch]")
        try:
            path=Path(args.config)
            if not path.is_file() or path.stat().st_mode & 0o077:
                raise ValueError("private enrollment required")
            config=json.loads(path.read_text())
            selected, interval=enrollment(config)
            token=os.environ.get("JUPITER_ORACLE_CONFIG_TOKEN","")
            if not re.fullmatch(r"[0-9a-f]{64}",token):
                raise ValueError("protected Oracle key required")
        except (OSError, ValueError, TypeError, KeyError):
            print("Invalid or disabled Oracle router test enrollment",file=sys.stderr)
            sys.exit(2)
        while True:
            failed=False
            for local in selected:
                try:
                    print(json.dumps(sync_test_once(config["endpoint"],local,token)),flush=True)
                except (OSError,ValueError,TypeError,KeyError,http.client.HTTPException):
                    print(json.dumps({"router_id":local["erp_inventory_router_id"],"result":"sync_unavailable"}),flush=True)
                    failed=True
            if not args.watch:
                if failed:
                    sys.exit(2)
                return
            time.sleep(interval)
    if args.watch:
        p.error("--watch requires --sync-test")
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
        for r, ip, _ in checked:
            if len(connection_plan(r, ip)[2]) > 1 and not args.measure:
                raise ValueError("alternate path requires measured mode")
            if args.measure:
                measurement_config(r)
    except (OSError, ValueError, TypeError, KeyError):
        print("Invalid read-only API/API-SSL configuration", file=sys.stderr)
        sys.exit(2)
    failed = False
    for r, ip, ca in checked:
        try:
            print(json.dumps(probe_paths(r, ip, ca, args.ping, args.measure)))
        except (OSError, ValueError, EOFError):
            # Never print remote error strings, addresses or auth details.
            print(json.dumps({"inventory_router_id": r["erp_inventory_router_id"],
                              "probe": "failed_or_incomplete"}))
            failed = True
    if failed:
        sys.exit(2)

if __name__ == "__main__":
    main()

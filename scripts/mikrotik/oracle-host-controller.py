#!/usr/bin/env python3
"""One unprivileged ERP host cycle: discover authorized RouterOS connection tests.

The installed host policy is the network boundary. Device credentials are used
only in memory by the existing read-only probe; this does not enable monitoring.
"""
import argparse
import http.client
import hashlib
import fcntl
import math
import secrets
from contextlib import contextmanager
from datetime import datetime, timezone
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import re
import ssl
import stat
import struct
import sys
from urllib.parse import urlencode

CAPABILITIES = ["router-api-test"]
MAX_ROUTERS = 1000
ROOT_UID = 0
STATE_ROOT = Path("/var/lib/jupiterbd-oracle-host")
PRIVATE_STATE_ROOT = Path("/var/lib/private/jupiterbd-oracle-host")
MEASUREMENT_LIMIT = 8192
MAX_UNCONFIRMED_MEASUREMENTS = 1000


# systemd v255 LoadCredential may keep root ownership and grant the service
# UID ACL_READ; the POSIX ACL mask then appears as group-read in st_mode.
# Launcher and independently executed bundle controller both enforce this
# boundary. Never accept arbitrary group-readable local policy files.
def private_credential_mode(path, info, fd):
    mode = stat.S_IMODE(info.st_mode)
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 16384:
        return False
    if mode in (0o400, 0o600):
        return info.st_uid == ROOT_UID
    directory = Path("/run/credentials/jupiterbd-oracle-host.service")
    uid = os.geteuid()
    if (mode != 0o440 or info.st_uid != 0 or uid == 0
            or path != directory / "host.json"
            or os.environ.get("CREDENTIALS_DIRECTORY") != str(directory)):
        return False
    # Linux POSIX ACL xattr: version 2, little-endian tag/permissions/id.
    # Only root and this exact named service UID can read; group object
    # and other must have no access, and no extra named entries are allowed.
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


def read_host_policy(path):
    # Open once, refuse symlinks/special files, and validate/read the same fd.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        if not private_credential_mode(path, os.fstat(fd), fd):
            raise ValueError("private host policy required")
        with os.fdopen(fd, "rb", closefd=False) as handle:
            raw = handle.read(16385)
        if not 0 < len(raw) <= 16384:
            raise ValueError("private host policy required")
        return raw
    finally:
        os.close(fd)


def load_probe():
    source = Path(__file__).with_name("oracle-api-ssl-probe.py")
    spec = importlib.util.spec_from_file_location("oracle_read_only_probe", source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def policy(value, probe):
    if (not isinstance(value, dict) or value.get("schema") != 1
            or value.get("mode") != "read-only" or value.get("allow_pppoe_changes") is not False
            or type(value.get("allow_public_api_ssl")) is not bool
            or type(value.get("allow_public_plain_api", False)) is not bool
            or type(value.get("allow_router_collection", False)) is not bool):
        raise ValueError("invalid host policy")
    probe.sync_endpoint(value.get("endpoint"))
    networks = value.get("private_networks")
    if not isinstance(networks, list) or not 1 <= len(networks) <= 32:
        raise ValueError("invalid private network policy")
    for item in networks:
        network = ipaddress.ip_network(item, strict=True)
        if network.version != 4 or not any(network.version == n.version and network.subnet_of(n) for n in probe.NETWORKS):
            raise ValueError("outside approved private address classes")
    ca = value.get("ca_certificate_path")
    if not isinstance(ca, str) or not Path(ca).is_absolute() or any(c in ca for c in "\r\n\0"):
        raise ValueError("invalid system trust store")
    interval = value.get("poll_interval_seconds", 60)
    if type(interval) is not int or not 30 <= interval <= 3600:
        raise ValueError("invalid polling interval")
    return value


def host_request(endpoint, token, query, probe, connect=http.client.HTTPSConnection):
    url = probe.sync_endpoint(endpoint)
    if not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{64}", token):
        raise ValueError("protected Oracle key required")
    conn = connect(url.hostname, port=url.port or 443, timeout=12)
    try:
        conn.request("GET", url.path + "?" + urlencode({"collector": "oracle-router", **query}),
                     headers={"Authorization": "Bearer " + token, "Accept": "application/json"})
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError("host manifest unavailable")
        raw = response.read(131073)
        if len(raw) > 131072:
            raise ValueError("host manifest too large")
        result = probe.strict_json(raw)
        if (result.get("success") is not True or result.get("collection_active") is not False
                or result.get("erp_ingest_verified") is not False):
            raise ValueError("invalid host manifest")
        return result
    finally:
        conn.close()


def local_for_grant(config, grant, probe):
    inv, tid = grant.get("router_id"), grant.get("telemetry_router_id")
    if any(type(n) is not int or not 1 <= n <= 9007199254740991 for n in (inv, tid)):
        raise ValueError("invalid mapping")
    transport, access = grant.get("transport"), grant.get("access_mode")
    if transport not in ("api", "api-ssl") or access not in ("private", "dst_nat"):
        raise ValueError("unsupported transport")
    public_plain = access == "dst_nat" and transport == "api"
    if access == "dst_nat":
        if transport == "api-ssl" and config["allow_public_api_ssl"] is not True:
            raise ValueError("public TLS path rejected by host policy")
        if public_plain and (config.get("allow_public_plain_api") is not True
                             or grant.get("public_plain_api_confirmed") is not True
                             or grant.get("source_restriction_confirmed") is not True):
            raise ValueError("public plain API requires local opt-in and explicit attestations")
    local = {"enabled": True, "erp_inventory_router_id": inv, "telemetry_router_id": tid,
             "expected_routerboard_serial": probe.optional_test_serial(grant),
             "allowed_transport": transport, "allow_public_dst_nat": access == "dst_nat",
             "private_networks": config["private_networks"], "allow_pppoe_changes": False}
    if public_plain:
        local["allow_public_plain_api"] = True
    server_name = grant.get("tls_server_name")
    if transport == "api-ssl":
        local["ca_certificate_path"] = config["ca_certificate_path"]
        if server_name is not None:
            local["tls_server_name"] = server_name
    elif server_name is not None:
        raise ValueError("plain API cannot use TLS server name")
    # Validate without creating a socket; this includes optional serial, CIDRs,
    # source/path rules, public opt-in, hostname syntax and the explicit mapping.
    probe.enrollment({"enabled": True, "mode": "read-only", "oracle_sync": "test",
                      "endpoint": config["endpoint"], "routers": [local]})
    return local


# The existing host service owns this private state root and already holds its
# single-instance lock. No alternate collector, service, credential store or
# customer/session state is created. A single pending observation per router
# is retained until the ERP returns its exact commit receipt, or an exact
# negative receipt allows preserving it as an explicitly unconfirmed archive.
class MeasurementRejected(ValueError):
    pass


class MeasurementNotRetained(OSError):
    """ERP verified the scope, but no exact receipt is retained."""


def wire_bytes(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=True,
                      allow_nan=False).encode("ascii")


def measurement_ack(inv, descriptor, body, clock=None, *, allow_stale=False):
    fields = ("cpu_load_percent", "memory_total_bytes", "memory_free_bytes",
              "active_pppoe_sessions", "rx_bps", "tx_bps", "sample_seconds")
    ping_fields = ("sent", "received", "packet_loss_percent",
                   "min_rtt_us", "avg_rtt_us", "max_rtt_us")
    keys = {"revision", "event_id", "source_timestamp", "measured"}
    if descriptor["ping_enabled"]:
        keys.add("ping")
    if (not isinstance(body, dict) or set(body) != keys
            or body["revision"] != descriptor["revision"]
            or not isinstance(body["event_id"], str)
            or not re.fullmatch(r"[0-9a-f]{64}", body["event_id"])
            or not isinstance(body["source_timestamp"], str)):
        raise ValueError("pending observation binding mismatch")
    stamp = body["source_timestamp"]
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", stamp):
        raise ValueError("invalid observation timestamp")
    measured_at = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    now = clock() if clock else datetime.now(timezone.utc)
    age = (now - measured_at).total_seconds()
    if age < -60 or (not allow_stale and age > 9 * 60):
        raise ValueError("pending observation outside delivery window; retained")
    m = body["measured"]
    def number(v, lo, hi, integer=False):
        return (type(v) in (int, float) and math.isfinite(v)
                and lo <= v <= hi and (not integer or int(v) == v))
    if not isinstance(m, dict) or set(m) != set(fields):
        raise ValueError("invalid measured fields")
    safe = 9007199254740991
    if not (number(m["cpu_load_percent"], 0, 100, True)
            and number(m["memory_total_bytes"], 1, safe, True)
            and number(m["memory_free_bytes"], 0, m["memory_total_bytes"], True)
            and number(m["active_pppoe_sessions"], 0, 25000, True)
            and number(m["rx_bps"], 0, safe, True) and number(m["tx_bps"], 0, safe, True)
            and number(m["sample_seconds"], 2, 8)):
        raise ValueError("invalid measured values")
    # ERP's exact hash is calculated from its ordered, validated numeric rows.
    # Probe-produced floats have <=3 fractional digits; integral floats must
    # serialize like JavaScript JSON numbers (3 rather than 3.0).
    def canonical(v):
        if v is None:
            return None
        if int(v) == v:
            return int(v)
        if round(v, 3) != v:
            raise ValueError("unexpected metric precision")
        return v
    metrics = [{"key": k, "value": canonical(m[k])} for k in fields]
    if descriptor["ping_enabled"]:
        p = body["ping"]
        if (not isinstance(p, dict) or set(p) != {"target", *ping_fields}
                or p["target"] != descriptor.get("ping_target", "1.1.1.1") or type(p["sent"]) is not int or p["sent"] != 3
                or type(p["received"]) is not int or not 0 <= p["received"] <= 3
                or not number(p["packet_loss_percent"], 0, 100)
                or p["packet_loss_percent"] != round((3-p["received"])*100/3, 2)):
            raise ValueError("invalid measured ping")
        if p["received"] == 0:
            if any(p[k] is not None for k in ping_fields[3:]):
                raise ValueError("contradictory ping result")
        elif not (number(p["min_rtt_us"], 0, 10000000, True)
                  and number(p["max_rtt_us"], p["min_rtt_us"], 10000000, True)
                  and number(p["avg_rtt_us"], p["min_rtt_us"], p["max_rtt_us"])):
            raise ValueError("invalid measured ping RTT")
        metrics.extend({"key": "ping_"+p["target"]+"_"+k, "value": canonical(p[k])}
                       for k in ping_fields)
    digest = hashlib.sha256(wire_bytes([descriptor["revision"], inv,
              descriptor["device_id"], body["event_id"], stamp, metrics])).hexdigest()
    return {"success": True, "router_id": inv, "device_id": descriptor["device_id"],
            "revision": descriptor["revision"], "event_id": body["event_id"],
            "source_timestamp": stamp, "accepted_metrics": len(metrics), "payload_hash": digest}


def measurement_post(endpoint, inv, token, payload, probe, connect=http.client.HTTPSConnection):
    url = probe.sync_endpoint(endpoint)
    if not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{64}", token):
        raise ValueError("device-scoped measurement credential required")
    conn = connect(url.hostname, port=url.port or 443, timeout=20)
    try:
        path = url.path + "?" + urlencode({"collector": "oracle-router", "router_id": inv, "measurements": 1})
        conn.request("POST", path, body=payload,
                     headers={"Authorization": "Bearer " + token, "Accept": "application/json",
                              "Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status in (408, 429) or 500 <= response.status <= 599:
            raise OSError("measurement receiver temporarily unavailable")
        if response.status != 200:
            raise MeasurementRejected("measurement delivery rejected")
        raw = response.read(MEASUREMENT_LIMIT + 1)
        if len(raw) > MEASUREMENT_LIMIT:
            raise MeasurementRejected("invalid measurement receipt")
        try:
            return probe.strict_json(raw)
        except (ValueError, UnicodeError):
            raise MeasurementRejected("invalid measurement receipt") from None
    finally:
        conn.close()


def measurement_receipt(endpoint, inv, token, expected, probe, connect=http.client.HTTPSConnection):
    # GET cannot write to a legacy or current receiver. Never POST an expired
    # observation, even if the receiver's clock or version differs.
    url = probe.sync_endpoint(endpoint)
    if not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{64}", token):
        raise ValueError("device-scoped measurement credential required")
    query = {"collector": "oracle-router", "router_id": inv, "measurements": 1, "receipt_only": 1,
             **{k: expected[k] for k in ("revision", "event_id", "source_timestamp", "payload_hash")}}
    conn = connect(url.hostname, port=url.port or 443, timeout=20)
    try:
        conn.request("GET", url.path + "?" + urlencode(query),
                     headers={"Authorization": "Bearer " + token, "Accept": "application/json"})
        response = conn.getresponse()
        if response.status == 404:
            # Only the authenticated receiver's exact negative receipt permits
            # archival. A legacy/proxy 404 is not authoritative.
            negative = {"success": False, "receipt_state": "not_retained", "error": "Exact receipt not retained",
                        **{k: expected[k] for k in ("router_id", "device_id", "revision", "event_id",
                                                    "source_timestamp", "payload_hash")}}
            raw = response.read(MEASUREMENT_LIMIT + 1)
            try:
                reply = probe.strict_json(raw) if len(raw) <= MEASUREMENT_LIMIT else None
            except (ValueError, UnicodeError):
                reply = None
            if isinstance(reply, dict) and set(reply) == set(negative) and exact_fields(reply, negative, negative):
                raise MeasurementNotRetained("exact receipt not retained; observation remains unconfirmed")
            raise OSError("exact receipt lookup temporarily unavailable")
        if response.status in (405, 408, 429) or 500 <= response.status <= 599:
            raise OSError("exact receipt lookup temporarily unavailable")
        if response.status != 200:
            raise MeasurementRejected("exact receipt not verified; pending observation retained")
        raw = response.read(MEASUREMENT_LIMIT + 1)
        if len(raw) > MEASUREMENT_LIMIT:
            raise MeasurementRejected("invalid measurement receipt")
        try:
            return probe.strict_json(raw)
        except (ValueError, UnicodeError):
            raise MeasurementRejected("invalid measurement receipt") from None
    finally:
        conn.close()


def management_receipt_payload(endpoint, installation_token, attempt_token, record, probe):
    """Validate the existing exact receipt locally without any network I/O."""
    url = probe.sync_endpoint(endpoint)
    if (not isinstance(installation_token, str) or not re.fullmatch(r"[0-9a-f]{64}", installation_token)
            or not isinstance(attempt_token, str) or not re.fullmatch(r"[0-9a-f]{64}", attempt_token)
            or installation_token == attempt_token):
        raise ValueError("separate installation and attempt credentials required")
    if type(record) is not dict or set(record) != {"binding", "result"}:
        raise ValueError("invalid management receipt")
    binding, result = record["binding"], record["result"]
    if (type(binding) is not dict or set(binding) != {"endpoint", "router_id", "telemetry_router_id",
            "command_id", "customer_id", "control_version", "attempt", "revision", "desired_state",
            "username_hash", "path"} or binding["endpoint"] != endpoint
            or any(type(binding[k]) is not int or not 1 <= binding[k] <= 9007199254740991
                   for k in ("router_id", "telemetry_router_id", "command_id", "customer_id", "control_version"))
            or any(not isinstance(binding[k], str) or not re.fullmatch(r"[0-9a-f]{64}", binding[k])
                   for k in ("attempt", "revision", "username_hash"))
            or binding["desired_state"] not in ("on", "off")
            or type(binding["path"]) is not dict or set(binding["path"]) != {
                "ip", "port", "transport", "access_mode", "tls_server_name", "serial"}
            or type(result) is not dict or set(result) != {"id", "control_version", "success", "outcome"}
            or type(result["id"]) is not int or result["id"] != binding["command_id"]
            or type(result["control_version"]) is not int or result["control_version"] != binding["control_version"]
            or result["outcome"] not in ("verified", "rejected_before_write", "write_outcome_unconfirmed")
            or result["success"] is not (result["outcome"] == "verified")):
        raise ValueError("invalid management receipt binding")
    path = binding["path"]
    if (not isinstance(path["ip"], str) or len(path["ip"]) > 15
            or type(path["port"]) is not int or not 1 <= path["port"] <= 65535
            or path["transport"] not in ("api", "api-ssl")
            or path["access_mode"] not in ("private", "dst_nat")
            or (path["access_mode"] == "dst_nat" and path["transport"] != "api-ssl")
            or not isinstance(path["serial"], str) or not 1 <= len(path["serial"]) <= 128
            or (path["tls_server_name"] is not None and (path["transport"] != "api-ssl"
                or not isinstance(path["tls_server_name"], str) or not 1 <= len(path["tls_server_name"]) <= 253))):
        raise ValueError("invalid management receipt path")
    try:
        ipaddress.IPv4Address(path["ip"])
    except ValueError:
        raise ValueError("invalid management receipt path") from None
    payload = wire_bytes(record)
    if len(payload) > 4096:
        raise ValueError("management receipt too large")
    return url, payload


def management_ack_post(endpoint, installation_token, attempt_token, record, probe,
                        connect=http.client.HTTPSConnection):
    """Send the exact existing durable journal receipt, never a device command."""
    url, payload = management_receipt_payload(endpoint, installation_token, attempt_token, record, probe)
    return management_exact_post(url, record["binding"]["router_id"], "management_ack", 1,
                                 installation_token, attempt_token, payload, record, probe, connect)


def management_authorization_post(endpoint, installation_token, attempt_token, binding, mode, probe,
                                  connect=http.client.HTTPSConnection):
    """One exact check or consume request; never retry a lost consume response.

    This transport is deliberately not activated by the host cycle until the
    server's protected delivery/credential-verification gate is integrated.
    """
    if mode not in ("check", "consume"):
        raise ValueError("invalid management authorization mode")
    if type(binding) is not dict:
        raise ValueError("invalid management authorization binding")
    # Reuse the exact binding validator. The local validation wrapper is
    # never transmitted as a receipt or represented as a router result.
    wrapper = {"binding": binding, "result": {"id": binding.get("command_id"),
               "control_version": binding.get("control_version"), "success": False,
               "outcome": "rejected_before_write"}}
    url, _ = management_receipt_payload(endpoint, installation_token, attempt_token, wrapper, probe)
    payload = wire_bytes(binding)
    return management_exact_post(url, binding["router_id"], "management_authorize", mode,
                                 installation_token, attempt_token, payload, binding, probe, connect)


def management_ack_result(record, reply, *, allow_resolution=False):
    """Validate an exact ACK or the narrow server-proven unconsumed rejection.

    The original local result is preserved independently in the journal.
    Never accept a different terminal outcome for a verified/consumed write.
    """
    def canonical(value):
        return json.dumps(value, sort_keys=True, separators=(",", ":"),
                          ensure_ascii=True, allow_nan=False)
    if type(reply) is dict and canonical(reply) == canonical(record):
        return record["result"]
    if allow_resolution and record["result"]["outcome"] == "write_outcome_unconfirmed":
        terminal = {"binding": record["binding"], "result": {
            **record["result"], "success": False, "outcome": "rejected_before_write"}}
        expected = {"resolution": "unconsumed_permit", "terminal": terminal}
        if type(reply) is dict and canonical(reply) == canonical(expected):
            return terminal["result"]
    raise ValueError("management ACK mismatch; retained")


def management_exact_post(url, router_id, operation, mode, installation_token, attempt_token,
                          payload, expected, probe, connect):
    kind = "receipt" if operation == "management_ack" else "authorization"
    conn = connect(url.hostname, port=url.port or 443, timeout=12)
    try:
        selector = urlencode({"collector": "oracle-router", "router_id": router_id,
                              operation: mode})
        conn.request("POST", url.path + "?" + selector, body=payload,
                     headers={"Authorization": "Bearer " + installation_token,
                              "X-Oracle-Attempt-Token": attempt_token,
                              "Accept": "application/json", "Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status in (408, 429) or 500 <= response.status <= 599:
            raise OSError(f"management {kind} temporarily unavailable; retain journal")
        # Never follow redirects or expose raw error bodies. Only a bounded,
        # exact management conflict response can resolve an unconsumed permit.
        resolution = operation == "management_ack" and response.status == 409
        if response.status != 200 and not resolution:
            raise ValueError(f"management {kind} rejected; retain journal")
        raw = response.read(4097)
        if len(raw) > 4096:
            raise ValueError(f"invalid management {kind}; retain journal")
        try:
            reply = probe.strict_json(raw)
            canonical = lambda v: json.dumps(v, sort_keys=True, separators=(",", ":"),
                                             ensure_ascii=True, allow_nan=False)
            if resolution:
                if canonical(reply) == canonical(expected):
                    raise ValueError("unexpected conflict status")
                management_ack_result(expected, reply, allow_resolution=True)
            elif canonical(reply) != canonical(expected):
                raise ValueError("exact response mismatch")
        except (ValueError, TypeError, UnicodeError):
            raise ValueError(f"invalid management {kind}; retain journal") from None
        return reply
    finally:
        conn.close()


@contextmanager
def measurement_directory(root, directory="router-measurements"):
    if directory not in ("router-measurements", "router-management"):
        raise ValueError("invalid host state directory")
    # Allow only systemd's exact managed state link in production. Nested
    # directories/files are opened relative to the verified directory fd.
    info = root.lstat()
    if stat.S_ISLNK(info.st_mode):
        target = Path(os.readlink(root))
        if not target.is_absolute():
            target = root.parent / target
        if root != STATE_ROOT or target != PRIVATE_STATE_ROOT or info.st_uid != ROOT_UID:
            raise ValueError("invalid host state link")
    root_fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
    try:
        parent = os.fstat(root_fd)
        if parent.st_uid != os.geteuid() or stat.S_IMODE(parent.st_mode) & 0o077:
            raise ValueError("private host state required")
        try:
            os.mkdir(directory, 0o700, dir_fd=root_fd)
            os.fsync(root_fd)
        except FileExistsError:
            pass
        fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                     dir_fd=root_fd)
        try:
            info = os.fstat(fd)
            if info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) & 0o077:
                raise ValueError("private measurement state required")
            yield fd
        finally:
            os.close(fd)
    finally:
        os.close(root_fd)


def read_pending(fd, name, probe):
    try:
        handle = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    except FileNotFoundError:
        return None
    try:
        info = os.fstat(handle)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or stat.S_IMODE(info.st_mode) & 0o077
                or not 0 < info.st_size <= MEASUREMENT_LIMIT):
            raise ValueError("unsafe pending observation")
        with os.fdopen(handle, "rb", closefd=False) as stream:
            raw = stream.read(MEASUREMENT_LIMIT + 1)
        if len(raw) > MEASUREMENT_LIMIT:
            raise ValueError("pending observation limit")
        return probe.strict_json(raw), (info.st_dev, info.st_ino)
    finally:
        os.close(handle)


def persist_pending(fd, name, record):
    raw = wire_bytes(record)
    if len(raw) > MEASUREMENT_LIMIT:
        raise ValueError("pending observation limit")
    tmp = name + ".staging"
    handle = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW,
                     0o600, dir_fd=fd)
    # Keep even an incomplete staging file on interruption. The next cycle
    # recovers a complete stage or retains an invalid one for explicit review.
    with os.fdopen(handle, "wb") as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    os.link(tmp, name, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
    os.fsync(fd)
    os.unlink(tmp, dir_fd=fd)
    os.fsync(fd)


def exact_measurement_record(record, binding):
    """Reject malformed or numerically coerced identities in durable samples."""
    return (type(record) is dict and set(record) == {"binding", "body"}
            and type(record["binding"]) is dict
            and set(record["binding"]) == set(binding)
            and exact_fields(record["binding"], binding, binding))


def recover_pending(fd, name, binding, descriptor, probe, clock):
    stage_name = name + ".staging"
    stage = read_pending(fd, stage_name, probe)
    current = read_pending(fd, name, probe)
    if stage is None:
        return current
    record, inode = stage
    if not exact_measurement_record(record, binding):
        raise ValueError("staged observation scope changed; retained")
    measurement_ack(binding["router_id"], descriptor, record["body"], clock, allow_stale=True)
    if current is not None:
        if current[1] != inode:
            raise ValueError("different staged and pending observations; retained")
    else:
        # A crash before publication can be recovered without repolling.
        handle = os.open(stage_name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        try:
            info = os.fstat(handle)
            if (info.st_dev, info.st_ino) != inode:
                raise ValueError("staged observation changed; retained")
            os.fsync(handle)
            os.link(stage_name, name, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
            os.fsync(fd)
        finally:
            os.close(handle)
    os.unlink(stage_name, dir_fd=fd)
    os.fsync(fd)
    return read_pending(fd, name, probe)


def archive_unconfirmed(fd, name, inode, event_id):
    """Preserve exact bytes before clearing the pending slot; never replay this archive."""
    archive = name + ".unconfirmed." + event_id
    current = os.stat(name, dir_fd=fd, follow_symlinks=False)
    if (current.st_dev, current.st_ino) != inode:
        raise ValueError("pending observation changed during archival")
    try:
        saved = os.stat(archive, dir_fd=fd, follow_symlinks=False)
    except FileNotFoundError:
        if sum(".unconfirmed." in entry for entry in os.listdir(fd)) >= MAX_UNCONFIRMED_MEASUREMENTS:
            raise ValueError("unconfirmed measurement archive limit; pending observation retained")
        os.link(name, archive, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
        saved = os.stat(archive, dir_fd=fd, follow_symlinks=False)
    if (saved.st_dev, saved.st_ino) != inode:
        raise ValueError("different unconfirmed observation; pending retained")
    os.fsync(fd)
    current = os.stat(name, dir_fd=fd, follow_symlinks=False)
    if (current.st_dev, current.st_ino) != inode:
        raise ValueError("pending observation changed during archival")
    os.unlink(name, dir_fd=fd)
    os.fsync(fd)


def deliver_pending(fd, name, binding, descriptor, token, probe, send, clock, receipt_send=measurement_receipt):
    # A marker, including an interrupted marker publication, stops all replay.
    for marker in (name + ".blocked", name + ".blocked.staging"):
        try:
            os.stat(marker, dir_fd=fd, follow_symlinks=False)
        except FileNotFoundError:
            continue
        raise ValueError("terminal measurement rejection; pending data retained")
    loaded = recover_pending(fd, name, binding, descriptor, probe, clock)
    if loaded is None:
        return False
    record, inode = loaded
    if not exact_measurement_record(record, binding):
        raise ValueError("pending observation scope changed; retained")
    body = record["body"]
    now = clock() if clock else datetime.now(timezone.utc)
    expected = measurement_ack(binding["router_id"], descriptor, body, lambda: now, allow_stale=True)
    age = (now - datetime.fromisoformat(body["source_timestamp"].replace("Z", "+00:00"))).total_seconds()
    try:
        if age > 9 * 60:
            ack = receipt_send(binding["endpoint"], binding["router_id"], token, expected, probe)
        else:
            ack = send(binding["endpoint"], binding["router_id"], token, wire_bytes(body), probe)
        # Object key order is not part of the receipt contract. Types and
        # every receipt value are exact (bool is not an integer here).
        if (not isinstance(ack, dict) or set(ack) != set(expected)
                or any(type(ack.get(k)) is not type(v) or ack[k] != v for k, v in expected.items())):
            raise MeasurementRejected("measurement receipt mismatch")
    except MeasurementNotRetained:
        if age <= 9 * 60:
            raise
        # No proof that the old observation committed. Preserve it locally
        # without rewriting its timestamp or replaying it. A later fresh
        # grant may collect a new event, but this is not a successful ACK.
        archive_unconfirmed(fd, name, inode, body["event_id"])
        return "archived"
    except MeasurementRejected:
        persist_pending(fd, name + ".blocked", {"terminal": True})
        raise
    current = os.stat(name, dir_fd=fd, follow_symlinks=False)
    if (current.st_dev, current.st_ino) != inode:
        raise ValueError("pending observation changed during delivery")
    os.unlink(name, dir_fd=fd)
    os.fsync(fd)
    return "acknowledged"


# Durable host-side management attempt journal. The ERP must supply a
# device-bound, immutable claim from the existing queue; this function does
# not claim commands itself, grant write permissions, or change host policy.
# Keep terminal records until an explicit authenticated reconciliation/GC
# protocol exists. An interrupted attempt can only report uncertainty.
def retained_management_token(fd, name, binding, installation_token, attempt_token, probe, *, create=False):
    """Use the existing private fsynced journal, with a separate scoped secret sidecar.

    The host key and device credentials are never persisted here. The caller
    holds the management directory lock; a different claim/key cannot reuse
    a sidecar even when the process died before publishing the write intent.
    """
    if (not isinstance(installation_token, str) or not re.fullmatch(r"[0-9a-f]{64}", installation_token)
            or (attempt_token is not None and (not isinstance(attempt_token, str)
                or not re.fullmatch(r"[0-9a-f]{64}", attempt_token)
                or attempt_token == installation_token))):
        raise ValueError("invalid scoped management credential")
    identity = hashlib.sha256(json.dumps(binding, sort_keys=True, separators=(",", ":"),
                                         ensure_ascii=True, allow_nan=False).encode("ascii")).hexdigest()
    host_key = hashlib.sha256(("oracle-receipt-key-v1:" + installation_token).encode("ascii")).hexdigest()
    sidecar = name + ".credential"
    existing = read_pending(fd, sidecar, probe)
    if existing is None:
        if not create:
            return attempt_token
        if attempt_token is None:
            raise ValueError("missing scoped management credential")
        persist_pending(fd, sidecar, {"binding_hash": identity, "host_key_hash": host_key,
                                      "attempt_token": attempt_token, "binding": binding})
        return attempt_token
    record = existing[0]
    if (type(record) is not dict or set(record) not in (
                {"binding_hash", "host_key_hash", "attempt_token"},
                {"binding_hash", "host_key_hash", "attempt_token", "binding"})
            or record["binding_hash"] != identity or record["host_key_hash"] != host_key
            or ("binding" in record and hashlib.sha256(json.dumps(record["binding"], sort_keys=True,
                separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode("ascii")).hexdigest() != identity)
            or not isinstance(record["attempt_token"], str)
            or not re.fullmatch(r"[0-9a-f]{64}", record["attempt_token"])
            or record["attempt_token"] == installation_token
            or (attempt_token is not None and not secrets.compare_digest(attempt_token, record["attempt_token"]))):
        raise ValueError("retained management credential mismatch")
    return record["attempt_token"]


def remove_management_token(fd, name):
    # Only call after an exact durable ACK is established under the same lock.
    try:
        os.unlink(name + ".credential", dir_fd=fd)
    except FileNotFoundError:
        return
    os.fsync(fd)


def execute_claim_once(state_root, endpoint, router_id, telemetry_router_id, claim,
                       command, router, ip, ca, credential, probe, authorize, acknowledge, *,
                       consume_authorization, installation_token=None, attempt_token=None,
                       issued_binding=None):
    builtin_ack = acknowledge is None
    native_authorization = authorize is None and consume_authorization is None
    # Production delivery must use both authenticated exact authorization
    # operations and the exact ACK. Do not mix injected and native decisions.
    if native_authorization:
        if not builtin_ack or type(issued_binding) is not dict:
            raise ValueError("exact issued management binding and native ACK required")
    elif issued_binding is not None or authorize is None or consume_authorization is None:
        raise ValueError("ambiguous management authorization transport")
    if builtin_ack:
        # Retain the exact issued credentials until the journal is ACKed.
        if (not isinstance(installation_token, str) or not re.fullmatch(r"[0-9a-f]{64}", installation_token)
                or not isinstance(attempt_token, str) or not re.fullmatch(r"[0-9a-f]{64}", attempt_token)
                or installation_token == attempt_token):
            raise ValueError("exact management ACK credentials required")
        def acknowledge(record):
            return management_ack_post(endpoint, installation_token, attempt_token, record, probe)
    elif installation_token is not None or attempt_token is not None:
        raise ValueError("ambiguous management ACK transport")
    if native_authorization:
        def authorize(binding):
            return management_authorization_post(endpoint, installation_token, attempt_token, binding, "check", probe)

        def consume_authorization(binding):
            return management_authorization_post(endpoint, installation_token, attempt_token, binding, "consume", probe)
    if (type(claim) is not dict or set(claim) != {"attempt", "revision"}
            or any(not isinstance(claim[k], str) or not re.fullmatch(r"[0-9a-f]{64}", claim[k])
                   for k in claim)
            or type(command) is not dict or type(router) is not dict
            or not callable(authorize) or not callable(acknowledge)
            or not callable(consume_authorization)
            or router.get("allow_pppoe_changes") is not True
            or router.get("erp_inventory_router_id") != router_id
            or router.get("telemetry_router_id") != telemetry_router_id):
        raise ValueError("explicit scoped management claim required")
    # Snapshot the caller input before callbacks or any device I/O.
    command = dict(command)
    username, enabled = command.get("username"), command.get("enabled")
    if (not isinstance(username, str) or not 1 <= len(username) <= 128
            or username.strip() != username or any(ord(ch) < 32 or ord(ch) == 127 for ch in username)
            or type(enabled) is not bool):
        raise ValueError("invalid state-only command intent")
    username_hash = hashlib.sha256(("oracle-pppoe-state-v1\n" + claim["attempt"] + "\n" + username).encode("utf-8")).hexdigest()
    ids = (router_id, telemetry_router_id, command.get("id"), command.get("customer_id"),
           command.get("control_version"))
    if any(type(n) is not int or not 1 <= n <= 9007199254740991 for n in ids):
        raise ValueError("invalid management claim identity")
    probe.sync_endpoint(endpoint)
    # Validate protected path and serial before journalling any attempt.
    serial = probe.expected_serial(router)
    transport, port, _ = probe.connection_plan({**router, "alternate_management_hosts": []}, ip, test_only=False)
    if router.get("access_mode", "private") == "private" and router.get("private_route_confirmed") is not True:
        raise ValueError("protected private path required")
    binding = {"endpoint": endpoint, "router_id": router_id, "telemetry_router_id": telemetry_router_id,
               "command_id": command["id"], "customer_id": command["customer_id"],
               "control_version": command["control_version"], **claim,
               "desired_state": "on" if enabled else "off", "username_hash": username_hash,
               "path": {"ip": ip, "port": port, "transport": transport,
                        "access_mode": router.get("access_mode", "private"),
                        "tls_server_name": router.get("tls_server_name"), "serial": serial}}
    # The slot deliberately excludes attempt/version. A different claim for
    # the same queue row cannot automatically replay an uncertain mutation.
    name = hashlib.sha256(wire_bytes([endpoint, router_id, command["id"]])).hexdigest() + ".json"
    intent = {"binding": binding}
    outcomes = {"verified", "rejected_before_write", "write_outcome_unconfirmed"}

    def canonical(value):
        return json.dumps(value, sort_keys=True, separators=(",", ":"),
                          ensure_ascii=True, allow_nan=False).encode("ascii")

    def receipt(outcome):
        return {"id": command["id"], "control_version": command["control_version"],
                "success": outcome == "verified", "outcome": outcome}

    # Compare the locally derived path and state intent to the exact server
    # delivery even when a durable journal already exists. No authorization,
    # journal or router I/O is permitted on a mismatched delivery.
    if native_authorization:
        management_receipt_payload(endpoint, installation_token, attempt_token,
                                   {"binding": issued_binding, "result": receipt("rejected_before_write")}, probe)
        if canonical(issued_binding) != canonical(binding):
            raise ValueError("issued management binding mismatch")

    def exact_decision(callback):
        # Do not give a callback a mutable reference to the nested path in
        # the journal binding. Verify against the original exact identity.
        decision = callback(probe.strict_json(wire_bytes(binding)))
        return type(decision) is dict and canonical(decision) == canonical(binding)

    def authorized():
        return exact_decision(authorize)

    def consume_once():
        return exact_decision(consume_authorization)

    with measurement_directory(state_root, "router-management") as fd:
        # Another controller must not interpret an in-flight intent as a
        # crashed write. Lock the existing private directory, nonblocking.
        # Closing fd releases the lock even on process failure.
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise ValueError("management journal busy; retry receipt later") from exc
        for stage in (name + ".staging", name + ".result.staging", name + ".acked.staging",
                      name + ".credential.staging"):
            try:
                os.stat(stage, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                continue
            # No recovery of an ambiguous write attempt or interrupted
            # receipt publication by executing again.
            raise ValueError("interrupted management journal; reconciliation required")
        saved = read_pending(fd, name, probe)
        result = read_pending(fd, name + ".result", probe)
        acked = read_pending(fd, name + ".acked", probe)
        if saved is None:
            if result is not None or acked is not None:
                raise ValueError("management journal missing intent")
            # A credential-only slot may be an interrupted or damaged journal.
            # Do not interpret missing intent as permission to execute again.
            if read_pending(fd, name + ".credential", probe) is not None:
                raise ValueError("management credential without intent; receipt recovery required")
            if not authorized():
                raise ValueError("management claim no longer authorized")
            # Retain only the scoped ACK credential before any possible write.
            if builtin_ack:
                retained_management_token(fd, name, binding, installation_token, attempt_token, probe, create=True)
            # Durable exclusive publication precedes any device I/O.
            persist_pending(fd, name, intent)
            try:
                observed = probe.execute_pppoe_sync(
                    router, ip, ca, credential, command, authorized,
                    consume_authorization=consume_once, state_only=True)
                outcome = observed.get("outcome")
                if (outcome not in outcomes or observed.get("id") != command["id"]
                        or type(observed.get("id")) is not int
                        or type(observed.get("control_version")) is not int
                        or observed.get("control_version") != command["control_version"]
                        or observed.get("success") is not (outcome == "verified")):
                    outcome = "write_outcome_unconfirmed"
            except Exception:
                # Includes transport/authorization callback errors. Never
                # serialize exception text or issue another write.
                outcome = "write_outcome_unconfirmed"
            record = {"binding": binding, "result": receipt(outcome)}
            persist_pending(fd, name + ".result", record)
        else:
            if canonical(saved[0]) != canonical(intent):
                raise ValueError("management claim changed; retained for reconciliation")
            if result is None:
                if acked is not None:
                    raise ValueError("management journal missing result")
                # Crash between durable intent and durable result: the
                # device may have accepted a write. Only send uncertainty.
                record = {"binding": binding, "result": receipt("write_outcome_unconfirmed")}
                persist_pending(fd, name + ".result", record)
            else:
                record = result[0]
                outcome = record.get("result", {}).get("outcome")
                if outcome not in outcomes or canonical(record) != canonical(
                        {"binding": binding, "result": receipt(outcome)}):
                    raise ValueError("invalid management result; retained")
        if acked is not None:
            terminal = management_ack_result(record, acked[0], allow_resolution=builtin_ack)
            if builtin_ack:
                retained_management_token(fd, name, binding, installation_token, attempt_token, probe)
                remove_management_token(fd, name)
            return terminal
        if builtin_ack:
            retained_management_token(fd, name, binding, installation_token, attempt_token, probe, create=True)
        # Dedicated callback must authenticate and commit this exact attempt
        # idempotently. Lost ACK => resend only this credential-free result.
        expected = probe.strict_json(wire_bytes(record))
        ack = acknowledge(probe.strict_json(wire_bytes(record)))
        terminal = management_ack_result(expected, ack, allow_resolution=builtin_ack)
        persist_pending(fd, name + ".acked", ack)
        if builtin_ack:
            remove_management_token(fd, name)
        return terminal


def execute_delivered_claim(state_root, endpoint, delivery, router, ip, ca, credential,
                            installation_token, probe):
    """Execute only the state-only intent from a validated exact server delivery.

    The caller must already have resolved the locally permitted router path
    and separately verified management credential. This adapter does not
    discover targets, accept provisioning fields or enable the host poller.
    """
    if type(delivery) is not dict or set(delivery) != {"binding", "username", "attempt_token"}:
        raise ValueError("invalid exact management delivery")
    binding = delivery["binding"]
    if type(binding) is not dict:
        raise ValueError("invalid exact management delivery binding")
    attempt_token = delivery["attempt_token"]
    # Validate before any local path or command processing.
    management_receipt_payload(endpoint, installation_token, attempt_token,
                               {"binding": binding, "result": {"id": binding.get("command_id"),
                                "control_version": binding.get("control_version"), "success": False,
                                "outcome": "rejected_before_write"}}, probe)
    command = {"id": binding["command_id"], "customer_id": binding["customer_id"],
               "control_version": binding["control_version"], "username": delivery["username"],
               "enabled": binding["desired_state"] == "on", "service": "pppoe", "password": "",
               "profile": "", "profile_warning": "", "force_password": False}
    return execute_claim_once(state_root, endpoint, binding["router_id"], binding["telemetry_router_id"],
                              {"attempt": binding["attempt"], "revision": binding["revision"]},
                              command, router, ip, ca, credential, probe, None, None,
                              consume_authorization=None, installation_token=installation_token,
                              attempt_token=attempt_token, issued_binding=binding)


def published_management_stage(fd, name, probe):
    """A staging alias is recoverable only if already published as the same inode."""
    staged = read_pending(fd, name + ".staging", probe)
    if staged is None:
        return None
    current = read_pending(fd, name, probe)
    if current is None or current[1] != staged[1]:
        raise ValueError("unpublished or conflicting management stage; retained")
    return staged[1]


def clear_published_management_stages(fd, name, probe):
    # Receipt recovery only, under the directory lock. Never promote an
    # unpublished intent/credential/result or infer that a write did not run.
    stages = [(entry, published_management_stage(fd, entry, probe))
              for entry in (name, name + ".result", name + ".acked", name + ".credential")]
    # Persist the already-existing final links before removing any aliases.
    if any(inode is not None for _, inode in stages):
        os.fsync(fd)
    for entry, inode in stages:
        if inode is None:
            continue
        if published_management_stage(fd, entry, probe) != inode:
            raise ValueError("management stage changed; retained")
        os.unlink(entry + ".staging", dir_fd=fd)
        os.fsync(fd)


def retry_management_receipt(state_root, endpoint, router_id, command_id, attempt,
                             installation_token, attempt_token, probe, *, send=None):
    """Resume an exact durable receipt without command, router credentials or device I/O.

    Pass None for attempt_token to use the private retained scoped credential.
    This never discovers a new command, authorizes a write or replaces an attempt.
    """
    probe.sync_endpoint(endpoint)
    if (any(type(n) is not int or not 1 <= n <= 9007199254740991 for n in (router_id, command_id))
            or not isinstance(attempt, str) or not re.fullmatch(r"[0-9a-f]{64}", attempt)
            or not isinstance(installation_token, str) or not re.fullmatch(r"[0-9a-f]{64}", installation_token)
            or (attempt_token is not None and (not isinstance(attempt_token, str)
                or not re.fullmatch(r"[0-9a-f]{64}", attempt_token)
                or installation_token == attempt_token))):
        raise ValueError("exact management receipt identity and credentials required")
    if send is None:
        send = management_ack_post
    name = hashlib.sha256(wire_bytes([endpoint, router_id, command_id])).hexdigest() + ".json"
    def canonical(value):
        return json.dumps(value, sort_keys=True, separators=(",", ":"),
                          ensure_ascii=True, allow_nan=False).encode("ascii")
    with measurement_directory(state_root, "router-management") as fd:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise ValueError("management journal busy; retry receipt later") from exc
        clear_published_management_stages(fd, name, probe)
        saved = read_pending(fd, name, probe)
        result = read_pending(fd, name + ".result", probe)
        acked = read_pending(fd, name + ".acked", probe)
        if saved is None:
            # Only new-format scoped sidecars can recover a missing intent.
            # Never infer that the device was not touched: report uncertainty.
            if result is not None or acked is not None:
                raise ValueError("management journal missing intent")
            retained = read_pending(fd, name + ".credential", probe)
            credential_record = retained[0] if retained is not None else None
            if type(credential_record) is not dict or "binding" not in credential_record:
                raise ValueError("management journal missing intent")
            intent = {"binding": credential_record["binding"]}
        else:
            intent = saved[0]
        binding = intent.get("binding") if type(intent) is dict and set(intent) == {"binding"} else None
        if (type(binding) is not dict or binding.get("endpoint") != endpoint
                or binding.get("router_id") != router_id or binding.get("command_id") != command_id
                or binding.get("attempt") != attempt):
            raise ValueError("management receipt binding changed; retained")
        if result is None:
            if acked is not None:
                raise ValueError("management journal missing result")
            # An interrupted durable intent may have reached the device.
            # Publish uncertainty only; never reconstruct or execute the command.
            record = {"binding": binding, "result": {"id": command_id,
                      "control_version": binding.get("control_version"),
                      "success": False, "outcome": "write_outcome_unconfirmed"}}
        else:
            record = result[0]
            if type(record) is not dict or canonical(record.get("binding")) != canonical(binding):
                raise ValueError("management result binding changed; retained")
        attempt_token = retained_management_token(fd, name, binding, installation_token, attempt_token, probe)
        management_receipt_payload(endpoint, installation_token, attempt_token, record, probe)
        if saved is None:
            persist_pending(fd, name, intent)
        if result is None:
            persist_pending(fd, name + ".result", record)
        if acked is not None:
            terminal = management_ack_result(record, acked[0], allow_resolution=True)
            remove_management_token(fd, name)
            return terminal
        expected = probe.strict_json(wire_bytes(record))
        reply = send(endpoint, installation_token, attempt_token,
                     probe.strict_json(wire_bytes(record)), probe)
        terminal = management_ack_result(expected, reply, allow_resolution=True)
        persist_pending(fd, name + ".acked", reply)
        remove_management_token(fd, name)
        return terminal


def resume_management_receipts(state_root, endpoint, installation_token, probe, *, send=None, clock=None, interval=60):
    """Bounded receipt-only boot/poll recovery using the existing private journal.

    Never discover device credentials or issue a device command. A changed
    endpoint, absent intent, corrupt sidecar or busy journal remains deferred.
    """
    counts = {"management_receipts_pending": 0, "management_receipts_acked": 0,
              "management_receipts_deferred": 0}
    probe.sync_endpoint(endpoint)
    try:
        (state_root / "router-management").lstat()
    except FileNotFoundError:
        return counts
    except OSError:
        counts["management_receipts_deferred"] = 1
        return counts
    slots, staged = set(), set()
    try:
        with measurement_directory(state_root, "router-management") as fd:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            # Only retained scoped credentials denote recoverable work.
            # Completed journals without a credential are never resent.
            with os.scandir(fd) as entries:
                for entry in entries:
                    if re.fullmatch(r"[0-9a-f]{64}\.json\.credential(?:\.staging)?", entry.name):
                        sidecar = entry.name.removesuffix(".staging")
                        slots.add(sidecar)
                        if sidecar != entry.name:
                            staged.add(sidecar)
            counts["management_receipts_pending"] = len(slots)
            candidates = sorted(slots)
            if candidates:
                now = clock() if clock else datetime.now(timezone.utc)
                start = int(now.timestamp() // interval) % len(candidates)
                candidates = (candidates[start:] + candidates[:start])[:4]
            attempts = []
            for sidecar in candidates:
                name = sidecar.removesuffix(".credential")
                try:
                    if sidecar in staged:
                        # A crash after the final hardlink was published may
                        # leave its staging alias. Only that same inode is
                        # eligible for receipt-only recovery.
                        published_management_stage(fd, sidecar, probe)
                    saved = read_pending(fd, name, probe)
                    if saved is not None:
                        intent = saved[0]
                    else:
                        retained = read_pending(fd, sidecar, probe)
                        credential_record = retained[0] if retained is not None else None
                        intent = {"binding": credential_record["binding"]} if (
                            type(credential_record) is dict and "binding" in credential_record) else None
                    binding = intent.get("binding") if type(intent) is dict and set(intent) == {"binding"} else None
                    if type(binding) is not dict or binding.get("endpoint") != endpoint:
                        continue
                    router_id, command_id, attempt = (binding.get(k) for k in ("router_id", "command_id", "attempt"))
                    if name != hashlib.sha256(wire_bytes([endpoint, router_id, command_id])).hexdigest() + ".json":
                        continue
                    attempts.append((router_id, command_id, attempt))
                except (OSError, ValueError, TypeError, KeyError, EOFError, OverflowError):
                    continue
    except (OSError, ValueError, TypeError, KeyError, EOFError, OverflowError):
        counts["management_receipts_deferred"] = max(1, counts["management_receipts_pending"])
        return counts
    # Release discovery lock; the existing receipt function independently
    # locks and revalidates every file, binding and credential before sending.
    for router_id, command_id, attempt in attempts:
        try:
            retry_management_receipt(state_root, endpoint, router_id, command_id, attempt,
                                     installation_token, None, probe, send=send)
            counts["management_receipts_acked"] += 1
        except (OSError, ValueError, TypeError, KeyError, EOFError, OverflowError, http.client.HTTPException):
            continue
    counts["management_receipts_deferred"] = counts["management_receipts_pending"] - counts["management_receipts_acked"]
    return counts


def exact_fields(value, expected, keys):
    """Compare JSON scalar bindings without Python bool/int or float/int coercion."""
    return isinstance(value, dict) and all(
        type(value.get(key)) is type(expected.get(key)) and value.get(key) == expected.get(key)
        for key in keys)


def collect_router(config, token, item, probe, fetch, run, send=measurement_post,
                   state_root=STATE_ROOT, clock=None, receipt_send=measurement_receipt):
    descriptor = item.get("collection")
    if (config.get("allow_router_collection") is not True
            or item.get("result") != "passed"
            or not isinstance(descriptor, dict)
            or set(descriptor) - {"ping_target"} != {"revision", "device_id", "bandwidth_interface", "ping_enabled"}
            or not isinstance(descriptor["revision"], str)
            or not re.fullmatch(r"[0-9a-f]{64}", descriptor["revision"])
            or type(descriptor["device_id"]) is not int or not 1 <= descriptor["device_id"] <= 9007199254740991
            or type(descriptor["ping_enabled"]) is not bool
            or not isinstance(descriptor["bandwidth_interface"], str)):
        raise ValueError("explicit protected router collection required")
    if "ping_target" in descriptor:
        if not descriptor["ping_enabled"]:
            raise ValueError("ping target without authorization")
        probe.approved_ping_target(descriptor["ping_target"])
    inv, tid = item["router_id"], item["telemetry_router_id"]
    grant = fetch(config["endpoint"], token, {"router_id": inv, "collection": 1,
                                             "revision": descriptor["revision"]}, probe)
    if (not exact_fields(grant, {"success": True, "router_id": inv, "telemetry_router_id": tid,
                                 "test_revision": item["revision"], "collection_active": False,
                                 "erp_ingest_verified": False},
                         ("success", "router_id", "telemetry_router_id", "test_revision",
                          "collection_active", "erp_ingest_verified"))
            or not exact_fields(grant, descriptor, (*descriptor, "ping_target"))
            or not exact_fields(grant, item, ("host", "port", "transport", "access_mode",
                "tls_server_name", "expected_routerboard_serial", "private_route_confirmed",
                "source_restriction_confirmed", "public_plain_api_confirmed"))):
        raise ValueError("collection grant superseded")
    # No public plaintext periodic polling. Require an actual independently
    # pinned RouterBOARD identity and the explicit path attestation.
    probe.expected_serial(grant)
    if not (grant.get("access_mode") == "private" and grant.get("private_route_confirmed") is True
            or grant.get("access_mode") == "dst_nat" and grant.get("transport") == "api-ssl"
            and grant.get("source_restriction_confirmed") is True):
        raise ValueError("protected collection path required")
    bearer = grant.get("ingest_token")
    if not isinstance(bearer, str) or not re.fullmatch(r"[0-9a-f]{64}", bearer) or bearer == token:
        raise ValueError("separate measurement credential required")
    local = local_for_grant(config, grant, probe)
    r, ip, ca, credential = probe.candidate_for_local(local, grant)
    r.update(read_router_health=True, read_pppoe_active=True, read_interface_traffic=True,
             bandwidth_interface=descriptor["bandwidth_interface"])
    if "ping_target" in descriptor:
        r["ping_target"] = descriptor["ping_target"]
    probe.measurement_config(r)
    probe.connection_plan(r, ip)
    binding = {"endpoint": config["endpoint"], "router_id": inv, "telemetry_router_id": tid,
               "device_id": descriptor["device_id"], "revision": descriptor["revision"]}
    name = hashlib.sha256(wire_bytes([config["endpoint"], inv])).hexdigest() + ".json"
    with measurement_directory(state_root) as fd:
        # One controller owns measurement recovery, polling and delivery at a time.
        # A competing invocation must defer without repolling or changing the spool.
        # Closing the existing directory fd releases the lock even on failure.
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        recovered = deliver_pending(fd, name, binding, descriptor, bearer, probe, send, clock, receipt_send)
        if recovered:
            return "archived" if recovered == "archived" else "replayed"
        result = run(r, ip, ca, descriptor["ping_enabled"], measure=True, credential=credential)
        if not exact_fields(result, {"api_authenticated": True,
                                     "api_ssl_authenticated": r["transport"] == "api-ssl",
                                     "inventory_router_id": inv, "telemetry_router_id": tid},
                            ("api_authenticated", "api_ssl_authenticated",
                             "inventory_router_id", "telemetry_router_id")):
            raise ValueError("unverified measurement source")
        now = clock() if clock else datetime.now(timezone.utc)
        body = {"revision": descriptor["revision"], "event_id": secrets.token_hex(32),
                "source_timestamp": now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                "measured": result.get("measured")}
        if descriptor["ping_enabled"]:
            body["ping"] = result.get("ping")
        measurement_ack(inv, descriptor, body, clock)
        persist_pending(fd, name, {"binding": binding, "body": body})
        delivered = deliver_pending(fd, name, binding, descriptor, bearer, probe, send, clock, receipt_send)
        if not delivered:
            raise ValueError("pending observation missing")
        return "archived" if delivered == "archived" else "collected"


def cycle(config, token, version, probe, manifest=host_request, request=None, run=None,
          measurement_fetch=None, measurement_send=None, state_root=STATE_ROOT, clock=None,
          management_send=None):
    policy(config, probe)
    request = request or probe.sync_request
    run = run or probe.probe
    measurement_fetch = measurement_fetch or host_request
    measurement_send = measurement_send or measurement_post
    collection_enabled = config.get("allow_router_collection") is True
    seen, telemetry, cursor, manifest_identity = set(), set(), 0, None
    approved_entries = []
    summary = {"state": "checked", "version": version, "routers": 0,
               "passed": 0, "failed": 0, "unavailable": 0, "collection_active": False}
    # Receipt recovery is independent of current grants and collection policy.
    # Run before manifest I/O, including when a router was removed or revoked.
    recovery = resume_management_receipts(state_root, config["endpoint"], token, probe,
                                          send=management_send, clock=clock,
                                          interval=config.get("poll_interval_seconds", 60))
    if recovery["management_receipts_pending"] or recovery["management_receipts_deferred"]:
        summary.update(recovery)
    if collection_enabled:
        summary.update(measurements_committed=0, measurements_replayed=0,
                       measurements_unconfirmed_archived=0, measurements_unavailable=0)
    for _ in range(21):
        query = {"host_manifest": 1, "cursor": cursor, "controller_version": version}
        if collection_enabled:
            query["collections"] = 1
        page = manifest(config["endpoint"], token, query, probe)
        if (type(page) is not dict or page.get("success") is not True
                or page.get("collection_active") is not False or page.get("erp_ingest_verified") is not False):
            raise ValueError("invalid host manifest page")
        current_generation = page.get("generation")
        current_bundle = page.get("version")
        if not isinstance(current_generation, str) or not re.fullmatch(r"[0-9a-f]{64}", current_generation):
            raise ValueError("invalid manifest generation")
        if not isinstance(current_bundle, str) or not re.fullmatch(r"[0-9a-f]{64}", current_bundle):
            raise ValueError("invalid approved bundle version")
        # Bind every page to the same registration generation and approved
        # bundle. A malformed first page must never establish a partial scan.
        identity = (current_generation, current_bundle)
        if manifest_identity is None:
            manifest_identity = identity
        elif manifest_identity != identity:
            raise ValueError("manifest changed during pagination")
        entries = page.get("routers")
        if not isinstance(entries, list) or len(entries) > 50:
            raise ValueError("invalid bounded manifest")
        last_id = cursor
        for item in entries:
            if not isinstance(item, dict):
                raise ValueError("invalid manifest entry")
            inv, tid = item.get("router_id"), item.get("telemetry_router_id")
            if (any(type(n) is not int or not 1 <= n <= 9007199254740991 for n in (inv, tid))
                    or inv <= last_id or inv in seen or tid in telemetry or len(seen) >= MAX_ROUTERS):
                raise ValueError("duplicate or invalid mapping")
            if not isinstance(item.get("revision"), str) or not re.fullmatch(r"[0-9a-f]{64}", item["revision"]):
                raise ValueError("invalid manifest entry revision")
            last_id = inv
            seen.add(inv)
            telemetry.add(tid)
            approved_entries.append(item)
        next_cursor = page.get("next_cursor")
        if next_cursor is None:
            break
        if (type(next_cursor) is not int or not cursor < next_cursor <= 9007199254740991
                or next_cursor < last_id):
            raise ValueError("invalid manifest cursor")
        cursor = next_cursor
    else:
        raise ValueError("host manifest exceeds configured limit")

    # Finish validating the bounded snapshot before any grant, polling or ACK.
    # Per-router fresh grant/revision checks below remain mandatory.
    for item in approved_entries:
        inv, tid = item["router_id"], item["telemetry_router_id"]
        summary["routers"] += 1
        try:
            grant = request(config["endpoint"], inv, token)
            if not exact_fields(grant, {"success": True, "router_id": inv, "telemetry_router_id": tid,
                                        "collection_active": False, "erp_ingest_verified": False},
                                ("success", "router_id", "telemetry_router_id",
                                 "collection_active", "erp_ingest_verified")):
                raise ValueError("grant mapping mismatch")
            # A stage/edit between manifest and grant must not test or ACK
            # the new revision under metadata from the previous revision.
            if (not isinstance(item.get("revision"), str) or not re.fullmatch(r"[0-9a-f]{64}", item["revision"])
                    or grant.get("revision") != item["revision"]):
                raise ValueError("manifest superseded; retry next cycle")
            # A finished exact receipt deliberately contains no credential
            # or endpoint fields. It needs no socket and no duplicate ACK.
            if grant.get("result") in ("passed", "failed"):
                summary[grant["result"]] += 1
                if collection_enabled and grant["result"] == "passed" and item.get("collection") is not None:
                    try:
                        outcome = collect_router(config, token, item, probe, measurement_fetch, run,
                                                 measurement_send, state_root, clock)
                        counter = {"replayed": "measurements_replayed", "archived": "measurements_unconfirmed_archived",
                                   "collected": "measurements_committed"}[outcome]
                        summary[counter] += 1
                    except (OSError, ValueError, TypeError, KeyError, EOFError, OverflowError, http.client.HTTPException):
                        summary["measurements_unavailable"] += 1
                continue
            if (not exact_fields(grant, item,
                    ("transport", "access_mode", "host", "port", "tls_server_name",
                     "public_plain_api_confirmed", "source_restriction_confirmed", "private_route_confirmed"))
                    or probe.optional_test_serial(grant) != probe.optional_test_serial(item)):
                raise ValueError("manifest superseded; retry next cycle")
            local = local_for_grant(config, grant, probe)

            def exact_request(endpoint, router_id, secret, body=None):
                if endpoint != config["endpoint"] or router_id != inv or secret != token:
                    raise ValueError("request mismatch")
                return grant if body is None else request(endpoint, router_id, secret, body)

            result = probe.sync_test_once(config["endpoint"], local, token, request=exact_request, run=run)
            if result.get("result") not in ("passed", "failed"):
                raise ValueError("unexpected test result")
            summary[result["result"]] += 1
        except (OSError, ValueError, TypeError, KeyError, EOFError, http.client.HTTPException):
            summary["unavailable"] += 1
    return summary


def self_test():
    probe = load_probe()
    config = {"schema": 1, "mode": "read-only", "allow_pppoe_changes": False,
              "endpoint": "https://erp.example.net/api/nms/agent-config",
              "private_networks": ["10.0.0.0/8"], "allow_public_api_ssl": True,
              "ca_certificate_path": "/etc/ssl/certs/ca-certificates.crt"}
    policy(config, probe)
    grant = {"success": True, "router_id": 7, "telemetry_router_id": 8,
             "transport": "api", "access_mode": "private", "private_route_confirmed": True,
             "host": "10.2.3.4", "port": 8728,
             "expected_routerboard_serial": None, "tls_server_name": None,
             "revision": "a" * 64, "result": "pending", "collection_active": False,
             "erp_ingest_verified": False, "credential": {"username": "read", "password": "test"}}
    acks, probes = [], []
    def manifest(*_):
        return {"success": True, "generation": "c" * 64, "version": "b" * 64,
                "routers": [{k: v for k, v in grant.items() if k != "credential"}], "next_cursor": None,
                "collection_active": False, "erp_ingest_verified": False}
    def request(_, inv, token, body=None):
        assert inv == 7 and token == "c" * 64
        if body is None:
            return grant
        acks.append(body)
        return {**grant, **body}
    def run(router, ip, ca, ping, **kwargs):
        probes.append((router, ip, ca, ping, kwargs))
        assert kwargs["test_only"] is True and ping is False
        return {"resource_verified": True, "identity_verified": False}
    result = cycle(config, "c" * 64, "b" * 64, probe, manifest, request, run)
    assert result["passed"] == 1 and acks[0]["revision"] == "a" * 64 and len(probes) == 1
    grant["host"] = "192.168.10.1"
    result = cycle(config, "c" * 64, "b" * 64, probe, manifest, request, run)
    assert result["failed"] == 1 and acks[-1]["reason"] == "local_policy_rejected" and len(probes) == 1
    grant.pop("private_route_confirmed")
    grant.update(transport="api-ssl", access_mode="dst_nat", host="8.8.8.8",
                 source_restriction_confirmed=True, tls_server_name="router.example.net")
    local = local_for_grant(config, grant, probe)
    assert local["tls_server_name"] == "router.example.net"
    try:
        local_for_grant({**config, "allow_public_api_ssl": False}, grant, probe)
    except ValueError:
        pass
    else:
        raise AssertionError("public policy bypass")
    grant.update(transport="api", tls_server_name=None)
    try:
        local_for_grant(config, grant, probe)
    except ValueError:
        pass
    else:
        raise AssertionError("public plaintext bypass")
    print("Oracle host discovery, exact revision and global network policy self-tests passed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--config")
    parser.add_argument("--version")
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    if args.self_test and not (args.config or args.version or args.once):
        self_test()
        return
    if not args.config or not args.once or not isinstance(args.version, str) or not re.fullmatch(r"[0-9a-f]{64}", args.version):
        parser.error("choose --config, --version and --once")
    try:
        probe = load_probe()
        source = Path(args.config)
        config = policy(probe.strict_json(read_host_policy(source)), probe)
        token = os.environ.get("JUPITER_ORACLE_CONFIG_TOKEN", "")
        if not re.fullmatch(r"[0-9a-f]{64}", token):
            raise ValueError("protected host key required")
        try:
            result = cycle(config, token, args.version, probe)
        except (OSError, ValueError, TypeError, KeyError, http.client.HTTPException):
            result = {"state": "erp_unavailable", "collection_active": False}
        print(json.dumps(result, separators=(",", ":")), flush=True)
    except (OSError, ValueError, TypeError, KeyError):
        print('{"state":"invalid_host_policy","collection_active":false}', flush=True)
        sys.exit(2)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""One unprivileged ERP host cycle: discover authorized RouterOS connection tests.

The installed host policy is the network boundary. Device credentials are used
only in memory by the existing read-only probe; this does not enable monitoring.
"""
import argparse
import http.client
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

CAPABILITIES = ["router-api-test", "inspector-snmp-read"]
MAX_ROUTERS = 1000
ROOT_UID = 0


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
            or type(value.get("allow_public_api_ssl")) is not bool):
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


def host_health():
    spec = importlib.util.spec_from_file_location("oracle_host_health", Path(__file__).with_name("oracle-host-health.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.host_health()


def host_request(endpoint, token, query, probe, connect=http.client.HTTPSConnection):
    url = probe.sync_endpoint(endpoint)
    if not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{64}", token):
        raise ValueError("protected Oracle key required")
    conn = connect(url.hostname, port=url.port or 443, timeout=12)
    try:
        headers = {"Authorization": "Bearer " + token, "Accept": "application/json"}
        if query.get("host_manifest") == 1 and query.get("cursor") == 0:
            sample = host_health()
            if sample:
                headers["X-Collector-Health"] = json.dumps(sample, separators=(",", ":"))
        conn.request("GET", url.path + "?" + urlencode({"collector": "oracle-router", **query}), headers=headers)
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
    if access == "dst_nat" and (transport != "api-ssl" or config["allow_public_api_ssl"] is not True):
        raise ValueError("public path rejected by host policy")
    local = {"enabled": True, "erp_inventory_router_id": inv, "telemetry_router_id": tid,
             "expected_routerboard_serial": probe.optional_test_serial(grant),
             "allowed_transport": transport, "allow_public_dst_nat": access == "dst_nat",
             "private_networks": config["private_networks"], "allow_pppoe_changes": False}
    server_name = grant.get("tls_server_name")
    if transport == "api-ssl":
        local["ca_certificate_path"] = config["ca_certificate_path"]
        if server_name is not None:
            local["tls_server_name"] = server_name
    elif server_name is not None:
        raise ValueError("plain API cannot use TLS server name")
    # Validate without creating a socket; this includes optional serial, CIDRs,
    # source/path rules, public TLS, hostname syntax and the explicit mapping.
    probe.enrollment({"enabled": True, "mode": "read-only", "oracle_sync": "test",
                      "endpoint": config["endpoint"], "routers": [local]})
    return local


def cycle(config, token, version, probe, manifest=host_request, request=None, run=None):
    policy(config, probe)
    request = request or probe.sync_request
    run = run or probe.probe
    seen, telemetry, cursor, generation = set(), set(), 0, None
    summary = {"state": "checked", "version": version, "routers": 0,
               "passed": 0, "failed": 0, "unavailable": 0, "collection_active": False}
    for _ in range(21):
        page = manifest(config["endpoint"], token,
                        {"host_manifest": 1, "cursor": cursor, "controller_version": version}, probe)
        current_generation = page.get("generation")
        if generation is None:
            generation = current_generation
        elif generation != current_generation:
            raise ValueError("manifest changed during pagination")
        if not isinstance(page.get("version"), str) or not re.fullmatch(r"[0-9a-f]{64}", page["version"]):
            raise ValueError("invalid approved bundle version")
        entries = page.get("routers")
        if not isinstance(entries, list) or len(entries) > 50:
            raise ValueError("invalid bounded manifest")
        for item in entries:
            if not isinstance(item, dict):
                raise ValueError("invalid manifest entry")
            inv, tid = item.get("router_id"), item.get("telemetry_router_id")
            if (any(type(n) is not int or not 1 <= n <= 9007199254740991 for n in (inv, tid))
                    or inv in seen or tid in telemetry or len(seen) >= MAX_ROUTERS):
                raise ValueError("duplicate or invalid mapping")
            seen.add(inv)
            telemetry.add(tid)
            summary["routers"] += 1
            try:
                grant = request(config["endpoint"], inv, token)
                if (grant.get("router_id") != inv or grant.get("telemetry_router_id") != tid
                        or grant.get("collection_active") is not False or grant.get("erp_ingest_verified") is not False):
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
                    continue
                if (any(grant.get(key) != item.get(key) for key in
                        ("transport", "access_mode", "host", "port", "tls_server_name"))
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
        next_cursor = page.get("next_cursor")
        if next_cursor is None:
            return summary
        if type(next_cursor) is not int or next_cursor <= cursor:
            raise ValueError("invalid manifest cursor")
        cursor = next_cursor
    raise ValueError("host manifest exceeds configured limit")


def self_test():
    probe = load_probe()
    config = {"schema": 1, "mode": "read-only", "allow_pppoe_changes": False,
              "endpoint": "https://erp.example.net/api/nms/agent-config",
              "private_networks": ["10.0.0.0/8"], "allow_public_api_ssl": True,
              "ca_certificate_path": "/etc/ssl/certs/ca-certificates.crt"}
    policy(config, probe)
    grant = {"success": True, "router_id": 7, "telemetry_router_id": 8,
             "transport": "api", "access_mode": "private", "host": "10.2.3.4", "port": 8728,
             "expected_routerboard_serial": None, "tls_server_name": None,
             "revision": "a" * 64, "result": "pending", "collection_active": False,
             "erp_ingest_verified": False, "credential": {"username": "read", "password": "test"}}
    acks, probes = [], []
    def manifest(*_):
        return {"success": True, "generation": "fixture", "version": "b" * 64,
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
    grant.update(transport="api-ssl", access_mode="dst_nat", host="8.8.8.8", tls_server_name="router.example.net")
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
        try:
            module_path = Path(__file__).with_name("oracle-inspector-snmp.py")
            spec = importlib.util.spec_from_file_location("oracle_inspector_snmp", module_path)
            inspector = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(inspector)
            inspector.run(config, token, probe)
        except (OSError, ValueError, TypeError, KeyError, http.client.HTTPException):
            result["inspector"] = "unavailable"
        print(json.dumps(result, separators=(",", ":")), flush=True)
    except (OSError, ValueError, TypeError, KeyError):
        print('{"state":"invalid_host_policy","collection_active":false}', flush=True)
        sys.exit(2)


if __name__ == "__main__":
    main()

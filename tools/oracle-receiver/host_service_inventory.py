#!/usr/bin/env python3
"""Bounded read-only discovery of existing DNSB-LOG / network collector services.

Run only on an authorized Oracle host. No sudo, configuration reads, service
changes, container inspection, process arguments, network or customer data.
Name matches are candidates, not proof of a working data source.
"""
import argparse
import json
import http.client
import re
import subprocess
from urllib.parse import urlsplit

PATTERN = re.compile(r"dnsb|jupiter|mikrotik|routeros|netflow|ipfix|snmp|syslog|collector|nfcapd|nfdump|pmacct|softflowd|telegraf|zabbix|librenms|cacti", re.I)
SAFE_NAME = re.compile(r"[A-Za-z0-9_.@-]{1,128}\Z")
LIMIT = 40
EXPECTED = ("jupiterbd-olt-collector.service", "jupiterbd-switch-collector.service",
            "jupiterbd-mikrotik-api-ssl.service")
LOAD = {"loaded", "not-found", "masked", "error", "bad-setting", "stub", "merged"}
ACTIVE = {"active", "inactive", "failed", "activating", "deactivating", "reloading", "maintenance", "refreshing"}
DOCKER_STATE = {"created", "running", "paused", "restarting", "removing", "exited", "dead"}

def run(args):
    try:
        result = subprocess.run(args, check=False, capture_output=True, text=True, timeout=5)
        if result.returncode != 0 or len(result.stdout) > 1048576:
            return None
        return result.stdout
    except (OSError, subprocess.TimeoutExpired, UnicodeError):
        return None

def candidate(name):
    return bool(SAFE_NAME.fullmatch(name) and PATTERN.search(name))

def status(value, allowed):
    value = (value or "").strip()
    return value if value in allowed else "unknown"

CENTRAL = "jupiterbd-oracle-host.service"
RESULT = {"success", "resources", "protocol", "timeout", "exit-code", "signal", "core-dump",
          "watchdog", "start-limit-hit", "oom-kill", "exec-condition"}
SUBSTATE = {"running", "dead", "failed", "auto-restart", "auto-restart-queued", "start",
            "start-pre", "start-post", "stop", "stop-sigterm", "exited"}

def bounded_number(value):
    value = (value or "").strip()
    return int(value) if re.fullmatch(r"[0-9]{1,9}", value) else None

def central_host_status(query=run):
    # These fixed systemd properties are safe even when the unit is absent.
    # Do not request ExecStart, Environment, credential paths or journal text.
    raw = query(["systemctl", "show", "--no-pager", "-p", "LoadState", "-p", "ActiveState",
                 "-p", "SubState", "-p", "Result", "-p", "ExecMainStatus", "-p", "NRestarts",
                 "--", CENTRAL])
    props = dict(line.split("=", 1) for line in (raw or "").splitlines() if "=" in line)
    return {"name": CENTRAL, "load": status(props.get("LoadState"), LOAD),
            "active": status(props.get("ActiveState"), ACTIVE),
            "substate": status(props.get("SubState"), SUBSTATE),
            "result": status(props.get("Result"), RESULT),
            "exit_status": bounded_number(props.get("ExecMainStatus")),
            "restart_count": bounded_number(props.get("NRestarts")),
            "authenticated_sync_verified": False}

def inventory(query=run):
    names = set()
    availability = {}
    for kind, args in (
        ("unit_files", ["systemctl", "list-unit-files", "--type=service,timer", "--no-legend", "--no-pager"]),
        ("loaded_units", ["systemctl", "list-units", "--all", "--type=service,timer", "--plain", "--no-legend", "--no-pager"]),
    ):
        output = query(args)
        availability[kind] = output is not None
        for line in (output or "").splitlines():
            tokens = line.split()
            if tokens and candidate(tokens[0]) and tokens[0].endswith((".service", ".timer")):
                names.add(tokens[0])
    selected = sorted(names - set(EXPECTED))[:LIMIT]
    services = []
    for unit in (*EXPECTED, *selected):
        if unit.endswith("@.service") or unit.endswith("@.timer"):
            services.append({"name": unit, "load": "template", "active": "unknown"})
            continue
        raw = query(["systemctl", "show", "--no-pager", "-p", "LoadState", "-p", "ActiveState", "--", unit])
        props = dict(line.split("=", 1) for line in (raw or "").splitlines() if "=" in line)
        services.append({"name": unit, "load": status(props.get("LoadState"), LOAD),
                         "active": status(props.get("ActiveState"), ACTIVE)})
    # Docker is queried only using the caller's existing access. Never sudo or
    # inspect container environment, mounts, image history, or logs.
    raw = query(["docker", "ps", "-a", "--format", "{{.Names}}\t{{.State}}"])
    availability["docker_inventory"] = raw is not None
    containers = []
    for line in (raw or "").splitlines():
        name, sep, state = line.partition("\t")
        if sep and candidate(name):
            containers.append({"name": name, "state": status(state, DOCKER_STATE)})
    containers.sort(key=lambda item: item["name"])
    return {"availability": availability, "systemd_candidates": services,
            "central_host": central_host_status(query),
            "additional_units_capped": len(names - set(EXPECTED)) > LIMIT,
            "container_candidates": containers[:LIMIT], "containers_capped": len(containers) > LIMIT,
            "live_polling_verified": False, "configuration_modified": False}

def erp_origin_parts(origin):
    # Operator-supplied origin only; never read a URL from a remote response.
    if not isinstance(origin, str) or len(origin) > 512 or any(ord(c) <= 32 or ord(c) >= 127 for c in origin):
        raise ValueError("invalid ERP HTTPS origin")
    parsed = urlsplit(origin)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
            or parsed.password is not None or parsed.path not in ("", "/")
            or parsed.query or parsed.fragment or "?" in origin or "#" in origin):
        raise ValueError("invalid ERP HTTPS origin")
    if not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?", parsed.hostname):
        raise ValueError("invalid ERP hostname")
    port = parsed.port if parsed.port is not None else 443
    if not 1 <= port <= 65535:
        raise ValueError("invalid ERP port")
    return parsed.hostname, port


def erp_connectivity(connect=http.client.HTTPSConnection, origin="https://erp.jupiterbd.net"):
    """One configured-origin TLS-verified GET; no cookies, auth token or response body."""
    host, port = erp_origin_parts(origin)
    result = {"erp_origin": f"https://{host}" + (f":{port}" if port != 443 else ""), "https_reachable": False,
              "http_status": None, "release_sha": None, "auth_guard_verified": False,
              "authenticated_sync_verified": False, "configuration_modified": False}
    conn = None
    try:
        # HTTPSConnection verifies certificates and does not follow redirects.
        conn = connect(host, port=port, timeout=8)
        conn.request("GET", "/api/dashboard", headers={"Cache-Control": "no-cache"})
        response = conn.getresponse()
        result["https_reachable"] = True
        result["http_status"] = response.status
        sha = response.getheader("X-Jupiter-Release-Sha") or ""
        if re.fullmatch(r"[0-9a-f]{40}", sha):
            result["release_sha"] = sha
        result["auth_guard_verified"] = response.status == 401 and result["release_sha"] is not None
    except (OSError, http.client.HTTPException):
        # Never emit an exception string, response headers/body or credentials.
        pass
    finally:
        if conn is not None:
            conn.close()
    return result

def self_test():
    seen = []
    def fixture(args):
        seen.append(args)
        if args[1] == "list-unit-files":
            return "DNSB-LOG.service enabled\ncollector@.service disabled\nother.service enabled\n"
        if args[1] == "list-units":
            return "legacy-snmp.service loaded active running PRIVATE_COMMAND\n"
        if args[0] == "docker":
            return "jupiterbd-oracle-receiver\trunning\nunrelated\trunning\n"
        return "LoadState=loaded\nActiveState=active\nUnrelated=PRIVATE_VALUE\n"
    result = inventory(fixture)
    data = json.dumps(result)
    assert "DNSB-LOG.service" in data and "legacy-snmp.service" in data
    assert "jupiterbd-oracle-receiver" in data
    assert "PRIVATE" not in data and "unrelated" not in data and "other.service" not in data
    assert all(args[0] in ("systemctl", "docker") for args in seen)
    assert result["configuration_modified"] is False and result["live_polling_verified"] is False
    central = central_host_status(lambda args: "LoadState=loaded\nActiveState=activating\nSubState=auto-restart\nResult=exit-code\nExecMainStatus=2\nNRestarts=6\nEnvironment=PRIVATE_TOKEN\n")
    assert central == {"name": CENTRAL, "load": "loaded", "active": "activating",
                       "substate": "auto-restart", "result": "exit-code",
                       "exit_status": 2, "restart_count": 6, "authenticated_sync_verified": False}
    malformed = central_host_status(lambda args: "Result=PRIVATE\nNRestarts=PRIVATE\nExecMainStatus=1234567890123\n")
    assert malformed["result"] == "unknown" and malformed["exit_status"] is None
    assert malformed["restart_count"] is None and "PRIVATE" not in json.dumps(malformed)
    missing = inventory(lambda args: None)
    assert not any(missing["availability"].values())
    assert all(s["active"] == "unknown" for s in missing["systemd_candidates"])
    class Reply:
        def __init__(self, status, sha):
            self.status, self.sha = status, sha
        def getheader(self, name):
            assert name == "X-Jupiter-Release-Sha"
            return self.sha

    def fixture_connection(code, sha):
        class Connection:
            def __init__(self, host, port, timeout):
                assert (host, port, timeout) == ("erp.jupiterbd.net", 443, 8)
            def request(self, method, path, headers):
                assert (method, path) == ("GET", "/api/dashboard")
                assert headers == {"Cache-Control": "no-cache"}
            def getresponse(self):
                return Reply(code, sha)
            def close(self):
                pass
        return Connection

    for code, sha, verified in [(401, "a"*40, True), (302, "a"*40, False),
                                (200, "a"*40, False), (401, "PRIVATE", False),
                                (503, None, False)]:
        probe = erp_connectivity(fixture_connection(code, sha))
        assert probe["https_reachable"] and probe["http_status"] == code
        assert probe["auth_guard_verified"] is verified
        assert not probe["authenticated_sync_verified"]
        assert "PRIVATE" not in json.dumps(probe)
    def unreachable(*args, **kwargs):
        raise OSError("PRIVATE network error")
    probe = erp_connectivity(unreachable)
    assert not probe["https_reachable"] and not probe["auth_guard_verified"]
    assert "PRIVATE" not in json.dumps(probe)
    assert erp_origin_parts("https://isp.example.net:8443/") == ("isp.example.net", 8443)
    for invalid in ("http://isp.example.net", "https://user:secret@isp.example.net",
                    "https://isp.example.net/path", "https://isp.example.net?x=1",
                    "https://isp.example.net:0", "https://isp.example.net:65536",
                    "https://isp.example.net#fragment", "https://isp.example.net\n"):
        try:
            erp_connectivity(unreachable, origin=invalid)
        except ValueError:
            pass
        else:
            raise AssertionError("invalid origin accepted")
    class CustomConnection:
        def __init__(self, host, port, timeout):
            assert (host, port, timeout) == ("isp.example.net", 8443, 8)
        def request(self, method, path, headers):
            assert (method, path, headers) == ("GET", "/api/dashboard", {"Cache-Control": "no-cache"})
        def getresponse(self):
            return Reply(401, "b"*40)
        def close(self):
            pass
    custom = erp_connectivity(CustomConnection, origin="https://isp.example.net:8443")
    assert custom["erp_origin"] == "https://isp.example.net:8443" and custom["auth_guard_verified"]
    print("Synthetic DNSB-LOG service inventory and ERP connectivity checks passed")

if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--self-test", action="store_true")
    mode.add_argument("--erp-connectivity", action="store_true")
    p.add_argument("--erp-origin", default=None, help="Explicit HTTPS origin for ERP connectivity check")
    args = p.parse_args()
    if args.erp_origin is not None and not args.erp_connectivity:
        p.error("--erp-origin requires --erp-connectivity")
    if args.self_test:
        self_test()
    elif args.erp_connectivity:
        try:
            probe = erp_connectivity(origin=args.erp_origin or "https://erp.jupiterbd.net")
        except ValueError:
            p.error("invalid ERP HTTPS origin")
        print(json.dumps(probe, indent=2, sort_keys=True))
        if not probe["auth_guard_verified"]:
            raise SystemExit(1)
    else:
        print(json.dumps(inventory(), indent=2, sort_keys=True))

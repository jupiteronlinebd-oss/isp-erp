#!/usr/bin/env python3
"""Bounded read-only discovery of existing DNSB-LOG / network collector services.

Run only on an authorized Oracle host. No sudo, configuration reads, service
changes, container inspection, process arguments, network or customer data.
Name matches are candidates, not proof of a working data source.
"""
import argparse
import json
import re
import subprocess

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

def inventory(query=run):
    names = set()
    availability = {}
    for kind, args in (
        ("unit_files", ["systemctl", "list-unit-files", "--type=service", "--type=timer", "--no-legend", "--no-pager"]),
        ("loaded_units", ["systemctl", "list-units", "--all", "--type=service", "--type=timer", "--plain", "--no-legend", "--no-pager"]),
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
            "additional_units_capped": len(names - set(EXPECTED)) > LIMIT,
            "container_candidates": containers[:LIMIT], "containers_capped": len(containers) > LIMIT,
            "live_polling_verified": False, "configuration_modified": False}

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
    missing = inventory(lambda args: None)
    assert not any(missing["availability"].values())
    assert all(s["active"] == "unknown" for s in missing["systemd_candidates"])
    print("Synthetic DNSB-LOG service inventory checks passed")

if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--self-test", action="store_true")
    args = p.parse_args()
    if args.self_test:
        self_test()
    else:
        print(json.dumps(inventory(), indent=2, sort_keys=True))

#!/usr/bin/env python3
"""Offline OLT collector configuration validation for Oracle Ubuntu.
No device access, secrets, database changes or service activation.
"""
import json
import re
import sys
from pathlib import Path

def fail(msg):
    raise SystemExit("CONFIG ERROR: " + msg)

path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("/etc/jupiterbd/olt-collector.json")
try:
    config = json.loads(path.read_text(encoding="utf-8"))
except (OSError, ValueError) as exc:
    fail(str(exc))
if config.get("endpoint") != "https://erp.jupiterbd.net/api/olt/collector":
    fail("expected HTTPS ERP OLT collector endpoint")
interval = config.get("interval_seconds", 60)
if type(interval) is not int or not 30 <= interval <= 3600:
    fail("interval_seconds must be 30–3600")
olts = config.get("olts")
if not isinstance(olts, list) or not olts:
    fail("at least one configured OLT required")
ids = set()
env_name = re.compile(r"^[A-Z][A-Z0-9_]+$")
oid_pattern = re.compile(r"^1(?:\.\d+){3,}$")
for olt in olts:
    device_id = olt.get("device_id")
    if type(device_id) is not int or device_id < 1 or device_id in ids:
        fail("device_id must be unique positive integer")
    ids.add(device_id)
    host = olt.get("host")
    if not isinstance(host, str) or not host or host.startswith("192.0.2.") or host == "PRIVATE_ROUTER_IP":
        fail(f"device {device_id}: replace placeholder management host")
    port = olt.get("port", 161)
    if type(port) is not int or not 1 <= port <= 65535:
        fail(f"device {device_id}: invalid UDP port")
    version = olt.get("snmp_version")
    if version not in ("v2c", "v3"):
        fail(f"device {device_id}: SNMP version must be v2c/v3")
    required = ["community_env"] if version == "v2c" else ["auth_key_env", "priv_key_env"]
    for field in required:
        name = olt.get(field)
        if not isinstance(name, str) or not env_name.fullmatch(name):
            fail(f"device {device_id}: invalid secret variable reference {field}")
    if version == "v3" and not olt.get("user"):
        fail(f"device {device_id}: SNMPv3 username required")
    columns = olt.get("columns")
    if not isinstance(columns, dict):
        fail(f"device {device_id}: missing vendor MIB columns")
    total = 0
    for kind in ("pon", "onu"):
        group = columns.get(kind)
        if not isinstance(group, list):
            fail(f"device {device_id}: {kind} columns must be an array")
        total += len(group)
        for column in group:
            if not isinstance(column, dict) or column.get("field") not in ("key", "pon_key", "status", "rx_power_dbm", "tx_power_dbm"):
                fail(f"device {device_id}: invalid {kind} column")
            if not isinstance(column.get("oid"), str) or not oid_pattern.fullmatch(column["oid"]):
                fail(f"device {device_id}: invalid or placeholder OID")
            if column["field"] == "status":
                mapping = column.get("value_map")
                allowed = {"up", "down", "degraded", "unknown"} if kind == "pon" else {"online", "offline", "los", "unknown"}
                if not isinstance(mapping, dict) or not mapping or any(str(v).lower() not in allowed for v in mapping.values()):
                    fail(f"device {device_id}: invalid status value_map")
            if "scale" in column:
                scale = column["scale"]
                if isinstance(scale, bool) or not isinstance(scale, (int, float)) or not -100000 <= scale <= 100000:
                    fail(f"device {device_id}: invalid optical scale")
    if not total:
        fail(f"device {device_id}: no verified OIDs configured")
print(f"OLT configuration structure passed for {len(olts)} device(s); network/OID semantics not verified")

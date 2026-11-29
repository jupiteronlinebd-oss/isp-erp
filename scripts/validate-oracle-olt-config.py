#!/usr/bin/env python3
"""Offline OLT collector configuration validation for Oracle Ubuntu.
No device access, secrets, database changes or service activation.
"""
import json
import ipaddress
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

def fail(msg):
    raise SystemExit("CONFIG ERROR: " + msg)

path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("/etc/jupiterbd/olt-collector.json")
try:
    config = json.loads(path.read_text(encoding="utf-8"))
except (OSError, ValueError) as exc:
    fail(str(exc))
endpoint = config.get("endpoint")
try:
    if not isinstance(endpoint, str) or not endpoint.startswith("https://") or re.search(r"[\s\\?#]", endpoint):
        raise ValueError
    url = urlsplit(endpoint)
    if (url.scheme != "https" or not url.hostname or url.username is not None
            or url.password is not None or url.path != "/api/olt/collector"
            or url.query or url.fragment or "%" in url.netloc
            or (url.port is not None and not 1 <= url.port <= 65535)):
        raise ValueError
except ValueError:
    fail("expected explicit HTTPS ERP OLT collector endpoint")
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
    if "access_paths" in olt:
        paths=olt["access_paths"]
        name=olt.get("expected_sys_name")
        obj=olt.get("expected_sys_object_id")
        if not isinstance(name,str) or not name.strip() or name!=name.strip() or len(name)>255 or not isinstance(obj,str) or len(obj)>128 or not oid_pattern.fullmatch(obj):
            fail(f"device {device_id}: verify SNMP identity before alternate paths")
        if not isinstance(paths,list) or not 1<=len(paths)<=2:
            fail(f"device {device_id}: configure one or two access paths")
        private_networks=tuple(map(ipaddress.ip_network,("10.0.0.0/8","172.16.0.0/12","192.168.0.0/16","100.64.0.0/10")))
        excluded=tuple(map(ipaddress.ip_network,("0.0.0.0/8","127.0.0.0/8","169.254.0.0/16","192.0.0.0/24","192.0.2.0/24","192.88.99.0/24","198.18.0.0/15","198.51.100.0/24","203.0.113.0/24","224.0.0.0/3")))
        seen_paths=set()
        for access in paths:
            if not isinstance(access,dict) or set(access)!={"mode","host","port"} or not isinstance(access["host"],str) or type(access["port"]) is not int or not 1<=access["port"]<=65535:
                fail(f"device {device_id}: invalid explicit SNMP path")
            try:
                ip=ipaddress.IPv4Address(access["host"])
            except ValueError:
                fail(f"device {device_id}: explicit IPv4 required")
            private=any(ip in net for net in private_networks)
            if access["mode"]=="private":
                if not private:fail(f"device {device_id}: private path requires private IPv4")
            elif access["mode"]=="dst_nat":
                if version!="v3" or private or any(ip in net for net in excluded):
                    fail(f"device {device_id}: public DST-NAT requires SNMPv3 authPriv")
            else:fail(f"device {device_id}: invalid SNMP access mode")
            key=(ip,access["port"])
            if key in seen_paths:fail(f"device {device_id}: duplicate SNMP path")
            seen_paths.add(key)
        if (paths[0]["host"],paths[0]["port"])!=(host,port):
            fail(f"device {device_id}: primary path must match host/port")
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
            if not isinstance(column, dict) or column.get("field") not in ("key", "pon_key", "status", "rx_power_dbm", "tx_power_dbm", "distance_m"):
                fail(f"device {device_id}: invalid {kind} column")
            if column["field"] == "distance_m" and (kind != "onu" or type(column.get("scale",1)) not in (int,float) or not 0 < column.get("scale",1) <= 100000):
                fail(f"device {device_id}: distance requires a positive ONU metres scale")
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

#!/usr/bin/env python3
"""Offline regression tests for Oracle Ubuntu OLT config activation validator."""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

validator = Path("scripts/validate-oracle-olt-config.py")
example = json.loads(Path("scripts/olt-snmp-readonly.example.json").read_text())

def check(config, expected_ok):
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "olt.json"
        path.write_text(json.dumps(config))
        result = subprocess.run([sys.executable, str(validator), str(path)], capture_output=True, text=True)
        if (result.returncode == 0) != expected_ok:
            raise AssertionError(f"Unexpected validation result: {result.returncode}: {result.stdout} {result.stderr}")

check(example, False)
valid = {
    "endpoint": "https://erp.jupiterbd.net/api/olt/collector",
    "interval_seconds": 60,
    "olts": [{
        "device_id": 1, "host": "10.10.10.2", "port": 161,
        "snmp_version": "v3", "user": "readonly",
        "auth_key_env": "OLT_SNMP_AUTH_KEY",
        "priv_key_env": "OLT_SNMP_PRIV_KEY",
        "columns": {"pon": [{"field": "status", "oid": "1.3.6.1.4.1.99999.1", "value_map": {"1": "up"}}], "onu": []}
    }]
}
# Synthetic OID tests syntax only; they are NOT evidence of a real vendor MIB.
check(valid, True)
for endpoint in ("https://erp.example.net/api/olt/collector",
                 "https://erp.example.net:8443/api/olt/collector"):
    check({**valid, "endpoint": endpoint}, True)
for endpoint in ("http://erp.example.net/api/olt/collector",
                 "https://user:pass@erp.example.net/api/olt/collector",
                 "https://erp.example.net/api/switch/collector",
                 "https://erp.example.net/api/olt/collector?x=1",
                 "https://erp.example.net/api/olt/collector#x",
                 "https://erp.example.net:70000/api/olt/collector", None):
    check({**valid, "endpoint": endpoint}, False)
for mutate in (
    lambda c: c["olts"][0].update(host="192.0.2.10"),
    lambda c: c["olts"][0].update(port=70000),
    lambda c: c["olts"][0]["columns"].update(pon=[]),
    lambda c: c["olts"][0]["columns"]["pon"][0].update(oid="PLACEHOLDER"),
    lambda c: c["olts"][0]["columns"]["pon"][0].update(value_map={"1": "invalid"}),
):
    variant = json.loads(json.dumps(valid))
    mutate(variant)
    check(variant, False)
print("Oracle OLT configuration activation-gate tests passed")
# Synthetic-only alternate path validation; no network requests.
dual=json.loads(json.dumps(valid))
dual["olts"][0].update(host="8.8.8.8",port=1161,expected_sys_name="fixture",
    expected_sys_object_id="1.3.6.1.4.1.99999",access_paths=[
        {"mode":"dst_nat","host":"8.8.8.8","port":1161},
        {"mode":"private","host":"10.10.10.2","port":161}])
check(dual,True)
for mutate in (
    lambda d:d.update(snmp_version="v2c",community_env="OLT_RO"),
    lambda d:d.update(expected_sys_name=""),
    lambda d:d["access_paths"][1].update(host="1.1.1.1"),
    lambda d:d["access_paths"][1].update(mode="unknown"),
    lambda d:d["access_paths"][1].update(secret="not-allowed"),
    lambda d:d["access_paths"].append(d["access_paths"][0]),
    lambda d:d.update(port=1162),
):
    c=json.loads(json.dumps(dual));mutate(c["olts"][0]);check(c,False)
print("Explicit SNMP access path configuration gates passed")

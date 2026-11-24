#!/usr/bin/env python3
"""Offline preflight for optional Oracle Ubuntu MikroTik API-SSL config.

Does not connect to devices, read credentials, or modify the ERP.
"""
import ipaddress
import json
import sys
import subprocess
from pathlib import Path

def fail(message):
    raise SystemExit("CONFIG ERROR: " + message)

path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("scripts/mikrotik/oracle-api-ssl.optional.example.json")
try:
    data = json.loads(path.read_text(encoding="utf-8"))
except (OSError, ValueError) as exc:
    fail(str(exc))
if data.get("enabled") is not False:
    fail("template must remain disabled until explicitly activated")
if data.get("mode") != "read-only" or data.get("transport") != "api-ssl":
    fail("only read-only API-SSL is supported by this template")
if data.get("tls_verify") is not True:
    fail("TLS certificate verification must remain enabled")
port = data.get("default_port")
if type(port) is not int or not 1 <= port <= 65535:
    fail("invalid default_port")
interval = data.get("poll_interval_seconds")
if type(interval) is not int or not 30 <= interval <= 3600:
    fail("poll_interval_seconds must be 30–3600")
if data.get("routers") != []:
    fail("no router should be activated in the disabled example")
example = data.get("_router_example")
if not isinstance(example, dict) or example.get("enabled") is not False:
    fail("router example must be disabled")
if example.get("allow_pppoe_changes") is not False:
    fail("PPPoE writes must remain disabled")
if example.get("password_env") != "JUPITER_MIKROTIK_API_PASSWORD":
    fail("password must be referenced by environment variable, not embedded")
if example.get("username_env") != "JUPITER_MIKROTIK_API_USER":
    fail("username must be referenced by environment variable, not embedded")
if example.get("management_host") != "PRIVATE_ROUTER_IP":
    fail("example must not embed a real management IP")
if example.get("alternate_management_hosts", []) != []:
    fail("example must not activate an alternate management path")
print("Oracle MikroTik API-SSL optional config preflight passed (disabled; no network calls)")

# Exercise the host probe protocol and fixed read-only command list without a network.
subprocess.run([sys.executable, str(Path(__file__).parent / 'mikrotik/oracle-api-ssl-probe.py'), '--self-test'], check=True)

# Transport selection must preserve the working API-SSL and HTTPS flows; an
# Oracle draft is never submitted to the existing direct Test & Save endpoint.
page = Path("app/routes/module-placeholder.tsx").read_text(encoding="utf-8")
assert 'data-section-key="mikrotik-registration-transport"' in page
assert all(x in page for x in ("API · Private / Oracle", "API-SSL · TLS", "HTTPS Agent · CGNAT"))
assert 'onSubmit={saveRouter}' in page and '<MikrotikPppoeAgentSetup routers={savedRouters}' in page
assert 'onSubmit={prepareOracleConfig}' in page and 'enabled:false,mode:"read-only"' in page
assert 'source_restriction_confirmed:false' in page and 'private_route_confirmed:false' in page
assert 'erp_ingest_verified' not in page  # do not fake an ingest receipt
print("Three transport choices preserve existing registration and export only a disabled Oracle draft")

assert 'operation:"oracle_router_stage"' in page and 'operation:"oracle_router_status"' in page
assert 'Download one-time Oracle enrollment' in page and 'Test & Save via Oracle' in page
assert 'allow_public_dst_nat:false,private_networks:[]' in page
print("Oracle test stage and one-time enrollment are separate from direct API and live collection")

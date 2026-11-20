#!/usr/bin/env python3
"""Static compatibility checks for the optional LAN OLT SNMP collector and Worker receiver.
No network calls, secrets, production database, or device changes.
"""
from pathlib import Path

collector = Path("scripts/olt-snmp-readonly-collector.mjs").read_text()
receiver = Path("app/routes/api.olt-collector.tsx").read_text()
assert 'endpoint.protocol !== "https:"' in collector
assert 'endpoint.pathname !== "/api/olt/collector"' in collector
assert 'OLT_COLLECTOR_TOKEN' in collector and 'OLT_COLLECTOR_TOKEN' in receiver
assert 'snmp.createSession' in collector and 'snmp.createV3Session' in collector
assert 'snmp.set(' not in collector and 'session.set(' not in collector
assert 'process.on("SIGTERM"' in collector and 'process.on("SIGINT"' in collector
assert 'Number.isSafeInteger(port) || port < 1 || port > 65535' in collector
assert 'typeof olt.host !== "string"' in collector
assert '["up", "down", "degraded", "unknown"]' in collector
assert '["up", "down", "degraded", "unknown"]' in receiver
assert '["online", "offline", "los", "unknown"]' in collector
assert '["online", "offline", "los", "unknown"]' in receiver
assert 'reading >= -80 && reading <= 25' in collector
assert 'value >= -80 && value <= 25' in receiver
assert 'validKey(row.key)' in collector
assert 'itemKey(r.key)' in receiver
assert 'rows.slice(i, i + 100)' in collector
assert 'data.readings.length > 150' in receiver
assert 'source_timestamp: timestamp' in collector
assert 'safeSecretEqual(auth[1], expected)' in receiver
assert 'ON CONFLICT(device_id) DO UPDATE' in receiver
print("OLT collector/receiver compatibility checks passed")

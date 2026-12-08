#!/usr/bin/env python3
"""Regression checks for ONU-to-PPPoE MAC matching; no production DB access."""
from pathlib import Path
import re
import sqlite3

source = (Path(__file__).resolve().parents[1] / "app/routes/api.nms.ingest.tsx").read_text()
assert 'confidence<>' + "'manual'" in source, "manual mapping must be protected"
assert re.search(r"NOT EXISTS\s*\(SELECT 1 FROM network_pppoe_sessions other", source)
assert "/^[0-9A-F]{12}$/.test(mac)" in source
assert r'replace(/[:\-\s]/g,"")' in source, "ONU MAC must normalize separators and whitespace"

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE network_pppoe_sessions(
  customer_id INTEGER, pppoe_username TEXT, caller_id TEXT,
  status TEXT, last_seen_at TEXT
);
""")
query = """
SELECT s.customer_id,s.pppoe_username,s.caller_id
FROM network_pppoe_sessions s
WHERE s.status='active' AND s.customer_id IS NOT NULL
AND replace(replace(replace(upper(trim(s.caller_id)),':',''),'-',''),' ','')=?
AND NOT EXISTS (
 SELECT 1 FROM network_pppoe_sessions other
 WHERE other.status='active' AND other.customer_id IS NOT NULL
 AND other.customer_id<>s.customer_id
 AND replace(replace(replace(upper(trim(other.caller_id)),':',''),'-',''),' ','')=?
)
ORDER BY s.last_seen_at DESC LIMIT 1
"""
mac = "AABBCCDDEEFF"
def match():
    return db.execute(query, (mac, mac)).fetchall()
db.execute("INSERT INTO network_pppoe_sessions VALUES(1,'one','AA:BB:CC:DD:EE:FF','active','2026-11-22')")
assert len(match()) == 1
db.execute("INSERT INTO network_pppoe_sessions VALUES(1,'one-other','AA-BB-CC-DD-EE-FF','active','2026-11-23')")
assert len(match()) == 1 and match()[0][0] == 1, "same-customer multiple sessions must map"
db.execute("INSERT INTO network_pppoe_sessions VALUES(2,'two','AA BB CC DD EE FF','active','2026-11-24')")
assert not match(), "different-customer collision must not auto-map"
db.execute("UPDATE network_pppoe_sessions SET status='inactive' WHERE customer_id=2")
assert len(match()) == 1, "inactive conflicting session must not block mapping"
db.execute("UPDATE network_pppoe_sessions SET customer_id=NULL WHERE customer_id=1")
assert not match(), "unassigned sessions must not map"
print("PASS: ONU MAC mapping collision, duplicate-session, inactive and unknown-customer regression checks")

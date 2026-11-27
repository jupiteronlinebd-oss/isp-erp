#!/usr/bin/env python3
"""Regression for add-only five-vendor OLT discovery metadata, never a network test."""
import pathlib
import sqlite3

root = pathlib.Path(__file__).resolve().parents[1]
sql = (root / "migrations/0125_olt_four_vendor_discovery_profiles.sql").read_text()
db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE olt_vendor_profiles (
  vendor_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  model_pattern TEXT NOT NULL DEFAULT '*',
  snmp_version_support TEXT NOT NULL,
  profile_status TEXT NOT NULL CHECK(profile_status IN ('discovery_only','verified','disabled')),
  notes TEXT,
  UNIQUE(vendor_key,model_pattern)
);
INSERT INTO olt_vendor_profiles
  (vendor_key,display_name,model_pattern,snmp_version_support,profile_status,notes)
VALUES ('cdata','C-Data','*','v3','verified','Existing reviewed profile must remain unchanged');
""")
db.executescript(sql)
db.executescript(sql)

names = {"cdata": "C-Data", "vsol": "VSOL", "bdcom": "BDCOM", "richerlink": "RicherLink", "ecom": "Ecom"}
rows = db.execute("SELECT vendor_key,display_name,profile_status,notes,snmp_version_support FROM olt_vendor_profiles").fetchall()
assert len(rows) == 5, rows
for key, title in names.items():
    record = next((row for row in rows if row[0] == key), None)
    assert record and record[1] == title, (key, record)
    if key != "cdata":
        assert record[2] == "discovery_only", record
        assert "v2c" in record[4] and "v3" in record[4], record
assert next(row for row in rows if row[0] == "cdata") == (
    "cdata","C-Data","verified","Existing reviewed profile must remain unchanged","v3"
), "The migration must not overwrite existing approved profiles"
ecom = next(row for row in rows if row[0] == "ecom")
assert "C-Data" in ecom[3] and "only after verifying" in ecom[3], "Ecom must not be blindly assigned C-Data OIDs"
assert "UPDATE " not in sql.upper() and "DELETE " not in sql.upper(), "Migration must stay insert-only"
print("PASS: five vendor records, idempotent insert-only, previous verified profile preserved")

# Additional manufacturer families are catalog-only. Replaying a migration must
# not replace an independently verified model or activate any connector.
extra = (ROOT / "migrations/2026-11-27-olt-additional-vendor-discovery.sql").read_text()
db.executescript(extra)
db.executescript(extra)
for vendor in ("huawei", "hsgq", "corelink", "solitine"):
    status = db.execute("SELECT profile_status FROM olt_vendor_profiles WHERE vendor_key=? AND model_pattern='*'", (vendor,)).fetchone()
    assert status == ("discovery_only",), (vendor, status)
assert db.execute("SELECT COUNT(*) FROM olt_vendor_profiles").fetchone()[0] == 9
print("PASS: additional OLT families remain discovery-only and idempotent")

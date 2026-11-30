CREATE TABLE IF NOT EXISTS staff_network_guard (
 tenant_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),
 mode TEXT NOT NULL CHECK(mode IN('flag','block')), countries TEXT NOT NULL,
 proxy_asns TEXT NOT NULL, allowed_ips TEXT NOT NULL, allowed_staff TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0), updated_by INTEGER NOT NULL REFERENCES staff(id)
);

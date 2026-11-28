-- Legacy ERP tables belong to a single physically isolated tenant D1 binding.
-- New settings and operational counters are also explicitly tenant-keyed.
CREATE TABLE IF NOT EXISTS public_bill_portal_settings (
 tenant_id TEXT PRIMARY KEY,
 tenant_slug TEXT NOT NULL UNIQUE,
 origin TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
 updated_by INTEGER NOT NULL,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS public_bill_lookup_limits (
 tenant_id TEXT NOT NULL,
 bucket TEXT NOT NULL,
 window_number INTEGER NOT NULL CHECK(window_number>=0),
 used INTEGER NOT NULL CHECK(used>=0),
 PRIMARY KEY(tenant_id,bucket,window_number)
);
CREATE INDEX IF NOT EXISTS public_bill_lookup_limits_window
 ON public_bill_lookup_limits(tenant_id,window_number);

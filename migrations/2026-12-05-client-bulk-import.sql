-- The installation runs on its own ERP D1. Scope all import state by the verified installation identity.
CREATE TABLE IF NOT EXISTS client_import_settings (
 tenant_id TEXT PRIMARY KEY, singleton INTEGER NOT NULL DEFAULT 1 UNIQUE CHECK(singleton=1),
 pdf_enabled INTEGER NOT NULL DEFAULT 0 CHECK(pdf_enabled IN (0,1)),
 max_bulk_import_rows INTEGER NOT NULL DEFAULT 5000 CHECK(max_bulk_import_rows BETWEEN 1 AND 100000),
 duplicate_mode TEXT NOT NULL DEFAULT 'skip' CHECK(duplicate_mode IN ('skip','update')),
 revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS client_import_jobs (
 tenant_id TEXT NOT NULL REFERENCES client_import_settings(tenant_id), job_id TEXT NOT NULL, staff_id INTEGER NOT NULL,
 total INTEGER NOT NULL, next_offset INTEGER NOT NULL DEFAULT 0, router_id INTEGER, format TEXT NOT NULL, revision INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,job_id)
);
CREATE TABLE IF NOT EXISTS client_import_chunks (
 tenant_id TEXT NOT NULL, job_id TEXT NOT NULL, start_row INTEGER NOT NULL, digest TEXT NOT NULL,
 PRIMARY KEY(tenant_id,job_id,start_row), FOREIGN KEY(tenant_id,job_id) REFERENCES client_import_jobs(tenant_id,job_id)
);
CREATE TABLE IF NOT EXISTS client_import_results (
 tenant_id TEXT NOT NULL, job_id TEXT NOT NULL, row_no INTEGER NOT NULL, client_code TEXT NOT NULL, username TEXT NOT NULL,
 decision TEXT NOT NULL, reason TEXT NOT NULL, customer_id INTEGER, payload TEXT NOT NULL,
 PRIMARY KEY(tenant_id,job_id,row_no), FOREIGN KEY(tenant_id,job_id) REFERENCES client_import_jobs(tenant_id,job_id)
);
CREATE INDEX IF NOT EXISTS client_import_seen_codes ON client_import_results(tenant_id,job_id,client_code);
CREATE INDEX IF NOT EXISTS client_import_seen_users ON client_import_results(tenant_id,job_id,username);
CREATE INDEX IF NOT EXISTS client_import_code_match ON customers(lower(trim(client_code)));
CREATE INDEX IF NOT EXISTS client_import_user_match ON customers(lower(trim(username)));
CREATE INDEX IF NOT EXISTS client_import_pppoe_match ON customers(lower(trim(pppoe_username)));
CREATE INDEX IF NOT EXISTS client_import_name_match ON customers(lower(trim(name)));
CREATE TABLE IF NOT EXISTS client_import_metadata (
 tenant_id TEXT NOT NULL, customer_id INTEGER NOT NULL REFERENCES customers(id), zone TEXT, speed TEXT, balance_due TEXT,
 PRIMARY KEY(tenant_id,customer_id)
);
CREATE TABLE IF NOT EXISTS client_import_guard (
 tenant_id TEXT PRIMARY KEY, allowed INTEGER NOT NULL CONSTRAINT client_import_state_changed CHECK(allowed=1)
);


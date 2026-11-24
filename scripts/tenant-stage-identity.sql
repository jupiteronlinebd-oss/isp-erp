-- Apply only to a newly provisioned synthetic staging business DB.
-- This file deliberately does not belong to the production migrations directory.
CREATE TABLE IF NOT EXISTS saas_stage_identity (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 63),
  origin TEXT NOT NULL CHECK(length(origin) BETWEEN 9 AND 261)
);
CREATE TRIGGER IF NOT EXISTS saas_stage_identity_no_update BEFORE UPDATE ON saas_stage_identity BEGIN
 SELECT RAISE(ABORT,'Stage identity is immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_stage_identity_no_delete BEFORE DELETE ON saas_stage_identity BEGIN
 SELECT RAISE(ABORT,'Stage identity is immutable');
END;

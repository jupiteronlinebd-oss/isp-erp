-- Install in the tenant's ERP database alongside the existing customer settings and audit.
CREATE TABLE IF NOT EXISTS staff_grace_limits (
  tenant_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  can_grant_grace_period INTEGER NOT NULL CHECK (can_grant_grace_period IN (0,1)),
  max_days INTEGER CHECK (max_days >= 0),
  max_per_cycle INTEGER CHECK (max_per_cycle >= 0),
  revision INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, subject)
);

CREATE TABLE IF NOT EXISTS staff_grace_grants (
  id INTEGER PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  actor_staff_id INTEGER NOT NULL REFERENCES staff(id),
  cycle TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  ends_ms INTEGER,
  stored_value TEXT NOT NULL,
  connection_version INTEGER NOT NULL,
  CHECK (ends_ms IS NULL OR ends_ms > created_ms)
);
CREATE INDEX IF NOT EXISTS staff_grace_cycle ON staff_grace_grants(tenant_id, customer_id, cycle);
CREATE INDEX IF NOT EXISTS staff_grace_customer ON staff_grace_grants(tenant_id, customer_id, id DESC);
CREATE TRIGGER IF NOT EXISTS staff_grace_immutable_update BEFORE UPDATE ON staff_grace_grants
BEGIN SELECT RAISE(ABORT,'immutable grace grant'); END;
CREATE TRIGGER IF NOT EXISTS staff_grace_immutable_delete BEFORE DELETE ON staff_grace_grants
BEGIN SELECT RAISE(ABORT,'immutable grace grant'); END;

-- A single outstanding deadline per customer. The immutable grant retains its history.
CREATE TABLE IF NOT EXISTS staff_grace_deadlines (
  tenant_id TEXT NOT NULL, customer_id INTEGER NOT NULL,
  grant_id INTEGER NOT NULL UNIQUE REFERENCES staff_grace_grants(id),
  ends_ms INTEGER NOT NULL,
  PRIMARY KEY (tenant_id,customer_id)
);
CREATE INDEX IF NOT EXISTS staff_grace_due ON staff_grace_deadlines(tenant_id, ends_ms);

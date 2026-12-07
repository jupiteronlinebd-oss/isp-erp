-- Candidate-only custom SMS storage. No dispatcher or live API is enabled.
-- Invoice notifications keep their existing queue. Never apply to production
-- until the split D1 ownership, migration, authorization and consumer are reviewed.
CREATE TABLE IF NOT EXISTS scheduled_custom_sms (
  tenant_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  customer_id INTEGER NOT NULL CHECK(customer_id>0),
  staff_id INTEGER NOT NULL CHECK(staff_id>0),
  due_at_ms INTEGER NOT NULL CHECK(due_at_ms>0),
  authorized_at_ms INTEGER NOT NULL CHECK(authorized_at_ms>0),
  encrypted_credentials TEXT NOT NULL,
  encryption_iv TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'held' CHECK(status IN ('held','queued','sending','accepted','rejected','unknown','skipped','cancelled')),
  PRIMARY KEY(tenant_id,request_id),
  CHECK(due_at_ms>authorized_at_ms)
);
CREATE INDEX IF NOT EXISTS idx_scheduled_custom_sms_due ON scheduled_custom_sms(tenant_id,status,due_at_ms,request_id);
CREATE INDEX IF NOT EXISTS idx_scheduled_custom_sms_actor ON scheduled_custom_sms(tenant_id,staff_id,authorized_at_ms);

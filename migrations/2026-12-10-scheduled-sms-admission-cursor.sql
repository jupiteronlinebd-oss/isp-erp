-- Candidate-only durable scan state; no dispatcher, provider call or production migration.
-- This cursor is not authorization. Each held item still passes the existing
-- tenant, staff, consent, list policy and atomic queue admission guards.
CREATE TABLE IF NOT EXISTS scheduled_custom_sms_admission_cursor (
  tenant_id TEXT PRIMARY KEY NOT NULL,
  state_json TEXT NOT NULL CHECK(length(state_json)<=256)
);

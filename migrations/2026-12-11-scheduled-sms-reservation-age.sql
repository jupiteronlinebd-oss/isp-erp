-- Dormant scheduled SMS crash recovery. Existing rows remain unchanged.
-- NULL denotes no reliable reservation timestamp (including legacy sending rows).
ALTER TABLE scheduled_custom_sms ADD COLUMN reserved_at_ms INTEGER
  CHECK(reserved_at_ms IS NULL OR (typeof(reserved_at_ms)='integer' AND reserved_at_ms>0));
CREATE INDEX IF NOT EXISTS idx_scheduled_custom_sms_reservation_age
  ON scheduled_custom_sms(tenant_id,status,reserved_at_ms,request_id);

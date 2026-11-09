-- Enforce a single three-year retention period for BTRC collection settings.
UPDATE btrc_accounting_router_settings SET retention_days=1095 WHERE retention_days<>1095;

-- Keep Jos AI audit records append-only during their retention period, but permit
-- expiry-only deletion after 1095 days by the scheduled retention worker.
DROP TRIGGER IF EXISTS jos_ai_audit_no_delete;
CREATE TRIGGER jos_ai_audit_no_delete
BEFORE DELETE ON jos_ai_audit_logs
WHEN OLD.created_at >= datetime('now','-1095 days')
BEGIN
  SELECT RAISE(ABORT, 'Jos AI audit logs may only be deleted after the three-year retention period');
END;

-- Enforce append-only audit history. Application writes every status change as a new event.
CREATE TRIGGER IF NOT EXISTS jos_ai_audit_no_update
BEFORE UPDATE ON jos_ai_audit_logs
BEGIN
  SELECT RAISE(ABORT, 'Jos AI audit logs are append-only');
END;
CREATE TRIGGER IF NOT EXISTS jos_ai_audit_no_delete
BEFORE DELETE ON jos_ai_audit_logs
BEGIN
  SELECT RAISE(ABORT, 'Jos AI audit logs are append-only');
END;

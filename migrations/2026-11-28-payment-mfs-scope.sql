-- Apply once after the evidence-table migration, using the migration ledger.
-- Historic rows deliberately remain unknown; never infer their scope from a
-- receiver that may have moved. Older writers remain rollback-compatible.
ALTER TABLE payment_mfs_sms_evidence ADD COLUMN branch_scope_id INTEGER CHECK(branch_scope_id IS NULL OR branch_scope_id>0);
ALTER TABLE payment_mfs_sms_evidence ADD COLUMN pop_scope_id INTEGER CHECK(pop_scope_id IS NULL OR (branch_scope_id IS NOT NULL AND pop_scope_id>0));
CREATE TRIGGER IF NOT EXISTS payment_mfs_evidence_scope_immutable
BEFORE UPDATE OF branch_scope_id,pop_scope_id ON payment_mfs_sms_evidence
WHEN OLD.branch_scope_id IS NOT NEW.branch_scope_id OR OLD.pop_scope_id IS NOT NEW.pop_scope_id
BEGIN
 SELECT RAISE(ABORT,'MFS evidence scope is immutable');
END;

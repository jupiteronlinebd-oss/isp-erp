-- Issue #398: opt-in, staff-document-scoped permanent deletion foundation.
-- Production migration MUST be completed and tested before deploying routes using the new fields.
-- No existing documents, KYC files, accounting records, or R2 objects are deleted here.
ALTER TABLE hrm_staff_documents ADD COLUMN archived_at TEXT;
ALTER TABLE hrm_staff_documents ADD COLUMN purge_state TEXT NOT NULL DEFAULT 'active' CHECK (purge_state IN ('active','purging'));
ALTER TABLE hrm_staff_documents ADD COLUMN purge_challenge_id TEXT;
ALTER TABLE hrm_staff_documents ADD COLUMN purge_started_at TEXT;

CREATE TABLE IF NOT EXISTS erp_permanent_delete_challenges (
  id TEXT PRIMARY KEY,
  actor_staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('hrm_staff_document')),
  entity_id INTEGER NOT NULL CHECK (entity_id>0),
  snapshot_hash TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 10 AND 500),
  stage INTEGER NOT NULL DEFAULT 0 CHECK (stage BETWEEN 0 AND 3),
  failed_password_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_password_attempts BETWEEN 0 AND 3),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  consumed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_erp_permanent_delete_actor
 ON erp_permanent_delete_challenges(actor_staff_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_erp_permanent_delete_target
 ON erp_permanent_delete_challenges(entity_type, entity_id, created_at DESC);

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('records.archive','records','archive','Archive and restore eligible records; distinct from permanent deletion'),
 ('records.permanent_delete','records','permanent_delete','Permanently purge eligible archived records with four warnings and password reauthentication');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN ('records.archive','records.permanent_delete')
WHERE r.role_key IN ('admin','super_admin');

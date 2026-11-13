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

-- Block any direct SQL delete of employee documents outside the four-stage, reauthenticated flow.
CREATE TRIGGER IF NOT EXISTS trg_hrm_doc_no_unguarded_purge
BEFORE DELETE ON hrm_staff_documents
WHEN OLD.document_type NOT IN ('photo','cv')
 OR OLD.archived_at IS NULL OR OLD.purge_state <> 'purging'
 OR OLD.purge_challenge_id IS NULL
 OR NOT EXISTS (
   SELECT 1 FROM erp_permanent_delete_challenges c
   WHERE c.id=OLD.purge_challenge_id AND c.entity_type='hrm_staff_document'
     AND c.entity_id=OLD.id AND c.stage=3 AND c.consumed_at IS NULL
     AND c.expires_at>datetime('now')
 )
BEGIN
 SELECT RAISE(ABORT, 'HR document purge requires validated administrative challenge');
END;

-- Durable database-triggered proof exists only when a row is actually deleted.
CREATE TRIGGER IF NOT EXISTS trg_hrm_doc_purge_audit
AFTER DELETE ON hrm_staff_documents
WHEN OLD.purge_state='purging'
BEGIN
 INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
 SELECT c.actor_staff_id,'record.permanent_delete','hrm','staff_document',CAST(OLD.id AS TEXT),
        json_object('challenge_id',c.id,'document_type',OLD.document_type,'object_purged',1)
 FROM erp_permanent_delete_challenges c WHERE c.id=OLD.purge_challenge_id;
END;

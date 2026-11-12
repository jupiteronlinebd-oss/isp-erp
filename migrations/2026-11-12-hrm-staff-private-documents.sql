-- Private R2-backed employee HR documents. No uploaded file or PII is stored in GitHub.
CREATE TABLE IF NOT EXISTS hrm_staff_documents (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
 document_type TEXT NOT NULL CHECK(document_type IN (
  'photo','cv','certificate','national_id','appointment_letter','employment_contract','training',
  'experience','educational','identity','other'
 )),
 title TEXT NOT NULL,
 notes TEXT,
 original_filename TEXT NOT NULL,
 content_type TEXT NOT NULL CHECK(content_type IN (
  'image/jpeg','image/png','image/webp','application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
 )),
 byte_size INTEGER NOT NULL CHECK(byte_size>0 AND byte_size<=8388608),
 sha256 TEXT NOT NULL,
 r2_key TEXT NOT NULL UNIQUE,
 expires_on TEXT,
 uploaded_by INTEGER NOT NULL REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hrm_staff_documents_staff ON hrm_staff_documents(staff_id,document_type,created_at DESC);

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.staff.documents.view','hrm','staff_documents_view','List and view private documents of employees in the assigned Branch/POP'),
 ('hrm.staff.documents.upload','hrm','staff_documents_upload','Upload verified private HR documents for assigned employees'),
 ('hrm.staff.documents.download','hrm','staff_documents_download','Download private HR documents of assigned employees'),
 ('hrm.staff.documents.self.view','hrm','staff_documents_self_view','View only the authenticated employees own private HR documents'),
 ('hrm.staff.documents.self.download','hrm','staff_documents_self_download','Download only the authenticated employees own private HR documents'),
 ('hrm.staff.documents.identity.view','hrm','staff_identity_document_view','View sensitive identity documents for authorized employees'),
 ('hrm.staff.documents.identity.self.view','hrm','staff_identity_document_self_view','View the authenticated employee own identity documents only');
-- Default sensitive-document access is reserved for administrators only.
-- HR roles can be delegated individual privileges in Staff & Permissions.
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
 WHERE r.role_key IN ('admin','super_admin')
 AND p.permission_key IN ('hrm.staff.documents.view','hrm.staff.documents.upload','hrm.staff.documents.download');

-- Secure and scoped HR staff onboarding, richer profiles and private R2 personnel documents.
-- Additive only: never change existing credentials, attendance, salary, payroll or staff scopes.
CREATE TABLE IF NOT EXISTS hrm_staff_profiles (
 staff_id INTEGER PRIMARY KEY REFERENCES staff(id) ON DELETE CASCADE,
 employee_code TEXT UNIQUE COLLATE NOCASE,
 office_phone TEXT,
 designation TEXT,
 position_name TEXT,
 contact_email TEXT,
 remarks TEXT,
 updated_by INTEGER REFERENCES staff(id),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hrm_staff_profile_code ON hrm_staff_profiles(employee_code);
CREATE TABLE IF NOT EXISTS hrm_staff_documents (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
 category TEXT NOT NULL CHECK(category IN ('photo','cv','certificate','nid','contract','education','other')),
 title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 150),
 original_filename TEXT NOT NULL,
 mime_type TEXT NOT NULL,
 file_size INTEGER NOT NULL CHECK(file_size BETWEEN 1 AND 10485760),
 sha256 TEXT NOT NULL,
 private_r2_key TEXT NOT NULL UNIQUE,
 uploaded_by INTEGER NOT NULL REFERENCES staff(id),
 uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1))
);
CREATE INDEX IF NOT EXISTS idx_hrm_documents_staff ON hrm_staff_documents(staff_id,is_active,category,uploaded_at DESC);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.staff.create','hrm','staff_create','Create scoped inactive employee HR profiles without login'),
 ('hrm.staff.assign','hrm','staff_assign','Assign staff to authorized Branch/POP scope'),
 ('hrm.staff.documents.view','hrm','staff_documents_view','View scoped employee document metadata and previews'),
 ('hrm.staff.documents.upload','hrm','staff_documents_upload','Upload private scoped employee photo, CV or certificates'),
 ('hrm.staff.documents.download','hrm','staff_documents_download','Download private scoped employee documents'),
 ('hrm.staff.documents.self','hrm','staff_documents_self','View and download only own employee documents');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p
 ON p.permission_key IN ('hrm.staff.create','hrm.staff.assign','hrm.staff.documents.view','hrm.staff.documents.upload','hrm.staff.documents.download')
WHERE r.role_key IN ('admin','super_admin','hr_manager');
-- No self document permission by default, and no mass-delete permission.

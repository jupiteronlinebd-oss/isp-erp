-- Private, idempotent historical staff import (data arrives via authenticated admin upload).
-- No employee names, phone numbers, or other private data are stored in this source migration.
CREATE TABLE IF NOT EXISTS hrm_legacy_employee_imports (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 employee_code TEXT NOT NULL UNIQUE,
 employee_name TEXT NOT NULL,
 mobile TEXT,
 office_phone TEXT,
 comment TEXT,
 department TEXT,
 designation TEXT,
 position_name TEXT,
 original_profile_url TEXT,
 linked_staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
 review_status TEXT NOT NULL DEFAULT 'pending' CHECK(review_status IN ('pending','imported_inactive','existing_linked','possible_match','skipped')),
 imported_by INTEGER REFERENCES staff(id),
 imported_at TEXT NOT NULL DEFAULT (datetime('now')),
 last_reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_hrm_legacy_staff_link ON hrm_legacy_employee_imports(linked_staff_id);
CREATE INDEX IF NOT EXISTS idx_hrm_legacy_staff_status ON hrm_legacy_employee_imports(review_status,employee_code);

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.staff.import.view','hrm','staff_import_view','View private legacy employee records pending onboarding'),
 ('hrm.staff.import.manage','hrm','staff_import_manage','Import historical employee records as inactive non-login HR profiles');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p
ON p.permission_key IN ('hrm.staff.import.view','hrm.staff.import.manage')
WHERE r.role_key IN ('admin','super_admin');

-- Individual employee permission overrides. Does not mutate shared role templates.
-- A NULL override (removed row) means "inherit staff assigned roles".
CREATE TABLE IF NOT EXISTS hrm_staff_permission_overrides (
 staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
 permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
 allowed INTEGER NOT NULL CHECK(allowed IN (0,1)),
 changed_by INTEGER NOT NULL REFERENCES staff(id),
 changed_at TEXT NOT NULL DEFAULT (datetime('now')),
 PRIMARY KEY(staff_id,permission_id)
);
CREATE INDEX IF NOT EXISTS idx_hrm_staff_permissions_staff ON hrm_staff_permission_overrides(staff_id);

-- Branch and POP ownership foundation. Additive only; no existing financial rows are backfilled.
-- Do not run against production until an approved backup and ownership mapping are ready.
CREATE TABLE IF NOT EXISTS branches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  address TEXT,
  contact_person TEXT,
  phone TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
  created_by INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_branches_status_name ON branches(status,name);

ALTER TABLE pops ADD COLUMN branch_id INTEGER REFERENCES branches(id);
CREATE INDEX IF NOT EXISTS idx_pops_branch_status ON pops(branch_id,status);

CREATE TABLE IF NOT EXISTS staff_branch_scopes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  pop_id INTEGER REFERENCES pops(id) ON DELETE RESTRICT,
  assigned_by INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK(pop_id IS NULL OR pop_id > 0),
  UNIQUE(staff_id,branch_id,pop_id)
);
CREATE INDEX IF NOT EXISTS idx_staff_branch_scope_staff ON staff_branch_scopes(staff_id,branch_id,pop_id);

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('branches.view','branches','view','View branch and POP ownership records'),
 ('branches.manage','branches','manage','Create branches, assign POPs and configure staff branch scopes');

-- Keep master-data management restricted to built-in administrators by default.
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN ('branches.view','branches.manage')
WHERE r.role_key IN ('admin','super_admin');

CREATE TRIGGER IF NOT EXISTS trg_pop_branch_assignment_valid
BEFORE UPDATE OF branch_id ON pops
WHEN NEW.branch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM branches WHERE id=NEW.branch_id)
BEGIN SELECT RAISE(ABORT,'POP branch does not exist'); END;
CREATE TRIGGER IF NOT EXISTS trg_staff_pop_scope_branch_match
BEFORE INSERT ON staff_branch_scopes
WHEN NEW.pop_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pops WHERE id=NEW.pop_id AND branch_id=NEW.branch_id)
BEGIN SELECT RAISE(ABORT,'Staff POP scope must belong to the selected branch'); END;

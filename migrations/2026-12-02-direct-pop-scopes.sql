CREATE TABLE IF NOT EXISTS staff_direct_pop_scopes (
 id INTEGER PRIMARY KEY,staff_id INTEGER NOT NULL REFERENCES staff(id),pop_id INTEGER NOT NULL REFERENCES pops(id),
 assigned_by INTEGER REFERENCES staff(id),UNIQUE(staff_id,pop_id)
);
CREATE VIEW IF NOT EXISTS enterprise_staff_scopes AS
 SELECT rowid AS id,staff_id,branch_id,pop_id FROM staff_branch_scopes
 UNION ALL SELECT -id AS id,staff_id,NULL AS branch_id,pop_id FROM staff_direct_pop_scopes;

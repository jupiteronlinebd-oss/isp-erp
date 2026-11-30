CREATE TRIGGER IF NOT EXISTS require_direct_pop BEFORE INSERT ON staff_direct_pop_scopes BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM pops WHERE id=NEW.pop_id AND branch_id IS NULL) THEN RAISE(ABORT,'not a direct POP') END;
END;
CREATE TRIGGER IF NOT EXISTS preserve_direct_scope BEFORE UPDATE OF branch_id ON pops WHEN NEW.branch_id IS NOT OLD.branch_id AND EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE pop_id=OLD.id) BEGIN SELECT RAISE(ABORT,'remove direct assignments first'); END;
CREATE TABLE IF NOT EXISTS scope_hardware_permissions (
 scope TEXT PRIMARY KEY CHECK(scope GLOB 'branch:[0-9]*' OR scope GLOB 'pop:[0-9]*'),
 grants_json TEXT NOT NULL CHECK(json_valid(grants_json) AND json_type(grants_json)='array')
);

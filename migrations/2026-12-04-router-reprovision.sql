CREATE TABLE IF NOT EXISTS router_reprovision_moves (
 move_id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,customer_id INTEGER NOT NULL REFERENCES customers(id),
 source_id INTEGER REFERENCES erp_mikrotik_routers(id),target_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 profile TEXT NOT NULL,actor_id INTEGER NOT NULL REFERENCES staff(id),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK(source_id IS NULL OR source_id<>target_id)
);
CREATE TRIGGER IF NOT EXISTS router_reprovision_no_update BEFORE UPDATE ON router_reprovision_moves BEGIN SELECT RAISE(ABORT,'immutable router move'); END;
CREATE TRIGGER IF NOT EXISTS router_reprovision_no_delete BEFORE DELETE ON router_reprovision_moves BEGIN SELECT RAISE(ABORT,'immutable router move'); END;

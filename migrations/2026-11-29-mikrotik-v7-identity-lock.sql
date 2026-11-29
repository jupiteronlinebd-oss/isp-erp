
-- Additive future v7 Agent/Hybrid identity binding. Dormant: no migration,
-- token change, legacy router update, or live handler is activated here.
CREATE TABLE IF NOT EXISTS mikrotik_v7_identity_locks (
 tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 64),
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id) ON DELETE RESTRICT,
 isp_slug TEXT NOT NULL CHECK(length(isp_slug) BETWEEN 1 AND 32 AND substr(isp_slug,1,1) BETWEEN 'a' AND 'z' AND isp_slug NOT GLOB '*[^a-z0-9-]*' AND substr(isp_slug,-1)<>'-' AND instr(isp_slug,'--')=0),
 mode TEXT NOT NULL CHECK(mode IN ('agent','hybrid')),
 interval_seconds INTEGER NOT NULL CHECK(interval_seconds IN (10,15,20,30)),
 serial_kind TEXT CHECK(serial_kind IN ('routerboard','software-id')),
 serial_value TEXT CHECK(serial_value IS NULL OR (length(serial_value) BETWEEN 4 AND 64 AND serial_value NOT GLOB '*[^A-Z0-9_-]*')),
 identity TEXT,
 board_name TEXT,
 routeros_version TEXT,
 bound_at_ms INTEGER,
 CHECK((serial_kind IS NULL AND serial_value IS NULL AND bound_at_ms IS NULL) OR (serial_kind IS NOT NULL AND serial_value IS NOT NULL AND bound_at_ms IS NOT NULL)),
 PRIMARY KEY(tenant_id,router_id),
 UNIQUE(router_id),
 UNIQUE(tenant_id,serial_kind,serial_value)
);
CREATE TRIGGER IF NOT EXISTS mikrotik_v7_identity_lock_immutable
BEFORE UPDATE ON mikrotik_v7_identity_locks
WHEN NEW.tenant_id IS NOT OLD.tenant_id OR NEW.router_id IS NOT OLD.router_id OR NEW.isp_slug IS NOT OLD.isp_slug OR
 (OLD.serial_value IS NOT NULL AND (NEW.serial_value IS NOT OLD.serial_value OR NEW.serial_kind IS NOT OLD.serial_kind OR NEW.bound_at_ms IS NOT OLD.bound_at_ms))
BEGIN SELECT RAISE(ABORT,'v7 identity lock cannot be rebound'); END;

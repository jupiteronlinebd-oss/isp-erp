-- UI-only visibility; hiding a Router must never set is_active=0 or disrupt PPPoE/telemetry.
CREATE TABLE IF NOT EXISTS erp_mikrotik_router_visibility (
  router_id INTEGER PRIMARY KEY REFERENCES erp_mikrotik_routers(id),
  is_hidden INTEGER NOT NULL DEFAULT 0 CHECK(is_hidden IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by_staff_id INTEGER REFERENCES staff(id)
);

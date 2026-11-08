CREATE TABLE IF NOT EXISTS mikrotik_ppp_profiles (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id) ON DELETE CASCADE,
 profile_name TEXT NOT NULL,
 rate_limit TEXT,
 local_address TEXT,
 remote_address TEXT,
 last_synced_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(router_id, profile_name)
);
CREATE INDEX IF NOT EXISTS idx_mikrotik_ppp_profiles_router ON mikrotik_ppp_profiles(router_id);
ALTER TABLE packages ADD COLUMN mikrotik_router_id INTEGER REFERENCES erp_mikrotik_routers(id);
ALTER TABLE packages ADD COLUMN mikrotik_profile_name TEXT;

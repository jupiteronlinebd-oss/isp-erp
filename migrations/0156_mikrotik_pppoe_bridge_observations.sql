-- Router observations are evidence only; they never rewrite a manual ONU map.
CREATE TABLE IF NOT EXISTS mikrotik_pppoe_bridge_observations (
  router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id) ON DELETE CASCADE,
  pppoe_username TEXT NOT NULL,
  caller_id_mac TEXT NOT NULL,
  bridge_interface TEXT,
  vlan_id INTEGER,
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(router_id, pppoe_username, caller_id_mac),
  CHECK(vlan_id IS NULL OR (vlan_id >= 0 AND vlan_id <= 4094))
);
CREATE INDEX IF NOT EXISTS idx_mikrotik_pppoe_bridge_mac ON mikrotik_pppoe_bridge_observations(caller_id_mac,last_seen_at DESC);

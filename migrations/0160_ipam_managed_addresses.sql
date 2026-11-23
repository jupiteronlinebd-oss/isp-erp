-- Operator-managed IP records survive observation retention. A router's address has one overlay.
CREATE TABLE IF NOT EXISTS ipam_managed_addresses (
  router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id),
  ip_number INTEGER NOT NULL,
  ip_address TEXT NOT NULL,
  ip_type TEXT NOT NULL CHECK(ip_type IN ('public','private','special')),
  display_name TEXT NOT NULL DEFAULT '',
  manual INTEGER NOT NULL DEFAULT 0 CHECK(manual IN (0,1)),
  fixed INTEGER NOT NULL DEFAULT 0 CHECK(fixed IN (0,1)),
  removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1,
  inventory_id INTEGER,
  binding_kind TEXT CHECK(binding_kind IN ('dhcp','pppoe')),
  binding_owner TEXT,
  binding_mac TEXT,
  request_key TEXT,
  router_state TEXT NOT NULL DEFAULT 'none' CHECK(router_state IN ('none','dispatch','queued','claimed','verified','failed','unconfirmed')),
  router_note TEXT,
  expires_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(router_id,ip_number)
);
CREATE INDEX IF NOT EXISTS idx_ipam_managed_visible ON ipam_managed_addresses(router_id,removed,ip_type,ip_number);
CREATE INDEX IF NOT EXISTS idx_ipam_managed_agent ON ipam_managed_addresses(inventory_id,router_state,expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ipam_managed_request ON ipam_managed_addresses(request_key) WHERE request_key IS NOT NULL;

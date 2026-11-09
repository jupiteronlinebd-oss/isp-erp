-- Add DNS domain metadata as a separately gated BTRC activity source.
-- Collection remains OFF until an authorized administrator enables it per router.
ALTER TABLE btrc_accounting_router_settings
 ADD COLUMN dns_enabled INTEGER NOT NULL DEFAULT 0 CHECK(dns_enabled IN (0,1));

CREATE TABLE IF NOT EXISTS network_dns_activity_records (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id),
 customer_id INTEGER REFERENCES customers(id),
 pppoe_username TEXT,
 customer_code TEXT,
 session_id TEXT,
 client_ip TEXT NOT NULL,
 resolver_ip TEXT,
 queried_domain TEXT NOT NULL,
 query_type TEXT NOT NULL DEFAULT 'A',
 response_code TEXT,
 response_ips TEXT,
 transport TEXT NOT NULL DEFAULT 'udp',
 queried_at TEXT NOT NULL,
 source_event_id TEXT NOT NULL,
 received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_network_dns_customer_time
 ON network_dns_activity_records(customer_id, queried_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_dns_domain_time
 ON network_dns_activity_records(queried_domain, queried_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_dns_client_ip_time
 ON network_dns_activity_records(client_ip, queried_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_dns_router_time
 ON network_dns_activity_records(router_id, queried_at DESC);

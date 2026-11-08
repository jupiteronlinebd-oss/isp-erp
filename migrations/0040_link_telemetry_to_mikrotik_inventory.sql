-- Link HTTPS telemetry registrations to existing MikroTik inventory records without duplicating them.
ALTER TABLE network_ingest_routers ADD COLUMN mikrotik_router_id INTEGER REFERENCES erp_mikrotik_routers(id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_network_ingest_router_mikrotik
  ON network_ingest_routers(mikrotik_router_id) WHERE mikrotik_router_id IS NOT NULL;

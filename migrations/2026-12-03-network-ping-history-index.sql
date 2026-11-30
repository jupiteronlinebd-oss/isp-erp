CREATE INDEX IF NOT EXISTS idx_network_ping_router_received
  ON network_router_ping_samples(router_id, received_at DESC, id DESC);

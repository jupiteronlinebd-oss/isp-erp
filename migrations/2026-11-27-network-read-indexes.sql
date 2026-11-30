-- Additive, non-destructive indexes for scoped monitoring reads.
-- Review storage headroom and rehearse on isolated data before production.
-- Do not run automatically from a request or change FIFO retention.
CREATE INDEX IF NOT EXISTS idx_network_router_ping_received_scope
  ON network_router_ping_samples(router_id,received_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_mikrotik_agent_command_customer_history
  ON mikrotik_agent_commands(router_id,customer_id,id DESC);

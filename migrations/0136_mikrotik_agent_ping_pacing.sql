-- Track the router-originated ping cadence on the existing PPPoE agent token.
ALTER TABLE mikrotik_router_agent_tokens ADD COLUMN ping_last_requested_at TEXT;

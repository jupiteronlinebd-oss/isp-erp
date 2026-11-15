-- Add staged agent upgrades and collection pacing for integrated PPPoE accounting.
-- Existing agent keys remain valid until the upgraded script checks in.
ALTER TABLE mikrotik_router_agent_tokens ADD COLUMN pending_token_hash TEXT;
ALTER TABLE mikrotik_router_agent_tokens ADD COLUMN accounting_last_requested_at TEXT;

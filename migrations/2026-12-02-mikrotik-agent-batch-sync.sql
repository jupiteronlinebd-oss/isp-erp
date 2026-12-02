-- Bounded temporary pages do not replace the last complete router inventory.
-- One current upload and one published page set are retained per stream.
CREATE TABLE IF NOT EXISTS mikrotik_agent_sync_batches (
 tenant_id TEXT NOT NULL,
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 stream TEXT NOT NULL CHECK(stream IN ('inventory','sessions')),
 generation TEXT NOT NULL,
 token_hash TEXT NOT NULL,
 collection_json TEXT,
 policy_json TEXT,
 expected_json TEXT NOT NULL CHECK(json_valid(expected_json)),
 received_json TEXT NOT NULL CHECK(json_valid(received_json)),
 row_total INTEGER NOT NULL CHECK(row_total BETWEEN 0 AND 50000),
 next_offset INTEGER NOT NULL DEFAULT 0 CHECK(next_offset BETWEEN 0 AND 50000),
 page_count INTEGER NOT NULL DEFAULT 0 CHECK(page_count BETWEEN 0 AND 1024),
 byte_total INTEGER NOT NULL DEFAULT 0 CHECK(byte_total BETWEEN 0 AND 16777216),
 started_at_ms INTEGER NOT NULL,
 expires_at_ms INTEGER NOT NULL,
 completed_at_ms INTEGER,
 commit_nonce TEXT,
 base_generation TEXT,
 published_generation TEXT,
 published_at_ms INTEGER,
 published_token_hash TEXT,
 PRIMARY KEY(tenant_id,router_id,stream)
);
CREATE TABLE IF NOT EXISTS mikrotik_agent_sync_pages (
 tenant_id TEXT NOT NULL,
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 stream TEXT NOT NULL CHECK(stream IN ('inventory','sessions')),
 generation TEXT NOT NULL,
 page_offset INTEGER NOT NULL CHECK(page_offset BETWEEN 0 AND 50000),
 payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
 payload_hash TEXT NOT NULL,
 row_count INTEGER NOT NULL CHECK(row_count BETWEEN 1 AND 200),
 byte_count INTEGER NOT NULL CHECK(byte_count BETWEEN 1 AND 48000),
 PRIMARY KEY(tenant_id,router_id,stream,generation,page_offset)
);
-- A separately authenticated full RouterOS count measurement is display only.
-- It must never authorize a customer state transition or an exact-session Kick.
CREATE TABLE IF NOT EXISTS mikrotik_agent_pppoe_summaries (
 tenant_id TEXT NOT NULL,
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 token_hash TEXT NOT NULL,
 total_pppoe INTEGER NOT NULL CHECK(total_pppoe BETWEEN 0 AND 10000000),
 active_pppoe INTEGER NOT NULL CHECK(active_pppoe BETWEEN 0 AND total_pppoe),
 disabled_pppoe INTEGER NOT NULL CHECK(disabled_pppoe BETWEEN 0 AND total_pppoe),
 observed_at TEXT NOT NULL,
 PRIMARY KEY(tenant_id,router_id)
);

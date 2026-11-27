-- One independently scoped pool for each registered POP in this installation D1.
-- No changes to existing POP, router, PPPoE or accounting tables.
CREATE TABLE IF NOT EXISTS pop_bandwidth_pools (
 pop_id INTEGER PRIMARY KEY,
 router_id INTEGER NOT NULL,
 ownership_id TEXT NOT NULL UNIQUE,
 revision INTEGER NOT NULL CHECK(revision>0),
 desired_enabled INTEGER NOT NULL CHECK(desired_enabled IN(0,1)),
 upload_bps INTEGER NOT NULL CHECK(upload_bps BETWEEN 1000 AND 100000000000),
 download_bps INTEGER NOT NULL CHECK(download_bps BETWEEN 1000 AND 100000000000),
 targets_json TEXT NOT NULL CHECK(json_valid(targets_json) AND json_type(targets_json)='array'),
 apply_state TEXT NOT NULL CHECK(apply_state IN('pending','applying','verified','failed','unconfirmed')),
 result_code TEXT,
 applied_revision INTEGER,
 applied_enabled INTEGER CHECK(applied_enabled IN(0,1)),
 apply_token TEXT,
 apply_until_ms INTEGER,
 updated_ms INTEGER NOT NULL,
 CHECK((apply_state='applying' AND apply_token IS NOT NULL AND apply_until_ms IS NOT NULL)
    OR (apply_state!='applying' AND apply_token IS NULL AND apply_until_ms IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_pop_bandwidth_pools_router ON pop_bandwidth_pools(router_id);

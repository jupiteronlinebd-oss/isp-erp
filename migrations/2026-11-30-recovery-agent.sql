CREATE TABLE IF NOT EXISTS recovery_agent_policy(
 tenant_id TEXT PRIMARY KEY,interval_hours INTEGER NOT NULL DEFAULT 0 CHECK(interval_hours BETWEEN 0 AND 720),
 last_queued INTEGER NOT NULL DEFAULT 0,last_seen INTEGER,free_bytes INTEGER,active_archive TEXT,previous_archive TEXT
);
CREATE TABLE IF NOT EXISTS recovery_agent_jobs(
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN('backup','restore','rollback')),archive TEXT,
 state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN('queued','running','verified','failed')),lease TEXT,lease_until INTEGER,created_ms INTEGER NOT NULL,
 finished_ms INTEGER,requested_by INTEGER REFERENCES staff(id),detail TEXT
);
CREATE INDEX IF NOT EXISTS recovery_agent_queue ON recovery_agent_jobs(tenant_id,state,created_ms);
CREATE UNIQUE INDEX IF NOT EXISTS recovery_job_slot ON recovery_agent_jobs(tenant_id,created_ms,kind) WHERE requested_by IS NULL;

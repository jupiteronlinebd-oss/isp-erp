-- Additive, opt-in release. Existing customer appointments and financial rows
-- are preserved. Apply only through the isolated scheduler schema gate.
ALTER TABLE customer_schedules ADD COLUMN action_kind TEXT NOT NULL DEFAULT 'appointment'
  CHECK(action_kind IN ('appointment','package','status'));
ALTER TABLE customer_schedules ADD COLUMN target_package_id INTEGER;
ALTER TABLE customer_schedules ADD COLUMN target_connection_state TEXT
  CHECK(target_connection_state IS NULL OR target_connection_state IN ('on','off'));
ALTER TABLE customer_schedules ADD COLUMN requested_by_staff_id INTEGER;
ALTER TABLE customer_schedules ADD COLUMN authorized_at_ms INTEGER;
ALTER TABLE customer_schedules ADD COLUMN expected_snapshot TEXT;
ALTER TABLE customer_schedules ADD COLUMN target_snapshot TEXT;
ALTER TABLE customer_schedules ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK(version>0);
ALTER TABLE customer_schedules ADD COLUMN result_state TEXT NOT NULL DEFAULT 'scheduled'
  CHECK(result_state IN ('scheduled','queued','blocked','cancelled'));
ALTER TABLE customer_schedules ADD COLUMN result_message TEXT;
ALTER TABLE customer_schedules ADD COLUMN execution_key TEXT;
ALTER TABLE customer_schedules ADD COLUMN control_version INTEGER;
ALTER TABLE customer_schedules ADD COLUMN agent_command_id INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_schedule_pending_action
  ON customer_schedules(customer_id,action_kind)
  WHERE action_kind IN ('package','status') AND status='scheduled';
CREATE INDEX IF NOT EXISTS idx_customer_schedule_due_action
  ON customer_schedules(status,action_kind,scheduled_at,id);

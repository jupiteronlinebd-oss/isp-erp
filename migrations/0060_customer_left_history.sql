-- Preserve the lifecycle of customers marked as left without overwriting customer rows.
CREATE TABLE IF NOT EXISTS customer_left_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  left_at TEXT NOT NULL DEFAULT (datetime('now')),
  recovery_status TEXT NOT NULL DEFAULT 'nonrecovered'
    CHECK (recovery_status IN ('recovered','nonrecovered')),
  recovered_at TEXT,
  recovered_by_staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  assigned_staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_left_history_open
  ON customer_left_history(customer_id) WHERE recovery_status='nonrecovered';
CREATE INDEX IF NOT EXISTS idx_customer_left_history_date
  ON customer_left_history(recovery_status,left_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_left_history_assigned
  ON customer_left_history(assigned_staff_id,recovery_status);
CREATE INDEX IF NOT EXISTS idx_customer_left_history_recovered_by
  ON customer_left_history(recovered_by_staff_id,recovery_status);

INSERT INTO customer_left_history(customer_id,left_at)
SELECT c.id,COALESCE(c.updated_at,c.created_at,datetime('now'))
FROM customers c
WHERE c.status='left'
  AND NOT EXISTS (
    SELECT 1 FROM customer_left_history h
    WHERE h.customer_id=c.id AND h.recovery_status='nonrecovered'
  );

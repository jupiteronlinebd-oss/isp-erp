-- CCTV-style FIFO storage for switch traffic, never time-based.
-- This feature owns ONLY switch_snmp_traffic_samples.
-- A conservative 160k-row ring (approx 40 MiB at 256B/row) protects the
-- shared D1 database's 400 MB soft guard; NOT an exact database-size metric.
-- No customer, invoice, payment, router, OLT, or latest-port row is deleted.
CREATE TABLE IF NOT EXISTS switch_snmp_fifo_state (
  id INTEGER PRIMARY KEY CHECK (id=1),
  max_samples INTEGER NOT NULL DEFAULT 160000 CHECK (max_samples BETWEEN 100 AND 160000),
  sample_count INTEGER NOT NULL DEFAULT 0 CHECK (sample_count >= 0)
);
INSERT OR IGNORE INTO switch_snmp_fifo_state(id,max_samples,sample_count)
SELECT 1,160000,COUNT(*) FROM switch_snmp_traffic_samples;

-- Count deletes even if a future administrator manually purges history.
CREATE TRIGGER IF NOT EXISTS switch_snmp_fifo_after_delete
AFTER DELETE ON switch_snmp_traffic_samples
BEGIN
  UPDATE switch_snmp_fifo_state
  SET sample_count=MAX(0,sample_count-1)
  WHERE id=1;
END;

-- O(1) counter update, oldest-first deletion. No fixed-day rule.
CREATE TRIGGER IF NOT EXISTS switch_snmp_fifo_after_insert
AFTER INSERT ON switch_snmp_traffic_samples
BEGIN
  UPDATE switch_snmp_fifo_state SET sample_count=sample_count+1 WHERE id=1;
  DELETE FROM switch_snmp_traffic_samples
  WHERE rowid IN (
    SELECT rowid FROM switch_snmp_traffic_samples
    ORDER BY source_timestamp ASC, rowid ASC
    LIMIT (
      SELECT MAX(0,sample_count-max_samples)
      FROM switch_snmp_fifo_state WHERE id=1
    )
  );
END;

-- Initial prune is limited to switch traffic if this table already had samples.
DELETE FROM switch_snmp_traffic_samples
WHERE rowid IN (
  SELECT rowid FROM switch_snmp_traffic_samples
  ORDER BY source_timestamp ASC, rowid ASC
  LIMIT (SELECT MAX(0,sample_count-max_samples)
         FROM switch_snmp_fifo_state WHERE id=1)
);

-- IPAM has its own observation and audit retention. Manual allocations and accounting stay independent.
CREATE TABLE IF NOT EXISTS ipam_observations (
  router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id),
  ip_number INTEGER NOT NULL,
  ip_address TEXT NOT NULL,
  ip_type TEXT NOT NULL CHECK(ip_type IN ('public','private','special')),
  observed_at INTEGER NOT NULL,
  subnet TEXT,
  reach TEXT NOT NULL CHECK(reach IN ('online','offline','unknown')),
  latency_ms REAL,
  macs TEXT NOT NULL,
  interfaces TEXT NOT NULL,
  vlans TEXT NOT NULL,
  users TEXT NOT NULL,
  dhcp TEXT NOT NULL,
  sources TEXT NOT NULL,
  conflict INTEGER NOT NULL DEFAULT 0,
  rx_bps REAL, tx_bps REAL,
  iig_bytes INTEGER, bdix_bytes INTEGER, ggc_bytes INTEGER, fna_bytes INTEGER, cdn_bytes INTEGER,
  PRIMARY KEY (router_id,ip_number)
);
CREATE INDEX IF NOT EXISTS idx_ipam_observations_type ON ipam_observations(router_id,ip_type,ip_number);
CREATE INDEX IF NOT EXISTS idx_ipam_observations_age ON ipam_observations(observed_at);
CREATE TABLE IF NOT EXISTS ipam_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id),
  ip_address TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  staff_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ipam_audit_age ON ipam_audit(created_at);
CREATE TRIGGER IF NOT EXISTS ipam_mapping_change AFTER UPDATE ON ipam_observations
WHEN OLD.macs<>NEW.macs OR OLD.users<>NEW.users OR OLD.conflict<>NEW.conflict
BEGIN
  INSERT INTO ipam_audit(router_id,ip_address,action,detail,created_at)
  VALUES(NEW.router_id,NEW.ip_address,'identity_change',json_object('previous_users',json(OLD.users),'users',json(NEW.users),'previous_macs',json(OLD.macs),'macs',json(NEW.macs),'conflict',NEW.conflict),NEW.observed_at);
END;
CREATE TRIGGER IF NOT EXISTS ipam_audit_fifo AFTER INSERT ON ipam_audit
BEGIN
  DELETE FROM ipam_audit WHERE id<=NEW.id-25000;
END;

-- Store compact confirmation on the heartbeat the monitoring pipeline already writes.
ALTER TABLE network_ingest_events ADD COLUMN ipam_hosts TEXT;

CREATE INDEX IF NOT EXISTS idx_ipam_heartbeat_time ON network_ingest_events(router_id,received_at DESC) WHERE ipam_hosts IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ipam_heartbeat_expiry ON network_ingest_events(received_at) WHERE ipam_hosts IS NOT NULL;

-- Background compression of presence receipts, bounded to at most 256 addresses per row.
CREATE TABLE IF NOT EXISTS ipam_daily_presence (
  router_id INTEGER NOT NULL,
  day INTEGER NOT NULL,
  block INTEGER NOT NULL,
  hosts TEXT NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY(router_id,block,day)
);
CREATE INDEX IF NOT EXISTS idx_ipam_presence_day ON ipam_daily_presence(router_id,day);
CREATE INDEX IF NOT EXISTS idx_ipam_presence_expiry ON ipam_daily_presence(last_seen);

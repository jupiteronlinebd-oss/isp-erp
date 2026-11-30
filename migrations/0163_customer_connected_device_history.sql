-- Customer profiles read these changes in installation and customer scope.
CREATE TABLE IF NOT EXISTS customer_connected_device_history (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  old_mac_address TEXT,
  new_mac_address TEXT,
  snapshot_json TEXT,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_device_history_customer ON customer_connected_device_history(customer_id,created_at DESC,id DESC);
CREATE TRIGGER IF NOT EXISTS customer_device_history_added AFTER INSERT ON customer_network_devices
BEGIN
  INSERT INTO customer_connected_device_history(customer_id,event_type,new_mac_address,source) VALUES(NEW.customer_id,'added',NEW.mac_address,NEW.connection_source);
END;
CREATE TRIGGER IF NOT EXISTS customer_device_history_mac AFTER UPDATE OF mac_address ON customer_network_devices
WHEN OLD.customer_id=NEW.customer_id AND OLD.mac_address IS NOT NEW.mac_address
BEGIN
  INSERT INTO customer_connected_device_history(customer_id,event_type,old_mac_address,new_mac_address,source) VALUES(NEW.customer_id,'mac_changed',OLD.mac_address,NEW.mac_address,NEW.connection_source);
END;
CREATE TRIGGER IF NOT EXISTS customer_device_history_reassigned AFTER UPDATE OF customer_id ON customer_network_devices
WHEN OLD.customer_id<>NEW.customer_id
BEGIN
  INSERT INTO customer_connected_device_history(customer_id,event_type,old_mac_address,source) VALUES(OLD.customer_id,'removed',OLD.mac_address,OLD.connection_source);
  INSERT INTO customer_connected_device_history(customer_id,event_type,new_mac_address,source) VALUES(NEW.customer_id,'added',NEW.mac_address,NEW.connection_source);
END;
CREATE TRIGGER IF NOT EXISTS customer_device_history_removed AFTER DELETE ON customer_network_devices
WHEN EXISTS(SELECT 1 FROM customers WHERE id=OLD.customer_id)
BEGIN
  INSERT INTO customer_connected_device_history(customer_id,event_type,old_mac_address,source) VALUES(OLD.customer_id,'removed',OLD.mac_address,OLD.connection_source);
END;

-- Personal graph folders for authorized staff; additive only.
-- Does not change telemetry sampling, network devices, or billing records.
CREATE TABLE IF NOT EXISTS network_graph_folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  device_type TEXT NOT NULL CHECK(device_type IN ('mikrotik','olt','switch')),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(staff_id,device_type,name)
);
CREATE INDEX IF NOT EXISTS idx_network_graph_folders_owner ON network_graph_folders(staff_id,device_type,id);

CREATE TABLE IF NOT EXISTS network_graph_favorites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folder_id INTEGER NOT NULL REFERENCES network_graph_folders(id) ON DELETE CASCADE,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  device_type TEXT NOT NULL CHECK(device_type IN ('mikrotik','olt','switch')),
  device_id INTEGER NOT NULL,
  interface_name TEXT NOT NULL CHECK(length(interface_name) BETWEEN 1 AND 128),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(folder_id,device_type,device_id,interface_name)
);
CREATE INDEX IF NOT EXISTS idx_network_graph_favorites_owner ON network_graph_favorites(staff_id,folder_id);

-- Explicit Cacti-style graph selection.
-- This is graph configuration only; it does not start interface collectors
-- and never modifies router scripts, telemetry samples, or device settings.
CREATE TABLE IF NOT EXISTS network_graph_definitions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 device_type TEXT NOT NULL CHECK(device_type IN ('mikrotik','olt','switch')),
 device_id INTEGER NOT NULL CHECK(device_id>0),
 interface_name TEXT NOT NULL CHECK(length(interface_name) BETWEEN 1 AND 128),
 graph_title TEXT NOT NULL CHECK(length(graph_title) BETWEEN 1 AND 200),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
 created_by INTEGER NOT NULL REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(device_type,device_id,interface_name)
);
CREATE INDEX IF NOT EXISTS idx_network_graph_definitions_device
 ON network_graph_definitions(device_type,device_id,enabled);

INSERT OR IGNORE INTO permissions(permission_key,module,action,description)
VALUES ('network.graphs.configure','network','graphs_configure','Create, enable or remove selected device interface graph configurations; requires device-category view and Branch/POP scope');

-- Only admins by default. Explicit approval required for NOC operators and branch staff.
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='network.graphs.configure'
WHERE r.role_key IN ('admin','super_admin');

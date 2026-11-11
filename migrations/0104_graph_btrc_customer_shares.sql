-- Granular graph sharing for regulatory viewers and client self-service.
-- Client grants never expose device interfaces or another subscriber's traffic.
-- Existing client self-usage view remains enabled unless specifically disabled.
CREATE TABLE IF NOT EXISTS network_graph_btrc_shares (
 graph_id INTEGER PRIMARY KEY REFERENCES network_graph_definitions(id) ON DELETE CASCADE,
 granted_by INTEGER NOT NULL REFERENCES staff(id),
 granted_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS customer_usage_graph_access (
 customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
 is_enabled INTEGER NOT NULL DEFAULT 1 CHECK(is_enabled IN (0,1)),
 updated_by INTEGER NOT NULL REFERENCES staff(id),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description)
VALUES ('network.graphs.share','network','graphs_share','Manage BTRC graph shares and customer self-usage graph access');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='network.graphs.share'
WHERE r.role_key IN ('admin','super_admin');

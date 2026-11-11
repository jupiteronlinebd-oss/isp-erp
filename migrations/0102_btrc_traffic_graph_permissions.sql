-- Narrow BTRC traffic graph permissions: no implied access to accounting logs,
-- subscriber PII, device management, or DIS export.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('btrc.traffic_graph.view','btrc','traffic_graph_view','View read-only scoped network throughput graph evidence'),
 ('btrc.traffic_graph.export','btrc','traffic_graph_export','Export scoped BTRC traffic graph evidence CSV with audit');

-- Default grants only to Admin/Super Admin. Other roles must be explicitly approved.
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN (
 'btrc.traffic_graph.view','btrc.traffic_graph.export'
) WHERE r.role_key IN ('admin','super_admin');

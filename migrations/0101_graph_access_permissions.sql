-- Fine-grained graph access: device category view remains required as well.
-- Folder edits and raw interface exports require independent permissions.
-- No existing customer/accounting/telemetry records are modified.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('network.graphs.folders.manage','network','graphs_folders_manage','Create, rename and organize private network graph folders'),
 ('network.graphs.export','network','graphs_export','Export scoped network interface graph samples');

INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN (
 'network.graphs.folders.manage','network.graphs.export'
) WHERE r.role_key IN ('admin','super_admin','network_engineer');

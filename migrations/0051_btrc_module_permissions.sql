-- Dedicated BTRC module permissions. Additive only; no existing role grants are removed.
INSERT OR IGNORE INTO permissions (permission_key,module,action,description) VALUES
 ('btrc.dis.view','btrc','dis_view','View BTRC DIS subscriber report'),
 ('btrc.dis.export','btrc','dis_export','Export BTRC DIS subscriber report'),
 ('btrc.accounting.view','btrc','accounting_view','View BTRC PPPoE usage, session and network metadata logs'),
 ('btrc.accounting.export','btrc','accounting_export','Export BTRC accounting logs and reports'),
 ('btrc.accounting.manage','btrc','accounting_manage','Manage BTRC accounting collection settings and retention policies');

INSERT OR IGNORE INTO role_permissions (role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE r.role_key IN ('admin','super_admin') AND p.permission_key LIKE 'btrc.%';

INSERT OR IGNORE INTO role_permissions (role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='btrc.accounting.view'
WHERE r.role_key='network_engineer';

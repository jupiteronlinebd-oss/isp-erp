-- Additive permissions only; preserve role assignments and require explicit reveal grants.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('payment.view','payments','gateway_view','View payment gateway configuration'),
 ('payment.configure','payments','gateway_configure','Configure payment gateways'),
 ('payment.approve_settlement','payments','gateway_approve_settlement','Approve payment settlements'),
 ('payment.reveal_secret','payments','gateway_reveal_secret','Re-authenticated merchant secret reveal');
-- Carry forward existing allowed roles for equivalent operations; never grant reveal by migration.
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
 SELECT old.role_id,new.id,old.allowed FROM role_permissions old JOIN permissions p ON p.id=old.permission_id
 JOIN permissions new ON new.permission_key=CASE p.permission_key WHEN 'payments.settlement.view' THEN 'payment.view' WHEN 'payments.settlement.settings' THEN 'payment.configure' WHEN 'payments.approve' THEN 'payment.approve_settlement' END
 WHERE p.permission_key IN ('payments.settlement.view','payments.settlement.settings','payments.approve');

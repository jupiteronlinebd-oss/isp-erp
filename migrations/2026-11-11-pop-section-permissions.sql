-- POP section permissions. Staff access remains deny-by-default until a role is explicitly granted
-- the permission and staff_branch_scopes assigns a matching branch/POP.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('branches.tariffs.manage','branches','tariffs_manage','Configure tariffs for assigned POPs'),
 ('branches.funding.manage','branches','funding_manage','Record funding and expenses for assigned POPs'),
 ('branches.payments.register','branches','payments_register','Register gateway payment references for assigned POPs without settling invoices'),
 ('branches.settlements.manage','branches','settlements_manage','Record gateway settlement statements for assigned POPs'),
 ('branches.notices.manage','branches','notices_manage','Manage notices for assigned POPs');
-- No broad staff-role grants: use the existing role permission administration.

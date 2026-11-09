-- Category-specific network permissions. Additive only; existing permissions are not removed.
INSERT OR IGNORE INTO permissions (permission_key,module,action,description) VALUES
 ('network.devices.view','network','devices_view','Open the OLT and Switch inventory page'),
 ('network.devices.manage','network','devices_manage','Manage network device inventory through category permissions'),
 ('network.mikrotik.view','network','mikrotik_view','View MikroTik routers assigned to permitted Branch/POP scopes'),
 ('network.mikrotik.manage','network','mikrotik_manage','Register, update and remove MikroTik routers in permitted Branch/POP scopes'),
 ('network.olt.view','network','olt_view','View OLT inventory in permitted Branch/POP scopes'),
 ('network.olt.manage','network','olt_manage','Manage OLT inventory in permitted Branch/POP scopes'),
 ('network.switch.view','network','switch_view','View Switch inventory in permitted Branch/POP scopes'),
 ('network.switch.manage','network','switch_manage','Manage Switch inventory in permitted Branch/POP scopes');

-- Built-in administrators receive all category permissions.
INSERT OR IGNORE INTO role_permissions (role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN (
 'network.devices.view','network.devices.manage',
 'network.mikrotik.view','network.mikrotik.manage',
 'network.olt.view','network.olt.manage',
 'network.switch.view','network.switch.manage'
) WHERE r.role_key IN ('admin','super_admin');

-- Network engineers can view all device categories; management is separately granted by an administrator.
INSERT OR IGNORE INTO role_permissions (role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN (
 'network.devices.view','network.mikrotik.view','network.olt.view','network.switch.view'
) WHERE r.role_key='network_engineer';

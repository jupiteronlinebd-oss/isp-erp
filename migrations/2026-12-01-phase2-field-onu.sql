-- Evidence belongs to the existing task and canonical NMS ONU. No duplicate inventory.
CREATE TABLE IF NOT EXISTS field_dispatch_onu_confirmations (
 tenant_id TEXT NOT NULL,
 task_id INTEGER NOT NULL REFERENCES field_dispatch_tasks(id),
 onu_id INTEGER NOT NULL REFERENCES nms_olt_onus(id),
 identifier_kind TEXT NOT NULL CHECK(identifier_kind IN ('mac','serial')),
 identifier_value TEXT NOT NULL,
 staged_by INTEGER NOT NULL REFERENCES staff(id),
 staged_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 confirmed_at TEXT,
 PRIMARY KEY(tenant_id,task_id)
);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description)
 VALUES('field.dispatch.onu.bind','network','field_onu_bind','Bind a verified ONU on an assigned visit after customer OTP confirmation');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
 SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='field.dispatch.onu.bind'
 WHERE r.role_key IN ('admin','super_admin');

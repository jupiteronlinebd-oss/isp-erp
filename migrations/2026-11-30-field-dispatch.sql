CREATE TABLE IF NOT EXISTS field_dispatch_tasks(
 id INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL,ref TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN('connection','support')),
 customer_id INTEGER NOT NULL REFERENCES customers(id),ticket_id INTEGER REFERENCES tickets(id),assigned_to INTEGER NOT NULL REFERENCES staff(id),
 created_by INTEGER NOT NULL REFERENCES staff(id),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,completed_at TEXT,
 otp_nonce TEXT,otp_hash TEXT,otp_until INTEGER,otp_attempts INTEGER NOT NULL DEFAULT 0,last_send INTEGER NOT NULL DEFAULT 0,
 send_count INTEGER NOT NULL DEFAULT 0,send_day TEXT,
 UNIQUE(tenant_id,ref),UNIQUE(tenant_id,ticket_id),CHECK((kind='support')=(ticket_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS field_dispatch_worker ON field_dispatch_tasks(tenant_id,assigned_to,completed_at);
CREATE TABLE IF NOT EXISTS field_dispatch_sharing(tenant_id TEXT NOT NULL,staff_id INTEGER NOT NULL,nonce TEXT NOT NULL,expires_ms INTEGER NOT NULL,PRIMARY KEY(tenant_id,staff_id));
CREATE TABLE IF NOT EXISTS field_dispatch_locations(
 tenant_id TEXT NOT NULL,staff_id INTEGER NOT NULL REFERENCES staff(id),latitude REAL NOT NULL,longitude REAL NOT NULL,
 accuracy REAL NOT NULL,observed_ms INTEGER NOT NULL,PRIMARY KEY(tenant_id,staff_id)
);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('field.dispatch.manage','hrm','field_dispatch','Assign and monitor field work'),('field.dispatch.work','hrm','field_work','Complete assigned field work');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed) SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN ('field.dispatch.manage','field.dispatch.work') WHERE r.role_key IN('admin','super_admin');

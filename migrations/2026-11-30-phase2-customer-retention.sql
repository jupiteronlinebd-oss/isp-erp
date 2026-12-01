-- Additive retention review evidence. No billing, expiry, discount or router state changes.
CREATE TABLE IF NOT EXISTS customer_retention_actions(
 tenant_id TEXT NOT NULL,request_id TEXT NOT NULL,customer_id INTEGER NOT NULL REFERENCES customers(id),actor_id INTEGER NOT NULL REFERENCES staff(id),
 kind TEXT NOT NULL CHECK(kind IN('ticket','outcome','sms')),outcome TEXT NOT NULL,note TEXT NOT NULL CHECK(length(note) BETWEEN 1 AND 1600),
 score INTEGER NOT NULL CHECK(score BETWEEN 0 AND 100),reasons_json TEXT NOT NULL CHECK(json_valid(reasons_json)),
 fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,request_id)
);
CREATE INDEX IF NOT EXISTS customer_retention_recent ON customer_retention_actions(tenant_id,customer_id,created_at DESC);
CREATE TRIGGER IF NOT EXISTS customer_retention_ticket AFTER INSERT ON customer_retention_actions WHEN NEW.kind='ticket' BEGIN
 INSERT INTO tickets(ticket_number,customer_id,subject,description,priority,status)
 SELECT 'RET-'||NEW.request_id,NEW.customer_id,'Customer Retention Follow-up',NEW.note,'medium','open'
 WHERE NOT EXISTS(SELECT 1 FROM tickets WHERE customer_id=NEW.customer_id AND subject='Customer Retention Follow-up' AND status IN('open','pending','in_progress'));
END;
CREATE TRIGGER IF NOT EXISTS customer_retention_optout AFTER INSERT ON customer_retention_actions WHEN NEW.kind='outcome' AND NEW.outcome='do_not_contact' BEGIN
 INSERT INTO customer_notification_consent(customer_id,sms_opt_in,whatsapp_opt_in,opted_out_at) VALUES(NEW.customer_id,0,0,CURRENT_TIMESTAMP)
 ON CONFLICT(customer_id) DO UPDATE SET sms_opt_in=0,whatsapp_opt_in=0,opted_out_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP;
END;
CREATE TRIGGER IF NOT EXISTS customer_retention_audit AFTER INSERT ON customer_retention_actions BEGIN
 INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
 VALUES(NEW.actor_id,'customer.retention.'||NEW.kind,'customers','customer',CAST(NEW.customer_id AS TEXT),json_object('tenant',NEW.tenant_id,'request_id',NEW.request_id,'outcome',NEW.outcome,'score',NEW.score));
END;
CREATE TRIGGER IF NOT EXISTS customer_retention_no_update BEFORE UPDATE ON customer_retention_actions BEGIN SELECT RAISE(ABORT,'immutable retention evidence'); END;
CREATE TRIGGER IF NOT EXISTS customer_retention_no_delete BEFORE DELETE ON customer_retention_actions BEGIN SELECT RAISE(ABORT,'immutable retention evidence'); END;
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES('customers.retention.manage','customers','retention_manage','Review scoped retention signals and approve individual follow-up actions');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed) SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='customers.retention.manage' WHERE r.role_key IN('admin','super_admin');

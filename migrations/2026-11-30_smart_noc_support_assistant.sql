-- Per-installation support configuration and append-only customer conversation.
CREATE TABLE IF NOT EXISTS support_assistant_settings (
  tenant_id TEXT PRIMARY KEY,
  portal_enabled INTEGER NOT NULL DEFAULT 1 CHECK (portal_enabled IN (0,1)),
  app_enabled INTEGER NOT NULL DEFAULT 1 CHECK (app_enabled IN (0,1)),
  acs_enabled INTEGER NOT NULL DEFAULT 0 CHECK (acs_enabled IN (0,1)),
  cpe_enabled INTEGER NOT NULL DEFAULT 0 CHECK (cpe_enabled IN (0,1)),
  technician_id INTEGER REFERENCES staff(id),
  guide TEXT NOT NULL DEFAULT '',
  knowledge_rules TEXT NOT NULL DEFAULT '',
  notify_sms INTEGER NOT NULL DEFAULT 0 CHECK (notify_sms IN (0,1)),
  notify_whatsapp INTEGER NOT NULL DEFAULT 0 CHECK (notify_whatsapp IN (0,1))
);
CREATE TABLE IF NOT EXISTS support_assistant_messages (
  tenant_id TEXT NOT NULL,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  request_id TEXT NOT NULL,
  sender TEXT NOT NULL CHECK (sender IN ('customer','staff','system')),
  staff_id INTEGER REFERENCES staff(id),
  original_message TEXT NOT NULL,
  ip_address TEXT,
  flagged INTEGER NOT NULL DEFAULT 0 CHECK (flagged IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(tenant_id,customer_id,request_id,sender)
);
CREATE INDEX IF NOT EXISTS support_assistant_recent ON support_assistant_messages(tenant_id,customer_id,created_at);
CREATE TRIGGER IF NOT EXISTS support_assistant_preserve_update BEFORE UPDATE ON support_assistant_messages
BEGIN SELECT RAISE(ABORT,'Support originals are immutable'); END;
CREATE TRIGGER IF NOT EXISTS support_assistant_preserve_delete BEFORE DELETE ON support_assistant_messages
BEGIN SELECT RAISE(ABORT,'Support originals are immutable'); END;
CREATE TABLE IF NOT EXISTS support_assistant_conversations (
  tenant_id TEXT NOT NULL, customer_id INTEGER NOT NULL REFERENCES customers(id),
  operator_id INTEGER REFERENCES staff(id), PRIMARY KEY(tenant_id,customer_id)
);
CREATE TABLE IF NOT EXISTS support_assistant_requests (
  tenant_id TEXT NOT NULL, customer_id INTEGER NOT NULL REFERENCES customers(id), request_id TEXT NOT NULL,
  intent TEXT NOT NULL, outcome TEXT NOT NULL DEFAULT 'processing', ticket_id INTEGER REFERENCES tickets(id),
  reference TEXT, created_at TEXT NOT NULL DEFAULT(datetime('now')),
  PRIMARY KEY(tenant_id,customer_id,request_id)
);
CREATE INDEX IF NOT EXISTS support_assistant_ticket_links ON support_assistant_requests(tenant_id,customer_id,intent,ticket_id);
CREATE TABLE IF NOT EXISTS support_assistant_revisions (
  id INTEGER PRIMARY KEY, tenant_id TEXT NOT NULL, customer_id INTEGER NOT NULL, request_id TEXT NOT NULL,
  body TEXT, ip_address TEXT, created_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE INDEX IF NOT EXISTS support_revision_latest ON support_assistant_revisions(tenant_id,customer_id,request_id,id DESC);
CREATE TRIGGER IF NOT EXISTS support_revisions_protect_update BEFORE UPDATE ON support_assistant_revisions
BEGIN SELECT RAISE(ABORT,'Support revisions are immutable'); END;
CREATE TRIGGER IF NOT EXISTS support_revisions_protect_delete BEFORE DELETE ON support_assistant_revisions
BEGIN SELECT RAISE(ABORT,'Support revisions are immutable'); END;
CREATE TRIGGER IF NOT EXISTS support_revisions_require_original BEFORE INSERT ON support_assistant_revisions WHEN NOT EXISTS(
 SELECT 1 FROM support_assistant_messages m WHERE m.tenant_id=NEW.tenant_id AND m.customer_id=NEW.customer_id AND m.request_id=NEW.request_id AND m.sender='customer' AND m.flagged=0
) BEGIN SELECT RAISE(ABORT,'Message locked'); END;
CREATE TABLE IF NOT EXISTS support_onu_transitions (
  onu_id INTEGER PRIMARY KEY REFERENCES nms_olt_onus(id), offline_at TEXT NOT NULL
);
-- A repeated poll of the same stale/offline device never advances the transition clock.
CREATE TRIGGER IF NOT EXISTS support_onu_went_offline AFTER UPDATE OF status ON nms_olt_onus
WHEN OLD.status='online' AND NEW.status IN ('offline','los') AND datetime(NEW.last_seen_at) BETWEEN datetime('now','-3 minutes') AND datetime('now','+1 minute')
BEGIN INSERT INTO support_onu_transitions(onu_id,offline_at) VALUES(NEW.id,datetime(NEW.last_seen_at))
ON CONFLICT(onu_id) DO UPDATE SET offline_at=excluded.offline_at; END;
CREATE INDEX IF NOT EXISTS support_onu_transition_time ON support_onu_transitions(offline_at);
CREATE TABLE IF NOT EXISTS support_pon_incidents (
  tenant_id TEXT NOT NULL, olt_id INTEGER NOT NULL, pon_key TEXT NOT NULL, clients INTEGER NOT NULL,
  first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, PRIMARY KEY(tenant_id,olt_id,pon_key)
);
-- Existing outbox has distinct legacy events for opening and solving tickets.
-- The stage identifies assignment-created notifications as well.
ALTER TABLE notification_outbox ADD COLUMN support_tenant TEXT;
ALTER TABLE notification_outbox ADD COLUMN support_stage TEXT;
CREATE INDEX IF NOT EXISTS idx_support_delivery ON notification_outbox(support_tenant,status,created_at) WHERE support_stage IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS support_notify_created AFTER UPDATE OF outcome ON support_assistant_requests
WHEN NEW.outcome='ticket' AND OLD.outcome='processing' AND NEW.ticket_id IS NOT NULL
BEGIN
 INSERT OR IGNORE INTO notification_outbox(event_type,entity_type,entity_id,recipient_type,recipient_ref,recipient_phone,channel,message_text,idempotency_key,support_tenant,support_stage)
 SELECT 'ticket_created','ticket',t.id,rec.kind,
   CASE rec.kind WHEN 'customer' THEN CAST(c.id AS TEXT) ELSE CAST(st.id AS TEXT) END,
   CASE rec.kind WHEN 'customer' THEN coalesce(nullif(trim(c.mobile_number),''),c.phone) ELSE st.phone END,
   channels.channel,'Ticket '||t.ticket_number||' · created · '||t.subject,
   cfg.tenant_id||':support:'||t.id||':created:'||rec.kind||':'||channels.channel||':'||CASE rec.kind WHEN 'customer' THEN c.id ELSE st.id END,
   cfg.tenant_id,'created'
 FROM tickets t JOIN customers c ON c.id=t.customer_id LEFT JOIN staff st ON st.id=t.assigned_to AND st.is_active=1
 JOIN support_assistant_settings cfg ON cfg.tenant_id=NEW.tenant_id
 CROSS JOIN (SELECT 'customer' AS kind UNION ALL SELECT 'staff') rec
 CROSS JOIN (SELECT 'sms' AS channel UNION ALL SELECT 'whatsapp') channels
 WHERE t.id=NEW.ticket_id AND (cfg.portal_enabled=1 OR cfg.app_enabled=1)
 AND ((channels.channel='sms' AND cfg.notify_sms=1) OR (channels.channel='whatsapp' AND cfg.notify_whatsapp=1))
 AND length(trim(CASE rec.kind WHEN 'customer' THEN coalesce(nullif(trim(c.mobile_number),''),c.phone) ELSE st.phone END))>0;
END;
CREATE TRIGGER IF NOT EXISTS support_notify_claimed AFTER UPDATE OF status,assigned_to ON tickets
WHEN NEW.status='in_progress' AND NEW.assigned_to IS NOT NULL AND (OLD.status<>'in_progress' OR OLD.assigned_to IS NOT NEW.assigned_to)
BEGIN
 INSERT OR IGNORE INTO notification_outbox(event_type,entity_type,entity_id,recipient_type,recipient_ref,recipient_phone,channel,message_text,idempotency_key,support_tenant,support_stage)
 SELECT 'ticket_created','ticket_assignment',t.id,rec.kind,
   CASE rec.kind WHEN 'customer' THEN CAST(c.id AS TEXT) ELSE CAST(st.id AS TEXT) END,
   CASE rec.kind WHEN 'customer' THEN coalesce(nullif(trim(c.mobile_number),''),c.phone) ELSE st.phone END,
   channels.channel,'Ticket '||t.ticket_number||' · claimed · '||t.subject,
   cfg.tenant_id||':support:'||t.id||':claimed:'||rec.kind||':'||channels.channel||':'||CASE rec.kind WHEN 'customer' THEN c.id ELSE st.id END,
   cfg.tenant_id,'claimed'
 FROM tickets t JOIN customers c ON c.id=t.customer_id LEFT JOIN staff st ON st.id=t.assigned_to AND st.is_active=1
 JOIN support_assistant_settings cfg ON cfg.tenant_id=(SELECT tenant_id FROM support_assistant_requests req WHERE req.ticket_id=NEW.id LIMIT 1)
 CROSS JOIN (SELECT 'customer' AS kind UNION ALL SELECT 'staff') rec
 CROSS JOIN (SELECT 'sms' AS channel UNION ALL SELECT 'whatsapp') channels
 WHERE t.id=NEW.id AND (cfg.portal_enabled=1 OR cfg.app_enabled=1)
 AND ((channels.channel='sms' AND cfg.notify_sms=1) OR (channels.channel='whatsapp' AND cfg.notify_whatsapp=1))
 AND length(trim(CASE rec.kind WHEN 'customer' THEN coalesce(nullif(trim(c.mobile_number),''),c.phone) ELSE st.phone END))>0;
END;
CREATE TRIGGER IF NOT EXISTS support_notify_closed AFTER UPDATE OF status,assigned_to ON tickets
WHEN NEW.status IN ('closed','resolved') AND OLD.status NOT IN ('closed','resolved')
BEGIN
 INSERT OR IGNORE INTO notification_outbox(event_type,entity_type,entity_id,recipient_type,recipient_ref,recipient_phone,channel,message_text,idempotency_key,support_tenant,support_stage)
 SELECT 'ticket_solved','ticket',t.id,rec.kind,
   CASE rec.kind WHEN 'customer' THEN CAST(c.id AS TEXT) ELSE CAST(st.id AS TEXT) END,
   CASE rec.kind WHEN 'customer' THEN coalesce(nullif(trim(c.mobile_number),''),c.phone) ELSE st.phone END,
   channels.channel,'Ticket '||t.ticket_number||' · closed · '||t.subject,
   cfg.tenant_id||':support:'||t.id||':closed:'||rec.kind||':'||channels.channel||':'||CASE rec.kind WHEN 'customer' THEN c.id ELSE st.id END,
   cfg.tenant_id,'closed'
 FROM tickets t JOIN customers c ON c.id=t.customer_id LEFT JOIN staff st ON st.id=t.assigned_to AND st.is_active=1
 JOIN support_assistant_settings cfg ON cfg.tenant_id=(SELECT tenant_id FROM support_assistant_requests req WHERE req.ticket_id=NEW.id LIMIT 1)
 CROSS JOIN (SELECT 'customer' AS kind UNION ALL SELECT 'staff') rec
 CROSS JOIN (SELECT 'sms' AS channel UNION ALL SELECT 'whatsapp') channels
 WHERE t.id=NEW.id AND (cfg.portal_enabled=1 OR cfg.app_enabled=1)
 AND ((channels.channel='sms' AND cfg.notify_sms=1) OR (channels.channel='whatsapp' AND cfg.notify_whatsapp=1))
 AND length(trim(CASE rec.kind WHEN 'customer' THEN coalesce(nullif(trim(c.mobile_number),''),c.phone) ELSE st.phone END))>0;
END;
-- SQLite REPLACE may skip delete triggers. Keep the first copy on every conflict.
CREATE TRIGGER IF NOT EXISTS support_original_first_copy BEFORE INSERT ON support_assistant_messages WHEN EXISTS(
 SELECT 1 FROM support_assistant_messages m WHERE m.tenant_id=NEW.tenant_id AND m.customer_id=NEW.customer_id AND m.request_id=NEW.request_id AND m.sender=NEW.sender
) BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER IF NOT EXISTS support_revision_first_copy BEFORE INSERT ON support_assistant_revisions WHEN EXISTS(
 SELECT 1 FROM support_assistant_revisions WHERE id=NEW.id
) BEGIN SELECT RAISE(IGNORE); END;

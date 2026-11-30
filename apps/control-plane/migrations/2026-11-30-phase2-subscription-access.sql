-- Apply only to the isolated CONTROL_DB. Does not provision ERP resources or alter paid receipts.
CREATE TABLE IF NOT EXISTS saas_subscription_access(
 grant_id TEXT PRIMARY KEY NOT NULL,
 tenant_id TEXT NOT NULL,subscription_id TEXT NOT NULL,catalog_tenant_id TEXT NOT NULL,service_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('free','trial')),
 plan_revision INTEGER NOT NULL CHECK(typeof(plan_revision)='integer' AND plan_revision>0),
 client_limit INTEGER CHECK(client_limit IS NULL OR (typeof(client_limit)='integer' AND client_limit>=0)),
 issued_at_ms INTEGER NOT NULL CHECK(typeof(issued_at_ms)='integer' AND issued_at_ms>0),
 previous_valid_until_ms INTEGER,
 valid_until_ms INTEGER NOT NULL CHECK(typeof(valid_until_ms)='integer' AND valid_until_ms>issued_at_ms AND valid_until_ms<=issued_at_ms+366*86400000),
 actor_email TEXT NOT NULL,
 FOREIGN KEY(tenant_id,subscription_id) REFERENCES saas_subscriptions(tenant_id,subscription_id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,subscription_id,issued_at_ms)
);
CREATE UNIQUE INDEX IF NOT EXISTS saas_trial_once_per_service ON saas_subscription_access(tenant_id,catalog_tenant_id,service_id) WHERE kind='trial';
CREATE TRIGGER IF NOT EXISTS saas_subscription_access_guard BEFORE INSERT ON saas_subscription_access BEGIN
 SELECT CASE WHEN NOT EXISTS(
  SELECT 1 FROM saas_subscriptions sub JOIN saas_service_plans p ON p.tenant_id=sub.catalog_tenant_id AND p.service_id=sub.service_id AND p.plan_id=sub.plan_id
  JOIN saas_services service ON service.tenant_id=p.tenant_id AND service.service_id=p.service_id
  JOIN saas_tenants owner ON owner.tenant_id=sub.tenant_id JOIN saas_tenants catalog ON catalog.tenant_id=p.tenant_id
  LEFT JOIN saas_limits limits ON limits.tenant_id=owner.tenant_id AND limits.resource_key='clients'
  WHERE sub.tenant_id=NEW.tenant_id AND sub.subscription_id=NEW.subscription_id
  AND sub.catalog_tenant_id=NEW.catalog_tenant_id AND sub.service_id=NEW.service_id
  AND sub.status<>'cancelled' AND sub.valid_until_ms IS NEW.previous_valid_until_ms
  AND (sub.valid_until_ms IS NULL OR sub.valid_until_ms<=NEW.issued_at_ms)
  AND owner.state='active' AND catalog.state='active' AND p.enabled=1 AND service.enabled=1 AND p.revision=NEW.plan_revision
  AND EXISTS(SELECT 1 FROM saas_client_memberships m WHERE m.tenant_id=sub.tenant_id AND m.email=NEW.actor_email AND m.enabled=1)
  AND NOT EXISTS(SELECT 1 FROM saas_invoices i WHERE i.tenant_id=sub.tenant_id AND i.subscription_id=sub.subscription_id AND i.status='unpaid')
  AND NEW.client_limit IS (CASE WHEN p.client_limit IS NULL THEN limits.max_count WHEN limits.max_count IS NULL THEN p.client_limit ELSE min(p.client_limit,limits.max_count) END)
  AND ((NEW.kind='free' AND p.price_minor=0 AND NEW.valid_until_ms<=NEW.issued_at_ms+(CASE p.billing_cycle WHEN 'monthly' THEN 31 WHEN 'yearly' THEN 366 ELSE 0 END)*86400000)
   OR (NEW.kind='trial' AND p.trial_days>0 AND sub.valid_until_ms IS NULL AND NEW.valid_until_ms=NEW.issued_at_ms+p.trial_days*86400000))
 ) THEN RAISE(ABORT,'no-charge access unavailable or changed') END;
END;
CREATE TRIGGER IF NOT EXISTS saas_subscription_access_apply AFTER INSERT ON saas_subscription_access BEGIN
 UPDATE saas_subscriptions SET status='active',valid_until_ms=NEW.valid_until_ms WHERE tenant_id=NEW.tenant_id AND subscription_id=NEW.subscription_id;
 INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES('access-email:'||NEW.actor_email,NEW.tenant_id,'saas.access.'||NEW.kind,NEW.grant_id);
END;
CREATE TRIGGER IF NOT EXISTS saas_subscription_access_no_update BEFORE UPDATE ON saas_subscription_access BEGIN SELECT RAISE(ABORT,'immutable access grant'); END;
CREATE TRIGGER IF NOT EXISTS saas_subscription_access_no_delete BEFORE DELETE ON saas_subscription_access BEGIN SELECT RAISE(ABORT,'immutable access grant'); END;

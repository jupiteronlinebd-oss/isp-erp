CREATE TABLE IF NOT EXISTS wallet_service_permissions (
 tenant_id TEXT NOT NULL REFERENCES reseller_wallet_installation(tenant_id), scope TEXT NOT NULL,
 direct_mode TEXT CHECK(direct_mode IN('prepaid','postpaid')),direct_limit_minor INTEGER NOT NULL CHECK(direct_limit_minor>=0),
 minus_create INTEGER NOT NULL CHECK(minus_create IN(0,1)),minus_renew INTEGER NOT NULL CHECK(minus_renew IN(0,1)),
 may_suspend INTEGER NOT NULL CHECK(may_suspend IN(0,1)),updated_by INTEGER NOT NULL REFERENCES staff(id),
 revision INTEGER NOT NULL,PRIMARY KEY(tenant_id,scope)
);
CREATE VIEW IF NOT EXISTS wallet_client_service_limits AS
 WITH mapped AS (
 SELECT c.id,c.balance,CASE WHEN r.pop_id IS NOT NULL THEN 'pop:'||r.pop_id WHEN r.branch_id IS NOT NULL THEN 'branch:'||r.branch_id ELSE 'direct' END scope
 FROM customers c LEFT JOIN packages pkg ON pkg.id=c.package_id LEFT JOIN erp_mikrotik_routers r ON r.id=coalesce(c.mikrotik_router_id,pkg.mikrotik_router_id)
 )
 SELECT m.id,p.minus_create,p.minus_renew,p.may_suspend,
 CASE WHEN m.scope='direct' THEN CAST(round(coalesce(m.balance,0)*100) AS INTEGER)
 ELSE coalesce((SELECT sum(e.delta_minor) FROM reseller_wallet_entries e WHERE e.wallet_id=w.id),0) END balance_minor,
 CASE WHEN coalesce(w.mode,p.direct_mode)='postpaid' AND (w.credit_expires_ms IS NULL OR w.credit_expires_ms>unixepoch()*1000) THEN coalesce(w.credit_limit_minor,p.direct_limit_minor) ELSE 0 END limit_minor
 FROM mapped m JOIN wallet_service_permissions p ON p.scope=m.scope JOIN reseller_wallet_installation i ON i.tenant_id=p.tenant_id
 LEFT JOIN reseller_wallets w ON w.scope=m.scope AND w.tenant_id=i.tenant_id WHERE m.scope='direct' OR w.enabled=1;
CREATE TRIGGER IF NOT EXISTS wallet_client_minus_create AFTER INSERT ON customers
WHEN EXISTS(SELECT 1 FROM wallet_client_service_limits WHERE id=NEW.id AND balance_minor<0 AND (minus_create=0 OR balance_minor < -limit_minor))
BEGIN SELECT RAISE(ABORT,'wallet terms prohibit client creation'); END;
CREATE TRIGGER IF NOT EXISTS wallet_manual_service_insert BEFORE INSERT ON customer_connection_control WHEN NEW.requested_by_staff_id IS NOT NULL AND EXISTS(
 SELECT 1 FROM wallet_client_service_limits WHERE id=NEW.customer_id AND ((NEW.desired_state='off' AND may_suspend=0) OR (NEW.desired_state='on' AND balance_minor<0 AND (minus_renew=0 OR balance_minor < -limit_minor)))
) BEGIN SELECT RAISE(ABORT,'wallet terms prohibit service change'); END;
CREATE TRIGGER IF NOT EXISTS wallet_manual_service_update BEFORE UPDATE OF desired_state,version ON customer_connection_control WHEN NEW.requested_by_staff_id IS NOT NULL AND EXISTS(
 SELECT 1 FROM wallet_client_service_limits WHERE id=NEW.customer_id AND ((NEW.desired_state='off' AND may_suspend=0) OR (NEW.desired_state='on' AND balance_minor<0 AND (minus_renew=0 OR balance_minor < -limit_minor)))
) BEGIN SELECT RAISE(ABORT,'wallet terms prohibit service change'); END;

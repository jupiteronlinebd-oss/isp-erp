CREATE TABLE IF NOT EXISTS tenant_signed_package_limits(
 tenant_id TEXT PRIMARY KEY REFERENCES tenant_installation_state(tenant_id), issued_ms INTEGER NOT NULL,
 clients INTEGER CHECK(clients IS NULL OR clients>=0),routers INTEGER CHECK(routers IS NULL OR routers>=0),pops INTEGER CHECK(pops IS NULL OR pops>=0), expires_ms INTEGER
);
CREATE TRIGGER IF NOT EXISTS tenant_package_limit_clients BEFORE INSERT ON customers
WHEN NOT EXISTS(SELECT 1 FROM customers WHERE id=NEW.id) AND EXISTS(SELECT 1 FROM tenant_signed_package_limits p JOIN tenant_installation_state s ON s.tenant_id=p.tenant_id WHERE (p.expires_ms IS NOT NULL AND p.expires_ms<=unixepoch()*1000) OR (p.clients IS NOT NULL AND (SELECT count(*) FROM customers)>=p.clients))
BEGIN SELECT RAISE(ABORT,'signed package resource limit or expiry'); END;
CREATE TRIGGER IF NOT EXISTS tenant_package_limit_routers BEFORE INSERT ON erp_mikrotik_routers
WHEN NOT EXISTS(SELECT 1 FROM erp_mikrotik_routers WHERE id=NEW.id) AND EXISTS(SELECT 1 FROM tenant_signed_package_limits p JOIN tenant_installation_state s ON s.tenant_id=p.tenant_id WHERE (p.expires_ms IS NOT NULL AND p.expires_ms<=unixepoch()*1000) OR (p.routers IS NOT NULL AND (SELECT count(*) FROM erp_mikrotik_routers)>=p.routers))
BEGIN SELECT RAISE(ABORT,'signed package resource limit or expiry'); END;
CREATE TRIGGER IF NOT EXISTS tenant_package_limit_pops BEFORE INSERT ON pops
WHEN NOT EXISTS(SELECT 1 FROM pops WHERE id=NEW.id) AND EXISTS(SELECT 1 FROM tenant_signed_package_limits p JOIN tenant_installation_state s ON s.tenant_id=p.tenant_id WHERE (p.expires_ms IS NOT NULL AND p.expires_ms<=unixepoch()*1000) OR (p.pops IS NOT NULL AND (SELECT count(*) FROM pops)>=p.pops))
BEGIN SELECT RAISE(ABORT,'signed package resource limit or expiry'); END;

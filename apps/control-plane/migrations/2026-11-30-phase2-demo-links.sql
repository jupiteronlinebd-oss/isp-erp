-- Synthetic demo metadata only. Apply to CONTROL_DB, never the customer ERP database.
CREATE TABLE IF NOT EXISTS saas_demo_settings(
 tenant_id TEXT PRIMARY KEY REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 120),
 views_json TEXT NOT NULL CHECK(json_valid(views_json) AND json_type(views_json)='array' AND length(views_json)<=150),
 max_hours INTEGER NOT NULL DEFAULT 24 CHECK(max_hours BETWEEN 1 AND 168),revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0)
);
CREATE TABLE IF NOT EXISTS saas_demo_links(
 link_id TEXT PRIMARY KEY NOT NULL,tenant_id TEXT NOT NULL REFERENCES saas_demo_settings(tenant_id) ON DELETE RESTRICT,
 token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64 AND token_hash NOT GLOB '*[^a-f0-9]*'),
 label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 100),created_by TEXT NOT NULL,
 created_at_ms INTEGER NOT NULL CHECK(typeof(created_at_ms)='integer' AND created_at_ms>0),
 expires_at_ms INTEGER NOT NULL CHECK(typeof(expires_at_ms)='integer' AND expires_at_ms>created_at_ms AND expires_at_ms<=created_at_ms+168*3600000),
 revoked_at_ms INTEGER CHECK(revoked_at_ms IS NULL OR revoked_at_ms>=created_at_ms)
);
CREATE INDEX IF NOT EXISTS saas_demo_links_tenant ON saas_demo_links(tenant_id,created_at_ms DESC);
CREATE TRIGGER IF NOT EXISTS saas_demo_links_immutable BEFORE UPDATE ON saas_demo_links
WHEN NEW.link_id IS NOT OLD.link_id OR NEW.tenant_id IS NOT OLD.tenant_id OR NEW.token_hash IS NOT OLD.token_hash OR NEW.label IS NOT OLD.label OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at_ms IS NOT OLD.created_at_ms OR NEW.expires_at_ms IS NOT OLD.expires_at_ms OR OLD.revoked_at_ms IS NOT NULL OR NEW.revoked_at_ms IS NULL
BEGIN SELECT RAISE(ABORT,'demo links may only be revoked once'); END;
CREATE TRIGGER IF NOT EXISTS saas_demo_links_no_delete BEFORE DELETE ON saas_demo_links BEGIN SELECT RAISE(ABORT,'demo link audit retained'); END;

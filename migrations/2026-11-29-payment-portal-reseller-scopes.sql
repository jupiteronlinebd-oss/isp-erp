-- Additive account-specific scope overlay; existing gateway, merchant,
-- credential, invoice, payment and webhook tables remain unchanged.
CREATE TABLE IF NOT EXISTS payment_gateway_extended_scopes (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 merchant_account_id INTEGER NOT NULL REFERENCES payment_merchant_accounts(id) ON DELETE RESTRICT,
 tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 64),
 portal_type TEXT NOT NULL CHECK(portal_type IN ('customer_portal','pop_portal','bw_reseller_portal','pop_client_portal')),
 pop_id INTEGER REFERENCES pops(id) ON DELETE RESTRICT,
 reseller_id INTEGER REFERENCES bw_resellers(id) ON DELETE RESTRICT,
 is_enabled INTEGER NOT NULL DEFAULT 0 CHECK(is_enabled IN (0,1)),
 updated_by INTEGER REFERENCES staff(id),
 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 CHECK((portal_type='customer_portal' AND pop_id IS NULL AND reseller_id IS NULL)
    OR (portal_type IN ('pop_portal','pop_client_portal') AND pop_id IS NOT NULL AND pop_id>0 AND reseller_id IS NULL)
    OR (portal_type='bw_reseller_portal' AND reseller_id IS NOT NULL AND reseller_id>0 AND pop_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_extended_scope_identity
 ON payment_gateway_extended_scopes(merchant_account_id,portal_type,COALESCE(pop_id,0),COALESCE(reseller_id,0));
CREATE INDEX IF NOT EXISTS idx_payment_extended_scope_tenant
 ON payment_gateway_extended_scopes(tenant_id,merchant_account_id,portal_type,is_enabled);
CREATE INDEX IF NOT EXISTS idx_payment_extended_scope_pop ON payment_gateway_extended_scopes(pop_id);
CREATE INDEX IF NOT EXISTS idx_payment_extended_scope_reseller ON payment_gateway_extended_scopes(reseller_id);

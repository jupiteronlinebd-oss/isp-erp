-- Additive provider visibility configuration; no live webhook, credential or settlement changes.
CREATE TABLE IF NOT EXISTS payment_gateway_scopes (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 provider TEXT NOT NULL,
 branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
 pop_id INTEGER REFERENCES pops(id) ON DELETE RESTRICT,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 portal TEXT NOT NULL DEFAULT 'customer' CHECK(portal IN ('customer','pop','reseller','admin')),
 updated_by INTEGER REFERENCES staff(id),
 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(provider,branch_id,pop_id,portal)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_gateway_scope_branch
 ON payment_gateway_scopes(provider,branch_id,portal) WHERE pop_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_payment_gateway_scope_lookup ON payment_gateway_scopes(branch_id,pop_id,portal);

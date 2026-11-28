-- VAT schema preparation only. Existing invoice amounts and payments remain
-- unchanged, and old VAT metadata is UNKNOWN (NULL), not assumed tax-free.
ALTER TABLE packages ADD COLUMN is_vat_enabled INTEGER NOT NULL DEFAULT 0 CHECK(is_vat_enabled IN(0,1));
ALTER TABLE packages ADD COLUMN vat_calc_type TEXT NOT NULL DEFAULT 'excluded' CHECK(vat_calc_type IN('included','excluded'));
ALTER TABLE packages ADD COLUMN vat_percent REAL NOT NULL DEFAULT 5.0 CHECK(vat_percent BETWEEN 0 AND 100);
ALTER TABLE invoices ADD COLUMN base_amount REAL CHECK(base_amount>=0);
ALTER TABLE invoices ADD COLUMN vat_percent REAL CHECK(vat_percent BETWEEN 0 AND 100);
ALTER TABLE invoices ADD COLUMN vat_amount REAL CHECK(vat_amount>=0);
ALTER TABLE invoices ADD COLUMN paid_vat_amount REAL CHECK(paid_vat_amount>=0);
ALTER TABLE invoices ADD COLUMN vat_calc_type TEXT CHECK(vat_calc_type IN('off','included','excluded'));
ALTER TABLE invoices ADD COLUMN vat_snapshot_at TEXT;
ALTER TABLE invoices ADD COLUMN vat_snapshot_source TEXT CHECK(vat_snapshot_source IN('recurring_tariff','manual_charge'));
-- Do not backfill, enable package VAT, or change settled invoices here.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('billing.vat.view','billing','vat_view','View verified VAT breakdowns and VAT-inclusive reports');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
 SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
 WHERE r.role_key IN('admin','super_admin') AND p.permission_key='billing.vat.view';

-- Upstream purchase snapshots: additive fields on the existing table.
-- Apply only after verified backup, migration ordering and isolated staging tests.
-- Existing buying_price remains unchanged. NULL means legacy VAT unknown.
ALTER TABLE btrc_upstream_records ADD COLUMN price_mode TEXT CHECK(price_mode IN ('auto','manual'));
ALTER TABLE btrc_upstream_records ADD COLUMN vat_mode TEXT CHECK(vat_mode IN ('disabled','included','excluded'));
ALTER TABLE btrc_upstream_records ADD COLUMN vat_percent REAL CHECK(vat_percent BETWEEN 0 AND 100);
ALTER TABLE btrc_upstream_records ADD COLUMN base_amount_paisa INTEGER CHECK(base_amount_paisa >= 0);
ALTER TABLE btrc_upstream_records ADD COLUMN vat_amount_paisa INTEGER CHECK(vat_amount_paisa >= 0);
ALTER TABLE btrc_upstream_records ADD COLUMN total_amount_paisa INTEGER CHECK(total_amount_paisa >= 0);
-- No retroactive VAT assumptions or backfill of unknown tax status.

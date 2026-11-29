
-- Apply once after the localization migration, with migration history.
-- These tenant tax preferences are draft-only. No invoices, payments, VAT
-- snapshots, statutory reports or package prices are modified.
ALTER TABLE tenant_localization_settings ADD COLUMN tax_enabled INTEGER NOT NULL DEFAULT 0 CHECK(tax_enabled IN (0,1));
ALTER TABLE tenant_localization_settings ADD COLUMN tax_label TEXT NOT NULL DEFAULT '' CHECK(length(tax_label)<=40);
ALTER TABLE tenant_localization_settings ADD COLUMN tax_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK(typeof(tax_rate_bps)='integer' AND tax_rate_bps BETWEEN 0 AND 10000);
ALTER TABLE tenant_localization_settings ADD COLUMN tax_registration_no TEXT NOT NULL DEFAULT '' CHECK(length(tax_registration_no)<=120);
ALTER TABLE tenant_localization_settings ADD COLUMN tax_inclusive INTEGER NOT NULL DEFAULT 0 CHECK(tax_inclusive IN (0,1));

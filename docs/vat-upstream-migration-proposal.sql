-- Proposal only: not in automatic migration directory. Verify deployed schema,
-- tenant database boundary, backup and migration ordering before application.
-- Existing buying_price remains unchanged. NULL means legacy VAT unknown.
ALTER TABLE btrc_upstream_records ADD COLUMN price_mode TEXT CHECK(price_mode IN ('auto','manual'));
ALTER TABLE btrc_upstream_records ADD COLUMN vat_mode TEXT CHECK(vat_mode IN ('disabled','included','excluded'));
ALTER TABLE btrc_upstream_records ADD COLUMN vat_percent REAL CHECK(vat_percent BETWEEN 0 AND 100);
ALTER TABLE btrc_upstream_records ADD COLUMN base_amount_paisa INTEGER CHECK(base_amount_paisa >= 0);
ALTER TABLE btrc_upstream_records ADD COLUMN vat_amount_paisa INTEGER CHECK(vat_amount_paisa >= 0);
ALTER TABLE btrc_upstream_records ADD COLUMN total_amount_paisa INTEGER CHECK(total_amount_paisa >= 0);
-- No retroactive VAT assumptions or backfill of unknown tax status.

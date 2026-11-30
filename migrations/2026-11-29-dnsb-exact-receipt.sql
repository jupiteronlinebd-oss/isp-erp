-- Draft additive schema: exact DNSB receipt protocol, not applied automatically.
-- Legacy event rows remain NULL; never backfill a digest from a retry.
ALTER TABLE network_accounting_events ADD COLUMN payload_sha256 TEXT;

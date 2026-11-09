-- Retry-safe accounting event processing state.
ALTER TABLE network_accounting_events ADD COLUMN processing_status TEXT NOT NULL DEFAULT 'pending' CHECK(processing_status IN ('pending','processing','processed'));
ALTER TABLE network_accounting_events ADD COLUMN lease_until INTEGER;
UPDATE network_accounting_events SET processing_status='processed' WHERE processing_status='pending';

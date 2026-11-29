CREATE TABLE IF NOT EXISTS collector_cash_handovers(
 tenant_id TEXT NOT NULL, payment_id INTEGER NOT NULL REFERENCES payments(id),
 collector_id INTEGER NOT NULL REFERENCES staff(id), accepted_by INTEGER NOT NULL REFERENCES staff(id),
 expected_minor INTEGER NOT NULL CHECK(expected_minor>0), received_minor INTEGER NOT NULL CHECK(received_minor>=0),
 note TEXT NOT NULL CHECK(length(note)<=500), accepted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,payment_id), CHECK(collector_id<>accepted_by),
 CHECK(expected_minor=received_minor OR length(trim(note))>0)
);
CREATE TRIGGER IF NOT EXISTS cash_handover_no_update BEFORE UPDATE ON collector_cash_handovers
BEGIN SELECT RAISE(ABORT,'immutable cash handover'); END;
CREATE TRIGGER IF NOT EXISTS cash_handover_no_delete BEFORE DELETE ON collector_cash_handovers
BEGIN SELECT RAISE(ABORT,'immutable cash handover'); END;

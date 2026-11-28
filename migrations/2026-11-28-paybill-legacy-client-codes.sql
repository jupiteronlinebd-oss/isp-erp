-- Tenant-local D1 database: preserve identifiers, including archived owners.
-- Apply only after checking existing duplicate current codes; no data rewrite.
CREATE TABLE IF NOT EXISTS legacy_client_codes (
 client_code TEXT COLLATE NOCASE PRIMARY KEY,
 customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
 recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_legacy_client_codes_customer ON legacy_client_codes(customer_id);
CREATE TRIGGER IF NOT EXISTS paybill_legacy_code_guard_insert
BEFORE INSERT ON customers
WHEN NEW.client_code IS NOT NULL AND EXISTS (
 SELECT 1 FROM legacy_client_codes WHERE client_code=trim(NEW.client_code) COLLATE NOCASE
)
BEGIN SELECT RAISE(ABORT,'Legacy client code reserved'); END;
CREATE TRIGGER IF NOT EXISTS paybill_legacy_code_guard_update
BEFORE UPDATE OF client_code ON customers
WHEN NEW.client_code IS NOT NULL AND EXISTS (
 SELECT 1 FROM legacy_client_codes WHERE client_code=trim(NEW.client_code) COLLATE NOCASE AND customer_id<>OLD.id
)
BEGIN SELECT RAISE(ABORT,'Legacy client code reserved'); END;
CREATE TRIGGER IF NOT EXISTS paybill_legacy_code_record
AFTER UPDATE OF client_code ON customers
WHEN OLD.client_code IS NOT NULL AND trim(OLD.client_code)<>'' AND
 (NEW.client_code IS NULL OR trim(OLD.client_code)<>trim(NEW.client_code) COLLATE NOCASE)
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM legacy_client_codes WHERE client_code=trim(OLD.client_code) COLLATE NOCASE AND customer_id<>OLD.id)
 THEN RAISE(ABORT,'Conflicting legacy client code') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM customers WHERE id<>OLD.id AND trim(client_code)=trim(OLD.client_code) COLLATE NOCASE)
 THEN RAISE(ABORT,'Conflicting current client code') END;
 INSERT OR IGNORE INTO legacy_client_codes(client_code,customer_id) VALUES(trim(OLD.client_code),OLD.id);
END;

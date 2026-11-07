-- Enforce that Customer Code and PPPoE Username are never equal,
-- including across different customers. Existing collisions are reported by
-- scripts/migrate-customer-identifiers.mjs before this migration is applied.
CREATE TRIGGER IF NOT EXISTS trg_customers_identifiers_distinct_insert
BEFORE INSERT ON customers
WHEN
  (NEW.client_code IS NOT NULL AND trim(NEW.client_code) <> '' AND
   NEW.username IS NOT NULL AND trim(NEW.username) <> '' AND
   lower(trim(NEW.client_code)) = lower(trim(NEW.username)))
  OR EXISTS (
    SELECT 1 FROM customers c
    WHERE (NEW.client_code IS NOT NULL AND trim(NEW.client_code) <> ''
           AND c.username IS NOT NULL AND trim(c.username) <> ''
           AND lower(trim(c.username)) = lower(trim(NEW.client_code)))
       OR (NEW.username IS NOT NULL AND trim(NEW.username) <> ''
           AND c.client_code IS NOT NULL AND trim(c.client_code) <> ''
           AND lower(trim(c.client_code)) = lower(trim(NEW.username)))
  )
BEGIN
  SELECT RAISE(ABORT, 'Customer Code and PPPoE Username must be unique and different');
END;

CREATE TRIGGER IF NOT EXISTS trg_customers_identifiers_distinct_update
BEFORE UPDATE OF client_code, username ON customers
WHEN
  (NEW.client_code IS NOT NULL AND trim(NEW.client_code) <> '' AND
   NEW.username IS NOT NULL AND trim(NEW.username) <> '' AND
   lower(trim(NEW.client_code)) = lower(trim(NEW.username)))
  OR EXISTS (
    SELECT 1 FROM customers c
    WHERE c.id <> NEW.id AND (
      (NEW.client_code IS NOT NULL AND trim(NEW.client_code) <> ''
       AND c.username IS NOT NULL AND trim(c.username) <> ''
       AND lower(trim(c.username)) = lower(trim(NEW.client_code)))
      OR (NEW.username IS NOT NULL AND trim(NEW.username) <> ''
          AND c.client_code IS NOT NULL AND trim(c.client_code) <> ''
          AND lower(trim(c.client_code)) = lower(trim(NEW.username)))
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'Customer Code and PPPoE Username must be unique and different');
END;

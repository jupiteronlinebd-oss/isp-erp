-- Allow a customer's own Customer Code and PPPoE Username to be equal.
-- Continue preventing either identifier from colliding with another customer's
-- Customer Code or PPPoE Username.
DROP TRIGGER IF EXISTS trg_customers_identifiers_distinct_insert;
DROP TRIGGER IF EXISTS trg_customers_identifiers_distinct_update;

CREATE TRIGGER trg_customers_identifiers_distinct_insert
BEFORE INSERT ON customers
WHEN EXISTS (
  SELECT 1 FROM customers c
  WHERE (NEW.client_code IS NOT NULL AND trim(NEW.client_code) <> ''
         AND c.username IS NOT NULL AND trim(c.username) <> ''
         AND lower(trim(c.username)) = lower(trim(NEW.client_code)))
     OR (NEW.username IS NOT NULL AND trim(NEW.username) <> ''
         AND c.client_code IS NOT NULL AND trim(c.client_code) <> ''
         AND lower(trim(c.client_code)) = lower(trim(NEW.username)))
)
BEGIN
  SELECT RAISE(ABORT, 'Customer identifiers must not match another customer identifier');
END;

CREATE TRIGGER trg_customers_identifiers_distinct_update
BEFORE UPDATE OF client_code, username ON customers
WHEN EXISTS (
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
  SELECT RAISE(ABORT, 'Customer identifiers must not match another customer identifier');
END;

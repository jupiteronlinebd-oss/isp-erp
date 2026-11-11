-- Protect the current unified sign-in identifiers without changing existing accounts.
-- Staff sign in with email; clients sign in with customer code.
-- Historical collisions must be reviewed separately before live cutover.
CREATE TRIGGER IF NOT EXISTS staff_login_identifier_no_client_collision_insert
BEFORE INSERT ON staff
WHEN NEW.email IS NOT NULL AND trim(NEW.email) <> ''
 AND EXISTS(SELECT 1 FROM customers c WHERE lower(trim(c.client_code))=lower(trim(NEW.email)))
BEGIN SELECT RAISE(ABORT,'Login identifier already assigned to a customer'); END;
CREATE TRIGGER IF NOT EXISTS staff_login_identifier_no_client_collision_update
BEFORE UPDATE OF email ON staff
WHEN NEW.email IS NOT NULL AND trim(NEW.email) <> ''
 AND EXISTS(SELECT 1 FROM customers c WHERE lower(trim(c.client_code))=lower(trim(NEW.email)))
BEGIN SELECT RAISE(ABORT,'Login identifier already assigned to a customer'); END;
CREATE TRIGGER IF NOT EXISTS customer_login_identifier_no_staff_collision_insert
BEFORE INSERT ON customers
WHEN NEW.client_code IS NOT NULL AND trim(NEW.client_code) <> ''
 AND EXISTS(SELECT 1 FROM staff s WHERE lower(trim(s.email))=lower(trim(NEW.client_code)))
BEGIN SELECT RAISE(ABORT,'Login identifier already assigned to staff'); END;
CREATE TRIGGER IF NOT EXISTS customer_login_identifier_no_staff_collision_update
BEFORE UPDATE OF client_code ON customers
WHEN NEW.client_code IS NOT NULL AND trim(NEW.client_code) <> ''
 AND EXISTS(SELECT 1 FROM staff s WHERE lower(trim(s.email))=lower(trim(NEW.client_code)))
BEGIN SELECT RAISE(ABORT,'Login identifier already assigned to staff'); END;
-- Case-insensitive uniqueness inside each account type, including disabled accounts.
CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_login_identifier_ci ON staff(lower(trim(email))) WHERE email IS NOT NULL AND trim(email)<>'';
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_login_identifier_ci ON customers(lower(trim(client_code))) WHERE client_code IS NOT NULL AND trim(client_code)<>'';

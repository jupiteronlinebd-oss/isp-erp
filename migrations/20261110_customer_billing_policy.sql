-- Additive, opt-in per-customer billing policy.
-- Apply ONCE to a backed-up D1 database after staging verification.
-- No UPDATE of existing customer records and no existing invoice mutation.
-- NULL means inherit the existing global monthly billing policy.
ALTER TABLE customers ADD COLUMN billing_day INTEGER CHECK (billing_day BETWEEN 1 AND 31);
ALTER TABLE customers ADD COLUMN billing_generate_day_before INTEGER CHECK (billing_generate_day_before IN (0, 1));
ALTER TABLE customers ADD COLUMN billing_grace_days INTEGER CHECK (billing_grace_days BETWEEN 0 AND 90);
ALTER TABLE customers ADD COLUMN billing_vip INTEGER CHECK (billing_vip IN (0, 1));
CREATE INDEX IF NOT EXISTS idx_customers_billing_day ON customers(billing_day) WHERE billing_day IS NOT NULL;

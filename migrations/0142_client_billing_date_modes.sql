-- Add explicit per-customer invoice dates and selectable generation modes.
-- Keep an explicitly configured global schedule in fixed-date mode. An
-- untouched default row uses client dates for a new configuration.
ALTER TABLE customers ADD COLUMN billing_day INTEGER CHECK (billing_day BETWEEN 1 AND 31);

UPDATE customers
SET billing_day = CAST(substr(expire_date, 9, 2) AS INTEGER)
WHERE billing_day IS NULL
  AND expire_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  AND CAST(substr(expire_date, 9, 2) AS INTEGER) BETWEEN 1 AND 31;

ALTER TABLE monthly_billing_settings
  ADD COLUMN generation_mode TEXT NOT NULL DEFAULT 'client_billing_date'
  CHECK (generation_mode IN ('monthly_fixed_date', 'client_billing_date'));
ALTER TABLE monthly_billing_settings
  ADD COLUMN fixed_billing_day INTEGER NOT NULL DEFAULT 1
  CHECK (fixed_billing_day BETWEEN 1 AND 31);
ALTER TABLE monthly_billing_settings
  ADD COLUMN invoice_due_day INTEGER NOT NULL DEFAULT 10
  CHECK (invoice_due_day BETWEEN 1 AND 31);

-- Migration 0036 creates the singleton row. Preserve its exact saved cadence
-- and due date until an authorized user selects a different mode.
UPDATE monthly_billing_settings
SET generation_mode = CASE
      WHEN enabled = 0 AND updated_by IS NULL AND updated_by_name = 'System'
        AND billing_day = 1 AND billing_hour = 8 AND billing_minute = 0
        AND due_day = 10 AND notify_sms = 0 AND notify_email = 0
      THEN 'client_billing_date'
      ELSE 'monthly_fixed_date'
    END,
    fixed_billing_day = billing_day,
    invoice_due_day = due_day
WHERE id = 1;

-- Customer profile fields are applied by scripts/migrate-customer-profile.mjs.
-- The script checks PRAGMA table_info before adding columns, because production
-- D1 may already contain fields created by an earlier deployment.
SELECT 1;

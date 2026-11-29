-- Installation-scoped international presentation profile. No finance conversion,
-- no changes to existing customer, invoice, payment, branding or tax records.
-- The existing ERP customizer, gateway grants and billing policies remain canonical.
CREATE TABLE IF NOT EXISTS tenant_localization_settings (
 tenant_id TEXT PRIMARY KEY NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 64),
 country_code TEXT NOT NULL CHECK(length(country_code)=2 AND country_code GLOB '[A-Z][A-Z]'),
 phone_dial_code TEXT NOT NULL CHECK(length(phone_dial_code) BETWEEN 2 AND 5 AND substr(phone_dial_code,1,1)='+' AND substr(phone_dial_code,2,1) BETWEEN '1' AND '9' AND substr(phone_dial_code,2) NOT GLOB '*[^0-9]*'),
 address_region_label TEXT NOT NULL CHECK(length(address_region_label) BETWEEN 1 AND 80),
 kyc_id_label TEXT NOT NULL CHECK(length(kyc_id_label) BETWEEN 1 AND 80),
 default_locale TEXT NOT NULL CHECK(length(default_locale) BETWEEN 2 AND 35),
 number_grouping TEXT NOT NULL CHECK(number_grouping IN ('south_asian','international')),
 timezone TEXT NOT NULL CHECK(length(timezone) BETWEEN 1 AND 100),
 date_format TEXT NOT NULL CHECK(date_format IN ('DD/MM/YYYY','MM/DD/YYYY','YYYY-MM-DD')),
 time_format TEXT NOT NULL CHECK(time_format IN ('12h','24h')),
 week_start_day TEXT NOT NULL CHECK(week_start_day IN ('saturday','sunday','monday')),
 currency_code TEXT NOT NULL CHECK(length(currency_code)=3 AND currency_code GLOB '[A-Z][A-Z][A-Z]'),
 currency_symbol TEXT NOT NULL CHECK(length(currency_symbol) BETWEEN 1 AND 12),
 currency_position TEXT NOT NULL CHECK(currency_position IN ('before','after')),
 currency_decimals INTEGER NOT NULL CHECK(currency_decimals IN (0,2)),
 fiscal_year_start_month INTEGER NOT NULL CHECK(typeof(fiscal_year_start_month)='integer' AND fiscal_year_start_month BETWEEN 1 AND 12),
 revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>=1),
 change_id TEXT NOT NULL UNIQUE CHECK(length(change_id)=36),
 updated_by INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
 updated_at_ms INTEGER NOT NULL CHECK(typeof(updated_at_ms)='integer' AND updated_at_ms>0)
);

ALTER TABLE router_maintenance_policies ADD COLUMN outage_delay_minutes INTEGER CHECK(outage_delay_minutes BETWEEN 1 AND 1440);

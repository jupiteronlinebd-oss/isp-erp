ALTER TABLE pops ADD COLUMN pop_mode TEXT NOT NULL DEFAULT 'own'
 CHECK(pop_mode IN ('own','mac_reseller','bw_reseller','sub_isp'));

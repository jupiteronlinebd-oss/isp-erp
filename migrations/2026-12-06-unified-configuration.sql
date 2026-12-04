-- Each installation owns its business D1. Never reseed deleted or disabled options on replay.
CREATE TABLE IF NOT EXISTS configuration_seed_history (version INTEGER PRIMARY KEY);
WITH defaults(category,name,code,description) AS (VALUES
 ('billing-status','Active','active','Regular billing / নিয়মিত বিলিং'),
 ('billing-status','Inactive','inactive','Inactive account / নিষ্ক্রিয় হিসাব'),
 ('billing-status','Pending','pending','Awaiting processing / প্রক্রিয়াধীন'),
 ('billing-status','Left','left','Customer has left / গ্রাহক সংযোগ ছেড়েছেন'),
 ('billing-status','Free','free','Free service / বিনামূল্যের সংযোগ'),
 ('billing-status','Personal','personal','Personal service / ব্যক্তিগত সংযোগ'),
 ('connection-type','Fiber',NULL,NULL),('connection-type','Wireless',NULL,NULL),('connection-type','Ethernet',NULL,NULL),('connection-type','Other',NULL,NULL),
 ('client-type','Regular',NULL,NULL),('client-type','Corporate',NULL,NULL),('client-type','VIP',NULL,NULL),('client-type','Free',NULL,NULL),
 ('protocol-type','PPPoE','pppoe',NULL),('protocol-type','IPoE','ipoe',NULL),('protocol-type','Static IP','static-ip',NULL),('protocol-type','Hotspot','hotspot',NULL),('protocol-type','DHCP','dhcp',NULL))
INSERT OR IGNORE INTO config_options(category,name,code,description)
SELECT category,name,code,description FROM defaults d WHERE NOT EXISTS(SELECT 1 FROM configuration_seed_history WHERE version=1)
 AND NOT EXISTS(SELECT 1 FROM config_options o WHERE o.category=d.category AND (lower(o.name)=lower(d.name) OR (d.code IS NOT NULL AND lower(coalesce(nullif(o.code,''),o.name))=d.code)))
 AND (d.category='billing-status' OR NOT EXISTS(SELECT 1 FROM config_options o WHERE o.category=d.category));
INSERT OR IGNORE INTO configuration_seed_history(version) VALUES(1);

-- VAT is package metadata. Historical invoice and payment amounts are never recalculated.
CREATE TABLE IF NOT EXISTS package_configuration_details (
 package_id INTEGER PRIMARY KEY REFERENCES packages(id) ON DELETE CASCADE,
 vat_percent REAL NOT NULL DEFAULT 0 CHECK(vat_percent BETWEEN 0 AND 100),
 assignment_mode TEXT NOT NULL DEFAULT 'manual' CHECK(assignment_mode IN ('automatic','manual'))
);
CREATE TRIGGER IF NOT EXISTS configuration_address_reference BEFORE DELETE ON config_options
WHEN (OLD.category='district' AND EXISTS(SELECT 1 FROM customers WHERE district=OLD.name COLLATE NOCASE))
 OR (OLD.category='upazila' AND EXISTS(SELECT 1 FROM customers WHERE upazila=OLD.name COLLATE NOCASE))
BEGIN SELECT RAISE(ABORT,'Option is linked to existing records'); END;
CREATE TRIGGER IF NOT EXISTS configuration_code_insert BEFORE INSERT ON config_options
WHEN NEW.category IN ('billing-status','protocol-type') AND EXISTS (
 SELECT 1 FROM config_options o WHERE o.category=NEW.category AND lower(coalesce(nullif(o.code,''),o.name))=lower(coalesce(nullif(NEW.code,''),NEW.name)))
BEGIN SELECT RAISE(ABORT,'Configuration code already used'); END;
CREATE TRIGGER IF NOT EXISTS configuration_code_update BEFORE UPDATE OF code,name ON config_options
WHEN NEW.category IN ('billing-status','protocol-type') AND EXISTS (
 SELECT 1 FROM config_options o WHERE o.id!=NEW.id AND o.category=NEW.category AND lower(coalesce(nullif(o.code,''),o.name))=lower(coalesce(nullif(NEW.code,''),NEW.name)))
BEGIN SELECT RAISE(ABORT,'Configuration code already used'); END;

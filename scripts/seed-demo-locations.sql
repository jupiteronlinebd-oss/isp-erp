-- Demo-only location hierarchy for testing Zone -> Sub Zone -> Box.
-- Every record is explicitly prefixed DEMO. This script is idempotent.
-- It creates no customers, invoices, payments, network devices, or staff.
-- Review before running against any production database.

INSERT OR IGNORE INTO config_options(category,name,code,description,status,parent_id)
VALUES ('zone','DEMO - Dhaka North','DEMO-ZN-01','Sample Zone for UI and hierarchy testing','active',NULL);

INSERT OR IGNORE INTO zones(name,description,status)
SELECT 'DEMO - Dhaka North','Sample Zone for UI and hierarchy testing','active'
WHERE NOT EXISTS (SELECT 1 FROM zones WHERE name='DEMO - Dhaka North');

UPDATE config_options
SET operational_id=(SELECT id FROM zones WHERE name='DEMO - Dhaka North' ORDER BY id LIMIT 1)
WHERE category='zone' AND name='DEMO - Dhaka North' AND operational_id IS NULL;

INSERT OR IGNORE INTO config_options(category,name,code,description,status,parent_id)
SELECT 'sub-zone','DEMO - Mirpur','DEMO-SZ-01','Sample Sub Zone under DEMO - Dhaka North','active',id
FROM config_options WHERE category='zone' AND name='DEMO - Dhaka North';

INSERT OR IGNORE INTO config_options(category,name,code,description,status,parent_id)
SELECT 'sub-zone','DEMO - Uttara','DEMO-SZ-02','Sample Sub Zone under DEMO - Dhaka North','active',id
FROM config_options WHERE category='zone' AND name='DEMO - Dhaka North';

INSERT OR IGNORE INTO config_options(category,name,code,description,status,parent_id)
SELECT 'box','DEMO - Mirpur Box 01','DEMO-BX-01','Sample Box under DEMO - Mirpur','active',id
FROM config_options WHERE category='sub-zone' AND name='DEMO - Mirpur';

INSERT OR IGNORE INTO config_options(category,name,code,description,status,parent_id)
SELECT 'box','DEMO - Mirpur Box 02','DEMO-BX-02','Sample Box under DEMO - Mirpur','active',id
FROM config_options WHERE category='sub-zone' AND name='DEMO - Mirpur';

INSERT OR IGNORE INTO config_options(category,name,code,description,status,parent_id)
SELECT 'box','DEMO - Uttara Box 01','DEMO-BX-03','Sample Box under DEMO - Uttara','active',id
FROM config_options WHERE category='sub-zone' AND name='DEMO - Uttara';

INSERT OR IGNORE INTO config_options(category,name,code,description,status,parent_id)
SELECT 'box','DEMO - Uttara Box 02','DEMO-BX-04','Sample Box under DEMO - Uttara','active',id
FROM config_options WHERE category='sub-zone' AND name='DEMO - Uttara';

INSERT OR IGNORE INTO network_workspace_vendors(vendor_key,label,family,modes_json)
VALUES ('generic_snmp_ssh','Custom / Generic SNMP & SSH Vendor','switch','["snmp2","snmp3","ssh"]');

CREATE TABLE IF NOT EXISTS network_workspace_vendor_profiles (
  tenant_id TEXT NOT NULL,
  vendor_key TEXT PRIMARY KEY REFERENCES network_workspace_vendors(vendor_key),
  display_name TEXT NOT NULL COLLATE NOCASE,
  created_by INTEGER NOT NULL,
  UNIQUE(tenant_id,display_name)
);

CREATE TABLE IF NOT EXISTS mikrotik_pppoe_card_samples (
  tenant_id TEXT NOT NULL, router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
  generation TEXT NOT NULL, total INTEGER NOT NULL, online INTEGER, offline INTEGER, disabled INTEGER,
  PRIMARY KEY(tenant_id,router_id)
);

-- Additive extensions; canonical NMS inventory and observations remain authoritative.
CREATE TABLE IF NOT EXISTS tenant_network_branding (
 tenant_id TEXT NOT NULL CHECK(length(trim(tenant_id))>0),
 branch_id INTEGER NOT NULL REFERENCES branches(id),
 app_name TEXT CHECK(app_name IS NULL OR length(app_name)<=120),
 subtitle TEXT CHECK(subtitle IS NULL OR length(subtitle)<=200),
 logo_asset TEXT REFERENCES erp_ui_assets(asset_id),
 logo_url TEXT GENERATED ALWAYS AS (CASE WHEN logo_asset IS NOT NULL THEN '/ui-assets/'||logo_asset END) VIRTUAL,
 standalone_license_mode TEXT NOT NULL DEFAULT 'integrated' CHECK(standalone_license_mode IN ('integrated','standalone')),
 updated_by INTEGER NOT NULL REFERENCES staff(id),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,branch_id)
);
-- Default app name comes from published tenant branding, not a fixed ISP name.
CREATE TABLE IF NOT EXISTS network_splitters (
 tenant_id TEXT NOT NULL CHECK(length(trim(tenant_id))>0),
 branch_id INTEGER NOT NULL REFERENCES branches(id),
 pop_id INTEGER NOT NULL REFERENCES pops(id),
 splitter_id INTEGER NOT NULL REFERENCES nms_splitters(id),
 splitter_type TEXT NOT NULL CHECK(splitter_type IN ('primary_splitter','secondary_splitter','tj_box')),
 parent_output_port INTEGER CHECK(parent_output_port BETWEEN 1 AND 32),
 fiber_core_color TEXT, pole_id TEXT, box_id TEXT,
 inventory_complete INTEGER NOT NULL DEFAULT 0 CHECK(inventory_complete IN (0,1)),
 PRIMARY KEY(tenant_id,branch_id,pop_id,splitter_id)
);
-- Parent OLT/PON, GPS and capacity are read from nms_splitters.
-- Port usage is calculated, not independently maintained.
CREATE TABLE IF NOT EXISTS network_client_mappings (
 tenant_id TEXT NOT NULL CHECK(length(trim(tenant_id))>0),
 branch_id INTEGER NOT NULL REFERENCES branches(id),
 pop_id INTEGER NOT NULL REFERENCES pops(id),
 onu_id INTEGER NOT NULL REFERENCES nms_olt_onus(id),
 splitter_id INTEGER NOT NULL,
 splitter_port INTEGER NOT NULL CHECK(splitter_port BETWEEN 1 AND 32),
 router_brand TEXT, router_model TEXT, router_mac TEXT, dhcp_hostname TEXT,
 identity_observed_at TEXT,
 line_sharing_flag INTEGER CHECK(line_sharing_flag IN (0,1)),
 PRIMARY KEY(tenant_id,branch_id,pop_id,onu_id),
 UNIQUE(tenant_id,branch_id,pop_id,splitter_id,splitter_port),
 FOREIGN KEY(tenant_id,branch_id,pop_id,splitter_id) REFERENCES network_splitters(tenant_id,branch_id,pop_id,splitter_id)
);
-- Serial/MAC, PPPoE identity, optical power, distance and last seen are read
-- from existing verified NMS records; no parallel telemetry writer.
CREATE INDEX IF NOT EXISTS idx_network_splitter_scope ON network_splitters(tenant_id,branch_id,pop_id);
CREATE INDEX IF NOT EXISTS idx_network_mapping_scope ON network_client_mappings(tenant_id,branch_id,pop_id,splitter_id);
-- Provision the OUI registry from a verified IEEE dataset; no guessed prefixes.
CREATE TABLE IF NOT EXISTS network_router_oui (
 tenant_id TEXT NOT NULL, branch_id INTEGER NOT NULL REFERENCES branches(id),
 prefix TEXT NOT NULL CHECK(length(prefix) IN (6,7,9) AND prefix NOT GLOB '*[^0-9A-F]*'),
 vendor TEXT NOT NULL CHECK(length(trim(vendor))>0),
 PRIMARY KEY(tenant_id,branch_id,prefix)
);

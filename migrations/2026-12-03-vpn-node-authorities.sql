-- Public certificates and encrypted tenant CA keys. No existing data is changed.
CREATE TABLE IF NOT EXISTS vpn_node_authorities (
 tenant_id TEXT PRIMARY KEY,
 certificate_pem TEXT NOT NULL,
 certificate_sha256 TEXT NOT NULL CHECK(length(certificate_sha256)=64),
 private_key_ciphertext TEXT NOT NULL,
 not_after_ms INTEGER NOT NULL,
 created_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS vpn_node_diagnostics (
 tenant_id TEXT NOT NULL, node_id TEXT NOT NULL,
 configuration_revision INTEGER NOT NULL,
 configuration_sha256 TEXT NOT NULL,
 challenge TEXT NOT NULL,
 report_json TEXT CHECK(report_json IS NULL OR json_valid(report_json)),
 controller_json TEXT CHECK(controller_json IS NULL OR json_valid(controller_json)),
 started_at_ms INTEGER NOT NULL, checked_at_ms INTEGER,
 PRIMARY KEY(tenant_id,node_id),
 FOREIGN KEY(tenant_id,node_id) REFERENCES vpn_nodes(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS vpn_node_defaults (
 tenant_id TEXT PRIMARY KEY, node_id TEXT NOT NULL,
 updated_by INTEGER NOT NULL REFERENCES staff(id), updated_at_ms INTEGER NOT NULL,
 FOREIGN KEY(tenant_id,node_id) REFERENCES vpn_nodes(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS vpn_node_host_reports (
 tenant_id TEXT NOT NULL, node_id TEXT NOT NULL,
 configuration_sha256 TEXT NOT NULL,
 response_key_id TEXT NOT NULL,
 reported_at_ms INTEGER NOT NULL, nonce TEXT NOT NULL,
 report_json TEXT NOT NULL CHECK(json_valid(report_json)),
 PRIMARY KEY(tenant_id,node_id),
 FOREIGN KEY(tenant_id,node_id) REFERENCES vpn_nodes(tenant_id,id)
);

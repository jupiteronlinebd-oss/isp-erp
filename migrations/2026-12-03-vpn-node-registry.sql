-- Tenant-scoped node enrollment. Existing routers, credentials and policies are
-- untouched. Resource claims are retained on disable until host retirement is
-- independently established; disabling a row cannot recycle a live listener.
CREATE TABLE IF NOT EXISTS vpn_nodes (
 tenant_id TEXT NOT NULL, id TEXT NOT NULL,
 config_json TEXT NOT NULL CHECK(json_valid(config_json)),
 host_id TEXT NOT NULL, public_address TEXT NOT NULL,
 lifecycle TEXT NOT NULL DEFAULT 'draft' CHECK(lifecycle IN ('draft','enrolling','verified','active','disabled')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 configuration_revision INTEGER NOT NULL DEFAULT 1 CHECK(configuration_revision>0),
 configuration_sha256 TEXT NOT NULL CHECK(length(configuration_sha256)=64),
 enrollment_json TEXT CHECK(enrollment_json IS NULL OR json_valid(enrollment_json)),
 health_json TEXT CHECK(health_json IS NULL OR json_valid(health_json)),
 secrets_ciphertext TEXT,
 change_id TEXT NOT NULL,
 created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL,
 updated_by INTEGER REFERENCES staff(id),
 PRIMARY KEY(tenant_id,id), UNIQUE(id)
);
CREATE INDEX IF NOT EXISTS vpn_nodes_tenant_page ON vpn_nodes(tenant_id,id);
CREATE INDEX IF NOT EXISTS vpn_nodes_tenant_active ON vpn_nodes(tenant_id,lifecycle,id);

CREATE TABLE IF NOT EXISTS vpn_node_port_claims (
 scope TEXT NOT NULL, transport TEXT NOT NULL CHECK(transport IN ('tcp','udp')),
 port INTEGER NOT NULL CHECK(port BETWEEN 1 AND 65535),
 tenant_id TEXT NOT NULL, node_id TEXT NOT NULL, configuration_revision INTEGER NOT NULL,
 PRIMARY KEY(scope,transport,port),
 FOREIGN KEY(tenant_id,node_id) REFERENCES vpn_nodes(tenant_id,id)
);
CREATE TRIGGER IF NOT EXISTS vpn_node_port_claim_owner BEFORE INSERT ON vpn_node_port_claims
WHEN EXISTS(SELECT 1 FROM vpn_node_port_claims p WHERE p.scope=NEW.scope AND p.transport=NEW.transport AND p.port=NEW.port
 AND (p.tenant_id<>NEW.tenant_id OR p.node_id<>NEW.node_id))
BEGIN SELECT RAISE(ABORT,'vpn_node_port_conflict'); END;

CREATE TABLE IF NOT EXISTS vpn_node_network_claims (
 scope TEXT NOT NULL, namespace TEXT NOT NULL, tenant_id TEXT NOT NULL, node_id TEXT NOT NULL,
 subnet_start INTEGER NOT NULL CHECK(subnet_start BETWEEN 0 AND 4294967295),
 subnet_end INTEGER NOT NULL CHECK(subnet_end BETWEEN subnet_start AND 4294967295),
 configuration_revision INTEGER NOT NULL,
 PRIMARY KEY(scope,namespace,subnet_start,subnet_end),
 FOREIGN KEY(tenant_id,node_id) REFERENCES vpn_nodes(tenant_id,id)
);
CREATE TRIGGER IF NOT EXISTS vpn_node_network_claim_owner BEFORE INSERT ON vpn_node_network_claims
WHEN EXISTS(SELECT 1 FROM vpn_node_network_claims n WHERE n.scope=NEW.scope
 AND (n.namespace=NEW.namespace OR (n.subnet_start<=NEW.subnet_end AND n.subnet_end>=NEW.subnet_start))
 AND (n.tenant_id<>NEW.tenant_id OR n.node_id<>NEW.node_id))
BEGIN SELECT RAISE(ABORT,'vpn_node_network_conflict'); END;

CREATE TABLE IF NOT EXISTS vpn_node_enrollment_grants (
 tenant_id TEXT NOT NULL, node_id TEXT NOT NULL, id TEXT NOT NULL,
 token_hash TEXT NOT NULL CHECK(length(token_hash)=64),
 issued_revision INTEGER NOT NULL, configuration_revision INTEGER NOT NULL,
 expires_at_ms INTEGER NOT NULL, created_at_ms INTEGER NOT NULL,
 created_by INTEGER NOT NULL REFERENCES staff(id),
 consumed_at_ms INTEGER, revoked_at_ms INTEGER, consume_id TEXT,
 PRIMARY KEY(tenant_id,id), UNIQUE(token_hash),
 FOREIGN KEY(tenant_id,node_id) REFERENCES vpn_nodes(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS vpn_node_grants_node ON vpn_node_enrollment_grants(tenant_id,node_id,expires_at_ms);

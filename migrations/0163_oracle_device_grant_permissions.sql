-- Explicitly assignable Oracle device permissions. No automatic role grants.
-- The existing administrator-only host key and MikroTik bootstrap are unchanged.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
('network.nms.oracle.grants.manage','network_nms','oracle_grants_manage','Authorize or revoke Oracle read-only OLT/Switch grants within assigned Branch/POP'),
('network.nms.oracle.collection.approve','network_nms','oracle_collection_approve','Approve a fresh verified Oracle OLT/Switch collection grant within assigned Branch/POP');

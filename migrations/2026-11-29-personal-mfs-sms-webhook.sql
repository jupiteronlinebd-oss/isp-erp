-- Personal/Merchant MFS evidence only; no existing table or payment state is changed.
-- Sandbox defaults, explicit device approval; never reserve financial references
-- from unverified SMS. Existing payment_reference_registry remains the posting lock.
CREATE TABLE IF NOT EXISTS mfs_personal_webhook_configs (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 64),
 provider TEXT NOT NULL CHECK(provider IN ('bkash_personal','bkash_merchant_sms','nagad_personal','nagad_merchant_sms','rocket_personal','upay_personal')),
 receiver_number TEXT NOT NULL CHECK(length(receiver_number)=11 AND receiver_number GLOB '01[3-9]*' AND receiver_number NOT GLOB '*[^0-9]*'),
 webhook_secret_hash TEXT NOT NULL UNIQUE CHECK(length(webhook_secret_hash)=64 AND webhook_secret_hash NOT GLOB '*[^0-9a-f]*'),
 allowed_senders TEXT NOT NULL CHECK(json_valid(allowed_senders) AND json_type(allowed_senders)='array'),
 environment TEXT NOT NULL DEFAULT 'sandbox' CHECK(environment IN ('sandbox','live')),
 auto_renew_enabled INTEGER NOT NULL DEFAULT 0 CHECK(auto_renew_enabled IN (0,1)),
 is_enabled INTEGER NOT NULL DEFAULT 0 CHECK(is_enabled IN (0,1)),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(tenant_id,provider,receiver_number),
 UNIQUE(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS mfs_authorized_listener_devices (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 64),
 device_uuid TEXT NOT NULL CHECK(length(device_uuid)=36),
 device_name TEXT NOT NULL CHECK(length(device_name) BETWEEN 1 AND 100),
 logged_in_user_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
 enrolled_at_ms INTEGER NOT NULL CHECK(enrolled_at_ms>0),
 device_token_hash TEXT NOT NULL UNIQUE CHECK(length(device_token_hash)=64 AND device_token_hash NOT GLOB '*[^0-9a-f]*'),
 assigned_providers TEXT NOT NULL CHECK(json_valid(assigned_providers) AND json_type(assigned_providers)='array'),
 is_active INTEGER NOT NULL DEFAULT 0 CHECK(is_active IN (0,1)),
 revoked_at TEXT,
 last_seen_at TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 CHECK(revoked_at IS NULL OR is_active=0),
 UNIQUE(tenant_id,device_uuid)
);
CREATE TABLE IF NOT EXISTS mfs_personal_sms_logs (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 tenant_id TEXT NOT NULL,
 provider TEXT NOT NULL CHECK(provider IN ('bkash_personal','bkash_merchant_sms','nagad_personal','nagad_merchant_sms','rocket_personal','upay_personal')),
 config_id INTEGER NOT NULL,
 device_uuid TEXT,
 event_id TEXT NOT NULL CHECK(length(event_id)=36),
 body_sha256 TEXT NOT NULL CHECK(length(body_sha256)=64),
 sender_id TEXT NOT NULL CHECK(length(sender_id)<=32),
 raw_message TEXT, -- encrypted envelope; never return plaintext through the list API
 parsed_amount INTEGER CHECK(parsed_amount IS NULL OR parsed_amount BETWEEN 1 AND 10000000000), -- integer poisha
 parsed_sender_mobile TEXT,
 parsed_trx_id TEXT COLLATE NOCASE,
 parsed_reference TEXT,
 matched_customer_id INTEGER REFERENCES customers(id) ON DELETE RESTRICT,
 match_method TEXT NOT NULL DEFAULT 'NONE' CHECK(match_method IN ('REFERENCE','SENDER_MOBILE','MANUAL','NONE')),
 audit_note TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL CHECK(status IN ('SETTLED','DUPLICATE_TRX','UNMATCHED_REVIEW','INVALID_REF_REVIEW','AMBIGUOUS_MULTIPLE_MATCH','AMOUNT_MISMATCH','SKIPPED_MANUAL_BLOCK','REJECTED_SPOOF','UNAUTHORIZED_DEVICE')),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 FOREIGN KEY(tenant_id,config_id) REFERENCES mfs_personal_webhook_configs(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,device_uuid) REFERENCES mfs_authorized_listener_devices(tenant_id,device_uuid) ON DELETE RESTRICT,
 UNIQUE(tenant_id,event_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mfs_personal_tenant_trx ON mfs_personal_sms_logs(tenant_id,parsed_trx_id COLLATE NOCASE) WHERE parsed_trx_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_mfs_personal_review ON mfs_personal_sms_logs(tenant_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mfs_device_owner ON mfs_authorized_listener_devices(tenant_id,logged_in_user_id,is_active);

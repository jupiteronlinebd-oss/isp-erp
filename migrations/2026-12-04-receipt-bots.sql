CREATE TABLE IF NOT EXISTS bot_pair_codes(
 tenant_id TEXT NOT NULL,provider TEXT NOT NULL,customer_id INTEGER NOT NULL REFERENCES customers(id),digest TEXT NOT NULL UNIQUE,expires_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,provider,customer_id)
);
CREATE TABLE IF NOT EXISTS bot_subscriptions(
 tenant_id TEXT NOT NULL,provider TEXT NOT NULL,customer_id INTEGER NOT NULL REFERENCES customers(id),
 recipient TEXT NOT NULL,last_contact_ms INTEGER NOT NULL,PRIMARY KEY(tenant_id,provider,customer_id),UNIQUE(tenant_id,provider,recipient)
);
CREATE TABLE IF NOT EXISTS bot_events(
 tenant_id TEXT NOT NULL,provider TEXT NOT NULL,event_id TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,provider,event_id)
);
CREATE TABLE IF NOT EXISTS bot_receipt_outbox(
 tenant_id TEXT NOT NULL,provider TEXT NOT NULL,payment_id INTEGER NOT NULL REFERENCES payments(id),customer_id INTEGER NOT NULL,
 recipient TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN('pending','sending','accepted','review','cancelled')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(tenant_id,provider,payment_id)
);
CREATE INDEX IF NOT EXISTS bot_pending_receipts ON bot_receipt_outbox(tenant_id,state,created_at);

-- Append-only pointers to earlier private R2 documents. Never delete previous KYC images.
CREATE TABLE IF NOT EXISTS customer_document_history (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 customer_id INTEGER NOT NULL REFERENCES customers(id),
 document_kind TEXT NOT NULL CHECK(document_kind IN ('photo','nid','registration')),
 object_key TEXT NOT NULL,
 replaced_by_staff_id INTEGER REFERENCES staff(id),
 replaced_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(customer_id,object_key)
);
CREATE INDEX IF NOT EXISTS idx_customer_document_history_customer ON customer_document_history(customer_id,replaced_at DESC);

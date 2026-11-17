-- Isolated, idempotent KYC schema repair for existing-customer scan uploads.
-- Add-only: it creates missing KYC tables/indexes and does not modify customer or finance rows.
-- Additive KYC document history; no existing customer/file/finance rows are changed.
-- Never apply R2 lifecycle deletion to customer KYC or previous document revisions.
CREATE TABLE IF NOT EXISTS customer_kyc_documents (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 customer_id INTEGER NOT NULL REFERENCES customers(id),
 document_type TEXT NOT NULL CHECK(document_type IN ('nid_smart','nid_old','birth_certificate','passport','driving_license')),
 object_key TEXT NOT NULL UNIQUE,
 content_type TEXT NOT NULL CHECK(content_type='image/webp'),
 size_bytes INTEGER NOT NULL CHECK(size_bytes>0 AND size_bytes<=102400),
 document_number_ciphertext TEXT,
 reviewed_by_staff_id INTEGER REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0,1))
);
CREATE INDEX IF NOT EXISTS idx_customer_kyc_documents_customer ON customer_kyc_documents(customer_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_kyc_documents_type ON customer_kyc_documents(document_type,customer_id);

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

-- Add-only support for Student ID, Trade License and TIN documents.
-- Keep the original customer_kyc_documents CHECK constraint and all prior rows untouched.
CREATE TABLE IF NOT EXISTS customer_kyc_extended_documents (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 customer_id INTEGER NOT NULL REFERENCES customers(id),
 document_type TEXT NOT NULL CHECK(document_type IN ('student_id','trade_license','tin_certificate')),
 object_key TEXT NOT NULL UNIQUE,
 content_type TEXT NOT NULL CHECK(content_type='image/webp'),
 size_bytes INTEGER NOT NULL CHECK(size_bytes>0 AND size_bytes<=102400),
 document_number_ciphertext TEXT,
 reviewed_by_staff_id INTEGER REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0,1))
);
CREATE INDEX IF NOT EXISTS idx_customer_kyc_extended_documents_customer
 ON customer_kyc_extended_documents(customer_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_kyc_extended_documents_type
 ON customer_kyc_extended_documents(document_type,customer_id);
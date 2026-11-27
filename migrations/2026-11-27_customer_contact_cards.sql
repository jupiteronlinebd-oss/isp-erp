-- Private contact cards are not identity documents. Existing document type
-- constraints and customer columns are unchanged.
CREATE TABLE IF NOT EXISTS customer_contact_cards (
 customer_id INTEGER NOT NULL REFERENCES customers(id),
 card_id TEXT NOT NULL,
 card_type TEXT NOT NULL CHECK(card_type IN ('visiting','company')),
 object_key TEXT NOT NULL UNIQUE,
 company_name TEXT CHECK(company_name IS NULL OR length(company_name)<=150),
 job_title TEXT CHECK(job_title IS NULL OR length(job_title)<=100),
 uploaded_by_staff_id INTEGER NOT NULL REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT(datetime('now')),
 PRIMARY KEY(customer_id,card_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_customer_contact_cards_recent
 ON customer_contact_cards(customer_id,created_at DESC,card_id DESC);

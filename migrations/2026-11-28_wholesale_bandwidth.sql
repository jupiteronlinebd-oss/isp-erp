CREATE TABLE IF NOT EXISTS wholesale_bandwidth_agreements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  buyer_kind TEXT NOT NULL CHECK (buyer_kind IN ('corporate','sub_isp')),
  category TEXT NOT NULL CHECK (category IN ('IIG','GGC','FNA','BDIX')),
  operator_name TEXT NOT NULL,
  distribution_point TEXT NOT NULL,
  mbps_milli INTEGER NOT NULL CHECK (mbps_milli > 0),
  rate_paisa INTEGER NOT NULL CHECK (rate_paisa > 0),
  first_month TEXT NOT NULL,
  last_month TEXT NOT NULL CHECK (last_month >= first_month),
  due_day INTEGER NOT NULL CHECK (due_day BETWEEN 1 AND 31),
  created_by INTEGER NOT NULL,
  stopped_after_month TEXT,
  stopped_by INTEGER,
  stopped_at TEXT,
  approved_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS wholesale_bandwidth_invoice_runs (
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  billing_month TEXT NOT NULL,
  invoice_id INTEGER NOT NULL UNIQUE REFERENCES invoices(id),
  lines_json TEXT NOT NULL,
  scheduled_bill_date TEXT NOT NULL,
  executed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (customer_id, billing_month)
);
CREATE INDEX IF NOT EXISTS idx_wholesale_bandwidth_customer_term ON wholesale_bandwidth_agreements(customer_id,first_month,last_month);
CREATE INDEX IF NOT EXISTS idx_wholesale_bandwidth_pool_term ON wholesale_bandwidth_agreements(category,operator_name,distribution_point,first_month,last_month);

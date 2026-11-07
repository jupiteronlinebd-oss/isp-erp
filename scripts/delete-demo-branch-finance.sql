-- Deletes ONLY rows from isolated demo_* tables. No production accounting tables are touched.
PRAGMA foreign_keys = ON;
DELETE FROM demo_transfer_requests;
DELETE FROM demo_branch_pop_operations;
DELETE FROM demo_finance_ledger_entries;
DELETE FROM demo_finance_accounts;
DELETE FROM demo_pops;
DELETE FROM demo_branches;
-- Keep empty table structures so the demo can be seeded again.

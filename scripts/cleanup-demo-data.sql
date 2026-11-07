-- Delete only isolated demo_* rows. Schema and real ERP records remain untouched.
PRAGMA foreign_keys=ON;
BEGIN TRANSACTION;
DELETE FROM demo_transfer_requests;
DELETE FROM demo_branch_pop_operations;
DELETE FROM demo_finance_ledger_entries;
DELETE FROM demo_finance_accounts;
DELETE FROM demo_pops;
DELETE FROM demo_branches;
DELETE FROM demo_locations;
COMMIT;

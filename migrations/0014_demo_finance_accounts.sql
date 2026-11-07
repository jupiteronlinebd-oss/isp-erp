-- Demo-only finance accounts. All opening balances are intentionally zero.
-- Replace these with the operator's real account details and opening balances later.
INSERT OR IGNORE INTO finance_accounts(account_name,account_type,created_by) VALUES
 ('Cash','cash',NULL),
 ('Bank','bank',NULL),
 ('bKash','mobile_wallet',NULL),
 ('Nagad','mobile_wallet',NULL);

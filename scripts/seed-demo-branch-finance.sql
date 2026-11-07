-- DEMO ONLY. Uses dedicated demo_* tables; never inserts into live branches, pops,
-- finance_accounts, finance_ledger_entries, payment_transfer_requests, customers or invoices.
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS demo_branches (
 id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE TABLE IF NOT EXISTS demo_pops (
 id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 branch_id INTEGER NOT NULL REFERENCES demo_branches(id) ON DELETE CASCADE,
 status TEXT NOT NULL DEFAULT 'active'
);
CREATE TABLE IF NOT EXISTS demo_finance_accounts (
 id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 account_type TEXT NOT NULL, branch_id INTEGER NOT NULL REFERENCES demo_branches(id) ON DELETE CASCADE,
 pop_id INTEGER REFERENCES demo_pops(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS demo_finance_ledger_entries (
 id INTEGER PRIMARY KEY AUTOINCREMENT, reference TEXT NOT NULL UNIQUE,
 account_id INTEGER NOT NULL REFERENCES demo_finance_accounts(id) ON DELETE CASCADE,
 direction TEXT NOT NULL CHECK(direction IN ('in','out')), amount REAL NOT NULL CHECK(amount>=0),
 currency TEXT NOT NULL DEFAULT 'BDT', description TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE TABLE IF NOT EXISTS demo_branch_pop_operations (
 id INTEGER PRIMARY KEY AUTOINCREMENT, demo_key TEXT NOT NULL UNIQUE,
 category TEXT NOT NULL CHECK(category IN ('sms_credit_sale','expense','refund','salary','salary_advance','purchase','inventory_receipt')),
 branch_id INTEGER NOT NULL REFERENCES demo_branches(id) ON DELETE CASCADE,
 pop_id INTEGER REFERENCES demo_pops(id) ON DELETE CASCADE,
 reference TEXT NOT NULL UNIQUE, description TEXT NOT NULL, quantity REAL NOT NULL DEFAULT 0,
 unit TEXT, amount REAL NOT NULL CHECK(amount>=0),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','posted')),
 created_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE TABLE IF NOT EXISTS demo_transfer_requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT, reference TEXT NOT NULL UNIQUE,
 from_account_id INTEGER NOT NULL REFERENCES demo_finance_accounts(id) ON DELETE CASCADE,
 to_account_id INTEGER NOT NULL REFERENCES demo_finance_accounts(id) ON DELETE CASCADE,
 amount REAL NOT NULL CHECK(amount>0), status TEXT NOT NULL DEFAULT 'pending',
 description TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_demo_ops_branch_pop ON demo_branch_pop_operations(branch_id,pop_id,category,status);

INSERT OR IGNORE INTO demo_branches(code,name) VALUES
 ('DEMO-BR-DHK','DEMO - Dhaka Branch'),('DEMO-BR-CTG','DEMO - Chattogram Branch');
INSERT OR IGNORE INTO demo_pops(code,name,branch_id)
SELECT 'DEMO-POP-MIR','DEMO - Mirpur POP',id FROM demo_branches WHERE code='DEMO-BR-DHK';
INSERT OR IGNORE INTO demo_pops(code,name,branch_id)
SELECT 'DEMO-POP-UTT','DEMO - Uttara POP',id FROM demo_branches WHERE code='DEMO-BR-DHK';
INSERT OR IGNORE INTO demo_pops(code,name,branch_id)
SELECT 'DEMO-POP-AGR','DEMO - Agrabad POP',id FROM demo_branches WHERE code='DEMO-BR-CTG';

INSERT OR IGNORE INTO demo_finance_accounts(code,name,account_type,branch_id,pop_id)
SELECT 'DEMO-ACC-DHK','DEMO - Dhaka Branch Cash','cash',id,NULL FROM demo_branches WHERE code='DEMO-BR-DHK';
INSERT OR IGNORE INTO demo_finance_accounts(code,name,account_type,branch_id,pop_id)
SELECT 'DEMO-ACC-MIR','DEMO - Mirpur POP Cash','cash',b.id,p.id FROM demo_branches b JOIN demo_pops p ON p.branch_id=b.id WHERE b.code='DEMO-BR-DHK' AND p.code='DEMO-POP-MIR';
INSERT OR IGNORE INTO demo_finance_accounts(code,name,account_type,branch_id,pop_id)
SELECT 'DEMO-ACC-UTT','DEMO - Uttara POP Bank','bank',b.id,p.id FROM demo_branches b JOIN demo_pops p ON p.branch_id=b.id WHERE b.code='DEMO-BR-DHK' AND p.code='DEMO-POP-UTT';
INSERT OR IGNORE INTO demo_finance_accounts(code,name,account_type,branch_id,pop_id)
SELECT 'DEMO-ACC-CTG','DEMO - Chattogram Branch Bank','bank',id,NULL FROM demo_branches WHERE code='DEMO-BR-CTG';
INSERT OR IGNORE INTO demo_finance_accounts(code,name,account_type,branch_id,pop_id)
SELECT 'DEMO-ACC-AGR','DEMO - Agrabad POP Cash','cash',b.id,p.id FROM demo_branches b JOIN demo_pops p ON p.branch_id=b.id WHERE b.code='DEMO-BR-CTG' AND p.code='DEMO-POP-AGR';

INSERT OR IGNORE INTO demo_finance_ledger_entries(reference,account_id,direction,amount,description)
SELECT 'DEMO-OPEN-DHK',id,'in',50000,'DEMO opening balance - Dhaka Branch' FROM demo_finance_accounts WHERE code='DEMO-ACC-DHK';
INSERT OR IGNORE INTO demo_finance_ledger_entries(reference,account_id,direction,amount,description)
SELECT 'DEMO-OPEN-MIR',id,'in',12000,'DEMO opening balance - Mirpur POP' FROM demo_finance_accounts WHERE code='DEMO-ACC-MIR';
INSERT OR IGNORE INTO demo_finance_ledger_entries(reference,account_id,direction,amount,description)
SELECT 'DEMO-OPEN-UTT',id,'in',8000,'DEMO opening balance - Uttara POP' FROM demo_finance_accounts WHERE code='DEMO-ACC-UTT';
INSERT OR IGNORE INTO demo_finance_ledger_entries(reference,account_id,direction,amount,description)
SELECT 'DEMO-OPEN-CTG',id,'in',40000,'DEMO opening balance - Chattogram Branch' FROM demo_finance_accounts WHERE code='DEMO-ACC-CTG';
INSERT OR IGNORE INTO demo_finance_ledger_entries(reference,account_id,direction,amount,description)
SELECT 'DEMO-OPEN-AGR',id,'in',9000,'DEMO opening balance - Agrabad POP' FROM demo_finance_accounts WHERE code='DEMO-ACC-AGR';

INSERT OR IGNORE INTO demo_branch_pop_operations(demo_key,category,branch_id,pop_id,reference,description,quantity,unit,amount,status)
SELECT 'DEMO-SMS-MIR','sms_credit_sale',b.id,p.id,'DEMO-SMS-001','DEMO SMS credit allocation to Mirpur POP',1000,'SMS',250,'approved' FROM demo_branches b JOIN demo_pops p ON p.branch_id=b.id WHERE b.code='DEMO-BR-DHK' AND p.code='DEMO-POP-MIR';
INSERT OR IGNORE INTO demo_branch_pop_operations(demo_key,category,branch_id,pop_id,reference,description,amount,status)
SELECT 'DEMO-EXP-MIR','expense',b.id,p.id,'DEMO-EXP-001','DEMO generator fuel expense',1500,'pending' FROM demo_branches b JOIN demo_pops p ON p.branch_id=b.id WHERE b.code='DEMO-BR-DHK' AND p.code='DEMO-POP-MIR';
INSERT OR IGNORE INTO demo_branch_pop_operations(demo_key,category,branch_id,pop_id,reference,description,amount,status)
SELECT 'DEMO-REF-UTT','refund',b.id,p.id,'DEMO-REF-001','DEMO sample refund request - no customer attached',500,'pending' FROM demo_branches b JOIN demo_pops p ON p.branch_id=b.id WHERE b.code='DEMO-BR-DHK' AND p.code='DEMO-POP-UTT';
INSERT OR IGNORE INTO demo_branch_pop_operations(demo_key,category,branch_id,reference,description,amount,status)
SELECT 'DEMO-SAL-DHK','salary',id,'DEMO-SAL-001','DEMO payroll test - no employee attached',18000,'pending' FROM demo_branches WHERE code='DEMO-BR-DHK';
INSERT OR IGNORE INTO demo_branch_pop_operations(demo_key,category,branch_id,reference,description,amount,status)
SELECT 'DEMO-ADV-CTG','salary_advance',id,'DEMO-ADV-001','DEMO salary advance - no employee attached',3000,'pending' FROM demo_branches WHERE code='DEMO-BR-CTG';
INSERT OR IGNORE INTO demo_branch_pop_operations(demo_key,category,branch_id,pop_id,reference,description,quantity,unit,amount,status)
SELECT 'DEMO-PUR-AGR','purchase',b.id,p.id,'DEMO-PUR-001','DEMO router purchase - no vendor payment',2,'unit',12000,'pending' FROM demo_branches b JOIN demo_pops p ON p.branch_id=b.id WHERE b.code='DEMO-BR-CTG' AND p.code='DEMO-POP-AGR';
INSERT OR IGNORE INTO demo_branch_pop_operations(demo_key,category,branch_id,pop_id,reference,description,quantity,unit,amount,status)
SELECT 'DEMO-INV-AGR','inventory_receipt',b.id,p.id,'DEMO-INV-001','DEMO ONU inventory receipt - sample only',10,'unit',0,'posted' FROM demo_branches b JOIN demo_pops p ON p.branch_id=b.id WHERE b.code='DEMO-BR-CTG' AND p.code='DEMO-POP-AGR';

INSERT OR IGNORE INTO demo_transfer_requests(reference,from_account_id,to_account_id,amount,status,description)
SELECT 'DEMO-TRANSFER-001',a.id,b.id,2000,'pending','DEMO test branch-to-POP fund allocation'
FROM demo_finance_accounts a JOIN demo_finance_accounts b
WHERE a.code='DEMO-ACC-DHK' AND b.code='DEMO-ACC-MIR';

-- Safe reset is in scripts/delete-demo-branch-finance.sql.

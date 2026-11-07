-- LOCAL DEMO ONLY: branch/POP finance test dataset.
-- Run only against a disposable/local D1 database AFTER migrations.
-- This script is intentionally NOT part of deployment and must never be run on production.
-- Every record is visibly DEMO-prefixed. No customer, invoice, real payment, or real payroll rows are touched.
PRAGMA foreign_keys = ON;

INSERT OR IGNORE INTO branches(branch_code,name,address,contact_person,phone,status)
VALUES
 ('DEMO-BR-DHK','DEMO - Dhaka Branch','DEMO address only','DEMO Manager','00000000000','active'),
 ('DEMO-BR-CTG','DEMO - Chattogram Branch','DEMO address only','DEMO Manager','00000000000','active');

INSERT OR IGNORE INTO pops(pop_code,name,address,status,branch_id)
SELECT 'DEMO-POP-MIR','DEMO - Mirpur POP','DEMO location only','active',id FROM branches WHERE branch_code='DEMO-BR-DHK';
INSERT OR IGNORE INTO pops(pop_code,name,address,status,branch_id)
SELECT 'DEMO-POP-UTT','DEMO - Uttara POP','DEMO location only','active',id FROM branches WHERE branch_code='DEMO-BR-DHK';
INSERT OR IGNORE INTO pops(pop_code,name,address,status,branch_id)
SELECT 'DEMO-POP-AGR','DEMO - Agrabad POP','DEMO location only','active',id FROM branches WHERE branch_code='DEMO-BR-CTG';

INSERT OR IGNORE INTO finance_accounts(account_name,account_type,status,branch_id,pop_id)
SELECT 'DEMO - Dhaka Branch Cash','cash','active',id,NULL FROM branches WHERE branch_code='DEMO-BR-DHK';
INSERT OR IGNORE INTO finance_accounts(account_name,account_type,status,branch_id,pop_id)
SELECT 'DEMO - Mirpur POP Cash','cash','active',b.id,p.id FROM branches b JOIN pops p ON p.branch_id=b.id WHERE b.branch_code='DEMO-BR-DHK' AND p.pop_code='DEMO-POP-MIR';
INSERT OR IGNORE INTO finance_accounts(account_name,account_type,status,branch_id,pop_id)
SELECT 'DEMO - Uttara POP Bank','bank','active',b.id,p.id FROM branches b JOIN pops p ON p.branch_id=b.id WHERE b.branch_code='DEMO-BR-DHK' AND p.pop_code='DEMO-POP-UTT';
INSERT OR IGNORE INTO finance_accounts(account_name,account_type,status,branch_id,pop_id)
SELECT 'DEMO - Chattogram Branch Bank','bank','active',id,NULL FROM branches WHERE branch_code='DEMO-BR-CTG';
INSERT OR IGNORE INTO finance_accounts(account_name,account_type,status,branch_id,pop_id)
SELECT 'DEMO - Agrabad POP Cash','cash','active',b.id,p.id FROM branches b JOIN pops p ON p.branch_id=b.id WHERE b.branch_code='DEMO-BR-CTG' AND p.pop_code='DEMO-POP-AGR';

-- Demo opening balances are deliberately small and are posted only to DEMO accounts.
INSERT OR IGNORE INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,branch_id,pop_id)
SELECT id,'in',50000,'BDT','demo_opening_balance','demo_seed','DEMO-OPEN-DHK','DEMO opening balance - Dhaka Branch',branch_id,pop_id FROM finance_accounts WHERE account_name='DEMO - Dhaka Branch Cash';
INSERT OR IGNORE INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,branch_id,pop_id)
SELECT id,'in',12000,'BDT','demo_opening_balance','demo_seed','DEMO-OPEN-MIR','DEMO opening balance - Mirpur POP',branch_id,pop_id FROM finance_accounts WHERE account_name='DEMO - Mirpur POP Cash';
INSERT OR IGNORE INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,branch_id,pop_id)
SELECT id,'in',8000,'BDT','demo_opening_balance','demo_seed','DEMO-OPEN-UTT','DEMO opening balance - Uttara POP',branch_id,pop_id FROM finance_accounts WHERE account_name='DEMO - Uttara POP Bank';
INSERT OR IGNORE INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,branch_id,pop_id)
SELECT id,'in',40000,'BDT','demo_opening_balance','demo_seed','DEMO-OPEN-CTG','DEMO opening balance - Chattogram Branch',branch_id,pop_id FROM finance_accounts WHERE account_name='DEMO - Chattogram Branch Bank';
INSERT OR IGNORE INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,branch_id,pop_id)
SELECT id,'in',9000,'BDT','demo_opening_balance','demo_seed','DEMO-OPEN-AGR','DEMO opening balance - Agrabad POP',branch_id,pop_id FROM finance_accounts WHERE account_name='DEMO - Agrabad POP Cash';

-- Separate demo register for SMS credit, expenses, refunds, payroll, purchases and inventory.
CREATE TABLE IF NOT EXISTS demo_branch_pop_operations (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 demo_key TEXT NOT NULL UNIQUE,
 category TEXT NOT NULL CHECK(category IN ('sms_credit_sale','expense','refund','salary','salary_advance','purchase','inventory_receipt')),
 branch_id INTEGER NOT NULL REFERENCES branches(id),
 pop_id INTEGER REFERENCES pops(id),
 reference TEXT NOT NULL,
 description TEXT NOT NULL,
 quantity REAL NOT NULL DEFAULT 0,
 unit TEXT,
 amount REAL NOT NULL CHECK(amount>=0),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','posted')),
 created_by INTEGER REFERENCES staff(id),
 approved_by INTEGER REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 approved_at TEXT,
 CHECK(approved_by IS NULL OR created_by IS NULL OR approved_by<>created_by)
);
CREATE INDEX IF NOT EXISTS idx_demo_branch_pop_operations_scope ON demo_branch_pop_operations(branch_id,pop_id,category,status);

INSERT OR IGNORE INTO demo_branch_pop_operations(demo_key,category,branch_id,pop_id,reference,description,quantity,unit,amount,status)
SELECT 'DEMO-SMS-MIR','sms_credit_sale',b.id,p.id,'DEMO-SMS-001','DEMO SMS credit allocation to Mirpur POP',1000,'SMS',250,'approved'
FROM branches b JOIN pops p ON p.branch_id=b.id WHERE b.branch_code='DEMO-BR-DHK' AND p.pop_code='DEMO-POP-MIR';
INSERT OR IGNORE INTO demo_branch_pop_operations(demo_key,category,branch_id,pop_id,reference,description,quantity,unit,amount,status)
SELECT 'DEMO-EXP-MIR','expense',b.id,p.id,'DEMO-EXP-001','DEMO generator fuel expense',0,'BDT',1500,'pending'
FROM branches b JOIN pops p ON p.branch_id=b.id WHERE b.branch_code='DEMO-BR-DHK' AND p.pop_code='DEMO-POP-MIR';
INSERT OR IGNORE INTO demo_branch_pop_operations(demo_key,category,branch_id,pop_id,reference,description,quantity,unit,amount,status)
SELECT 'DEMO-REF-UTT','refund',b.id,p.id,'DEMO-REF-001','DEMO sample refund request - no customer attached',0,'BDT',500,'pending'
FROM branches b JOIN pops p ON p.branch_id=b.id WHERE b.branch_code='DEMO-BR-DHK' AND p.pop_code='DEMO-POP-UTT';
INSERT OR IGNORE INTO demo_branch_pop_operations(demo_key,category,branch_id,pop_id,reference,description,quantity,unit,amount,status)
SELECT 'DEMO-SAL-DHK','salary',id,NULL,'DEMO-SAL-001','DEMO monthly payroll test entry - no employee attached',0,'BDT',18000,'pending'
FROM branches WHERE branch_code='DEMO-BR-DHK';
INSERT OR IGNORE INTO demo_branch_pop_operations(demo_key,category,branch_id,pop_id,reference,description,quantity,unit,amount,status)
SELECT 'DEMO-ADV-CTG','salary_advance',id,NULL,'DEMO-ADV-001','DEMO salary advance test entry - no employee attached',0,'BDT',3000,'pending'
FROM branches WHERE branch_code='DEMO-BR-CTG';
INSERT OR IGNORE INTO demo_branch_pop_operations(demo_key,category,branch_id,pop_id,reference,description,quantity,unit,amount,status)
SELECT 'DEMO-PUR-AGR','purchase',b.id,p.id,'DEMO-PUR-001','DEMO router purchase test entry - no vendor payment',2,'unit',12000,'pending'
FROM branches b JOIN pops p ON p.branch_id=b.id WHERE b.branch_code='DEMO-BR-CTG' AND p.pop_code='DEMO-POP-AGR';
INSERT OR IGNORE INTO demo_branch_pop_operations(demo_key,category,branch_id,pop_id,reference,description,quantity,unit,amount,status)
SELECT 'DEMO-INV-AGR','inventory_receipt',b.id,p.id,'DEMO-INV-001','DEMO ONU inventory receipt - sample only',10,'unit',0,'posted'
FROM branches b JOIN pops p ON p.branch_id=b.id WHERE b.branch_code='DEMO-BR-CTG' AND p.pop_code='DEMO-POP-AGR';

-- One pending DEMO transfer, created only if an admin account exists for the requester.
INSERT OR IGNORE INTO payment_transfer_requests(request_number,from_account,to_account,amount,reference,reason,status,requested_by,from_account_id,to_account_id,from_branch_id,from_pop_id,to_branch_id,to_pop_id)
SELECT 'DEMO-PTR-0001','DEMO - Dhaka Branch Cash','DEMO - Mirpur POP Cash',2000,'DEMO-TRANSFER-001','DEMO test branch-to-POP fund allocation','pending',s.id,fa.id,ta.id,fa.branch_id,fa.pop_id,ta.branch_id,ta.pop_id
FROM staff s
JOIN roles r ON r.role_key IN ('admin','super_admin')
JOIN finance_accounts fa ON fa.account_name='DEMO - Dhaka Branch Cash'
JOIN finance_accounts ta ON ta.account_name='DEMO - Mirpur POP Cash'
WHERE lower(s.role) IN ('admin','super_admin')
ORDER BY s.id LIMIT 1;

-- No real gateway transaction, customer, invoice, vendor, employee, or live salary/payment is created.

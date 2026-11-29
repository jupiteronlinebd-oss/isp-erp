CREATE TABLE IF NOT EXISTS accounting_vouchers(
 id INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL,reference TEXT NOT NULL,posted_on TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('income','expense','vendor_invoice','vendor_payment','output_increase','input_increase')),
 counterparty TEXT NOT NULL,net_minor INTEGER NOT NULL CHECK(net_minor>=0),vat_minor INTEGER NOT NULL CHECK(vat_minor>=0),
 sd_minor INTEGER NOT NULL CHECK(sd_minor>=0),return_note TEXT,source_entry INTEGER REFERENCES finance_ledger_entries(id),
 vendor_invoice INTEGER REFERENCES accounting_vouchers(id),actor_id INTEGER NOT NULL REFERENCES staff(id),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(tenant_id,reference),UNIQUE(tenant_id,source_entry),CHECK(net_minor+vat_minor+sd_minor>0),
 CHECK((kind='vendor_payment')=(vendor_invoice IS NOT NULL)),CHECK(kind<>'vendor_payment' OR (vat_minor=0 AND sd_minor=0))
);
CREATE TABLE IF NOT EXISTS accounting_postings(
 voucher_id INTEGER NOT NULL REFERENCES accounting_vouchers(id),account TEXT NOT NULL,amount_minor INTEGER NOT NULL,
 PRIMARY KEY(voucher_id,account)
);
CREATE TRIGGER IF NOT EXISTS accounting_vendor_payment_check BEFORE INSERT ON accounting_vouchers WHEN NEW.kind='vendor_payment'
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM accounting_vouchers v WHERE v.id=NEW.vendor_invoice AND v.tenant_id=NEW.tenant_id AND v.kind='vendor_invoice' AND v.counterparty=NEW.counterparty AND v.posted_on<=NEW.posted_on AND v.net_minor+v.vat_minor+v.sd_minor >= NEW.net_minor+(SELECT coalesce(sum(p.net_minor),0) FROM accounting_vouchers p WHERE p.tenant_id=NEW.tenant_id AND p.vendor_invoice=v.id)) THEN RAISE(ABORT,'vendor payment exceeds payable') END;
END;
CREATE TRIGGER IF NOT EXISTS accounting_post_voucher AFTER INSERT ON accounting_vouchers
BEGIN
 INSERT INTO accounting_postings(voucher_id,account,amount_minor) VALUES
 (NEW.id,CASE NEW.kind WHEN 'income' THEN 'revenue' WHEN 'expense' THEN 'expense' WHEN 'vendor_invoice' THEN 'expense' WHEN 'vendor_payment' THEN 'payable' ELSE 'tax_clearing' END,
 CASE NEW.kind WHEN 'income' THEN -NEW.net_minor WHEN 'output_increase' THEN NEW.vat_minor+NEW.sd_minor WHEN 'input_increase' THEN -NEW.vat_minor-NEW.sd_minor ELSE NEW.net_minor END);
 INSERT INTO accounting_postings(voucher_id,account,amount_minor)
 SELECT NEW.id,CASE WHEN NEW.kind='vendor_invoice' THEN 'payable' ELSE 'cash' END,
 CASE WHEN NEW.kind='income' THEN 1 ELSE -1 END*(NEW.net_minor+NEW.vat_minor+NEW.sd_minor) WHERE NEW.kind IN('income','expense','vendor_invoice','vendor_payment');
 INSERT INTO accounting_postings(voucher_id,account,amount_minor)
 SELECT NEW.id,CASE WHEN NEW.kind IN('income','output_increase') THEN 'vat_output' ELSE 'vat_input' END,
 CASE WHEN NEW.kind IN('income','output_increase') THEN -NEW.vat_minor ELSE NEW.vat_minor END WHERE NEW.vat_minor>0;
 INSERT INTO accounting_postings(voucher_id,account,amount_minor)
 SELECT NEW.id,CASE WHEN NEW.kind IN('income','output_increase') THEN 'sd_output' ELSE 'sd_input' END,
 CASE WHEN NEW.kind IN('income','output_increase') THEN -NEW.sd_minor ELSE NEW.sd_minor END WHERE NEW.sd_minor>0;
 SELECT CASE WHEN (SELECT sum(amount_minor) FROM accounting_postings WHERE voucher_id=NEW.id)<>0 THEN RAISE(ABORT,'unbalanced voucher') END;
END;
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES('finance.journal.manage','finance','journal_manage','Post scoped accounting vouchers and review VAT workpapers');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed) SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='finance.journal.manage' WHERE r.role_key IN('admin','super_admin','accounts');

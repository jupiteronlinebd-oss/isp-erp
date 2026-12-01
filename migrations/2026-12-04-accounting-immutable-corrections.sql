-- Append-only protection for the existing accounting journal. No historical
-- voucher, posting, source receipt or amount is rewritten by this migration.
CREATE TABLE IF NOT EXISTS accounting_journal_seals (
  voucher_id INTEGER PRIMARY KEY REFERENCES accounting_vouchers(id),
  sealed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO accounting_journal_seals(voucher_id)
  SELECT v.id FROM accounting_vouchers v
  WHERE NOT EXISTS(SELECT 1 FROM accounting_journal_seals s WHERE s.voucher_id=v.id);

CREATE TABLE IF NOT EXISTS accounting_journal_reversals (
  id INTEGER PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  reference TEXT NOT NULL CHECK(length(trim(reference)) BETWEEN 1 AND 80),
  original_voucher_id INTEGER NOT NULL UNIQUE REFERENCES accounting_vouchers(id),
  posted_on TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
  actor_id INTEGER NOT NULL REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id,reference)
);
CREATE TABLE IF NOT EXISTS accounting_journal_corrections (
  id INTEGER PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  reference TEXT NOT NULL CHECK(length(trim(reference)) BETWEEN 1 AND 76),
  original_voucher_id INTEGER NOT NULL UNIQUE REFERENCES accounting_vouchers(id),
  replacement_voucher_id INTEGER NOT NULL UNIQUE REFERENCES accounting_vouchers(id),
  evidence_entry INTEGER REFERENCES finance_ledger_entries(id),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
  actor_id INTEGER NOT NULL REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id,reference),
  CHECK(original_voucher_id<>replacement_voucher_id)
);

CREATE VIEW IF NOT EXISTS accounting_journal_documents AS
SELECT v.*,
  CASE WHEN reversal.id IS NULL THEN 1 ELSE -1 END posting_sign,
  reversal.original_voucher_id reverses_voucher_id,
  original.reference reverses_reference,
  cancelled.reference reversed_by_reference,
  correction.original_voucher_id corrects_voucher_id,
  corrected.reference corrects_reference,
  coalesce(v.source_entry,correction.evidence_entry) evidence_entry,
  coalesce(reversal.reason,correction.reason) correction_reason
FROM accounting_vouchers v
LEFT JOIN accounting_journal_reversals reversal ON reversal.tenant_id=v.tenant_id AND reversal.reference=v.reference
LEFT JOIN accounting_vouchers original ON original.id=reversal.original_voucher_id AND original.tenant_id=v.tenant_id
LEFT JOIN accounting_journal_reversals cancelled ON cancelled.tenant_id=v.tenant_id AND cancelled.original_voucher_id=v.id
LEFT JOIN accounting_journal_corrections correction ON correction.tenant_id=v.tenant_id AND correction.replacement_voucher_id=v.id
LEFT JOIN accounting_vouchers corrected ON corrected.id=correction.original_voucher_id AND corrected.tenant_id=v.tenant_id;

CREATE TRIGGER IF NOT EXISTS accounting_voucher_no_update BEFORE UPDATE ON accounting_vouchers
BEGIN SELECT RAISE(ABORT,'immutable journal voucher'); END;
CREATE TRIGGER IF NOT EXISTS accounting_voucher_no_delete BEFORE DELETE ON accounting_vouchers
BEGIN SELECT RAISE(ABORT,'immutable journal voucher'); END;
-- REPLACE can bypass DELETE triggers when recursive_triggers is off. Guard its
-- INSERT path as well; application retries compare the immutable original.
CREATE TRIGGER IF NOT EXISTS accounting_voucher_no_replace BEFORE INSERT ON accounting_vouchers
WHEN EXISTS(SELECT 1 FROM accounting_vouchers v WHERE v.id=NEW.id OR
  (v.tenant_id=NEW.tenant_id AND (v.reference=NEW.reference OR v.source_entry=NEW.source_entry)))
BEGIN SELECT RAISE(ABORT,'journal reference or source already posted'); END;
CREATE TRIGGER IF NOT EXISTS accounting_voucher_shape BEFORE INSERT ON accounting_vouchers
WHEN NOT EXISTS(SELECT 1 FROM accounting_journal_reversals WHERE tenant_id=NEW.tenant_id AND reference=NEW.reference)
BEGIN
  SELECT CASE WHEN length(trim(NEW.reference)) NOT BETWEEN 1 AND 80
    OR length(trim(NEW.counterparty)) NOT BETWEEN 1 AND 140
    OR typeof(NEW.net_minor)<>'integer' OR typeof(NEW.vat_minor)<>'integer' OR typeof(NEW.sd_minor)<>'integer'
    OR NEW.net_minor+NEW.vat_minor+NEW.sd_minor>299999999997
    OR date(NEW.posted_on,'+0 days') IS NOT NEW.posted_on
    OR (NEW.vat_minor+NEW.sd_minor>0 AND length(trim(coalesce(NEW.return_note,''))) NOT BETWEEN 1 AND 45)
    OR (NEW.return_note IS NOT NULL AND length(NEW.return_note)>45)
    OR (NEW.kind IN('output_increase','input_increase') AND (NEW.net_minor<>0 OR NEW.source_entry IS NOT NULL))
    THEN RAISE(ABORT,'invalid journal voucher') END;
  SELECT CASE WHEN NEW.source_entry IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM finance_ledger_entries e WHERE e.id=NEW.source_entry
      AND NEW.kind IN('income','expense','vendor_payment') AND e.currency='BDT'
      AND substr(e.created_at,1,10)=NEW.posted_on
      AND round(e.amount*100)=NEW.net_minor+NEW.vat_minor+NEW.sd_minor
      AND e.direction=CASE WHEN NEW.kind='income' THEN 'in' ELSE 'out' END
  ) THEN RAISE(ABORT,'cash evidence and voucher must match') END;
END;
CREATE TRIGGER IF NOT EXISTS accounting_posting_no_update BEFORE UPDATE ON accounting_postings
BEGIN SELECT RAISE(ABORT,'immutable journal posting'); END;
CREATE TRIGGER IF NOT EXISTS accounting_posting_no_delete BEFORE DELETE ON accounting_postings
BEGIN SELECT RAISE(ABORT,'immutable journal posting'); END;
CREATE TRIGGER IF NOT EXISTS accounting_posting_sealed BEFORE INSERT ON accounting_postings
WHEN EXISTS(SELECT 1 FROM accounting_journal_seals WHERE voucher_id=NEW.voucher_id)
  OR NOT EXISTS(SELECT 1 FROM accounting_vouchers WHERE id=NEW.voucher_id)
BEGIN SELECT RAISE(ABORT,'immutable journal posting'); END;
CREATE TRIGGER IF NOT EXISTS accounting_seal_no_update BEFORE UPDATE ON accounting_journal_seals
BEGIN SELECT RAISE(ABORT,'immutable journal seal'); END;
CREATE TRIGGER IF NOT EXISTS accounting_seal_no_delete BEFORE DELETE ON accounting_journal_seals
BEGIN SELECT RAISE(ABORT,'immutable journal seal'); END;
CREATE TRIGGER IF NOT EXISTS accounting_seal_no_replace BEFORE INSERT ON accounting_journal_seals
WHEN EXISTS(SELECT 1 FROM accounting_journal_seals WHERE voucher_id=NEW.voucher_id)
BEGIN SELECT RAISE(ABORT,'immutable journal seal'); END;

CREATE TRIGGER IF NOT EXISTS accounting_evidence_no_update BEFORE UPDATE ON finance_ledger_entries
WHEN EXISTS(SELECT 1 FROM accounting_vouchers WHERE source_entry=OLD.id)
BEGIN SELECT RAISE(ABORT,'immutable journal cash evidence'); END;
CREATE TRIGGER IF NOT EXISTS accounting_evidence_no_delete BEFORE DELETE ON finance_ledger_entries
WHEN EXISTS(SELECT 1 FROM accounting_vouchers WHERE source_entry=OLD.id)
BEGIN SELECT RAISE(ABORT,'immutable journal cash evidence'); END;
CREATE TRIGGER IF NOT EXISTS accounting_evidence_no_replace BEFORE INSERT ON finance_ledger_entries
WHEN EXISTS(SELECT 1 FROM finance_ledger_entries e JOIN accounting_vouchers v ON v.source_entry=e.id
  WHERE e.id=NEW.id OR (e.reference_type=NEW.reference_type AND e.reference_id=NEW.reference_id AND e.direction=NEW.direction))
BEGIN SELECT RAISE(ABORT,'immutable journal cash evidence'); END;

DROP TRIGGER IF EXISTS accounting_vendor_payment_check;
CREATE TRIGGER accounting_vendor_payment_check BEFORE INSERT ON accounting_vouchers
WHEN NEW.kind='vendor_payment' AND NOT EXISTS(
  SELECT 1 FROM accounting_journal_reversals r WHERE r.tenant_id=NEW.tenant_id AND r.reference=NEW.reference)
BEGIN
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM accounting_journal_documents v WHERE v.id=NEW.vendor_invoice
      AND v.tenant_id=NEW.tenant_id AND v.kind='vendor_invoice' AND v.posting_sign=1
      AND v.reversed_by_reference IS NULL AND v.counterparty=NEW.counterparty AND v.posted_on<=NEW.posted_on
      AND v.net_minor+v.vat_minor+v.sd_minor>=NEW.net_minor+(
        SELECT coalesce(sum(p.net_minor*p.posting_sign),0) FROM accounting_journal_documents p
        WHERE p.tenant_id=NEW.tenant_id AND p.vendor_invoice=v.id)
  ) THEN RAISE(ABORT,'vendor payment exceeds active payable') END;
END;

DROP TRIGGER IF EXISTS accounting_post_voucher;
CREATE TRIGGER accounting_post_voucher AFTER INSERT ON accounting_vouchers
BEGIN
  -- Normal vouchers retain the original chart and posting rules.
  INSERT INTO accounting_postings(voucher_id,account,amount_minor)
  SELECT NEW.id,
    CASE NEW.kind WHEN 'income' THEN 'revenue' WHEN 'expense' THEN 'expense' WHEN 'vendor_invoice' THEN 'expense' WHEN 'vendor_payment' THEN 'payable' ELSE 'tax_clearing' END,
    CASE NEW.kind WHEN 'income' THEN -NEW.net_minor WHEN 'output_increase' THEN NEW.vat_minor+NEW.sd_minor WHEN 'input_increase' THEN -NEW.vat_minor-NEW.sd_minor ELSE NEW.net_minor END
  WHERE NOT EXISTS(SELECT 1 FROM accounting_journal_reversals WHERE tenant_id=NEW.tenant_id AND reference=NEW.reference);
  INSERT INTO accounting_postings(voucher_id,account,amount_minor)
  SELECT NEW.id,CASE WHEN NEW.kind='vendor_invoice' THEN 'payable' ELSE 'cash' END,
    CASE WHEN NEW.kind='income' THEN 1 ELSE -1 END*(NEW.net_minor+NEW.vat_minor+NEW.sd_minor)
  WHERE NEW.kind IN('income','expense','vendor_invoice','vendor_payment')
    AND NOT EXISTS(SELECT 1 FROM accounting_journal_reversals WHERE tenant_id=NEW.tenant_id AND reference=NEW.reference);
  INSERT INTO accounting_postings(voucher_id,account,amount_minor)
  SELECT NEW.id,CASE WHEN NEW.kind IN('income','output_increase') THEN 'vat_output' ELSE 'vat_input' END,
    CASE WHEN NEW.kind IN('income','output_increase') THEN -NEW.vat_minor ELSE NEW.vat_minor END
  WHERE NEW.vat_minor>0
    AND NOT EXISTS(SELECT 1 FROM accounting_journal_reversals WHERE tenant_id=NEW.tenant_id AND reference=NEW.reference);
  INSERT INTO accounting_postings(voucher_id,account,amount_minor)
  SELECT NEW.id,CASE WHEN NEW.kind IN('income','output_increase') THEN 'sd_output' ELSE 'sd_input' END,
    CASE WHEN NEW.kind IN('income','output_increase') THEN -NEW.sd_minor ELSE NEW.sd_minor END
  WHERE NEW.sd_minor>0
    AND NOT EXISTS(SELECT 1 FROM accounting_journal_reversals WHERE tenant_id=NEW.tenant_id AND reference=NEW.reference);
  -- A reversal negates the actual sealed postings, including historical ones.
  INSERT INTO accounting_postings(voucher_id,account,amount_minor)
  SELECT NEW.id,p.account,-p.amount_minor FROM accounting_journal_reversals r
    JOIN accounting_postings p ON p.voucher_id=r.original_voucher_id
  WHERE r.tenant_id=NEW.tenant_id AND r.reference=NEW.reference;
  SELECT CASE WHEN coalesce((SELECT sum(amount_minor) FROM accounting_postings WHERE voucher_id=NEW.id),1)<>0
    THEN RAISE(ABORT,'unbalanced journal voucher') END;
  INSERT INTO accounting_journal_seals(voucher_id) VALUES(NEW.id);
  INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
  VALUES(NEW.actor_id,
    CASE WHEN EXISTS(SELECT 1 FROM accounting_journal_reversals WHERE tenant_id=NEW.tenant_id AND reference=NEW.reference) THEN 'finance.journal.reverse' ELSE 'finance.journal.post' END,
    'finance','accounting_voucher',CAST(NEW.id AS TEXT),
    json_object('tenant_id',NEW.tenant_id,'reference',NEW.reference,'kind',NEW.kind,'posted_on',NEW.posted_on,
      'original_voucher_id',(SELECT original_voucher_id FROM accounting_journal_reversals WHERE tenant_id=NEW.tenant_id AND reference=NEW.reference),
      'reason',(SELECT reason FROM accounting_journal_reversals WHERE tenant_id=NEW.tenant_id AND reference=NEW.reference)));
END;

CREATE TRIGGER IF NOT EXISTS accounting_reversal_check BEFORE INSERT ON accounting_journal_reversals
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM accounting_journal_reversals r WHERE r.id=NEW.id
    OR r.original_voucher_id=NEW.original_voucher_id OR (r.tenant_id=NEW.tenant_id AND r.reference=NEW.reference))
    THEN RAISE(ABORT,'journal reversal already posted') END;
  SELECT CASE WHEN date(NEW.posted_on,'+0 days') IS NOT NEW.posted_on OR NOT EXISTS(
    SELECT 1 FROM accounting_journal_documents v JOIN accounting_journal_seals s ON s.voucher_id=v.id
    WHERE v.id=NEW.original_voucher_id AND v.tenant_id=NEW.tenant_id AND v.posting_sign=1
      AND v.reversed_by_reference IS NULL AND v.posted_on<=NEW.posted_on
  ) THEN RAISE(ABORT,'journal reversal original unavailable') END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM accounting_vouchers v WHERE v.id=NEW.original_voucher_id AND v.kind='vendor_invoice'
      AND (coalesce((SELECT sum(p.net_minor*p.posting_sign) FROM accounting_journal_documents p
        WHERE p.vendor_invoice=v.id AND p.tenant_id=v.tenant_id),0)<>0
        OR EXISTS(SELECT 1 FROM accounting_vouchers p WHERE p.vendor_invoice=v.id AND p.tenant_id=v.tenant_id AND p.posted_on>NEW.posted_on))
  ) THEN RAISE(ABORT,'journal reversal requires vendor payments reversed first') END;
END;
CREATE TRIGGER IF NOT EXISTS accounting_reverse_voucher AFTER INSERT ON accounting_journal_reversals
BEGIN
  INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,return_note,source_entry,vendor_invoice,actor_id)
  SELECT NEW.tenant_id,NEW.reference,NEW.posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,return_note,NULL,vendor_invoice,NEW.actor_id
  FROM accounting_vouchers WHERE id=NEW.original_voucher_id AND tenant_id=NEW.tenant_id;
END;
CREATE TRIGGER IF NOT EXISTS accounting_reversal_no_update BEFORE UPDATE ON accounting_journal_reversals
BEGIN SELECT RAISE(ABORT,'immutable journal reversal'); END;
CREATE TRIGGER IF NOT EXISTS accounting_reversal_no_delete BEFORE DELETE ON accounting_journal_reversals
BEGIN SELECT RAISE(ABORT,'immutable journal reversal'); END;

CREATE TRIGGER IF NOT EXISTS accounting_correction_check BEFORE INSERT ON accounting_journal_corrections
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM accounting_journal_corrections c WHERE c.id=NEW.id
    OR c.original_voucher_id=NEW.original_voucher_id OR c.replacement_voucher_id=NEW.replacement_voucher_id
    OR (c.tenant_id=NEW.tenant_id AND c.reference=NEW.reference))
    THEN RAISE(ABORT,'journal correction already posted') END;
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM accounting_journal_documents original
    JOIN accounting_journal_reversals reversal ON reversal.original_voucher_id=original.id AND reversal.tenant_id=original.tenant_id
    JOIN accounting_journal_documents replacement ON replacement.id=NEW.replacement_voucher_id AND replacement.tenant_id=original.tenant_id
    WHERE original.id=NEW.original_voucher_id AND original.tenant_id=NEW.tenant_id
      AND original.posting_sign=1 AND replacement.posting_sign=1 AND replacement.reversed_by_reference IS NULL
      AND replacement.source_entry IS NULL AND replacement.kind=original.kind
      AND replacement.vendor_invoice IS original.vendor_invoice
      AND reversal.reference=NEW.reference||':R' AND replacement.reference=NEW.reference||':C'
      AND replacement.posted_on=reversal.posted_on AND reversal.reason=NEW.reason
      AND reversal.actor_id=NEW.actor_id AND replacement.actor_id=NEW.actor_id
      AND NEW.evidence_entry IS original.evidence_entry
  ) THEN RAISE(ABORT,'journal correction linkage mismatch') END;
  -- Chained corrections retain the first source receipt. A correction cannot
  -- change its cash direction or gross amount, or claim the same receipt anew.
  SELECT CASE WHEN NEW.evidence_entry IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM finance_ledger_entries e JOIN accounting_vouchers replacement ON replacement.id=NEW.replacement_voucher_id
    WHERE e.id=NEW.evidence_entry AND e.currency='BDT'
      AND round(e.amount*100)=replacement.net_minor+replacement.vat_minor+replacement.sd_minor
      AND e.direction=CASE WHEN replacement.kind='income' THEN 'in' ELSE 'out' END
  ) THEN RAISE(ABORT,'journal correction must preserve cash evidence') END;
END;
CREATE TRIGGER IF NOT EXISTS accounting_correction_audit AFTER INSERT ON accounting_journal_corrections
BEGIN
  INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
  VALUES(NEW.actor_id,'finance.journal.correct','finance','accounting_voucher',CAST(NEW.replacement_voucher_id AS TEXT),
    json_object('tenant_id',NEW.tenant_id,'reference',NEW.reference,'original_voucher_id',NEW.original_voucher_id,
      'replacement_voucher_id',NEW.replacement_voucher_id,'evidence_entry',NEW.evidence_entry,'reason',NEW.reason));
END;
CREATE TRIGGER IF NOT EXISTS accounting_correction_no_update BEFORE UPDATE ON accounting_journal_corrections
BEGIN SELECT RAISE(ABORT,'immutable journal correction'); END;
CREATE TRIGGER IF NOT EXISTS accounting_correction_no_delete BEFORE DELETE ON accounting_journal_corrections
BEGIN SELECT RAISE(ABORT,'immutable journal correction'); END;

INSERT OR IGNORE INTO permissions(permission_key,module,action,description)
VALUES('finance.journal.correct','finance','journal_correct','Reverse posted vouchers or append linked corrections with an audit reason');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='finance.journal.correct'
WHERE r.role_key IN('admin','super_admin','accounts');

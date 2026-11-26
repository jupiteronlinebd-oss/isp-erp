-- Append-only reversal events. Payment and ledger records are never deleted.
CREATE TABLE daily_collection_reversals (
  payment_id INTEGER PRIMARY KEY REFERENCES payments(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
  actor_id INTEGER NOT NULL REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TRIGGER daily_collection_reverse_posted
AFTER INSERT ON daily_collection_reversals
BEGIN
  -- Only an auditable manual entry with exactly one original posting and no
  -- advance, gateway settlement or reassignment is reversible here.
  INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by,branch_id,pop_id)
  SELECT l.account_id,'out',l.amount,l.currency,'customer_payment_reversal','payment',CAST(p.id AS TEXT),
         'Daily Bill Collection reversal: '||NEW.reason,NEW.actor_id,l.branch_id,l.pop_id
  FROM payments p
  JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id
  JOIN customers c ON c.id=p.customer_id
  JOIN finance_ledger_entries l ON l.reference_type='payment' AND l.reference_id=CAST(p.id AS TEXT)
    AND l.direction='in' AND l.entry_type='customer_payment' AND l.currency='BDT'
  WHERE p.id=NEW.payment_id AND p.entry_by IS NOT NULL
    AND p.payment_status='completed' AND p.approved_by IS NOT NULL AND p.approved_at IS NOT NULL
    AND p.advance_amount=0 AND ABS(l.amount-p.amount)<0.00001
    AND i.archived_at IS NULL AND i.status<>'cancelled' AND c.archived_at IS NULL
    AND EXISTS (SELECT 1 FROM erp_audit_logs a WHERE a.action='payment.created' AND a.module='payments'
        AND a.entity_type='payment' AND a.entity_id=p.transaction_id AND a.actor_staff_id=p.entry_by)
    AND NOT EXISTS (SELECT 1 FROM payment_settlements s WHERE s.payment_id=p.id)
    AND NOT EXISTS (SELECT 1 FROM payment_reassignment_requests r WHERE r.payment_id=p.id AND r.status IN ('pending','approved'))
    AND NOT EXISTS (SELECT 1 FROM customer_advance_ledger a WHERE a.reference_type='payment' AND a.reference_id=CAST(p.id AS TEXT));
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'Payment is not eligible for Daily Collection reversal') END;

  UPDATE payments SET payment_status='reversed' WHERE id=NEW.payment_id AND payment_status='completed';
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'Payment changed during reversal') END;

  UPDATE invoices SET
    paid_amount=advance_applied+COALESCE((SELECT SUM(COALESCE(p.applied_amount,p.amount)+p.discount_amount)
        FROM payments p WHERE p.invoice_id=invoices.id AND p.payment_status='completed'),0),
    due_amount=MAX(0,amount-advance_applied-COALESCE((SELECT SUM(COALESCE(p.applied_amount,p.amount)+p.discount_amount)
        FROM payments p WHERE p.invoice_id=invoices.id AND p.payment_status='completed'),0))
  WHERE id=(SELECT invoice_id FROM payments WHERE id=NEW.payment_id);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'Invoice changed during reversal') END;
  UPDATE invoices SET status=CASE WHEN due_amount<=0.00001 THEN 'paid' WHEN paid_amount>0.00001 THEN 'partial'
      WHEN due_date IS NOT NULL AND date(due_date)<date('now','+6 hours') THEN 'overdue' ELSE 'unpaid' END,
    paid_date=CASE WHEN due_amount<=0.00001 THEN paid_date ELSE NULL END
  WHERE id=(SELECT invoice_id FROM payments WHERE id=NEW.payment_id);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'Invoice changed during reversal') END;

  INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
  VALUES(NEW.actor_id,'payment.reversed','payments','payment',CAST(NEW.payment_id AS TEXT),
    json_object('status','completed'),json_object('status','reversed','reason',NEW.reason,'source','daily_collection'));
END;
CREATE TRIGGER daily_collection_reversal_no_update BEFORE UPDATE ON daily_collection_reversals
BEGIN SELECT RAISE(ABORT,'Reversal history cannot be edited'); END;
CREATE TRIGGER daily_collection_reversal_no_delete BEFORE DELETE ON daily_collection_reversals
BEGIN SELECT RAISE(ABORT,'Reversal history cannot be deleted'); END;

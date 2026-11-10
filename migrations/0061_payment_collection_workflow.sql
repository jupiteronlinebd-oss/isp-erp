-- Split payment entry attribution from the employee who physically received funds.
ALTER TABLE payments ADD COLUMN entry_by INTEGER REFERENCES staff(id) ON DELETE SET NULL;
ALTER TABLE payments ADD COLUMN discount_amount REAL NOT NULL DEFAULT 0 CHECK (discount_amount >= 0);

-- Before this migration, received_by actually stored the submitting staff member.
-- Preserve that known fact as Entry By and leave the real collector unset.
UPDATE payments SET entry_by=received_by,received_by=NULL
WHERE entry_by IS NULL AND received_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payments_entry_by_date ON payments(entry_by,payment_date DESC);
CREATE INDEX IF NOT EXISTS idx_payments_receiver_date ON payments(received_by,payment_date DESC);

CREATE TABLE IF NOT EXISTS payment_change_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  field_name TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  changed_by INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_payment_change_history_payment
  ON payment_change_history(payment_id,created_at DESC,id DESC);

-- Discount reduces invoice debt but is not cash recorded in the finance ledger.
DROP TRIGGER IF EXISTS trg_payment_insert_not_over_invoice;
CREATE TRIGGER trg_payment_insert_not_over_invoice
BEFORE INSERT ON payments
WHEN NEW.payment_status IN ('pending','completed')
 AND COALESCE((SELECT SUM(amount+discount_amount) FROM payments
     WHERE invoice_id=NEW.invoice_id AND payment_status IN ('pending','completed')),0)
     + NEW.amount + NEW.discount_amount
     > COALESCE((SELECT amount FROM invoices WHERE id=NEW.invoice_id),0) + 0.00001
BEGIN
  SELECT RAISE(ABORT, 'Payment entries and discounts cannot exceed invoice amount');
END;

CREATE TRIGGER IF NOT EXISTS trg_payment_update_not_over_invoice
BEFORE UPDATE OF invoice_id,amount,discount_amount,payment_status ON payments
WHEN NEW.payment_status IN ('pending','completed')
 AND COALESCE((SELECT SUM(amount+discount_amount) FROM payments
     WHERE invoice_id=NEW.invoice_id AND payment_status IN ('pending','completed') AND id<>OLD.id),0)
     + NEW.amount + NEW.discount_amount
     > COALESCE((SELECT amount FROM invoices WHERE id=NEW.invoice_id),0) + 0.00001
BEGIN
  SELECT RAISE(ABORT, 'Payment entries and discounts cannot exceed invoice amount');
END;

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('payments.assign_receiver','payments','assign_receiver','Select or change the staff member who physically received a payment'),
 ('payments.date.backdate','payments','backdate','Enter a payment with a past payment date'),
 ('payments.discount.apply','payments','discount_apply','Apply or amend an invoice payment discount'),
 ('payments.remarks.edit','payments','remarks_edit','Edit payment remarks and view their change history'),
 ('payments.entry.edit','payments','entry_edit','Edit pending payment amount, date, method, reference and discount');

INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE r.role_key IN ('admin','super_admin') AND p.permission_key IN
 ('payments.assign_receiver','payments.date.backdate','payments.discount.apply','payments.remarks.edit','payments.entry.edit');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE r.role_key='manager' AND p.permission_key IN
 ('payments.assign_receiver','payments.discount.apply','payments.remarks.edit','payments.entry.edit');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE r.role_key='accounts' AND p.permission_key IN
 ('payments.assign_receiver','payments.date.backdate','payments.discount.apply','payments.remarks.edit','payments.entry.edit');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE r.role_key='billing_staff' AND p.permission_key IN
 ('payments.assign_receiver','payments.remarks.edit');

INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE r.role_key IN ('accounts_manager','billing_manager') AND p.permission_key IN
 ('payments.assign_receiver','payments.discount.apply','payments.remarks.edit','payments.entry.edit');

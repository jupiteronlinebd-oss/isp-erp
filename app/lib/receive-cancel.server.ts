import { digestHex, hasPermission, type AuthEnv, type StaffSession } from "./auth.server";
import { installationTenant } from "./installation-identity.server";
import { actorGuard, sourceAccess } from "./invoice-editor.server";

const required = ["customers.view", "billing.view", "payments.view", "payments.approve", "payments.refund"];
export function canCancelReceipt(actor: StaffSession) {
  return ["admin", "super_admin", "manager"].includes(actor.role) && required.every(key => hasPermission(actor, key));
}

// The customer, invoice, payment and cash book must still represent the same
// transaction when the operator confirms it. Never treat a status alone as
// proof that this is an ordinary staff-created receipt.
const baseSnapshot = `json_array(p.id,p.customer_id,p.invoice_id,p.transaction_id,p.reference,p.amount,
  p.discount_amount,p.entry_by,p.received_by,p.approved_by,p.approved_at,p.payment_date,
  i.amount,i.status,i.due_date,i.paid_date,l.id,l.account_id,l.branch_id,l.pop_id,
  (SELECT json_group_array(json_array(other.id,other.amount,other.discount_amount)) FROM
    (SELECT id,amount,discount_amount FROM payments WHERE invoice_id=i.id AND payment_status='completed' ORDER BY id) other))`;
const eligible = `FROM payments p
  JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id
  JOIN customers c ON c.id=i.customer_id
  JOIN finance_ledger_entries l ON l.reference_type='payment' AND l.reference_id=CAST(p.id AS TEXT)
    AND l.direction='in' AND l.entry_type='customer_payment' AND l.currency='BDT'
    AND l.amount=p.amount AND l.created_by=p.approved_by
  JOIN finance_accounts a ON a.id=l.account_id AND a.account_type='cash' AND a.status='active'
    AND a.branch_id IS l.branch_id AND a.pop_id IS l.pop_id
  JOIN staff reviewer ON reviewer.id=? AND reviewer.role=?
  WHERE c.id=? AND c.archived_at IS NULL AND i.archived_at IS NULL
    AND p.payment_status='completed' AND p.payment_method='cash'
    AND p.approved_at IS NOT NULL AND p.approved_by<>p.entry_by AND p.entry_by<>reviewer.id
    AND (p.received_by IS NULL OR p.received_by NOT IN (reviewer.id,p.approved_by))
    AND p.amount>0 AND p.advance_amount=0 AND p.discount_amount>=0
    AND EXISTS(SELECT 1 FROM erp_audit_logs e WHERE e.entity_type='payment' AND e.entity_id=p.transaction_id
      AND e.actor_staff_id=p.entry_by AND e.module='payments' AND e.action='payment.created')
    AND EXISTS(SELECT 1 FROM erp_audit_logs e WHERE e.entity_type='payment' AND e.entity_id=CAST(p.id AS TEXT)
      AND e.actor_staff_id=p.approved_by AND e.module='payments' AND e.action='payment.completed')
    AND (reviewer.role IN ('admin','super_admin') OR EXISTS(
      SELECT 1 FROM staff_branch_scopes s JOIN erp_mikrotik_routers r ON r.branch_id=s.branch_id AND r.is_active=1
        AND (s.pop_id IS NULL OR s.pop_id=r.pop_id)
      LEFT JOIN packages pkg ON pkg.id=c.package_id
      WHERE s.staff_id=reviewer.id AND s.branch_id=l.branch_id AND (s.pop_id IS NULL OR s.pop_id=l.pop_id)
        AND (l.pop_id IS NULL OR l.pop_id=r.pop_id)
        AND r.id=COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(pkg.mikrotik_router_id,0),
          (SELECT d.router_id FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status<>'retired' LIMIT 1))))
    AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries d WHERE d.reference_type='payment'
      AND d.reference_id=CAST(p.id AS TEXT) AND d.direction='out')
    AND NOT EXISTS(SELECT 1 FROM accounting_vouchers v WHERE v.source_entry=l.id)
    AND NOT EXISTS(SELECT 1 FROM collector_cash_handovers h WHERE h.payment_id=p.id)
    AND NOT EXISTS(SELECT 1 FROM wallet_unused_returns r WHERE r.invoice_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM branch_pop_ledger_entries b WHERE b.invoice_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM gateway_transactions g WHERE g.invoice_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM client_pgw_payments g WHERE g.invoice_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM unmatched_payments u WHERE u.assigned_invoice_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM payment_reassignment_requests r WHERE (r.payment_id=p.id
      OR r.source_invoice_id=i.id OR r.target_invoice_id=i.id) AND r.status IN ('pending','approved'))
    AND NOT EXISTS(SELECT 1 FROM payment_settlements s WHERE s.invoice_id=i.id OR s.payment_id=p.id)
    AND NOT EXISTS(SELECT 1 FROM invoice_tariff_settlements t WHERE t.invoice_id=i.id OR t.payment_id=p.id)
    AND NOT EXISTS(SELECT 1 FROM payment_checkout_attempts q WHERE q.invoice_id=i.id AND q.status NOT IN ('failed','expired','cancelled'))
    AND NOT EXISTS(SELECT 1 FROM payments x WHERE x.invoice_id=i.id AND (
      lower(x.payment_status)='pending' OR (lower(x.payment_status)='completed' AND
        (x.customer_id<>c.id OR x.payment_status<>'completed' OR x.advance_amount<>0 OR x.amount<=0
        OR x.discount_amount<0 OR ABS(x.amount*100-ROUND(x.amount*100))>=0.00001
        OR ABS(x.discount_amount*100-ROUND(x.discount_amount*100))>=0.00001))))
    AND i.amount>0 AND ABS(i.amount*100-ROUND(i.amount*100))<0.00001
    AND i.status=(SELECT CASE WHEN SUM(ROUND((x.amount+x.discount_amount)*100))=ROUND(i.amount*100)
      THEN 'paid' WHEN SUM(ROUND((x.amount+x.discount_amount)*100))<ROUND(i.amount*100) THEN 'partial' END
      FROM payments x WHERE x.invoice_id=i.id AND x.payment_status='completed')`;


const paidCents = `(SELECT COALESCE(SUM(ROUND((x.amount+x.discount_amount)*100)),0)
  FROM payments x WHERE x.invoice_id=i.id AND x.payment_status='completed')`;
const reversalObjects = `SELECT type,name,tbl_name FROM sqlite_master WHERE name IN
  ('daily_collection_reversals','daily_collection_reverse_posted','customer_advance_ledger')`;
const triggerInstalled = `EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger'
  AND name='daily_collection_reverse_posted' AND tbl_name='daily_collection_reversals')`;

async function cancellationGuard(env: AuthEnv, actor: StaffSession, started: number, customerId: number) {
  const [tenant, access, schema, paymentSchema, objects] = await Promise.all([installationTenant(env), sourceAccess(env.DB, actor),
    env.DB.prepare("PRAGMA table_info(invoices)").all<{name:string}>(),
    env.DB.prepare("PRAGMA table_info(payments)").all<{name:string}>(),
    env.DB.prepare(reversalObjects).all<{type:string;name:string;tbl_name:string}>()]);
  const columns = new Set(schema.results.map(column => column.name));
  const balances = columns.has("paid_amount") && columns.has("due_amount");
  if (columns.has("paid_amount") !== columns.has("due_amount")) return null;
  const applied = paymentSchema.results.some(column => column.name === "applied_amount");
  // A partially installed or removed Daily Collection workflow must never
  // silently fall back to a direct ledger write. Recheck inside the batch.
  const native = objects.results.some(o => o.type==="trigger" && o.name==="daily_collection_reverse_posted" && o.tbl_name==="daily_collection_reversals");
  if (native ? !applied || !balances || !columns.has("advance_applied") ||
      !objects.results.some(o => o.type==="table" && o.name==="customer_advance_ledger") :
      applied || objects.results.length>0) return null;
  const snapshot = `json_array(${baseSnapshot},${balances ? "i.paid_amount,i.due_amount" : "NULL,NULL"},
    ${native ? "1,p.applied_amount" : "0,NULL"})`;
  // Older rows have empty balance caches. Populated balances must exactly
  // agree with settled cash and discounts, including every partial payment.
  const allocation = ["advance_applied","discount"].filter(column => columns.has(column))
    .map(column => ` AND COALESCE(i.${column},0)=0`).join("") +
    (columns.has("payment_method") ? " AND COALESCE(trim(i.payment_method),'')=''" : "") +
    (balances ? ` AND ((COALESCE(i.paid_amount,0)=0 AND COALESCE(i.due_amount,0)=0)
      OR (ABS(i.paid_amount*100-${paidCents})<0.00001 AND ABS((i.paid_amount+i.due_amount-i.amount)*100)<0.00001))` : "") +
    (native ? ` AND ${triggerInstalled}
      AND NOT EXISTS(SELECT 1 FROM daily_collection_reversals WHERE payment_id=p.id)
      AND NOT EXISTS(SELECT 1 FROM customer_advance_ledger WHERE reference_type='payment' AND reference_id=CAST(p.id AS TEXT))
      AND NOT EXISTS(SELECT 1 FROM payments x WHERE x.invoice_id=i.id AND x.payment_status='completed'
        AND x.applied_amount IS NOT NULL AND x.applied_amount<>x.amount)` :
      ` AND NOT EXISTS(${reversalObjects})`);
  if (!access.allowed) return null;
  const check = actorGuard(actor, started, [...required, ...access.permissions]);
  const managed = env.PAYMENT_POLICY_MODE === "central_managed";
  const sql = eligible + allocation + ` AND ${check.sql} AND ${access.condition}
    AND (reviewer.role IN ('admin','super_admin') OR NOT EXISTS(
      SELECT 1 FROM staff_role_assignments sr JOIN roles role ON role.id=sr.role_id
      WHERE sr.staff_id=reviewer.id AND role.is_active<>1))` +
    (managed ? " AND (SELECT COUNT(*) FROM tenant_installation_state)=1 AND (SELECT tenant_id FROM tenant_installation_state)=?" : "");
  return { sql, tenant, native, balances, snapshot, args: [actor.staffId, actor.role, customerId, ...check.values, ...access.values, ...(managed ? [tenant] : [])] };
}

// Optional history controls fail closed if an installation lacks any of the
// reconciliation tables. Missing controls never hide the customer's receipts.
type ShownReceipt = { id:number; invoice_id:number; amount:number; discount_amount:number; payment_status:string };
export async function receiptCancellationOptions(env: AuthEnv, actor: StaffSession, customerId: number, from: string | null, to: string | null, shown: ShownReceipt[]) {
  if (!canCancelReceipt(actor) || !shown.some(p => p.payment_status==="completed")) return {};
  const guard = await cancellationGuard(env, actor, Date.now(), customerId);
  if (!guard) return {};
  const rows = await env.DB.prepare(`SELECT p.id,p.invoice_id,p.amount,p.discount_amount,${guard.snapshot} AS evidence ${guard.sql}
    AND (? IS NULL OR date(p.payment_date)>=?) AND (? IS NULL OR date(p.payment_date)<=?)
    ORDER BY p.payment_date DESC,p.id DESC LIMIT 500`).bind(...guard.args, from, from, to, to).all<{id:number;invoice_id:number;amount:number;discount_amount:number;evidence:string}>();
  const shownById = new Map(shown.map(item => [item.id, item]));
  // A concurrent correction between reading the profile and checking eligibility
  // must not give the displayed amount a snapshot for a different allocation.
  const matched = rows.results.filter(row => {
    const item = shownById.get(row.id);
    return item?.payment_status==="completed" && item.invoice_id===row.invoice_id &&
      item.amount===row.amount && item.discount_amount===row.discount_amount;
  });
  return Object.fromEntries(await Promise.all(matched.map(async row => [row.id, await digestHex(row.evidence)] as const)));
}

type ConfirmedReceipt = { customer_id: number; invoice_id: number; payment_id: number; expected_snapshot: string; reason: string };
export async function cancelReceipt(env: AuthEnv, actor: StaffSession, started: number, input: ConfirmedReceipt) {
  if (!canCancelReceipt(actor)) return false;
  const db = env.DB;
  const guard = await cancellationGuard(env, actor, started, input.customer_id);
  if (!guard) return false;
  const where = guard.sql + " AND p.id=? AND i.id=?";
  const args = [...guard.args, input.payment_id, input.invoice_id];
  const before = await db.prepare(`SELECT ${guard.snapshot} AS evidence,p.amount,p.discount_amount,p.approved_by,
    p.entry_by,p.received_by,l.id AS ledger_id,l.account_id,l.branch_id,l.pop_id,
    i.amount AS invoice_amount,i.status AS invoice_status,${paidCents} AS paid_cents
    ${guard.balances ? ",i.paid_amount,i.due_amount" : ""}
    ${where}`).bind(...args).first<{ evidence:string; ledger_id:number; account_id:number; branch_id:number|null; pop_id:number|null;
      amount:number; discount_amount:number; paid_cents:number; paid_amount?:number|null; due_amount?:number|null;
      invoice_amount:number; invoice_status:string; approved_by:number; entry_by:number; received_by:number|null }>();
  if (!before || await digestHex(before.evidence) !== input.expected_snapshot) return false;
  const { evidence, paid_cents, ...prior } = before;
  const ids = { customer_id:input.customer_id, invoice_id:input.invoice_id, payment_id:input.payment_id };
  const paid = (paid_cents - Math.round((before.amount + before.discount_amount)*100))/100;
  const due = (Math.round(before.invoice_amount*100) - Math.round(paid*100))/100;
  const nextStatus = `CASE WHEN ?>0 THEN 'partial'
    WHEN date(due_date)<date('now','+6 hours') THEN 'overdue' ELSE 'unpaid' END`;
  // On a Daily Collection installation this single insert is the only posting.
  // Its trigger debits the original cash account, restores the invoice, retains
  // the original receipt, and writes the standard payment.reversed audit.
  const post = guard.native ? [
    db.prepare(`INSERT INTO daily_collection_reversals(payment_id,reason,actor_id)
      SELECT p.id,?,reviewer.id ${where} AND ${guard.snapshot}=?`).bind(input.reason,...args,evidence)
  ] : [
    // Fresh installations without the Daily Collection tables or allocation
    // schema still use the shipped ledger constraints and one atomic batch.
    db.prepare(`UPDATE payments SET payment_status='reversed'
      WHERE id IN (SELECT p.id ${where} AND ${guard.snapshot}=?)`).bind(...args, evidence),
    db.prepare(`INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by,branch_id,pop_id)
      SELECT ?,'out',?,'BDT','customer_payment_reversal','payment',?,'Receive Cancel',?,?,? WHERE changes()=1`)
      .bind(before.account_id, before.amount, String(input.payment_id), actor.staffId, before.branch_id, before.pop_id),
    db.prepare(`UPDATE invoices SET paid_date=NULL,status=${nextStatus}
      ${guard.balances ? ",paid_amount=?,due_amount=?" : ""}
      WHERE id=? AND customer_id=? AND changes()=1`).bind(paid,...(guard.balances ? [paid,due] : []),input.invoice_id,input.customer_id)
  ];
  const results = await db.batch([
    ...post,
    // A stale request posts nothing. On a write the required history payment_id
    // must resolve to the exact debit and updated invoice or NOT NULL aborts
    // the batch, including the trigger's writes.
    db.prepare(`INSERT INTO payment_change_history(payment_id,field_name,old_value,new_value,changed_by)
      SELECT (SELECT p.id FROM payments p JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id
        JOIN finance_ledger_entries d ON d.reference_type='payment' AND d.reference_id=CAST(p.id AS TEXT)
        WHERE p.id=? AND i.id=? AND i.customer_id=? AND p.payment_status='reversed' AND p.amount=?
        AND d.direction='out' AND d.entry_type='customer_payment_reversal' AND d.currency='BDT' AND d.amount=p.amount
        AND d.account_id=? AND d.branch_id IS ? AND d.pop_id IS ? AND d.created_by=?
        AND i.paid_date IS NULL AND i.status=${nextStatus}
        ${guard.balances ? "AND ABS(i.paid_amount-?)<0.0000001 AND ABS(i.due_amount-?)<0.0000001" : ""}
        ${guard.native ? `AND EXISTS(SELECT 1 FROM erp_audit_logs e WHERE e.entity_type='payment' AND e.action='payment.reversed'
          AND e.module='payments' AND e.entity_id=CAST(p.id AS TEXT) AND e.actor_staff_id=d.created_by)` : ""}),
        'payment_status','completed','reversed',? WHERE changes()=1`)
      .bind(input.payment_id,input.invoice_id,input.customer_id,before.amount,before.account_id,before.branch_id,before.pop_id,
        actor.staffId,paid,...(guard.balances ? [paid,due] : []),actor.staffId),
    db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
      SELECT ?,'payment.receipt.cancelled','payments','payment',?,?,
        json_object('tenant',?,'payment_status','reversed','invoice_id',?,'invoice_status',status,'paid_amount',?,'due_amount',?,'reason',?)
        FROM invoices WHERE id=? AND changes()=1`)
      .bind(actor.staffId, String(input.payment_id), JSON.stringify({ ...ids, ...prior, payment_status:"completed" }),
        guard.tenant, input.invoice_id, paid, due, input.reason, input.invoice_id)
  ]);
  return results.length === post.length+2 && results.every(row => row.meta.changes > 0);
}

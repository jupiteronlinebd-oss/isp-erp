/** Shared invoice projections for the existing payment/approval batches.
 * This module never posts payments, reserves references or repairs old rows.
 * Call schema setup only after authorization and before an admitted write.
 */
export type InvoiceAccountingCapabilities = Readonly<{
  appliedAmount: boolean;
  advanceAmount: boolean;
}>;

export type InvoiceAccountingIssue =
  | "invalid_invoice_amount"
  | "invalid_paid_cache"
  | "invalid_allocation"
  | "unexplained_opening_balance"
  | "legacy_paid_without_allocation"
  | "over_reserved_invoice";

export class InvoiceAccountingError extends Error {
  readonly status: number;
  constructor(message: string, status = 409) { super(message); this.status = status; }
}

const schemaPending = new WeakMap<D1Database, Promise<InvoiceAccountingCapabilities>>();
const requiredInvoiceColumns = {
  paid_amount: "REAL NOT NULL DEFAULT 0",
  due_amount: "REAL NOT NULL DEFAULT 0",
} as const;

async function columnNames(db: D1Database, table: "invoices" | "payments") {
  const { results } = await db.prepare("PRAGMA table_info(" + table + ")").all<{name: string}>();
  if (!results?.length) throw new InvoiceAccountingError("Payment accounting schema is unavailable", 503);
  return new Set(results.map(column => column.name.toLowerCase()));
}

async function prepareSchema(db: D1Database): Promise<InvoiceAccountingCapabilities> {
  const [invoices, payments] = await Promise.all([columnNames(db, "invoices"), columnNames(db, "payments")]);
  for (const [name, definition] of Object.entries(requiredInvoiceColumns)) {
    if (invoices.has(name)) continue;
    try {
      await db.prepare("ALTER TABLE invoices ADD COLUMN " + name + " " + definition).run();
    } catch (error) {
      // Another isolate may have added this exact column. An unrelated D1
      // failure must still abort; do not cache failed preparation.
      if (!new RegExp("duplicate column name:\\s*" + name + "\\b", "i").test(String(error))
        || !(await columnNames(db, "invoices")).has(name)) throw error;
    }
  }
  const present = await columnNames(db, "invoices");
  if (Object.keys(requiredInvoiceColumns).some(name => !present.has(name)))
    throw new InvoiceAccountingError("Invoice total columns are unavailable", 503);
  return Object.freeze({ appliedAmount: payments.has("applied_amount"), advanceAmount: payments.has("advance_amount") });
}

/** Add only missing required cache columns; never backfill financial data.
 * Optional applied_amount remains a compatibility field, not a balance source.
 * The cache is per D1 binding and unsuccessful setup can be retried.
 */
export function ensureInvoiceAccountingSchema(db: D1Database): Promise<InvoiceAccountingCapabilities> {
  let pending = schemaPending.get(db);
  if (!pending) {
    pending = prepareSchema(db).catch(error => { schemaPending.delete(db); throw error; });
    schemaPending.set(db, pending);
  }
  return pending;
}

function validMoney(expression: string) {
  return "(typeof(" + expression + ") IN ('integer','real') AND " + expression + " BETWEEN 0 AND 100000000"
    + " AND ABS(" + expression + "*100-ROUND(" + expression + "*100))<0.00001)";
}

/** SQL fragments only. The guard must be evaluated BEFORE an incoming insert,
 * approval or reassignment, not after it has increased/reduced recorded cash.
 * assignments/statusSql/paidDateSql project AFTER the exact successful change
 * in that same caller-owned D1 batch. Authorization and transition predicates
 * remain the caller's responsibility.
 */
export function invoiceAccountingSql(alias: string, capabilities: InvoiceAccountingCapabilities, newIssuedMinor?: number) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias) || alias.toLowerCase() === "payment_accounting_row")
    throw new Error("Invalid invoice accounting SQL alias");
  if (newIssuedMinor !== undefined && (!Number.isSafeInteger(newIssuedMinor) || newIssuedMinor < 0 || newIssuedMinor > 10_000_000_000))
    throw new Error("Invalid invoice accounting projection amount");
  const row = "payment_accounting_row", invoice = alias + ".";
  const allocated = (statuses: string, expression: string) =>
    "(SELECT COALESCE(SUM(CAST(ROUND(" + expression + "*100) AS INTEGER)),0) FROM payments " + row
    + " WHERE " + row + ".invoice_id=" + invoice + "id AND " + row + ".customer_id=" + invoice + "customer_id"
    + " AND " + row + ".payment_status IN (" + statuses + "))";
  const cashMinor = allocated("'completed'", row + ".amount");
  const discountMinor = allocated("'completed'", "COALESCE(" + row + ".discount_amount,0)");
  const settledMinor = "(" + cashMinor + "+" + discountMinor + ")";
  const pendingMinor = "(" + allocated("'pending'", row + ".amount") + "+"
    + allocated("'pending'", "COALESCE(" + row + ".discount_amount,0)") + ")";
  const reservedMinor = "(" + settledMinor + "+" + pendingMinor + ")";
  const storedIssuedMinor = "CAST(ROUND(" + invoice + "amount*100) AS INTEGER)";
  // An amount editor may project its validated new amount in the same UPDATE.
  // Its pre-transition guard still validates the OLD invoice, and the caller
  // must retain its separate new-amount >= reserved-allocation check.
  const issuedMinor = newIssuedMinor === undefined ? storedIssuedMinor : String(newIssuedMinor);
  const paidCacheMinor = "CAST(ROUND(COALESCE(" + invoice + "paid_amount,0)*100) AS INTEGER)";
  const dueMinor = "MAX(0," + issuedMinor + "-" + settledMinor + ")";
  const validAllocation = row + ".customer_id IS " + invoice + "customer_id AND " + validMoney(row + ".amount")
    + " AND " + validMoney("COALESCE(" + row + ".discount_amount,0)")
    + (capabilities.advanceAmount ? " AND " + validMoney("COALESCE(" + row + ".advance_amount,0)") : "");
  const invalidAllocation = "EXISTS(SELECT 1 FROM payments " + row + " WHERE " + row + ".invoice_id=" + invoice + "id"
    + " AND lower(trim(" + row + ".payment_status)) IN ('completed','pending') AND ("
    + row + ".payment_status COLLATE BINARY NOT IN ('completed','pending') OR COALESCE((" + validAllocation + "),0)=0))";
  const issueSql = "CASE WHEN COALESCE(" + validMoney(invoice + "amount") + ",0)=0 THEN 'invalid_invoice_amount'"
    + " WHEN COALESCE(" + validMoney("COALESCE(" + invoice + "paid_amount,0)") + ",0)=0 THEN 'invalid_paid_cache'"
    + " WHEN " + invalidAllocation + " THEN 'invalid_allocation'"
    + " WHEN " + paidCacheMinor + ">" + cashMinor + " THEN 'unexplained_opening_balance'"
    + " WHEN lower(" + invoice + "status)='paid' AND " + settledMinor + "<" + storedIssuedMinor + " THEN 'legacy_paid_without_allocation'"
    + " WHEN " + reservedMinor + ">" + storedIssuedMinor + " THEN 'over_reserved_invoice' ELSE NULL END";
  const statusSql = "CASE WHEN " + settledMinor + ">=" + issuedMinor + " THEN 'paid' WHEN " + settledMinor + ">0 THEN 'partial' ELSE 'unpaid' END";
  const paidDateSql = "CASE WHEN " + settledMinor + ">=" + issuedMinor + " THEN datetime('now') ELSE NULL END";
  return {
    cashMinor, discountMinor, settledMinor, pendingMinor, reservedMinor, issuedMinor, dueMinor,
    guard: "(" + issueSql + " IS NULL)", issueSql, statusSql, paidDateSql,
    assignments: "paid_amount=" + cashMinor + "/100.0,due_amount=" + dueMinor + "/100.0",
  };
}

export type InvoiceAccountingSnapshot = {
  invoiceId: number;
  customerId: number;
  status: string;
  issuedMinor: number;
  cashMinor: number;
  discountMinor: number;
  pendingMinor: number;
  reservedMinor: number;
  dueMinor: number;
  issue: InvoiceAccountingIssue | null;
  ready: boolean;
};

/** Read only; callers must use an authorized, isolated business DB and check
 * their existing invoice/customer scope. A successful preflight never replaces
 * repeating the guard at the financial batch's transition boundary.
 */
export async function readInvoiceAccounting(
  db: D1Database, invoiceId: number, customerId: number, capabilities: InvoiceAccountingCapabilities,
): Promise<InvoiceAccountingSnapshot | null> {
  if (![invoiceId, customerId].every(id => Number.isSafeInteger(id) && id > 0))
    throw new InvoiceAccountingError("Invalid invoice accounting identity", 400);
  const projection = invoiceAccountingSql("i", capabilities);
  const result = await db.prepare("SELECT i.id AS invoiceId,i.customer_id AS customerId,i.status,"
    + projection.issuedMinor + " AS issuedMinor," + projection.cashMinor + " AS cashMinor,"
    + projection.discountMinor + " AS discountMinor," + projection.pendingMinor + " AS pendingMinor,"
    + projection.reservedMinor + " AS reservedMinor," + projection.dueMinor + " AS dueMinor,"
    + projection.issueSql + " AS issue FROM invoices i WHERE i.id=? AND i.customer_id=?")
    .bind(invoiceId, customerId).first<Omit<InvoiceAccountingSnapshot, "ready">>();
  return result ? { ...result, ready: result.issue === null } : null;
}

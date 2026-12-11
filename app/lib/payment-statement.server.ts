import { hasPermission, isSameOrigin, type StaffSession } from "./auth.server";
import { paymentBranchScope } from "./payment-settings-access.server";
import {
  paymentPortalTenant,
  readPaymentPolicy,
  permitsGateway,
  type PaymentPolicyEnv,
} from "./payment-tenant-policy.server";
import { resolvePaybillCustomerCode } from "./payment-settlement.server";
import {
  parsePaymentStatement,
  planStatementAllocation,
  statementReferenceHints,
  statementPageSize,
  type StatementRow,
  type StatementInvoice,
} from "./payment-statement";

const json = (status: number, body: object) =>
  Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });

// An imported statement has no independently verified Branch/POP owner.
// Only existing installation-wide payment administrators may inspect it.
export async function canPreviewPaymentStatement(
  env: PaymentPolicyEnv,
  staff: StaffSession,
) {
  if (
    !paymentPortalTenant(env) ||
    !hasPermission(staff, "payments.unmatched.view") ||
    !hasPermission(staff, "payments.create") ||
    !["admin", "super_admin"].includes(staff.role)
  )
    return false;
  return (await paymentBranchScope(env, staff)) === null;
}

export async function boundedStatementRequest(
  request: Request,
): Promise<Record<string, unknown> | null> {
  if (!request.body) return null;
  const maximum = 262144,
    reader = request.body.getReader(),
    bytes = new Uint8Array(maximum);
  let length = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      if (length + item.value.byteLength > maximum) {
        void reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(item.value, length);
      length += item.value.byteLength;
    }
    const value: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        bytes.subarray(0, length),
      ),
    );
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export type StatementPreviewRow = {
  rowNumber: number;
  row: StatementRow | null;
  status:
    | "invalid"
    | "duplicate_file"
    | "duplicate_recorded"
    | "gateway_denied"
    | "exact_reference"
    | "reference_review"
    | "phone_review"
    | "unmatched"
    | "ambiguous_reference";
  errors: string[];
  customerId?: number;
  customerCode?: string;
  hint?: string;
  allocation?: ReturnType<typeof planStatementAllocation>;
  allocationUnavailable?: boolean;
};
export type StatementPreview = {
  mode: "preview_only";
  verified: false;
  page: number;
  pages: number;
  pageSize: number;
  totalRows: number;
  rows: StatementPreviewRow[];
  message: string;
};

export async function previewPaymentStatement(
  env: PaymentPolicyEnv,
  staff: StaffSession,
  request: Request,
  input: Record<string, unknown>,
) {
  if (!isSameOrigin(request))
    return json(403, {
      success: false,
      error: "Same-origin request required.",
    });
  try {
    if (!(await canPreviewPaymentStatement(env, staff)))
      return json(403, {
        success: false,
        error: "Installation-wide payment review permission required.",
      });
  } catch {
    return json(503, {
      success: false,
      error: "Payment review access is unavailable.",
    });
  }
  if (
    typeof input.csv !== "string" ||
    (input.page !== undefined &&
      (!Number.isSafeInteger(input.page) || Number(input.page) < 1))
  )
    return json(400, {
      success: false,
      error: "CSV text and a valid page are required.",
    });
  let records: ReturnType<typeof parsePaymentStatement>;
  try {
    records = parsePaymentStatement(input.csv);
  } catch (e) {
    return json(400, {
      success: false,
      error: e instanceof Error ? e.message : "Invalid statement CSV.",
    });
  }
  const pages = Math.max(1, Math.ceil(records.length / statementPageSize)),
    page = Number(input.page ?? 1);
  if (page > pages)
    return json(400, {
      success: false,
      error: "Statement page is out of range.",
    });
  try {
    const policy = await readPaymentPolicy(env),
      db = env.DB;
    const counts = new Map<string, number>();
    for (const record of records) {
      if (record.row) {
        const key = record.row.transactionId.toLowerCase();
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    const selected = records.slice(
      (page - 1) * statementPageSize,
      page * statementPageSize,
    );
    const keys = selected.flatMap((record) =>
      record.row &&
      permitsGateway(
        policy,
        record.row.channel === "BKASH_WEBHOOK"
          ? "merchant_webhook"
          : record.row.channel,
      )
        ? [record.row.transactionId.toLowerCase()]
        : [],
    );
    const duplicateIds = new Set<string>();
    if (keys.length) {
      const slots = keys.map(() => "?").join(",");
      // Query all durable reference sources in one bounded read. No reservations,
      // payment rows, provider orders, invoices, or customer records are written.
      const known = await db
        .prepare(
          `SELECT normalized_reference AS reference FROM payment_reference_registry WHERE normalized_reference IN (${slots})
    UNION SELECT lower(trim(transaction_id)) FROM payments WHERE lower(trim(transaction_id)) IN (${slots})
    UNION SELECT lower(trim(reference)) FROM payments WHERE lower(trim(reference)) IN (${slots})
    UNION SELECT lower(trim(transaction_reference)) FROM unmatched_payments WHERE lower(trim(transaction_reference)) IN (${slots})
    UNION SELECT lower(trim(provider_transaction_id)) FROM payment_checkout_attempts WHERE lower(trim(provider_transaction_id)) IN (${slots})`,
        )
        .bind(...keys, ...keys, ...keys, ...keys, ...keys)
        .all<{ reference: string }>();
      for (const item of known.results) duplicateIds.add(item.reference);
    }
    const rows: StatementPreviewRow[] = [];
    for (const record of selected) {
      const row = record.row,
        result: StatementPreviewRow = { ...record, status: "invalid" };
      rows.push(result);
      if (!row) continue;
      if (
        !permitsGateway(
          policy,
          row.channel === "BKASH_WEBHOOK" ? "merchant_webhook" : row.channel,
        )
      ) {
        result.status = "gateway_denied";
        continue;
      }
      if ((counts.get(row.transactionId.toLowerCase()) ?? 0) > 1) {
        result.status = "duplicate_file";
        continue;
      }
      if (duplicateIds.has(row.transactionId.toLowerCase())) {
        result.status = "duplicate_recorded";
        continue;
      }
      result.status = "unmatched";
      let customer: { customerId: number; customerCode: string } | undefined;
      if (row.reference) {
        const exact = await resolvePaybillCustomerCode(
          db,
          row.reference,
          "reference",
        );
        if (exact.matched) {
          customer = exact;
          result.status = "exact_reference";
        } else if (exact.reason === "ambiguous_code")
          result.status = "ambiguous_reference";
        else {
          const hints = statementReferenceHints(row.reference);
          if (hints.length > 1) result.status = "ambiguous_reference";
          else if (hints.length === 1) {
            // The strict resolver hides archived owners. Do not reinterpret their
            // reserved literal code as a different account's extracted numeric hint.
            const reserved = await db
              .prepare(
                `SELECT 1 AS owned FROM customers WHERE trim(client_code)=? COLLATE NOCASE OR trim(username)=? COLLATE NOCASE
       UNION ALL SELECT 1 FROM legacy_client_codes WHERE client_code=? COLLATE NOCASE LIMIT 1`,
              )
              .bind(row.reference, row.reference, row.reference)
              .first<{ owned: number }>();
            if (reserved) continue;
            const hint = hints[0],
              suggestion = await resolvePaybillCustomerCode(
                db,
                hint.code,
                "reference",
              );
            if (suggestion.matched) {
              customer = suggestion;
              result.status = "reference_review";
              result.hint = hint.code;
            } else if (suggestion.reason === "ambiguous_code")
              result.status = "ambiguous_reference";
          }
        }
        // An explicit unknown/archived reference never redirects to the payer's
        // account. A third party can pay someone else's bill from their wallet.
      } else if (row.payerPhone) {
        const suggestion = await resolvePaybillCustomerCode(
          db,
          row.payerPhone,
          "phone",
        );
        if (suggestion.matched) {
          customer = suggestion;
          result.status = "phone_review";
        } else if (suggestion.reason === "ambiguous_code")
          result.status = "ambiguous_reference";
      }
      if (!customer) continue;
      result.customerId = customer.customerId;
      result.customerCode = customer.customerCode;
      const invoices = await db
        .prepare(
          `SELECT i.id AS invoiceId,i.invoice_number AS invoiceNumber,
    MAX(0,CAST(ROUND((i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p
     WHERE p.invoice_id=i.id AND p.customer_id=i.customer_id AND p.payment_status IN ('pending','completed')),0))*100) AS INTEGER)) AS outstandingMinor
    FROM invoices i JOIN customers c ON c.id=i.customer_id
    WHERE i.customer_id=? AND i.archived_at IS NULL AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue')
    ORDER BY COALESCE(NULLIF(i.due_date,''),NULLIF(i.issue_date,''),'9999-12-31'),i.id LIMIT 101`,
        )
        .bind(customer.customerId)
        .all<StatementInvoice>();
      if (invoices.results.length > 100) result.allocationUnavailable = true;
      else
        result.allocation = planStatementAllocation(
          row.amountMinor,
          invoices.results,
        );
    }
    const preview: StatementPreview = {
      mode: "preview_only",
      verified: false,
      page,
      pages,
      pageSize: statementPageSize,
      totalRows: records.length,
      rows,
      message:
        "Statement preview only. Verify each receipt before using the existing payment entry and approval workflow. No money has been posted. Each row previews current invoice balances independently. Other rows in this file do not reserve amounts.",
    };
    return json(200, { success: true, preview });
  } catch {
    return json(503, {
      success: false,
      error:
        "Statement reconciliation is unavailable. No payment was recorded.",
    });
  }
}

import type { StaffSession } from "./auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";

/** Enrich only the authorized list page. Count entries, never add them to paid
 * amounts. The invoice month (not the day the cash arrived) scopes Billing. */
export async function loadPendingCollections(db: D1Database, actor: StaffSession,
  rows: {id: number; pending_collection_count?: number}[], period?: string) {
  const admin = actor.role === "admin" || actor.role === "super_admin";
  for (let offset = 0; offset < rows.length; offset += 90) {
    const page = rows.slice(offset, offset + 90);
    const result = await db.prepare(`SELECT p.customer_id, COUNT(*) AS entries
      FROM payments p JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id
      JOIN customers c ON c.id=p.customer_id
      WHERE c.id IN (${page.map(() => "?").join(",")}) AND c.archived_at IS NULL
        AND i.archived_at IS NULL AND i.status IN ('paid','partial','unpaid','overdue')
        AND lower(p.payment_status)='pending'
        ${admin ? "" : "AND " + STAFF_CUSTOMER_SCOPE_SQL}
        ${period ? "AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=?" : ""}
      GROUP BY p.customer_id`)
      .bind(...page.map(row => row.id), ...(admin ? [] : [actor.staffId]), ...(period ? [period] : []))
      .all<{customer_id:number; entries:number}>();
    const counts = new Map(result.results.map(row => [row.customer_id, row.entries]));
    for (const row of page) row.pending_collection_count = counts.get(row.id) || 0;
  }
}

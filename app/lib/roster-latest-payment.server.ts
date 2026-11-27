import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";

type Receipt={customer_id:number;payment_method:string|null;payment_date:string|null};

// Call only after payment and Payment Date permissions are checked. This is
// the latest eligible completed receipt; Billing List has its own month scope.
export async function loadLatestRosterPayments(db:D1Database,ids:number[],scope:{staffId:number;allBranches:boolean}){
  if(!ids.length)return new Map<number,Receipt>();
  const visibility=scope.allBranches?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL;
  const result=await db.prepare(`SELECT customer_id,payment_method,payment_date FROM (
    SELECT py.customer_id,py.payment_method,py.payment_date,
      ROW_NUMBER() OVER(PARTITION BY py.customer_id ORDER BY py.payment_date DESC,py.id DESC) receipt_rank
    FROM json_each(?) row_ids JOIN customers c ON c.id=CAST(row_ids.value AS INTEGER)
    JOIN payments py ON py.customer_id=c.id JOIN invoices i ON i.id=py.invoice_id AND i.customer_id=c.id
    WHERE c.archived_at IS NULL${visibility}
      AND i.archived_at IS NULL AND i.status IN ('paid','unpaid','partial','overdue') AND lower(py.payment_status)='completed'
  ) WHERE receipt_rank=1`).bind(JSON.stringify(ids),...(scope.allBranches?[]:[scope.staffId])).all<Receipt>();
  return new Map((result.results||[]).map(row=>[Number(row.customer_id),row]));
}

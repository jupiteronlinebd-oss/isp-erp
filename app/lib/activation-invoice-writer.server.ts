import { ACTIVE_BILLING_CUSTOMER_SQL } from "./billing-eligibility";
import { firstBill, followingBill } from "./activation-invoice-plan";
import { effectiveBillingDay } from "./invoice-generation-calendar";
type Plan = ReturnType<typeof firstBill>;
type CustomerRate = {id:number|null; package_id:number|null; monthly_bill:number};
type Notifications = {sms:boolean; email:boolean};
type FollowRow=CustomerRate & {id:number;invoice_id:number;end_date:string;recurring_day:number};
const eligible=`${ACTIVE_BILLING_CUSTOMER_SQL} AND round(c.monthly_bill,2)>0`;
const schemaSQL="SELECT 1 FROM sqlite_master WHERE type='table' AND name='activation_invoice_coverage'";
export async function activationInvoiceSchemaReady(db:D1Database){
  return Boolean(await db.prepare(schemaSQL).first());
}
export async function combinedActivationSchemaReady(db:D1Database){
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='activation_invoice_combined'").first());
}
// Existing invoices without recorded service dates cannot safely be included
// in a two-cycle opening bill. Do not infer them from due dates or payments.
const unresolvedCoverage=(customer:string)=>`SELECT 1 FROM invoices old_invoice
  WHERE old_invoice.customer_id=${customer} AND old_invoice.archived_at IS NULL
  AND lower(coalesce(old_invoice.status,''))<>'cancelled'
  AND NOT EXISTS (SELECT 1 FROM activation_invoice_coverage previous WHERE previous.invoice_id=old_invoice.id)`;
export async function combinedActivationCoverageKnown(db:D1Database,id:number){
  return !await db.prepare(unresolvedCoverage("?")+" LIMIT 1").bind(id).first();
}
function dueDateFor(day:string,configured:number){
  const [year,month,date]=day.split("-").map(Number);
  let target=effectiveBillingDay(year,month,configured);
  if(target>=date)return day.slice(0,8)+String(target).padStart(2,"0");
  const next=new Date(Date.UTC(year,month,1));
  target=effectiveBillingDay(next.getUTCFullYear(),next.getUTCMonth()+1,configured);
  return next.toISOString().slice(0,8)+String(target).padStart(2,"0");
}
// Both items are in the same D1 batch. The INSERT rechecks the authorized caller's
// reviewed customer/rate and the exact prior coverage. No legacy invoice is edited.
export function activationInvoiceStatements(db:D1Database,customer:CustomerRate,plan:Plan,dueDay:number,notifications:Notifications,previousId:number|null, requireWrite=false, newClientRequestId:string|null=null,requirePreviousWrite=true) {
  const number="JBD-"+plan.start.slice(0,7).replace("-","")+"-"+crypto.randomUUID().toUpperCase();
  // Reject unclassified old invoices rather than infer coverage from payment date.
  // If an unrelated legacy bill touches a service month, require reconciliation.
  const initialLabel = plan.firstChoice === "partial" ? "First bill (Partial). " :
    plan.firstChoice === "full" ? "First bill (Full). " :
    plan.firstChoice === "custom" ? "First bill (Custom). " :
    plan.firstChoice === "partial_full" ? "First bill (Partial + Full). " : "";
  const invoice=db.prepare(`
    INSERT INTO invoices(invoice_number,customer_id,package_id,amount,status,issue_date,due_date,notes,billing_period)
    SELECT ?,c.id,c.package_id,?,'unpaid',?,?,?,NULL FROM customers c
    WHERE ${newClientRequestId!==null?"c.id=(SELECT customer_id FROM activation_invoice_request WHERE request_id=?)":"c.id=?"} AND c.package_id IS ? AND CAST(round(c.monthly_bill*100) AS INTEGER)=? AND ${eligible}
      AND EXISTS (SELECT 1 FROM monthly_billing_settings WHERE id=1 AND enabled=1)
      AND NOT EXISTS (SELECT 1 FROM activation_invoice_review_stop stopped WHERE stopped.customer_id=c.id)
      AND (?=0 OR changes()=1)
      AND ((SELECT p.invoice_id FROM activation_invoice_coverage p
        WHERE p.customer_id=c.id ORDER BY p.end_date DESC LIMIT 1) IS ?)
      AND NOT EXISTS (SELECT 1 FROM invoices legacy
        WHERE legacy.customer_id=c.id
          AND coalesce(legacy.billing_period,substr(legacy.issue_date,1,7)) BETWEEN ? AND ?
          AND NOT EXISTS (SELECT 1 FROM activation_invoice_coverage x WHERE x.invoice_id=legacy.id))
      ${plan.breakdown?`AND NOT EXISTS (${unresolvedCoverage("c.id")})`:""}`)
    .bind(number,plan.poisha/100,plan.start,dueDateFor(plan.start,dueDay),
      initialLabel+"Service coverage "+plan.start+" through "+plan.end,newClientRequestId??customer.id,customer.package_id,Math.round(customer.monthly_bill*100),requireWrite && requirePreviousWrite && newClientRequestId===null?1:0,previousId,
      plan.start.slice(0,7),plan.end.slice(0,7));
  // For a client activation batch a declined invoice must also roll back the
  // customer mutation. The invariant trigger rejects invoice id 0.
  const coverage=requireWrite
    ? db.prepare(`INSERT INTO activation_invoice_coverage(invoice_id,customer_id,start_date,end_date,recurring_day)
        VALUES(coalesce((SELECT id FROM invoices WHERE invoice_number=?),0),coalesce((SELECT customer_id FROM invoices WHERE invoice_number=?),0),?,?,?)`)
        .bind(number,number,plan.start,plan.end,plan.recurringDay)
    : db.prepare(`INSERT INTO activation_invoice_coverage(invoice_id,customer_id,start_date,end_date,recurring_day)
        SELECT id,customer_id,?,?,? FROM invoices WHERE invoice_number=?`)
        .bind(plan.start,plan.end,plan.recurringDay,number);
  const breakdown=plan.breakdown&&db.prepare(`INSERT INTO activation_invoice_combined
    (invoice_id,partial_end,partial_poisha,full_poisha)
    VALUES(coalesce((SELECT invoice_id FROM activation_invoice_coverage
      WHERE invoice_id=(SELECT id FROM invoices WHERE invoice_number=?)),0),?,?,?)`)
    .bind(number,plan.breakdown.partial.end,plan.breakdown.partial.poisha,plan.breakdown.full.poisha);
  const queue=(channel:"sms"|"email",enabled:boolean)=>db.prepare(`INSERT OR IGNORE INTO invoice_notification_queue(invoice_id,channel)
    SELECT i.id,? FROM invoices i JOIN customers c ON c.id=i.customer_id
    WHERE i.invoice_number=? AND ?=1
      AND (? <> 'sms' OR EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')) AND trim(coalesce(CASE WHEN ?='sms' THEN c.phone ELSE c.email END,''))<>''`)
    .bind(channel,number,enabled?1:0,channel,channel);
  return [invoice,coverage,...(breakdown?[breakdown]:[]),...(notifications.sms?[queue("sms",true)]:[]),...(notifications.email?[queue("email",true)]:[])];
}
// mutation must be the exact, scope-checked transition UPDATE and the immediately
// preceding statement. Callers supply a fresh server-computed plan, never a form amount.
export function firstInvoiceWithActivation(db:D1Database,mutation:D1PreparedStatement,
    customer:CustomerRate,plan:Plan,dueDay:number,notifications:Notifications,after:D1PreparedStatement[]=[]){
  return db.batch([mutation,...activationInvoiceStatements(db,customer,plan,dueDay,notifications,null,true),...after]);
}
export async function runTrackedMonthlyBilling(db:D1Database,asOf:string,dueDay:number,notifications:Notifications){
  if(!await activationInvoiceSchemaReady(db))return {created:0,skipped:0};
  let created=0,skipped=0,cursor=0;
  // Read in keyset pages. Each pass issues at most one uncovered cycle per customer.
  for(;;){
    const {results}=await db.prepare(`SELECT c.id,c.package_id,c.monthly_bill,p.invoice_id,p.end_date,p.recurring_day
      FROM activation_invoice_coverage p JOIN customers c ON c.id=p.customer_id
      WHERE c.id>? AND p.end_date<? AND ${eligible}
        AND NOT EXISTS (SELECT 1 FROM activation_invoice_review_stop stopped WHERE stopped.customer_id=c.id)
        AND NOT EXISTS (SELECT 1 FROM activation_invoice_coverage n WHERE n.customer_id=c.id AND n.end_date>p.end_date)
      ORDER BY c.id LIMIT 100`).bind(cursor,asOf).all<FollowRow>();
    for(const row of results){
      cursor=row.id;
      const plan=followingBill(row.end_date,row.recurring_day,Math.round(row.monthly_bill*100));
      if(plan.start>asOf)continue;
      const [write]=await db.batch(activationInvoiceStatements(db,row,plan,dueDay,notifications,row.invoice_id));
      if(write.meta.changes)created++;else skipped++;
    }
    if(results.length<100)return {created,skipped};
  }
}

// Scope must already be checked by the caller. This is only the billing
// coverage of one currently authorized customer.
export function latestActivationCoverage(db:D1Database,id:number) {
  return db.prepare(`SELECT x.invoice_id,x.end_date,x.recurring_day,
    EXISTS(SELECT 1 FROM activation_invoice_review_stop WHERE customer_id=x.customer_id) AS stopped
    FROM activation_invoice_coverage x WHERE x.customer_id=? ORDER BY x.end_date DESC LIMIT 1`)
    .bind(id).first<{invoice_id:number;end_date:string;recurring_day:number;stopped:number}>();
}
export function resumeActivationStatements(db:D1Database,id:number,latestInvoiceId:number){
  return [
    // Immediately after the authorization-checked customer UPDATE. The prior
    // coverage must still be the exact reviewed one.
    db.prepare(`DELETE FROM activation_invoice_review_stop WHERE customer_id=? AND changes()=1
      AND (SELECT x.invoice_id FROM activation_invoice_coverage x WHERE x.customer_id=?
        ORDER BY x.end_date DESC LIMIT 1)=?`).bind(id,id,latestInvoiceId),
    db.prepare("INSERT INTO activation_invoice_assertion(ok) VALUES(changes())"),
    db.prepare("DELETE FROM activation_invoice_assertion WHERE ok=1"),
  ];
}

// Fail closed if coverage or the customer revision changed inside this D1 batch.
export function assertActivationWrite(db:D1Database) {
  return [db.prepare("INSERT INTO activation_invoice_assertion(ok) VALUES(changes())"),
    db.prepare("DELETE FROM activation_invoice_assertion WHERE ok=1")];
}

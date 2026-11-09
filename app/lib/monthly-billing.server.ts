import { dhakaCalendarParts, effectiveBillingDay } from "./invoice-generation-calendar";
type MonthlyBillingInput = {
  period: string;
  dueDate: string;
  initiatedBy: number | null;
  initiatedByName: string;
  initiatedByEmail: string;
  source: "manual" | "scheduled";
  notifySms: boolean;
  notifyEmail: boolean;
  issueDate?: string;
  clientBillingDay?: number | null;
};

export async function generateMonthlyInvoices(db: D1Database, input: MonthlyBillingInput) {
  const issueDate = input.issueDate || `${input.period}-01`;
  const runId = crypto.randomUUID();
  const statements = [
    db.prepare(`
      INSERT OR IGNORE INTO invoices
        (invoice_number, customer_id, package_id, amount, status, issue_date, due_date, notes, billing_period, billing_run_id)
      SELECT
        'JBD-' || replace(cycle.period, '-', '') || '-' || upper(hex(randomblob(8))),
        c.id, c.package_id, round(c.monthly_bill, 2), 'unpaid', cycle.issue_date, cycle.due_date,
        'Monthly bill for ' || cycle.period, cycle.period, cycle.run_id
      FROM customers c
      CROSS JOIN (SELECT ? AS period, ? AS issue_date, ? AS due_date, ? AS run_id) cycle
      WHERE c.archived_at IS NULL
        AND lower(c.status) = 'active'
        AND round(coalesce(c.monthly_bill, 0), 2) > 0
        AND (? IS NULL OR c.invoice_billing_day = ?)
        AND NOT EXISTS (
          SELECT 1 FROM invoices existing
          WHERE existing.customer_id = c.id
            AND (existing.billing_period = cycle.period
              OR (existing.billing_period IS NULL AND substr(existing.issue_date, 1, 7) = cycle.period))
        )
    `).bind(input.period, issueDate, input.dueDate, runId, input.clientBillingDay ?? null, input.clientBillingDay ?? null),
    db.prepare(`
      INSERT OR IGNORE INTO invoice_notification_queue (invoice_id, channel)
      SELECT i.id, 'sms' FROM invoices i JOIN customers c ON c.id=i.customer_id
      WHERE i.billing_run_id=? AND ?=1 AND trim(coalesce(c.phone,''))<>''
    `).bind(runId, input.notifySms ? 1 : 0),
    db.prepare(`
      INSERT OR IGNORE INTO invoice_notification_queue (invoice_id, channel)
      SELECT i.id, 'email' FROM invoices i JOIN customers c ON c.id=i.customer_id
      WHERE i.billing_run_id=? AND ?=1 AND trim(coalesce(c.email,''))<>''
    `).bind(runId, input.notifyEmail ? 1 : 0),
    db.prepare(`
      INSERT INTO invoice_generation_runs
        (run_id,billing_period,due_date,initiated_by,initiated_by_name,initiated_by_email,source,invoice_count,total_amount,sms_requested,email_requested)
      SELECT ?, ?, ?, ?, ?, ?, ?, COUNT(*), coalesce(SUM(amount),0), ?, ?
      FROM invoices WHERE billing_run_id=?
    `).bind(runId, input.period, input.dueDate, input.initiatedBy, input.initiatedByName,
      input.initiatedByEmail, input.source, input.notifySms ? 1 : 0, input.notifyEmail ? 1 : 0, runId)
  ];
  const results = await db.batch(statements);
  const created = Number(results[0]?.meta?.changes || 0);
  const run = await db.prepare(`
    SELECT total_amount,
      (SELECT COUNT(*) FROM invoice_notification_queue q JOIN invoices i ON i.id=q.invoice_id WHERE i.billing_run_id=? AND q.channel='sms') AS sms_queued,
      (SELECT COUNT(*) FROM invoice_notification_queue q JOIN invoices i ON i.id=q.invoice_id WHERE i.billing_run_id=? AND q.channel='email') AS email_queued
    FROM invoice_generation_runs WHERE run_id=?
  `).bind(runId, runId, runId).first<{total_amount:number;sms_queued:number;email_queued:number}>();
  return {
    runId,
    period: input.period,
    created,
    totalAmount: Number(run?.total_amount || 0),
    smsQueued: Number(run?.sms_queued || 0),
    emailQueued: Number(run?.email_queued || 0)
  };
}

export async function runScheduledMonthlyBilling(db: D1Database, now: Date) {
  const settings = await db.prepare(`
    SELECT enabled,billing_day,billing_hour,billing_minute,due_day,notify_sms,notify_email,invoice_generation_mode
    FROM monthly_billing_settings WHERE id=1
  `).first<{enabled:number;billing_day:number;billing_hour:number;billing_minute:number;due_day:number;notify_sms:number;notify_email:number;invoice_generation_mode:string}>();
  if (!settings?.enabled) return null;
  const {year,month,day,hour,minute} = dhakaCalendarParts(now);
  if (hour !== Number(settings.billing_hour) || minute !== Number(settings.billing_minute)) return null;
  const period = `${year}-${String(month).padStart(2,"0")}`;
  const date = `${period}-${String(day).padStart(2,"0")}`;
  const dueDay = effectiveBillingDay(year,month,Number(settings.due_day));
  const configuredDueDate = `${period}-${String(dueDay).padStart(2,"0")}`;
  const dueDate = configuredDueDate < date ? date : configuredDueDate;
  const mode = settings.invoice_generation_mode;
  if (mode === "monthly_fixed_date") {
    if (day !== effectiveBillingDay(year,month,Number(settings.billing_day))) return null;
    return generateMonthlyInvoices(db, {period,dueDate,issueDate:date,initiatedBy:null,initiatedByName:"Monthly billing scheduler",initiatedByEmail:"system@jupiterbd.net",source:"scheduled",notifySms:Boolean(settings.notify_sms),notifyEmail:Boolean(settings.notify_email)});
  }
  if (mode !== "client_billing_date") return null;
  // Per-client dates must be explicit. Missing dates are never silently invoiced.
  const {results: dueDays} = await db.prepare(`SELECT DISTINCT invoice_billing_day AS day FROM customers
    WHERE archived_at IS NULL AND lower(status)='active' AND monthly_bill>0
      AND invoice_billing_day BETWEEN 1 AND 31`).all<{day:number}>();
  const runs = [];
  for (const entry of dueDays) {
    if (day !== effectiveBillingDay(year,month,Number(entry.day))) continue;
    runs.push(await generateMonthlyInvoices(db, {period,dueDate:date,issueDate:date,clientBillingDay:Number(entry.day),initiatedBy:null,initiatedByName:"Client billing date scheduler",initiatedByEmail:"system@jupiterbd.net",source:"scheduled",notifySms:Boolean(settings.notify_sms),notifyEmail:Boolean(settings.notify_email)}));
  }
  return runs;
}

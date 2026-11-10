import { billingDate, isScheduledBillingDay, isValidBillingDate } from "./billing-calendar";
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
};

export async function generateMonthlyInvoices(db: D1Database, input: MonthlyBillingInput) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.period) || !isValidBillingDate(input.dueDate)) {
    throw new RangeError("Invalid billing period or due date");
  }
  const issueDate = input.issueDate ?? `${input.period}-01`;
  if (!isValidBillingDate(issueDate) || issueDate.slice(0, 7) !== input.period) {
    throw new RangeError("Issue date must be within the billing period");
  }
  if (input.dueDate < issueDate) throw new RangeError("Due date precedes billing period");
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
        AND NOT EXISTS (
          SELECT 1 FROM invoices existing
          WHERE existing.customer_id = c.id
            AND (existing.billing_period = cycle.period
              OR (existing.billing_period IS NULL AND substr(existing.issue_date, 1, 7) = cycle.period AND coalesce(existing.notes,'') NOT LIKE 'Manual invoice |%'))
        )
    `).bind(input.period, issueDate, input.dueDate, runId),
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
    SELECT enabled,billing_day,billing_hour,billing_minute,due_day,notify_sms,notify_email
    FROM monthly_billing_settings WHERE id=1
  `).first<{enabled:number;billing_day:number;billing_hour:number;billing_minute:number;due_day:number;notify_sms:number;notify_email:number}>();
  if (!settings?.enabled) return null;

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(now).reduce<Record<string,string>>((out, part) => { out[part.type] = part.value; return out; }, {});
  const effectiveBillingDate = billingDate(Number(parts.year), Number(parts.month), Number(settings.billing_day));
  if (!isScheduledBillingDay(`${parts.year}-${parts.month}-${parts.day}`, Number(settings.billing_day)) || Number(parts.hour) !== Number(settings.billing_hour) || Number(parts.minute) !== Number(settings.billing_minute)) return null;
  const period = `${parts.year}-${parts.month}`;
  const dueDate = billingDate(Number(parts.year), Number(parts.month), Number(settings.due_day));
  return generateMonthlyInvoices(db, {
    period, dueDate, initiatedBy: null, initiatedByName: "Monthly billing scheduler",
    initiatedByEmail: "system@jupiterbd.net", source: "scheduled",
    notifySms: Boolean(settings.notify_sms), notifyEmail: Boolean(settings.notify_email),
    issueDate: effectiveBillingDate
  });
}


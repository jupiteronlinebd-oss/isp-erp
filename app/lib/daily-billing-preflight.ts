/**
 * JupiterBD daily 00:05 Dhaka billing/expiry PREVIEW.
 *
 * Read-only by design. This is not a payment settlement, PPPoE shutdown,
 * notification, log-retention, or invoice-generation worker.
 * Reuse the existing guarded 5-minute billing scheduler for invoice creation.
 */
export type DailyBillingPreflight = {
  date_dhaka: string;
  expiry_warning_date: string;
  active_pppoe: number;
  expired_candidates: number;
  expiring_today: number;
  three_day_warning_candidates: number;
  exempt_vip: number;
  action_mode: "preview_only";
  invoices_generated: 0;
  pppoe_disconnected: 0;
  sms_sent: 0;
  rows_deleted: 0;
};

export const DAILY_BILLING_PREFLIGHT_SQL = `
SELECT
 COUNT(*) AS active_pppoe,
 COALESCE(SUM(CASE WHEN coalesce(c.is_vip,0)=0
   AND length(trim(coalesce(c.expire_date,'')))>=10
   AND substr(c.expire_date,1,10)<? THEN 1 ELSE 0 END),0) AS expired_candidates,
 COALESCE(SUM(CASE WHEN coalesce(c.is_vip,0)=0
   AND substr(coalesce(c.expire_date,''),1,10)=? THEN 1 ELSE 0 END),0) AS expiring_today,
 COALESCE(SUM(CASE WHEN coalesce(c.is_vip,0)=0
   AND substr(coalesce(c.expire_date,''),1,10)=? THEN 1 ELSE 0 END),0) AS three_day_warning_candidates,
 COALESCE(SUM(CASE WHEN coalesce(c.is_vip,0)=1 THEN 1 ELSE 0 END),0) AS exempt_vip
FROM customers c
WHERE c.archived_at IS NULL
  AND lower(trim(coalesce(c.status,'')))='active'
  AND lower(trim(coalesce(c.protocol_type,'')))='pppoe'
`;

export function dhakaCalendarDate(when: Date): string {
  if (!Number.isFinite(when.getTime())) throw new Error("Invalid scheduled date");
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit",
    calendar: "gregory",
  }).formatToParts(when);
  const get = (part: string) => parts.find(p=>p.type===part)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function addUtcCalendarDays(date: string, days: number): string {
  const time = Date.parse(date + "T00:00:00.000Z");
  if (!Number.isFinite(time) || !Number.isSafeInteger(days)) throw new Error("Invalid calendar date");
  return new Date(time + days * 86400000).toISOString().slice(0,10);
}

export async function readDailyBillingPreflight(db: D1Database, when: Date): Promise<DailyBillingPreflight> {
  const date = dhakaCalendarDate(when);
  const warning = addUtcCalendarDays(date,3);
  const row = await db.prepare(DAILY_BILLING_PREFLIGHT_SQL).bind(date,date,warning).first<{
    active_pppoe:number;expired_candidates:number;expiring_today:number;
    three_day_warning_candidates:number;exempt_vip:number;
  }>();
  return {
    date_dhaka:date,
    expiry_warning_date:warning,
    active_pppoe:Number(row?.active_pppoe||0),
    expired_candidates:Number(row?.expired_candidates||0),
    expiring_today:Number(row?.expiring_today||0),
    three_day_warning_candidates:Number(row?.three_day_warning_candidates||0),
    exempt_vip:Number(row?.exempt_vip||0),
    action_mode:"preview_only",
    invoices_generated:0,pppoe_disconnected:0,sms_sent:0,rows_deleted:0,
  };
}

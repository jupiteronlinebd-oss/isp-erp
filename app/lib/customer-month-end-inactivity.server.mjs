const BATCH_SIZE = 250;
const MAX_BATCHES = 120;
const AUDIT_ACTION_PREFIX = "customer.status.auto_inactive.month_end:";

export const ELIGIBLE_CUSTOMERS_SQL = `
  SELECT c.id,s.offline_since,s.last_checked_at,s.status_source
  FROM customers c
  JOIN customer_connection_state s ON s.customer_id=c.id
  WHERE c.archived_at IS NULL
    AND lower(trim(coalesce(c.status,'')))='active'
    AND coalesce(c.is_vip,0)=0
    AND lower(trim(coalesce(c.protocol_type,'')))='pppoe'
    AND s.connection_status='offline'
    AND s.status_source IN ('mikrotik','agent','radius')
    AND s.offline_since IS NOT NULL
    AND datetime(s.offline_since)<=datetime(?)
    AND s.last_checked_at IS NOT NULL
    AND datetime(s.last_checked_at)>=datetime(?)
    AND datetime(s.last_checked_at)>=datetime(?,'-5 minutes')
    AND datetime(s.last_checked_at)<=datetime(?,'+1 minute')
    AND NOT EXISTS (
      SELECT 1 FROM erp_audit_logs a
      WHERE a.module='customers' AND a.entity_type='customer'
        AND a.entity_id=CAST(c.id AS TEXT) AND a.action=?
    )
  ORDER BY c.id
  LIMIT ?`;

export const UPDATE_CUSTOMER_SQL = `
  UPDATE customers SET status='inactive',updated_at=?
  WHERE id=? AND archived_at IS NULL
    AND lower(trim(coalesce(status,'')))='active'
    AND coalesce(is_vip,0)=0
    AND lower(trim(coalesce(protocol_type,'')))='pppoe'
    AND EXISTS (
      SELECT 1 FROM customer_connection_state s
      WHERE s.customer_id=customers.id AND s.connection_status='offline'
        AND s.status_source IN ('mikrotik','agent','radius')
        AND s.offline_since IS NOT NULL AND datetime(s.offline_since)<=datetime(?)
        AND s.last_checked_at IS NOT NULL
        AND datetime(s.last_checked_at)>=datetime(?)
        AND datetime(s.last_checked_at)>=datetime(?,'-5 minutes')
        AND datetime(s.last_checked_at)<=datetime(?,'+1 minute')
    )
    AND NOT EXISTS (
      SELECT 1 FROM erp_audit_logs a
      WHERE a.module='customers' AND a.entity_type='customer'
        AND a.entity_id=CAST(customers.id AS TEXT) AND a.action=?
    )`;

export const AUDIT_TRANSITION_SQL = `
  INSERT INTO erp_audit_logs
    (actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
  SELECT NULL,?,'customers','customer',?,?,?
  WHERE changes()=1`;

function dhakaParts(when) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(when).reduce((result, part) => {
    result[part.type] = part.value;
    return result;
  }, {});
}

function dhakaMonthStartUtc(year, zeroBasedMonth) {
  // Bangladesh is UTC+06:00; persisted router observations use UTC.
  return new Date(Date.UTC(year, zeroBasedMonth, 1) - 6 * 60 * 60 * 1000)
    .toISOString().slice(0, 19).replace("T", " ");
}

/**
 * Starting 00:05 Asia/Dhaka on the first day of each month, transition only clients
 * with a fresh post-boundary router/RADIUS observation that has remained
 * continuously offline since before the previous month began. Unknown, stale,
 * manually asserted, VIP, archived and non-PPPoE records fail closed.
 */
export async function runMonthEndCustomerInactivity(db, when) {
  if (!Number.isFinite(when.getTime())) throw new Error("Invalid month-end snapshot time");
  const local = dhakaParts(when);
  const dateDhaka = `${local.year}-${local.month}-${local.day}`;
  const base = { date_dhaka: dateDhaka, period: null, checked: 0, inactivated: 0, batches: 0 };
  if (local.day !== "01" || (local.hour === "00" && Number(local.minute) < 5)) {
    return { ...base, mode: "not_month_end" };
  }

  const year = Number(local.year);
  const month = Number(local.month);
  const periodDate = new Date(Date.UTC(year, month - 2, 1));
  const period = periodDate.toISOString().slice(0, 7);
  const monthStartUtc = dhakaMonthStartUtc(year, month - 2);
  const boundaryUtc = dhakaMonthStartUtc(year, month - 1);
  const asOfUtc = when.toISOString().slice(0, 19).replace("T", " ");
  const action = AUDIT_ACTION_PREFIX + period;
  let checked = 0;
  let inactivated = 0;
  let batches = 0;

  for (; batches < MAX_BATCHES; batches += 1) {
    const { results } = await db.prepare(ELIGIBLE_CUSTOMERS_SQL)
      .bind(monthStartUtc, boundaryUtc, asOfUtc, asOfUtc, action, BATCH_SIZE)
      .all();
    if (!results.length) break;
    checked += results.length;

    const statements = results.flatMap((customer) => {
      const evidence = JSON.stringify({
        status: "inactive",
        reason: "Verified PPPoE offline continuously through the previous month; automatic month-end policy.",
        period,
        effective_at: asOfUtc,
        connection_status: "offline",
        status_source: customer.status_source,
        offline_since: customer.offline_since,
        last_checked_at: customer.last_checked_at,
      });
      return [
        db.prepare(UPDATE_CUSTOMER_SQL).bind(
          asOfUtc, customer.id, monthStartUtc, boundaryUtc, asOfUtc, asOfUtc, action,
        ),
        db.prepare(AUDIT_TRANSITION_SQL).bind(
          action, String(customer.id), JSON.stringify({ status: "active" }), evidence,
        ),
      ];
    });
    const resultsForBatch = await db.batch(statements);
    for (let index = 0; index < resultsForBatch.length; index += 2) {
      inactivated += Number(resultsForBatch[index]?.meta?.changes || 0);
    }
  }

  return { date_dhaka: dateDhaka, period, checked, inactivated, batches, mode: "verified_snapshot" };
}

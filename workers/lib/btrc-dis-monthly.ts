import { verifiedInvoiceVat } from "../../app/lib/billing-vat";

type BtrcDisDb = {
  prepare(sql: string): {
    bind(...values: unknown[]): any;
    all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
    run(): Promise<unknown>;
  };
};

const DIS_HEADERS = [
  "Sl","Month","Year","Client's Username","Client Type","Client Mobile No.",
  "Client Address","Bandwidth Allocation (Mbps)","Allocated IP","Activation Date",
  "Selling Price BDT (Excluding VAT)"
] as const;

function bdMonthWindow(month: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("Invalid BTRC report month.");
  const monthNumber = Number(month.slice(5, 7));
  if (monthNumber < 1 || monthNumber > 12) throw new Error("Invalid BTRC report month.");
  const [year, mon] = month.split("-").map(Number);
  const start = new Date(Date.UTC(year, mon - 1, 1) - 6 * 60 * 60 * 1000);
  const end = new Date(Date.UTC(year, mon, 1) - 6 * 60 * 60 * 1000);
  return { start: start.toISOString(), end: end.toISOString() };
}

/**
 * Creates one immutable monthly DIS snapshot from subscribers with at least one
 * recorded PPPoE session overlapping the Bangladesh-local calendar month.
 * Safe to retry: report_month is the idempotency key.
 */
export async function generateMonthlyBtrcDisReport(db: BtrcDisDb, month: string) {
  const { start, end } = bdMonthWindow(month);
  const exists = await db.prepare("SELECT report_month FROM btrc_dis_monthly_reports WHERE report_month=?")
    .bind(month).all<{ report_month: string }>();
  if (exists.results?.length) return { created: false, reason: "already_exists", month };

  // This is a new monthly snapshot, never a rewrite of existing reports.
  // Optional tax metadata is absent on legacy installations until migration.
  const invoiceColumns=(await db.prepare("PRAGMA table_info(invoices)").all<{name:string}>()).results||[];
  const packageColumns=(await db.prepare("PRAGMA table_info(packages)").all<{name:string}>()).results||[];
  const hasVat=["base_amount","vat_amount","vat_percent","vat_calc_type","vat_snapshot_at","vat_snapshot_source"].every(k=>invoiceColumns.some(c=>c.name===k));
  const hasPackageVat=packageColumns.some(c=>c.name==="is_vat_enabled");
  const taxRows=hasVat?(await db.prepare(`SELECT customer_id, COUNT(*) AS invoice_count,
      MIN(amount) AS amount,MIN(base_amount) AS base_amount,MIN(vat_amount) AS vat_amount,
      MIN(vat_percent) AS vat_percent,MIN(vat_calc_type) AS vat_calc_type,MIN(vat_snapshot_at) AS vat_snapshot_at,MIN(vat_snapshot_source) AS vat_snapshot_source
      FROM invoices WHERE billing_period=? AND archived_at IS NULL AND lower(COALESCE(status,'')) NOT IN('cancelled','canceled','void')
      GROUP BY customer_id HAVING COUNT(*)=1`).bind(month).all<Record<string,unknown>>()).results||[]:[];
  const taxByCustomer=new Map(taxRows.map(r=>[Number(r.customer_id),r.vat_snapshot_source==='recurring_tariff'?verifiedInvoiceVat(r):null]));
  const result = await db.prepare(`
    SELECT c.id AS customer_id,
      COALESCE(c.client_type,'') AS client_type,
      COALESCE(c.connection_type,'') AS connection_type,
      COALESCE(c.username,'') AS client_username,
      COALESCE(c.server_name,'') AS bandwidth_distribution_point,
      '' AS connectivity_type,
      c.connection_date AS activation_date,
      p.speed_mbps AS bandwidth_allocation,
      COALESCE((SELECT d.ip_address FROM customer_network_devices d
        WHERE d.customer_id=c.id AND d.status!='retired' AND d.ip_address IS NOT NULL AND d.ip_address!=''
        ORDER BY d.updated_at DESC,d.id DESC LIMIT 1),
        (SELECT a.ip_address FROM ip_address_allocations a
        WHERE a.customer_id=c.id AND a.status='allocated' ORDER BY a.id DESC LIMIT 1),'') AS allocated_ip,
      '' AS division, COALESCE(c.district,'') AS district, COALESCE(c.upazila,'') AS thana,
      COALESCE(c.address,c.present_address,'') AS address,
      COALESCE(c.mobile_number,c.phone,'') AS client_mobile,
      COALESCE(c.email,'') AS client_email,
      c.monthly_bill AS selling_price_bdt_excluding_vat,
      ${hasPackageVat?"COALESCE(p.is_vat_enabled,0)":"0"} AS vat_policy_enabled,
      COUNT(s.id) AS session_count
    FROM customers c
    JOIN network_pppoe_sessions s ON s.customer_id=c.id
    LEFT JOIN packages p ON p.id=c.package_id
    WHERE s.started_at < ? AND COALESCE(s.ended_at, s.last_seen_at, s.started_at) >= ?
    GROUP BY c.id
    ORDER BY c.id
  `).bind(end, start).all<Record<string, unknown>>();

  const rows = (result.results || []).map((r) => {
    const tax=taxByCustomer.get(Number(r.customer_id));
    return ({
    client_username: String(r.client_username || ""),
    client_type: String(r.client_type || ""),
    client_mobile: String(r.client_mobile || ""),
    client_address: String(r.address || ""),
    bandwidth_allocation_mbps: r.bandwidth_allocation == null ? "" : Number(r.bandwidth_allocation),
    allocated_ip: String(r.allocated_ip || ""),
    activation_date: r.activation_date == null ? "" : String(r.activation_date).slice(0, 10),
    selling_price_bdt_excluding_vat: tax?tax.baseAmount:Number(r.vat_policy_enabled)===1?"":r.selling_price_bdt_excluding_vat == null ? "" : Number(r.selling_price_bdt_excluding_vat),
    selling_price_bdt_including_vat: tax?.totalPayable??null,
    price_snapshot_source: tax?"verified_invoice_vat":Number(r.vat_policy_enabled)===1?"vat_unavailable":"legacy_monthly_bill",
    _session_count: Number(r.session_count || 0)
  });});
  if (!rows.length) return { created: false, reason: "no_session_data", month };
  const sessionCount = rows.reduce((sum, row) => sum + row._session_count, 0);
  const publicRows = rows.map(({ _session_count, ...row }) => row);
  const status = "generated";
  await db.prepare(`
    INSERT OR IGNORE INTO btrc_dis_monthly_reports
      (report_month,period_start_utc,period_end_utc,subscriber_count,session_count,source,report_json,status)
    VALUES(?,?,?,?,?,?,?,?)
  `).bind(month, start, end, publicRows.length, sessionCount, "network_pppoe_sessions",
    JSON.stringify({ headers: DIS_HEADERS, rows: publicRows }), status).run();
  return { created: true, month, subscriberCount: publicRows.length, sessionCount, status };
}

/** On Bangladesh-local day 1, snapshot the complete preceding calendar month. */
export async function runMonthlyBtrcDisSchedule(db: BtrcDisDb, scheduledAt: Date) {
  const bd = new Date(scheduledAt.getTime() + 6 * 60 * 60 * 1000);
  if (bd.getUTCDate() !== 1) return null;
  const year = bd.getUTCFullYear();
  const month = bd.getUTCMonth(); // zero-based current month in Bangladesh
  const previous = new Date(Date.UTC(year, month - 1, 1));
  const reportMonth = `${previous.getUTCFullYear()}-${String(previous.getUTCMonth() + 1).padStart(2, "0")}`;
  return generateMonthlyBtrcDisReport(db, reportMonth);
}

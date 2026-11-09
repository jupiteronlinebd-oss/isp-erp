type BtrcDisDb = {
  prepare(sql: string): {
    bind(...values: unknown[]): any;
    all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
    run(): Promise<unknown>;
  };
};

const DIS_HEADERS = [
  "client_type","connection_type","client_username","bandwidth_distribution_point","connectivity_type",
  "activation_date","bandwidth_allocation","allocated_ip","division","district","thana","address",
  "client_mobile","client_email","selling_price_bdt_excluding_vat"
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
      COUNT(s.id) AS session_count
    FROM customers c
    JOIN network_pppoe_sessions s ON s.customer_id=c.id
    LEFT JOIN packages p ON p.id=c.package_id
    WHERE s.started_at < ? AND COALESCE(s.ended_at, s.last_seen_at, s.started_at) >= ?
      AND c.archived_at IS NULL
    GROUP BY c.id
    ORDER BY c.id
  `).bind(end, start).all<Record<string, unknown>>();

  const rows = (result.results || []).map((r) => ({
    client_type: String(r.client_type || ""),
    connection_type: String(r.connection_type || ""),
    client_username: String(r.client_username || ""),
    bandwidth_distribution_point: String(r.bandwidth_distribution_point || ""),
    connectivity_type: "",
    activation_date: r.activation_date == null ? "" : String(r.activation_date).slice(0, 10),
    bandwidth_allocation: r.bandwidth_allocation == null ? "" : Number(r.bandwidth_allocation),
    allocated_ip: String(r.allocated_ip || ""),
    division: "",
    district: String(r.district || ""),
    thana: String(r.thana || ""),
    address: String(r.address || ""),
    client_mobile: String(r.client_mobile || ""),
    client_email: String(r.client_email || ""),
    selling_price_bdt_excluding_vat: r.selling_price_bdt_excluding_vat == null ? "" : Number(r.selling_price_bdt_excluding_vat),
    _session_count: Number(r.session_count || 0)
  }));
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

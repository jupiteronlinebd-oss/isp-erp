export async function getCustomers(db: D1Database, search?: string) {
  const sql = `
    SELECT
      c.id, c.name, c.phone, c.email, c.address, c.package_id,
      c.status, c.monthly_bill, c.balance, c.connection_date,
      c.created_at, c.updated_at,
      p.name AS package_name, p.speed_mbps
    FROM customers c
    LEFT JOIN packages p ON c.package_id = p.id
  `;

  if (search && search.trim()) {
    const term = `%${search.trim()}%`;
    const { results } = await db.prepare(sql + `
      WHERE c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?
      ORDER BY c.created_at DESC LIMIT 500
    `).bind(term, term, term).all();
    return results;
  }

  const { results } = await db.prepare(sql + `
    ORDER BY c.created_at DESC LIMIT 500
  `).all();
  return results;
}

export async function getCustomersPaginated(
  db: D1Database,
  search = "",
  page = 1,
  pageSize = 20
) {
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const safePageSize = Math.min(100, Math.max(1, Math.floor(Number(pageSize) || 20)));
  const term = search.trim().slice(0, 100);
  const where = term ? "WHERE c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?" : "";
  const searchParams = term ? [`%${term}%`, `%${term}%`, `%${term}%`] : [];

  const count = await db.prepare(`
    SELECT COUNT(*) AS total FROM customers c ${where}
  `).bind(...searchParams).first<{ total: number }>();

  const total = Number(count?.total || 0);
  const totalPages = Math.ceil(total / safePageSize);
  const currentPage = Math.min(safePage, Math.max(1, totalPages));
  const offset = (currentPage - 1) * safePageSize;

  const { results } = await db.prepare(`
    SELECT
      c.id, c.name, c.phone, c.email, c.address, c.package_id,
      c.status, c.monthly_bill, c.balance, c.connection_date,
      c.created_at, c.updated_at,
      p.name AS package_name, p.speed_mbps
    FROM customers c
    LEFT JOIN packages p ON c.package_id = p.id
    ${where}
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT ? OFFSET ?
  `).bind(...searchParams, safePageSize, offset).all();

  return {
    data: results,
    pagination: {
      page: currentPage,
      pageSize: safePageSize,
      total,
      totalPages,
      hasNext: currentPage < totalPages,
      hasPrevious: currentPage > 1
    }
  };
}

/**
 * Insert a customer from an allowlist of profile fields.
 * Financial balance, account status and portal credentials remain server-controlled.
 */
export async function createCustomer(db: D1Database, input: Record<string, unknown>) {
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 150) : "";
  const phone = typeof input.phone === "string" ? input.phone.trim().slice(0, 30) : "";
  const email = typeof input.email === "string" ? input.email.trim().slice(0, 254) : null;
  const address = typeof input.address === "string" ? input.address.trim().slice(0, 500) : null;
  const rawPackageId = input.package_id;
  const packageId = rawPackageId == null || rawPackageId === "" ? null : Number(rawPackageId);
  const connectionDate = typeof input.connection_date === "string"
    ? input.connection_date.trim()
    : "";

  if (!name || !phone) throw new Error("Customer name and phone are required");
  if (packageId !== null && (!Number.isSafeInteger(packageId) || packageId <= 0)) {
    throw new Error("Invalid package");
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Invalid email");
  }
  if (connectionDate && !/^\d{4}-\d{2}-\d{2}$/.test(connectionDate)) {
    throw new Error("Invalid connection date");
  }

  let monthlyBill = 0;
  if (packageId !== null) {
    const pkg = await db.prepare(
      "SELECT price FROM packages WHERE id = ? AND is_active = 1"
    ).bind(packageId).first<{ price: number }>();
    if (!pkg) throw new Error("Selected package is not available");
    monthlyBill = Number(pkg.price) || 0;
  }

  const result = await db.prepare(`
    INSERT INTO customers (
      name, phone, email, address, package_id, connection_date,
      status, monthly_bill, balance
    ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, 0)
  `).bind(
    name, phone, email || null, address || null,
    packageId, connectionDate || null, monthlyBill
  ).run();

  return { success: result.success, meta: result.meta };
}

export async function getDashboardStats(db: D1Database) {
  const count = async (table: string, where = ""): Promise<number> => {
    try {
      const row = await db.prepare(`SELECT COUNT(*) AS total FROM ${table} ${where}`)
        .first<{ total: number }>();
      return Number(row?.total || 0);
    } catch {
      return 0;
    }
  };

  const [
    customers, activeCustomers, invoices, unpaidInvoices,
    payments, openTickets, devices, onlineDevices, staff
  ] = await Promise.all([
    count("customers"),
    count("customers", "WHERE status = 'active'"),
    count("invoices"),
    count("invoices", "WHERE status = 'unpaid'"),
    count("payments"),
    count("tickets", "WHERE status IN ('open', 'in_progress', 'pending')"),
    count("network_devices"),
    count("network_devices", "WHERE status = 'online'"),
    count("staff", "WHERE is_active = 1")
  ]);

  return { customers, activeCustomers, invoices, unpaidInvoices, payments, openTickets, devices, onlineDevices, staff };
}

export async function getCustomerBandwidth(
  db: D1Database,
  customerId: number,
  days = 30
) {
  const safeCustomerId = Math.floor(Number(customerId));
  const safeDays = Math.min(365, Math.max(1, Math.floor(Number(days) || 30)));

  if (!Number.isSafeInteger(safeCustomerId) || safeCustomerId <= 0) return [];

  try {
    const { results } = await db.prepare(`
      SELECT
        date, download_bytes, upload_bytes, total_bytes,
        download_mbps, upload_mbps, peak_download_mbps,
        online_hours, ip_address
      FROM bandwidth_usage
      WHERE customer_id = ? AND date >= date('now', ?)
      ORDER BY date ASC
      LIMIT ?
    `).bind(safeCustomerId, `-${safeDays} days`, safeDays).all();

    return results;
  } catch {
    return [];
  }
}

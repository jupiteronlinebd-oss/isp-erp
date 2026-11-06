export async function getCustomers(db: D1Database, search?: string) {
  const sql = `
    SELECT c.id, c.name, c.phone, c.email, c.address, c.package_id,
      c.status, c.monthly_bill, c.balance, c.connection_date,
      c.created_at, c.updated_at, p.name AS package_name, p.speed_mbps,
      b.name AS box_name, sz.name AS sub_zone_name, z.name AS zone_name
    FROM customers c
    LEFT JOIN packages p ON c.package_id = p.id
    LEFT JOIN config_options b ON b.id = c.box_id AND b.category = 'box'
    LEFT JOIN config_options sz ON sz.id = b.parent_id AND sz.category = 'sub-zone'
    LEFT JOIN config_options z ON z.id = sz.parent_id AND z.category = 'zone'
  `;
  if (search && search.trim()) {
    const term = `%${search.trim()}%`;
    const { results } = await db.prepare(sql + `
      WHERE c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?
      ORDER BY c.created_at DESC LIMIT 500
    `).bind(term, term, term).all();
    return results;
  }
  const { results } = await db.prepare(sql + ` ORDER BY c.created_at DESC LIMIT 500 `).all();
  return results;
}

export async function getCustomersPaginated(db: D1Database, search = "", page = 1, pageSize = 20, status = "") {
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const safePageSize = Math.min(100, Math.max(1, Math.floor(Number(pageSize) || 20)));
  const term = search.trim().slice(0, 100);
  const allowedStatuses = new Set(["active", "inactive", "left", "blocked"]);
  const safeStatus = allowedStatuses.has(status) ? status : "";
  const conditions: string[] = [];
  const searchParams: (string | number)[] = [];
  if (term) { conditions.push("(c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?)"); searchParams.push(`%${term}%`, `%${term}%`, `%${term}%`); }
  if (safeStatus) { conditions.push("c.status = ?"); searchParams.push(safeStatus); }
  const where = conditions.length ? "WHERE " + conditions.join(" AND ") : "";
  const count = await db.prepare(`SELECT COUNT(*) AS total FROM customers c ${where}`).bind(...searchParams).first<{ total: number }>();
  const total = Number(count?.total || 0);
  const totalPages = Math.ceil(total / safePageSize);
  const currentPage = Math.min(safePage, Math.max(1, totalPages));
  const offset = (currentPage - 1) * safePageSize;
  const { results } = await db.prepare(`
    SELECT c.id, c.name, c.phone, c.email, c.address, c.package_id,
      c.status, c.monthly_bill, c.balance, c.connection_date,
      c.created_at, c.updated_at, p.name AS package_name, p.speed_mbps,
      b.name AS box_name, sz.name AS sub_zone_name, z.name AS zone_name
    FROM customers c
    LEFT JOIN packages p ON c.package_id = p.id
    LEFT JOIN config_options b ON b.id = c.box_id AND b.category = 'box'
    LEFT JOIN config_options sz ON sz.id = b.parent_id AND sz.category = 'sub-zone'
    LEFT JOIN config_options z ON z.id = sz.parent_id AND z.category = 'zone'
    ${where}
    ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?
  `).bind(...searchParams, safePageSize, offset).all();
  return { data: results, pagination: { page: currentPage, pageSize: safePageSize, total, totalPages, hasNext: currentPage < totalPages, hasPrevious: currentPage > 1 } };
}

/** Insert a customer from an allowlist of profile fields. Financial values remain server-controlled. */
export async function createCustomer(db: D1Database, input: Record<string, unknown>) {
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 150) : "";
  const phone = typeof input.phone === "string" ? input.phone.trim().slice(0, 30) : "";
  const email = typeof input.email === "string" ? input.email.trim().slice(0, 254) : null;
  const address = typeof input.address === "string" ? input.address.trim().slice(0, 500) : null;
  const rawPackageId = input.package_id;
  const packageId = rawPackageId == null || rawPackageId === "" ? null : Number(rawPackageId);
  const rawBoxId = input.box_id;
  const boxId = rawBoxId == null || rawBoxId === "" ? null : Number(rawBoxId);
  const connectionDate = typeof input.connection_date === "string" ? input.connection_date.trim() : "";
  if (!name || !phone) throw new Error("Customer name and phone are required");
  if (packageId !== null && (!Number.isSafeInteger(packageId) || packageId <= 0)) throw new Error("Invalid package");
  if (boxId !== null && (!Number.isSafeInteger(boxId) || boxId <= 0)) throw new Error("Invalid Box");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Invalid email");
  if (connectionDate && !/^\d{4}-\d{2}-\d{2}$/.test(connectionDate)) throw new Error("Invalid connection date");

  let monthlyBill = 0;
  if (packageId !== null) {
    const pkg = await db.prepare("SELECT price FROM packages WHERE id = ? AND is_active = 1").bind(packageId).first<{ price: number }>();
    if (!pkg) throw new Error("Selected package is not available");
    monthlyBill = Number(pkg.price) || 0;
  }
  if (boxId !== null) {
    const box = await db.prepare(`
      SELECT b.id FROM config_options b
      JOIN config_options sz ON sz.id = b.parent_id AND sz.category = 'sub-zone' AND sz.status = 'active'
      JOIN config_options z ON z.id = sz.parent_id AND z.category = 'zone' AND z.status = 'active'
      WHERE b.id = ? AND b.category = 'box' AND b.status = 'active'
    `).bind(boxId).first();
    if (!box) throw new Error("Selected Box is not active or its Zone/Sub Zone hierarchy is invalid");
  }
  const result = await db.prepare(`
    INSERT INTO customers (name, phone, email, address, package_id, box_id, connection_date, status, monthly_bill, balance)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, 0)
  `).bind(name, phone, email || null, address || null, packageId, boxId, connectionDate || null, monthlyBill).run();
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

/** Return invoice records with customer and package labels for billing views. */
export async function getInvoices(db: D1Database) {
  const { results } = await db.prepare(`
    SELECT i.id, i.invoice_number, i.customer_id, i.package_id, i.amount,
      i.status, i.issue_date, i.due_date, i.paid_date, i.payment_method,
      i.notes, i.created_at, c.name AS customer_name, c.phone AS customer_phone,
      p.name AS package_name
    FROM invoices i
    LEFT JOIN customers c ON c.id = i.customer_id
    LEFT JOIN packages p ON p.id = i.package_id
    ORDER BY i.created_at DESC, i.id DESC
    LIMIT 500
  `).all();
  return results;
}

/** Create an invoice using validated values and a collision-resistant invoice number. */
export async function createInvoice(db: D1Database, input: Record<string, unknown>) {
  const customerId = Number(input.customer_id);
  const amount = Number(input.amount);
  const packageId = input.package_id == null || input.package_id === "" ? null : Number(input.package_id);
  const dueDate = typeof input.due_date === "string" ? input.due_date.trim() : "";
  const notes = typeof input.notes === "string" ? input.notes.trim().slice(0, 1000) : null;

  if (!Number.isSafeInteger(customerId) || customerId <= 0) throw new Error("Valid customer is required");
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) throw new Error("Invalid invoice amount");
  if (packageId !== null && (!Number.isSafeInteger(packageId) || packageId <= 0)) throw new Error("Invalid package");
  if (dueDate && !/^\\d{4}-\\d{2}-\\d{2}$/.test(dueDate)) throw new Error("Invalid due date");

  const customer = await db.prepare("SELECT id FROM customers WHERE id = ?").bind(customerId).first();
  if (!customer) throw new Error("Customer not found");

  const invoiceNumber = `JBD-${new Date().getFullYear()}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  return db.prepare(`
    INSERT INTO invoices (invoice_number, customer_id, package_id, amount, status, due_date, notes)
    VALUES (?, ?, ?, ?, 'unpaid', ?, ?)
  `).bind(invoiceNumber, customerId, packageId, amount, dueDate || null, notes || null).run();
}

/**
 * Mark an invoice paid at most once. This is for verified/manual payments only;
 * gateway callbacks must verify with the provider before calling this helper.
 */
export async function markInvoicePaid(db: D1Database, invoiceId: number, method: string) {
  const id = Math.floor(Number(invoiceId));
  const paymentMethod = String(method || "manual").trim().slice(0, 40);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid invoice");
  const invoice = await db.prepare(
    "SELECT id, customer_id, amount, status FROM invoices WHERE id = ?"
  ).bind(id).first<{ id: number; customer_id: number; amount: number; status: string }>();
  if (!invoice) throw new Error("Invoice not found");
  if (invoice.status === "paid") return { success: true, alreadyPaid: true };

  const updated = await db.prepare(`
    UPDATE invoices SET status = 'paid', paid_date = datetime('now'), payment_method = ?
    WHERE id = ? AND status != 'paid'
  `).bind(paymentMethod, id).run();

  if (Number(updated.meta?.changes || 0) > 0) {
    await db.prepare(`
      INSERT INTO payments (invoice_id, customer_id, amount, payment_method)
      VALUES (?, ?, ?, ?)
    `).bind(id, invoice.customer_id, invoice.amount, paymentMethod).run();
  }
  return { success: true, alreadyPaid: Number(updated.meta?.changes || 0) === 0 };
}

/** Create a support ticket with bounded, validated customer input. */
export async function createTicket(db: D1Database, input: Record<string, unknown>) {
  const customerId = Number(input.customer_id);
  const subject = typeof input.subject === "string" ? input.subject.trim().slice(0, 200) : "";
  const description = typeof input.description === "string" ? input.description.trim().slice(0, 5000) : "";
  const priority = ["low", "medium", "high", "urgent"].includes(String(input.priority))
    ? String(input.priority) : "medium";

  if (!Number.isSafeInteger(customerId) || customerId <= 0) throw new Error("Valid customer is required");
  if (!subject || !description) throw new Error("Ticket subject and description are required");
  const customer = await db.prepare("SELECT id FROM customers WHERE id = ?")
    .bind(customerId).first();
  if (!customer) throw new Error("Customer not found");

  const ticketNumber = `JBD-TKT-${new Date().getFullYear()}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  return db.prepare(`
    INSERT INTO tickets (ticket_number, customer_id, subject, description, priority, status, created_at)
    VALUES (?, ?, ?, ?, ?, 'open', datetime('now'))
  `).bind(ticketNumber, customerId, subject, description, priority).run();
}

export async function getTickets(db: D1Database) {
  const { results } = await db.prepare(`
    SELECT t.id, t.ticket_number, t.customer_id, t.subject, t.description,
      t.priority, t.status, t.assigned_to, t.created_at, t.updated_at,
      c.name AS customer_name, c.phone AS customer_phone
    FROM tickets t
    LEFT JOIN customers c ON c.id = t.customer_id
    ORDER BY
      CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
      t.created_at DESC
    LIMIT 100
  `).all();
  return results;
}



export async function getCustomers(db: D1Database, search?: string) {
  const sql = `
    SELECT
      c.id,
      c.name,
      c.phone,
      c.email,
      c.address,
      c.package_id,
      c.status,
      c.monthly_bill,
      c.balance,
      c.connection_date,
      c.created_at,
      c.updated_at,
      c.zone_id,
      c.pop_id,
      p.name AS package_name,
      p.speed_mbps
    FROM customers c
    LEFT JOIN packages p ON c.package_id = p.id
  `;

  if (search && search.trim()) {
    const term = `%${search.trim()}%`;

    const { results } = await db
      .prepare(
        sql + `
          WHERE c.name LIKE ?
             OR c.phone LIKE ?
             OR c.email LIKE ?
          ORDER BY c.created_at DESC
          LIMIT 500
        `
      )
      .bind(term, term, term)
      .all();

    return results;
  }

  const { results } = await db
    .prepare(
      sql + `
        ORDER BY c.created_at DESC
        LIMIT 500
      `
    )
    .all();

  return results;
}

export async function getCustomersPaginated(
  db: D1Database,
  search = "",
  page = 1,
  pageSize = 20
) {
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const safePageSize = Math.min(
    100,
    Math.max(1, Math.floor(Number(pageSize) || 20))
  );

  const term = search.trim().slice(0, 100);
  const where = term
    ? "WHERE c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?"
    : "";

  const searchParams = term
    ? [`%${term}%`, `%${term}%`, `%${term}%`]
    : [];

  const count = await db
    .prepare(`
      SELECT COUNT(*) AS total
      FROM customers c
      ${where}
    `)
    .bind(...searchParams)
    .first<{ total: number }>();

  const total = Number(count?.total || 0);
  const totalPages = Math.ceil(total / safePageSize);
  const currentPage = Math.min(safePage, Math.max(1, totalPages));
  const offset = (currentPage - 1) * safePageSize;

  const { results } = await db
    .prepare(`
      SELECT
        c.id,
        c.name,
        c.phone,
        c.email,
        c.address,
        c.package_id,
        c.status,
        c.monthly_bill,
        c.balance,
        c.connection_date,
        c.created_at,
        c.updated_at,
        c.zone_id,
        c.pop_id,
        p.name AS package_name,
        p.speed_mbps
      FROM customers c
      LEFT JOIN packages p ON c.package_id = p.id
      ${where}
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT ? OFFSET ?
    `)
    .bind(...searchParams, safePageSize, offset)
    .all();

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

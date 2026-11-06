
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

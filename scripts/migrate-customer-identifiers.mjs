const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!accountId || !token) throw new Error("Missing Cloudflare D1 credentials");

if (!databaseId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(databaseId)) throw new Error("Set CLOUDFLARE_D1_DATABASE_ID to the target installation database UUID.");
const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
async function query(sql, params = []) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ sql, params }),
  });
  const payload = await response.json();
  if (!response.ok || !payload.success) {
    throw new Error(`Cloudflare D1 query failed (${response.status}): ${JSON.stringify(payload.errors ?? payload)}`);
  }
  return payload.result?.[0]?.results ?? [];
}

const columns = new Set((await query("PRAGMA table_info(customers)")).map((column) => column.name));
for (const required of ["client_code", "username"]) {
  if (!columns.has(required)) throw new Error(`Customer identifier migration requires customers.${required}; run customer profile migration first.`);
}

// Do not silently rewrite customer identities. Stop and report duplicates for manual reconciliation.
for (const [column, label] of [["client_code", "Customer Code"], ["username", "PPPoE Username"]]) {
  const duplicates = await query(`
    SELECT lower(trim(${column})) AS normalized_value, COUNT(*) AS duplicate_count,
      GROUP_CONCAT(id, ', ') AS customer_ids
    FROM customers
    WHERE ${column} IS NOT NULL AND trim(${column}) <> ''
    GROUP BY lower(trim(${column}))
    HAVING COUNT(*) > 1
    LIMIT 20
  `);
  if (duplicates.length) {
    throw new Error(`${label} duplicates must be resolved before enforcing uniqueness: ${JSON.stringify(duplicates)}`);
  }
}

// Customer Code and PPPoE Username must never collide across either column.
const crossColumnCollisions = await query(`
  SELECT c.id AS customer_id, c.client_code, p.id AS pppoe_customer_id, p.username
  FROM customers c
  JOIN customers p ON p.id <> c.id AND lower(trim(c.client_code)) = lower(trim(p.username))
  WHERE c.client_code IS NOT NULL AND trim(c.client_code) <> ''
    AND p.username IS NOT NULL AND trim(p.username) <> ''
  LIMIT 50
`);
if (crossColumnCollisions.length) {
  throw new Error(`Customer Code / PPPoE Username cross-column collisions require manual reconciliation; no identifiers were changed: ${JSON.stringify(crossColumnCollisions)}`);
}

// Backfill missing Customer Codes without changing any existing non-empty code.
const rows = await query("SELECT id FROM customers WHERE client_code IS NULL OR trim(client_code) = '' ORDER BY id");
for (const row of rows) {
  let code = `JBD-${String(row.id).padStart(6, "0")}`;
  const collision = await query("SELECT id FROM customers WHERE lower(trim(client_code)) = lower(?) LIMIT 1", [code]);
  if (collision.length) code = `JBD-${row.id}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  await query("UPDATE customers SET client_code = ? WHERE id = ? AND (client_code IS NULL OR trim(client_code) = '')", [code, row.id]);
}

// Recheck after backfilling generated codes so generated values cannot collide with PPPoE usernames.
const postBackfillCollisions = await query(`
  SELECT c.id AS customer_id, c.client_code, p.id AS pppoe_customer_id, p.username
  FROM customers c
  JOIN customers p ON p.id <> c.id AND lower(trim(c.client_code)) = lower(trim(p.username))
  WHERE c.client_code IS NOT NULL AND trim(c.client_code) <> ''
    AND p.username IS NOT NULL AND trim(p.username) <> ''
  LIMIT 50
`);
if (postBackfillCollisions.length) {
  throw new Error(`Generated Customer Codes collided with PPPoE usernames; review manually before continuing: ${JSON.stringify(postBackfillCollisions)}`);
}

await query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_client_code_unique
  ON customers(lower(trim(client_code)))
  WHERE client_code IS NOT NULL AND trim(client_code) <> ''`);
await query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_pppoe_username_unique
  ON customers(lower(trim(username)))
  WHERE username IS NOT NULL AND trim(username) <> ''`);

const verification = await query(`
  SELECT
    (SELECT COUNT(*) FROM customers WHERE client_code IS NULL OR trim(client_code) = '') AS missing_customer_codes,
    (SELECT COUNT(*) FROM customers WHERE username IS NOT NULL AND trim(username) <> '') AS pppoe_usernames
`);
if (Number(verification[0]?.missing_customer_codes || 0) !== 0) {
  throw new Error("Customer Code backfill verification failed");
}
console.log(`Customer identifiers verified: all customers have a Customer Code; ${verification[0]?.pppoe_usernames || 0} non-empty PPPoE usernames are protected by a unique case-insensitive index. Cross-column collisions were checked and must remain absent.`);

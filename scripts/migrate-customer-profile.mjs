const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!accountId || !token) throw new Error("Missing Cloudflare D1 credentials");

if (!databaseId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(databaseId)) throw new Error("Set CLOUDFLARE_D1_DATABASE_ID to the target installation database UUID.");
const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
async function query(sql) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ sql }),
  });
  const payload = await response.json();
  if (!response.ok || !payload.success) {
    throw new Error(`Cloudflare D1 query failed (${response.status}): ${JSON.stringify(payload.errors ?? payload)}`);
  }
  return payload.result?.[0]?.results ?? [];
}

const columns = [
  ["occupation", "TEXT"], ["special_note", "TEXT"], ["nid_number", "TEXT"],
  ["registration_form_no", "TEXT"], ["gender", "TEXT"], ["date_of_birth", "TEXT"],
  ["father_name", "TEXT"], ["mother_name", "TEXT"], ["latitude", "REAL"],
  ["longitude", "REAL"], ["mobile_number", "TEXT"], ["district", "TEXT"],
  ["upazila", "TEXT"], ["present_address", "TEXT"], ["permanent_address", "TEXT"],
  ["road_number", "TEXT"], ["house_number", "TEXT"], ["facebook_url", "TEXT"],
  ["linkedin_url", "TEXT"], ["twitter_url", "TEXT"], ["server_name", "TEXT"],
  ["protocol_type", "TEXT"], ["connection_type", "TEXT"], ["cable_requirement_m", "REAL"],
  ["fiber_code", "TEXT"], ["core_number", "TEXT"], ["core_color", "TEXT"],
  ["device_type", "TEXT"], ["device_serial", "TEXT"], ["vendor", "TEXT"],
  ["purchase_date", "TEXT"], ["client_code", "TEXT"], ["client_profile", "TEXT"],
  ["client_type", "TEXT"], ["username", "TEXT"],
  ["billing_status", "TEXT NOT NULL DEFAULT 'pending'"], ["billing_start_month", "TEXT"],
  ["expire_date", "TEXT"], ["reference_by", "TEXT"],
  ["is_vip", "INTEGER NOT NULL DEFAULT 0"], ["connected_by", "TEXT"],
  ["assigned_to", "TEXT"], ["affiliate_id", "TEXT"], ["registration_form_photo_key", "TEXT"],
  ["mikrotik_profile", "TEXT"],
];

const existing = new Set((await query("PRAGMA table_info(customers)")).map((column) => column.name));
if (existing.size === 0) throw new Error("customers table was not found in the production D1 database");

for (const [name, type] of columns) {
  if (existing.has(name)) continue;
  await query(`ALTER TABLE customers ADD COLUMN "${name}" ${type}`);
  console.log(`Added customers.${name}`);
}
await query("CREATE INDEX IF NOT EXISTS idx_customers_client_code ON customers(client_code)");
await query("CREATE INDEX IF NOT EXISTS idx_customers_billing_status ON customers(billing_status)");

const verified = new Set((await query("PRAGMA table_info(customers)")).map((column) => column.name));
const missing = columns.map(([name]) => name).filter((name) => !verified.has(name));
if (missing.length) throw new Error(`Customer migration verification failed; missing: ${missing.join(", ")}`);
console.log(`Customer profile migration verified. ${columns.length} fields present; existing columns were preserved.`);

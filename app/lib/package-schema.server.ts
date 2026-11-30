// Legacy installations may have received only part of the package migrations.
// Resolve once per binding. Concurrent isolates can race to add the same column.
const columns = {
  mikrotik_router_id: "INTEGER REFERENCES erp_mikrotik_routers(id)",
  mikrotik_profile_name: "TEXT",
  client_type_id: "INTEGER REFERENCES config_options(id)",
  bandwidth_allocation_mb: "INTEGER CHECK(bandwidth_allocation_mb IS NULL OR bandwidth_allocation_mb>=0)",
  display_on_profile: "INTEGER NOT NULL DEFAULT 1 CHECK(display_on_profile IN (0,1))",
  network_protocol: "TEXT CHECK(network_protocol IN ('pppoe','hotspot','static-ip','dhcp','ipoe'))",
  pppoe_server: "TEXT",
  ip_pool: "TEXT",
  client_form_mode: "TEXT CHECK(client_form_mode IN ('selectable','package'))",
} as const;
const pending = new WeakMap<D1Database, Promise<void>>();

async function prepareSchema(db: D1Database) {
  const info = await db.prepare("PRAGMA table_info(packages)").all<{name:string}>();
  if (!info.results.length) throw Error("Missing packages table");
  const present = new Set(info.results.map(row => row.name));
  for (const [name, definition] of Object.entries(columns)) {
    if (present.has(name)) continue;
    try {
      await db.prepare("ALTER TABLE packages ADD COLUMN " + name + " " + definition).run();
    } catch (error) {
      if (!String(error).toLowerCase().includes("duplicate column name: " + name)) throw error;
    }
  }
}

export function ensurePackageSchema(db: D1Database) {
  let schema = pending.get(db);
  if (!schema) {
    schema = prepareSchema(db).catch(error => { pending.delete(db); throw error; });
    pending.set(db, schema);
  }
  return schema;
}

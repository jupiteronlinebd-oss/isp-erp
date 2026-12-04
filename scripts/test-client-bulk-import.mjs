import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import { randomUUID } from "node:crypto";

// Run the actual import SQL in SQLite. Only staff authentication and D1 transport are substituted.
function moduleUnderTest(name, dependencies = {}) {
  const source = readFileSync(
    new URL("../app/lib/" + name + ".ts", import.meta.url),
    "utf8",
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  });
  const exports = {};
  Function(
    "exports",
    "require",
    outputText,
  )(exports, (key) => {
    assert.ok(Object.hasOwn(dependencies, key), "Unexpected dependency " + key);
    return dependencies[key];
  });
  return exports;
}
const common = moduleUnderTest("client-import");
const server = moduleUnderTest("client-import.server", {
  "./client-import": common,
  "./auth.server": {
    hasPermission: (s, key) =>
      s.permissions.includes("*") || s.permissions.includes(key),
    isSameOrigin: () => true,
    getStaffSession: async (e) => e.staff,
  },
  "./enterprise-controls.server": {
    canManageFeatures: async (e) => e.head,
    featureEnabled: async (e) => e.wizard,
  },
  "./installation-identity.server": {
    installationTenant: async (e) => e.tenant,
  },
});
const expected = {
  "ID/IP": "username",
  UserName: "username",
  "C.Code": "client_code",
  "Client Name": "name",
  Name: "name",
  Mobile: "phone",
  Zone: "zone",
  Package: "package_name",
  Speed: "speed",
  Profile: "profile",
  "M.Bill": "monthly_bill",
  "Ex.Date": "expire_date",
  "Exp.Date": "expire_date",
  BalanceDue: "balance_due",
  "B.Status": "billing_status",
};
for (const [column, field] of Object.entries(expected))
  assert.equal(common.detectField(column), field);
assert.deepEqual(
  common.suggestMapping(["Name (optional)", "Client Name", "Custom"]),
  ["name", "", ""],
);
assert.deepEqual(
  common.csvTable('Name,Mobile\r\n"Ahmed, Ali",01700000000\r\n', 1).rows,
  [["Ahmed, Ali", "01700000000"]],
);
assert.throws(() => common.csvTable("Name\nA\nB", 1), /limit/);
assert.deepEqual(
  common.normalizeRow({
    username: "0007",
    name: "Ali (optional)",
    Mobile: "1712345678",
    "Exp.Date": "28/02/2027",
  }),
  {
    row: {
      username: "0007",
      name: "Ali",
      phone: "01712345678",
      expire_date: "2027-02-28",
    },
    issues: [],
  },
);
assert.ok(common.normalizeRow({ phone: "01700000000" }).issues.length);
assert.ok(
  common.normalizeRow({ name: "N", "Ex.Date": "31/02/2027" }).issues.length,
);

const sqlite = new DatabaseSync(":memory:");
if (process.env.CLIENT_IMPORT_TEST_SCHEMA) {
  for (const item of JSON.parse(
    readFileSync(process.env.CLIENT_IMPORT_TEST_SCHEMA, "utf8"),
  ))
    sqlite.exec(item.sql);
  sqlite.exec(
    "INSERT INTO staff(id,name,email) VALUES(7,'Scope test','staff@example.test'); INSERT INTO branches(id,branch_code,name) VALUES(1,'test','Test branch'); INSERT INTO pops(id,pop_code,name,branch_id) VALUES(2,'p2','POP 2',1),(3,'p3','POP 3',NULL)",
  );
} else {
  sqlite.exec(`
    CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT NOT NULL,phone TEXT NOT NULL,mobile_number TEXT,username TEXT,pppoe_username TEXT,client_code TEXT UNIQUE,archived_at TEXT,package_id INTEGER,mikrotik_router_id INTEGER,zone TEXT,branch_id INTEGER,pop_id INTEGER,email TEXT,address TEXT,monthly_bill REAL,mikrotik_profile TEXT,billing_status TEXT,billing_day INTEGER,expire_date TEXT,connection_date TEXT,updated_at TEXT);
    CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,price REAL,is_active INTEGER,mikrotik_router_id INTEGER);
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,host TEXT,username TEXT,password_ciphertext TEXT,branch_id INTEGER,pop_id INTEGER,is_active INTEGER DEFAULT 1);
    CREATE TABLE legacy_client_codes(client_code TEXT COLLATE NOCASE PRIMARY KEY,customer_id INTEGER);
    CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
    CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER,pop_id INTEGER);
    CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER,access_level TEXT DEFAULT 'full');
  `);
}
const migration = readFileSync(
  new URL("../migrations/2026-12-05-client-bulk-import.sql", import.meta.url),
  "utf8",
);
sqlite.exec(migration);
sqlite.exec(migration);
function prepare(sql, args = []) {
  return {
    bind: (...values) => prepare(sql, values),
    async all() {
      return { results: sqlite.prepare(sql).all(...args) };
    },
    async first(key) {
      const row = sqlite.prepare(sql).get(...args);
      return key ? (row?.[key] ?? null) : (row ?? null);
    },
    async run() {
      return { meta: sqlite.prepare(sql).run(...args) };
    },
  };
}
const db = {
  prepare,
  async batch(statements) {
    sqlite.exec("BEGIN");
    try {
      for (const s of statements) await s.run();
      sqlite.exec("COMMIT");
    } catch (e) {
      sqlite.exec("ROLLBACK");
      throw e;
    }
  },
};
const env = {
  DB: db,
  tenant: "tenant-a",
  staff: { staffId: 4, permissions: ["*"] },
  head: true,
  wizard: true,
};
const request = new Request("https://example.test/customers/bulk-import");
const access = () => server.importAccess(env, request);
const head = await access();
assert.equal(head.settings.max_bulk_import_rows, 5000);
assert.equal(head.settings.pdf_enabled, 0);
await assert.rejects(
  server.importAccess({ ...env, tenant: "tenant-b" }, request),
  (e) => e.status === 403,
);
sqlite.exec(
  "INSERT INTO erp_mikrotik_routers(id,name,host,username,password_ciphertext,branch_id,pop_id) VALUES (11,'R1','test','test','test',1,2),(12,'R2','test2','test','test',NULL,3); INSERT INTO staff_branch_scopes(staff_id,branch_id,pop_id) VALUES (7,1,2)",
);
const staff = {
  ...head,
  head: false,
  staff: { staffId: 7, permissions: ["customers.create", "customers.update"] },
};
const post = (actor, rows, options = {}) =>
  server.processChunk(actor, {
    operation: "commit",
    job_id: randomUUID(),
    format: "csv",
    offset: 0,
    total: rows.length,
    rows,
    ...options,
  });
const name = { name: "Only name", zone: "North", balance_due: "150.00" };
const id = randomUUID();
const first = await post(head, [name], { job_id: id });
assert.equal(first.rows[0].decision, "create");
const imported = sqlite.prepare("SELECT phone,mobile_number FROM customers WHERE client_code=?").get("IMP-" + id + "-1");
assert.equal(imported.phone, "");
assert.equal(imported.mobile_number, null);
assert.deepEqual(await post(head, [name], { job_id: id }), first);
assert.equal((await post(head, [name])).rows[0].decision, "skip");
await assert.rejects(
  post(head, [{ name: "changed" }], { job_id: id }),
  (e) => e.status === 409,
);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM customers").get().n, 1);
assert.equal(sqlite.prepare("SELECT zone FROM customers").get().zone, "North");
assert.equal(
  sqlite.prepare("SELECT balance_due FROM client_import_metadata").get()
    .balance_due,
  "150.00",
);
await assert.rejects(post(staff, [name]), (e) => e.status === 403);
await assert.rejects(
  post(staff, [name], { router_id: 12 }),
  (e) => e.status === 403,
);
await assert.rejects(
  post({ ...head, wizard: false }, [name]),
  (e) => e.status === 403,
);
await assert.rejects(
  post(head, [name], { format: "pdf" }),
  (e) => e.status === 403,
);
await assert.rejects(
  post(head, [name], { total: 5001 }),
  (e) => e.status === 400,
);
await assert.rejects(
  post(head, Array(251).fill(name)),
  (e) => e.status === 400,
);
const orig = { username: "000013", client_code: "00007", phone: "1712345678" };
assert.equal(
  (await post(staff, [orig], { router_id: 11 })).rows[0].decision,
  "create",
);
const got = sqlite
  .prepare(
    "SELECT branch_id,pop_id,phone,name FROM customers WHERE client_code='00007'",
  )
  .get();
assert.deepEqual(
  { ...got },
  { branch_id: 1, pop_id: 2, phone: "01712345678", name: "000013" },
);
assert.equal((await post(head, [orig])).rows[0].decision, "skip");
await assert.rejects(server.saveOptions(staff, {}), (e) => e.status === 403);
await server.saveOptions(head, {
  revision: 1,
  duplicate_mode: "update",
  pdf_enabled: true,
  max_bulk_import_rows: 5000,
});
const unrestricted = await access(),
  scoped = { ...staff, settings: unrestricted.settings };
assert.equal((await post(unrestricted, [name])).rows[0].decision, "review");
assert.equal(
  (
    await post(scoped, [{ ...orig, name: "Updated" }], {
      format: "pdf",
      router_id: 11,
    })
  ).rows[0].decision,
  "update",
);
assert.equal(
  sqlite.prepare("SELECT name FROM customers WHERE client_code='00007'").get()
    .name,
  "Updated",
);
assert.equal(
  (
    await post(
      {
        ...scoped,
        staff: { ...staff.staff, permissions: ["customers.create"] },
      },
      [orig],
      { router_id: 11 },
    )
  ).rows[0].decision,
  "review",
);
await post(unrestricted, [{ username: "outside" }], { router_id: 12 });
const foreign = await post(
  scoped,
  [{ username: "outside", name: "Cannot overwrite" }],
  { router_id: 11 },
);
assert.equal(foreign.rows[0].decision, "review");
assert.equal(
  sqlite.prepare("SELECT name FROM customers WHERE username='outside'").get()
    .name,
  "outside",
);
sqlite.exec(
  "UPDATE staff_branch_scopes SET access_level='read' WHERE staff_id=7",
);
await assert.rejects(
  post(scoped, [{ name: "Read only" }], { router_id: 11 }),
  (e) => e.status === 403,
);
sqlite.exec(
  "INSERT INTO staff_direct_pop_scopes(staff_id,pop_id) VALUES (7,3)",
);
assert.equal(
  (await post(scoped, [{ name: "Direct POP" }], { router_id: 12 })).rows[0]
    .decision,
  "create",
);
const batch = Array.from({ length: 250 }, (_, i) => ({
  username: "batch-" + i,
}));
const batchId = randomUUID(),
  opts = { job_id: batchId, total: 252 };
assert.equal((await post(unrestricted, batch, opts)).ready, 250);
const tail = await post(unrestricted, [batch[0], { username: "final" }], {
  ...opts,
  offset: 250,
});
assert.deepEqual(
  tail.rows.map((r) => r.decision),
  ["skip", "create"],
);
assert.equal(
  sqlite
    .prepare(
      "SELECT count(*) AS n FROM client_import_results WHERE payload!='{}'",
    )
    .get().n,
  0,
);
console.log(
  "PASS — headers, CSV, identifiers, validation, tenant binding, Branch/POP, PDF toggle, skip/update, retries and 250+2 atomic chunks.",
);

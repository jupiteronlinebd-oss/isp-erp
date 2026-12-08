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
  "Legacy Client Code": "legacy_client_code",
  "Old Customer ID": "legacy_client_code",
  "Old Customer Code": "legacy_client_code",
  "Old Client Code": "legacy_client_code",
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
for (const code of ["00007190", "7190", "NBQP312", "client-01/a"])
  assert.deepEqual(
    common.normalizeRow({ name: "Legacy example", "Old Customer ID": code }),
    { row: { name: "Legacy example", legacy_client_code: code }, issues: [] },
  );
for (const code of ["Id 313 >> 313", "Id no 522 Age 120tk pathano hoise", "a".repeat(65), Number.MAX_SAFE_INTEGER + 1, 1.5])
  assert.ok(common.normalizeRow({ name: "Invalid legacy example", legacy_client_code: code }).issues.length);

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
    CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
    CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER,pop_id INTEGER);
    CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER,access_level TEXT DEFAULT 'full');
  `);
}
sqlite.exec(readFileSync(
  new URL("../migrations/2026-11-28-paybill-legacy-client-codes.sql", import.meta.url),
  "utf8",
));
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
// Preview leaves both customers and alias ownership untouched. Numeric-looking
// old codes are aliases; the new ERP still allocates its own primary keys.
const legacyJob = randomUUID();
const legacyNew = {
  username: "legacy-source-new",
  client_code: "visible-new",
  name: "Legacy source example",
  legacy_client_code: "00007190",
};
const beforePreview = sqlite.prepare("SELECT count(*) AS n FROM customers").get().n;
assert.equal((await post(head, [legacyNew], { operation: "preview", job_id: legacyJob })).rows[0].decision, "create");
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM customers").get().n, beforePreview);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM legacy_client_codes").get().n, 0);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM client_import_jobs WHERE job_id=?").get(legacyJob).n, 0);
const legacyReceipt = await post(head, [legacyNew], { job_id: legacyJob });
const newOwner = sqlite.prepare("SELECT id,username,client_code FROM customers WHERE username=?").get(legacyNew.username);
assert.equal(legacyReceipt.rows[0].decision, "create");
assert.notEqual(newOwner.id, 7190);
assert.equal(newOwner.client_code, "visible-new");
assert.deepEqual(
  { ...sqlite.prepare("SELECT client_code,customer_id FROM legacy_client_codes WHERE client_code=?").get("00007190") },
  { client_code: "00007190", customer_id: newOwner.id },
);
assert.deepEqual(await post(head, [legacyNew], { job_id: legacyJob }), legacyReceipt);
await assert.rejects(post(head, [{ ...legacyNew, legacy_client_code: "00007191" }], { job_id: legacyJob }), (e) => e.status === 409);
assert.equal((await post(head, [{ name: "Unpadded old identifier", legacy_client_code: "7190" }])).rows[0].decision, "create");
assert.notEqual(sqlite.prepare("SELECT customer_id FROM legacy_client_codes WHERE client_code='7190'").get().customer_id, newOwner.id);
assert.equal((await post(head, [{ ...orig, legacy_client_code: "not-linked-in-skip-mode" }])).rows[0].decision, "skip");
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM legacy_client_codes WHERE client_code='not-linked-in-skip-mode'").get().n, 0);
assert.deepEqual(
  (await post(head, [
    { username: "alias-file-first", legacy_client_code: "Legacy-DUP1" },
    { username: "alias-file-second", legacy_client_code: "legacy-dup1" },
  ])).rows.map((r) => r.decision),
  ["create", "skip"],
);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM customers WHERE username='alias-file-second'").get().n, 0);
// A skipped existing row does not create an alias, but its proposed old code
// still belongs to that row's declaration in this file. It cannot be claimed
// by a different new customer in a later chunk after raw payload cleanup.
const skippedAliasJob = randomUUID();
assert.equal((await post(head, [{ ...orig, legacy_client_code: "skip-declared-alias" }], { job_id: skippedAliasJob, total: 2 })).rows[0].decision, "skip");
assert.equal((await post(head, [{ username: "must-not-claim-skipped-alias", legacy_client_code: "SKIP-DECLARED-ALIAS" }], { job_id: skippedAliasJob, total: 2, offset: 1 })).rows[0].decision, "skip");
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM legacy_client_codes WHERE client_code='skip-declared-alias'").get().n, 0);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM customers WHERE username='must-not-claim-skipped-alias'").get().n, 0);
for (const field of ["username", "client_code"]) {
  const job = randomUUID(), alias = "skipped-cross-key-" + field;
  assert.equal((await post(head, [{ ...orig, legacy_client_code: alias }], { job_id: job, total: 2 })).rows[0].decision, "skip");
  const later = { username: "must-not-create-" + field, name: "Cross-key duplicate", [field]: alias.toUpperCase() };
  assert.equal((await post(head, [later], { job_id: job, total: 2, offset: 1 })).rows[0].decision, "skip");
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM customers WHERE username=?").get(later.username).n, 0);
}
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
// A reviewed update can attach an explicit old code to an existing customer,
// without renumbering the current ID or replacing current login identifiers.
const originalOwner = sqlite.prepare("SELECT id FROM customers WHERE client_code='00007'").get().id;
const linkJob = randomUUID();
const linkRow = { ...orig, name: "Linked existing client", legacy_client_code: "252" };
const linkReceipt = await post(unrestricted, [linkRow], { job_id: linkJob });
assert.equal(linkReceipt.rows[0].decision, "update");
assert.equal(sqlite.prepare("SELECT customer_id FROM legacy_client_codes WHERE client_code='252'").get().customer_id, originalOwner);
assert.deepEqual(
  { ...sqlite.prepare("SELECT id,username,client_code FROM customers WHERE id=?").get(originalOwner) },
  { id: originalOwner, username: "000013", client_code: "00007" },
);
assert.deepEqual(await post(unrestricted, [linkRow], { job_id: linkJob }), linkReceipt);
for (const conflict of [
  { ...orig, legacy_client_code: "00007190" },
  { ...orig, legacy_client_code: "visible-new" },
  { username: "unrelated-login", legacy_client_code: "252" },
]) {
  const result = await post(unrestricted, [conflict]);
  assert.equal(result.rows[0].decision, "review");
}
assert.equal(sqlite.prepare("SELECT customer_id FROM legacy_client_codes WHERE client_code='00007190'").get().customer_id, newOwner.id);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM legacy_client_codes WHERE client_code='visible-new'").get().n, 0);

await post(unrestricted, [{ username: "archived-legacy-owner", legacy_client_code: "archived-code" }]);
sqlite.exec("UPDATE customers SET archived_at='2026-01-01' WHERE username='archived-legacy-owner'");
const archivedAlias = await post(unrestricted, [{ name: "Cannot claim archived owner", legacy_client_code: "archived-code" }]);
assert.equal(archivedAlias.rows[0].decision, "review");
assert.deepEqual(archivedAlias.rows[0].issues, ["Identifier unavailable"]);
// A corrupt pre-existing dangling alias must never become an update/no-op that
// reports success. Inject one only in this isolated local fixture.
sqlite.exec("PRAGMA foreign_keys=OFF; INSERT INTO legacy_client_codes(client_code,customer_id) VALUES('dangling-code',99999999); PRAGMA foreign_keys=ON");
const dangling = await post(unrestricted, [{ name: "Cannot claim dangling owner", legacy_client_code: "dangling-code" }]);
assert.equal(dangling.rows[0].decision, "review");
assert.deepEqual(dangling.rows[0].issues, ["Identifier unavailable"]);
sqlite.exec("DELETE FROM legacy_client_codes WHERE client_code='dangling-code'");

// Different keys pointing to the same customer must not produce two competing
// updates in one transaction, or silently rename it in a later chunk.
const identityJob = randomUUID();
const identityRows = [
  { username: orig.username, name: "First reviewed identity", legacy_client_code: "identity-first" },
  { client_code: orig.client_code, name: "Second conflicting identity", legacy_client_code: "identity-second" },
];
assert.deepEqual((await post(unrestricted, identityRows, { job_id: identityJob })).rows.map((r) => r.decision), ["update", "skip"]);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM legacy_client_codes WHERE client_code='identity-second'").get().n, 0);
const aliasChunkJob = randomUUID();
await post(unrestricted, [{ username: "alias-chunk-first", name: "First chunk", legacy_client_code: "Chunk-Legacy" }], { job_id: aliasChunkJob, total: 2 });
const aliasTail = await post(unrestricted, [{ name: "Must not replace first chunk", legacy_client_code: "chunk-legacy" }], { job_id: aliasChunkJob, total: 2, offset: 1 });
assert.equal(aliasTail.rows[0].decision, "skip");
assert.equal(sqlite.prepare("SELECT name FROM customers WHERE username='alias-chunk-first'").get().name, "First chunk");

// The live plan is recomputed during commit. Taking a code after preview cannot
// trick the importer into moving the code from its new owner.
const raceJob = randomUUID();
const raceRow = { username: "race-target", legacy_client_code: "RACE-CODE" };
assert.equal((await post(unrestricted, [raceRow], { job_id: raceJob, operation: "preview" })).rows[0].decision, "create");
await post(unrestricted, [{ username: "race-owner", legacy_client_code: "RACE-CODE" }]);
assert.equal((await post(unrestricted, [raceRow], { job_id: raceJob })).rows[0].decision, "review");
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM customers WHERE username='race-target'").get().n, 0);

// Simulate a storage trigger swallowing one alias write: the ownership
// postcondition rolls back every customer, alias, receipt and checkpoint.
const rollbackJob = randomUUID();
const rollbackRows = [
  { username: "rollback-good", legacy_client_code: "ROLL-GOOD" },
  { username: "rollback-held", legacy_client_code: "ROLL-HOLD" },
];
sqlite.exec("CREATE TRIGGER test_drop_alias BEFORE INSERT ON legacy_client_codes WHEN NEW.client_code='ROLL-HOLD' BEGIN SELECT RAISE(IGNORE); END");
await assert.rejects(post(unrestricted, rollbackRows, { job_id: rollbackJob }), /client_import_state_changed/);
for (const table of ["client_import_jobs", "client_import_chunks", "client_import_results"])
  assert.equal(sqlite.prepare(`SELECT count(*) AS n FROM ${table} WHERE job_id=?`).get(rollbackJob).n, 0);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM customers WHERE username LIKE 'rollback-%'").get().n, 0);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM legacy_client_codes WHERE client_code LIKE 'ROLL-%'").get().n, 0);
sqlite.exec("DROP TRIGGER test_drop_alias");
assert.equal((await post(unrestricted, rollbackRows, { job_id: rollbackJob })).ready, 2);

// Exercise the requested population size with synthetic records using the
// existing 5,000-row file limit and 250-row atomic chunks, not a parallel loader.
let sourceOffset = 0;
for (const total of [5000, 2191]) {
  const scaleJob = randomUUID();
  for (let offset = 0; offset < total; offset += common.chunkSize) {
    const rows = Array.from({ length: Math.min(common.chunkSize, total - offset) }, (_, i) => {
      const number = String(sourceOffset + offset + i + 1).padStart(5, "0");
      return { username: "migration-scale-" + number, legacy_client_code: "SCALE-" + number };
    });
    const result = await post(unrestricted, rows, { job_id: scaleJob, total, offset });
    assert.equal(result.ready, rows.length);
  }
  assert.equal(sqlite.prepare("SELECT next_offset FROM client_import_jobs WHERE job_id=?").get(scaleJob).next_offset, total);
  sourceOffset += total;
}
assert.equal(sourceOffset, 7191);
assert.deepEqual(
  { ...sqlite.prepare("SELECT count(*) AS aliases,count(DISTINCT customer_id) AS owners FROM legacy_client_codes WHERE client_code LIKE 'SCALE-%'").get() },
  { aliases: 7191, owners: 7191 },
);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM legacy_client_codes l LEFT JOIN customers c ON c.id=l.customer_id WHERE c.id IS NULL").get().n, 0);
assert.equal((await access()).settings.max_bulk_import_rows, 5000);
assert.equal(common.chunkSize, 250);
assert.equal(
  sqlite
    .prepare(
      "SELECT count(*) AS n FROM client_import_results r WHERE payload!='{}' AND (json_type(payload)!='object' OR json_extract(payload,'$.legacy_key') IS NULL OR length(json_extract(payload,'$.legacy_key'))!=64 OR json_extract(payload,'$.legacy_key') GLOB '*[^0-9a-f]*' OR EXISTS(SELECT 1 FROM json_each(r.payload) WHERE key!='legacy_key'))",
    )
    .get().n,
  0,
);
console.log(
  "PASS — headers, CSV, tenant/Branch/POP guards, skip/update, literal legacy aliases, preview/replay/collision checks, atomic rollback, 250-row chunks and 7,191 synthetic customer mappings across two files.",
);

// Synthetic SQLite, calendar and in-memory transport. No live credentials or network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
const load = async (path) => {
  const b = await build({
    entryPoints: [path],
    write: false,
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["cloudflare:*"],
  });
  return import(
    "data:text/javascript;base64," +
      Buffer.from(b.outputFiles[0].contents).toString("base64")
  );
};
const { firstBill, readTrace, renderComment } = await load(
  "app/lib/client-workflow.ts",
);
assert.deepEqual(firstBill("2026-11-20", 15, "600", true), {
  days: 25,
  end: "2026-12-15",
  amount: 500,
});
assert.equal(firstBill("2026-11-20", 15, "600", false).amount, 600);
assert.deepEqual(firstBill("2028-02-29", 31, "1000", true), {
  days: 31,
  end: "2028-03-31",
  amount: 1000,
});
assert.equal(firstBill("2026-02-29", 15, "600", false), null);
assert.equal(firstBill("2026-12-31", 1, "310", true).amount, 10);
assert.equal(
  renderComment("{client_code} {name} {zone}", {
    client_code: "7",
    name: "A\nB",
  }),
  "7 A B",
);
const sql = new DatabaseSync(":memory:");
sql.exec(
  "PRAGMA foreign_keys=on; CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT); INSERT INTO customers VALUES(99,'ABC-99');",
);
const migration = readFileSync(
  "migrations/2026-12-25-customer-fiber-traces.sql",
  "utf8",
);
sql.exec(migration);
sql.exec(migration);
const db = {
  prepare(query) {
    let args = [];
    const q = sql.prepare(query);
    return {
      bind(...values) {
        args = values;
        return this;
      },
      first() {
        return q.get(...args);
      },
      run() {
        return q.run(...args);
      },
    };
  },
};
const env = { DB: db, PAYMENT_POLICY_MODE: "owner_standalone" };
const { traceWrite, latestInvoiceLabel } = await load(
  "app/lib/onboarding-data.server.ts",
);
sql.exec(`CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,archived_at TEXT);
CREATE TABLE payments(customer_id INTEGER,invoice_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT);`);
assert.equal(await latestInvoiceLabel(db, 99), "Pending");
sql.exec(`INSERT INTO invoices VALUES(1,99,600,'unpaid',NULL),(2,98,0,'paid',NULL),(3,99,0,'paid','archived');
INSERT INTO payments VALUES(98,1,600,0,'completed'),(99,1,600,0,'pending');`);
assert.equal(await latestInvoiceLabel(db, 99), "Due");
assert.equal(await latestInvoiceLabel(db, 98), "Free");
sql.exec("INSERT INTO payments VALUES(99,1,200,0,'completed')");
assert.equal(await latestInvoiceLabel(db, 99), "Partial");
sql.exec("INSERT INTO payments VALUES(99,1,350,50,'completed')");
assert.equal(await latestInvoiceLabel(db, 99), "Paid");
const layout = { fields: [{ id: "fiber_code", hidden: false }] };
const form = new FormData();
for (const [k, v] of Object.entries({
  trace_revision: "0",
  upstream_cores: "12",
  splitter_name: "West cabinet",
  splitter_ratio: "4",
  splitter_port: "5",
}))
  form.set(k, v);
assert.throws(() => readTrace(form));
form.set("splitter_port", "3");
await assert.rejects(traceWrite(env, { fields: [] }, form));
const insert = await traceWrite(env, layout, form);
sql.exec("INSERT INTO customers VALUES(100,'ABC-100')");
insert.run();
assert.equal(sql.prepare("SELECT last_insert_rowid() id").get().id, 100);
assert.equal(
  sql.prepare("SELECT customer_id FROM customer_fiber_traces").get()
    .customer_id,
  100,
);
assert.equal(
  sql
    .prepare(
      "SELECT count(*) n FROM customer_fiber_traces WHERE tenant_id='different'",
    )
    .get().n,
  0,
);
assert.equal(
  sql.prepare("SELECT client_code FROM customers WHERE id=99").get()
    .client_code,
  "ABC-99",
);
form.set("trace_revision", "1");
form.set("source_label", "OLT 1");
const stale = await traceWrite(env, layout, form, 100);
(await traceWrite(env, layout, form, 100)).run();
assert.throws(() => stale.run(), /CHECK/);
await assert.rejects(traceWrite(env, layout, form, 100), /changed/);
assert.equal(
  sql.prepare("SELECT revision FROM customer_fiber_traces").get().revision,
  2,
);
assert.deepEqual(sql.prepare("pragma foreign_key_check").all(), []);
sql.close();
const { ownedComment, customerMarker, writeComment, managedPatch } = await load(
  "app/lib/managed-pppoe-comment.server.ts",
);
const fixture = {
  PPPOE_ENCRYPTION_KEY: Buffer.from(
    crypto.getRandomValues(new Uint8Array(32)),
  ).toString("base64"),
};
const acct = {
  tenant: "example",
  routerId: 10,
  customerId: 4,
  username: "local",
};
let row = {
    ".id": "*1",
    name: "local",
    service: "pppoe",
    comment: customerMarker(4),
  },
  writes = 0,
  checks = 0;
const call = async (path, method, body) => {
  if (!method) return [{ ...row }];
  assert.equal(path, "/ppp/secret/*1");
  assert.equal(method, "PATCH");
  assert.deepEqual(Object.keys(body), ["comment"]);
  assert.ok(managedPatch(body));
  assert.ok(!managedPatch({ ...body }));
  writes++;
  row = { ...row, ...body };
};
const apply = () =>
  writeComment(call, fixture, acct, "Example", async () => {
    checks++;
  });
assert.equal(await apply(), "updated");
assert.equal(await apply(), "unchanged");
for (const change of [
  { tenant: "other" },
  { routerId: 1 },
  { customerId: 1 },
  { username: "other" },
])
  assert.equal(
    await ownedComment(fixture, { ...acct, ...change }, row.comment),
    false,
  );
row.comment = row.comment.replace("Example", "Altered");
await assert.rejects(apply());
row.comment = "Operator memo";
await assert.rejects(apply());
row.comment = customerMarker(4);
await assert.rejects(
  writeComment(call, fixture, acct, "Example", async () => {
    throw Error("permission changed");
  }),
);
await assert.rejects(
  writeComment(
    async () => [row, row],
    fixture,
    acct,
    "Example",
    async () => {},
  ),
);
assert.equal(writes, 1);
assert.equal(checks, 1);
console.log(
  "PASS calendar, trace migration, tenant scope, revision conflicts, comment ownership, authorization and readback",
);

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceUrl = new URL("../app/routes/api.role-permissions.tsx", import.meta.url);
const source = await readFile(sourceUrl, "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const { action } = new Function("require", "exports", outputText + "\nreturn exports;")(
  name => {
    assert.equal(name, "../lib/auth.server");
    return {
      getStaffSession: async (env) => env.staffSession,
      isSameOrigin: (request) => request.headers.get("Origin") === new URL(request.url).origin,
    };
  }, {}
);
function dbFixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT UNIQUE);
    CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE);
    CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER, UNIQUE(role_id, permission_id));
    CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
    INSERT INTO roles VALUES(1,'admin'),(2,'super_admin'),(3,'billing_staff');
    INSERT INTO permissions VALUES(1,'billing.read'),(2,'billing.delete');`);
  const DB = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        bind(...args) {
          return { first: async () => stmt.get(...args), all: async () => ({ results: stmt.all(...args) }), run: () => stmt.run(...args) };
        },
      };
    },
    batch: async (statements) => {
      db.exec("BEGIN");
      try {
        const results = statements.map(s => s.run());
        db.exec("COMMIT");
        return results;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
  const send = (body, { role = "admin", origin = "https://fixture.example" } = {}) => action({
    request: new Request("https://fixture.example/api/roles/permissions", {
      method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body),
    }),
    context: { cloudflare: { env: { DB, staffSession: role ? { staffId: 25, role } : null } } },
  });
  const count = table => db.prepare("SELECT COUNT(*) AS entries FROM " + table).get().entries;
  return { db, send, count };
}
const batch = {
  role_key: "billing_staff",
  changes: [
    { permission_key: "billing.read", allowed: true },
    { permission_key: "billing.delete", allowed: false },
  ],
};

test("legacy individual and explicit atomic batch updates retain audit compatibility", async () => {
  const { db, send, count } = dbFixture();
  assert.equal((await send({ role_key: "billing_staff", permission_key: "billing.delete", allowed: true })).status, 200);
  assert.equal((await send(batch)).status, 200);
  const records = db.prepare("SELECT permission_id,allowed FROM role_permissions ORDER BY permission_id").all();
  assert.deepEqual(records.map(row => [row.permission_id, row.allowed]), [[1, 1], [2, 0]]);
  assert.equal(count("erp_audit_logs"), 2);
  const audit = db.prepare("SELECT * FROM erp_audit_logs ORDER BY rowid").all();
  assert.equal(audit[0].action, "role.permission.update");
  assert.equal(audit[1].actor_staff_id, 25);
  assert.deepEqual(JSON.parse(audit[1].after_json), batch.changes);
  db.close();
});
test("rejects unknown, duplicate and invalid keys before any changes or audit writes", async () => {
  const { db, send, count } = dbFixture();
  assert.equal((await send({ ...batch, changes: [batch.changes[0], { permission_key: "missing", allowed: false }] })).status, 404);
  assert.equal((await send({ ...batch, changes: [batch.changes[0], batch.changes[0]] })).status, 400);
  assert.equal((await send({ ...batch, changes: [{ ...batch.changes[0], allowed: "yes" }] })).status, 400);
  assert.equal(count("role_permissions"), 0);
  assert.equal(count("erp_audit_logs"), 0);
  db.close();
});
test("protects built-in administrators and requires an authorized same-origin session", async () => {
  const { db, send, count } = dbFixture();
  for (const role_key of ["admin", "super_admin"]) assert.equal((await send({ ...batch, role_key })).status, 403);
  for (const role of [null, "billing_staff"]) assert.equal((await send(batch, { role })).status, 403);
  assert.equal((await send(batch, { origin: "https://different.example" })).status, 403);
  assert.equal(count("role_permissions"), 0);
  db.close();
});
test("an audit failure rolls back every role write in the D1-style transaction", async () => {
  const { db, send, count } = dbFixture();
  db.exec("CREATE TRIGGER reject_audit BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END;");
  assert.equal((await send(batch)).status, 500);
  assert.equal(count("role_permissions"), 0);
  assert.equal(count("erp_audit_logs"), 0);
  db.close();
});

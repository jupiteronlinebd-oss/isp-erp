// Exercise the real authenticated accounting handler against isolated SQLite.
// No router calls, production D1 access, token changes or billing mutations.
// Run: node scripts/test-pppoe-accounting-customer-scope.mjs
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const transpile = source => ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const collection = {};
runInNewContext(transpile(read("app/lib/mikrotik-collection.server.ts")), {exports:collection});
const grace = {};
runInNewContext(transpile(read("app/lib/customer-grace.ts")), { exports: grace });
const exports = {};
runInNewContext(transpile(read("workers/lib/mikrotik-agent.ts")), {
  exports, module: { exports }, crypto: webcrypto, TextEncoder,
  Request, Response, URL, Date, Intl,
  console: { warn() {}, error() {}, log() {} },
  require(name) {
    if (name.endsWith("ipam-router-binding.server")) return {
      claimAddressBinding:()=>assert.fail("Accounting attempted to claim an IP binding"),
      acknowledgeAddressBinding:()=>assert.fail("Accounting attempted to acknowledge an IP binding"),
    };
    if (name.endsWith("mikrotik-collection.server")) return collection;
    if (name.endsWith("customer-grace")) return grace;
    if (name.endsWith("pppoe-secret.server")) return { decryptPppoeSecret: async () => { throw new Error("Accounting must not decrypt secrets"); } };
    if (name.endsWith("olt-router-discovery.server")) return { recordRouterOltNeighbors: async () => { throw new Error("Accounting must not change discovery"); } };
    if (name.endsWith("network-discovery.server")) return { recordNetworkDiscovery: async () => { throw new Error("Accounting must not change discovery"); } };
    if (name.endsWith("mikrotik-cascade.server")) return { modesFor: async () => [] };
    if (name.endsWith("onu-bridge.server")) return { recordBridgeObservations: async () => { throw new Error("Accounting must not change ONU mappings"); } };
    throw new Error("Unexpected import " + name);
  },
}, { timeout: 3000 });

const tokenA = "josmt_" + "a".repeat(64);
const tokenB = "josmt_" + "b".repeat(64);
const hash = token => createHash("sha256").update(token).digest("hex");

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO settings VALUES('network.mikrotik.collection.inventory.27','{"discovery":false,"ping":false,"graph":false,"monitoring":false}');
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER,connection_mode TEXT);
    CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,token_hash TEXT,pending_token_hash TEXT,is_active INTEGER,profiles_synced_at TEXT);
    CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
    CREATE TABLE btrc_accounting_router_settings(router_id INTEGER PRIMARY KEY,accounting_enabled INTEGER,session_enabled INTEGER,usage_enabled INTEGER,sampling_interval_seconds INTEGER);
    CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
    CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT,username TEXT,protocol_type TEXT,archived_at TEXT,mikrotik_router_id INTEGER,package_id INTEGER);
    INSERT INTO erp_mikrotik_routers VALUES(27,'Test router A',1,'router_agent'),(28,'Test router B',1,'router_agent');
    INSERT INTO network_ingest_routers VALUES(101,27,1,NULL),(102,28,1,NULL);
    INSERT INTO btrc_accounting_router_settings VALUES(101,1,1,1,60),(102,1,1,1,60);
    INSERT INTO packages VALUES(11,27),(22,28);
  `);
  sqlite.exec(read("migrations/0048_client_usage_btrc_accounting.sql"));
  sqlite.exec(read("migrations/0049_accounting_ingest_controls.sql"));
  // Current accounting schema also supports optional IPv6 metadata.
  sqlite.exec("ALTER TABLE network_pppoe_sessions ADD COLUMN ipv6_prefix TEXT; ALTER TABLE network_pppoe_sessions ADD COLUMN ipv6_address TEXT;");
  sqlite.prepare("INSERT INTO mikrotik_router_agent_tokens VALUES(?,?,NULL,1,NULL)").run(27, hash(tokenA));
  sqlite.prepare("INSERT INTO mikrotik_router_agent_tokens VALUES(?,?,NULL,1,NULL)").run(28, hash(tokenB));
  const statements = [];
  const DB = {
    prepare(sql) {
      return {
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() { statements.push(sql); return sqlite.prepare(sql).get(...this.values) ?? null; },
        async all() { statements.push(sql); return { results: sqlite.prepare(sql).all(...this.values) }; },
        async run() { statements.push(sql); return { meta: sqlite.prepare(sql).run(...this.values) }; },
      };
    },
    async batch(batch) {
      sqlite.exec("BEGIN");
      try {
        const results = [];
        for (const statement of batch) results.push(await statement.run());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  function customer(id, username, router, { packageId = null, protocol = "pppoe", archived = null } = {}) {
    sqlite.prepare("INSERT INTO customers VALUES(?,?,?,?,?,?,?)")
      .run(id, "TEST-" + id, username, protocol, archived, router, packageId);
  }
  const rows = table => sqlite.prepare("SELECT * FROM " + table + " ORDER BY id").all().map(row => ({ ...row }));
  return { sqlite, env: { DB }, customer, rows, statements };
}

function record(username, sessionId = "test-session-1", address = "192.0.2.10") {
  return {
    pppoe_username: username, session_id: sessionId, remote_ip: address,
    upload_bytes_total: 200, download_bytes_total: 800, session_uptime: "1m",
  };
}
async function ingest(f, records, { token = tokenA, eventId = "test-event-0001", complete = false } = {}) {
  const request = new Request("https://example.test/api/mikrotik/agent/accounting", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ event_id: eventId, timestamp: new Date().toISOString(), records, snapshot_complete: complete }),
  });
  const response = await exports.handleMikrotikAgentAccounting(request, f.env);
  return { status: response.status, body: await response.json() };
}

{
  const f = fixture();
  try {
    f.customer(1, " Shared.User ", 27);
    f.customer(2, "shared.user", 28);
    let response = await ingest(f, [record("SHARED.USER", "shared-session", "192.0.2.27")]);
    assert.equal(response.status, 200);
    assert.equal(response.body.accepted, 1, "another router's same username must not block this router's customer");
    response = await ingest(f, [record("shared.user", "shared-session", "192.0.2.28")], { token: tokenB });
    assert.equal(response.body.accepted, 1);
    assert.deepEqual(f.rows("network_pppoe_sessions").map(row => [row.router_id, row.customer_id, row.remote_ip]),
      [[101, 1, "192.0.2.27"], [102, 2, "192.0.2.28"]], "identical usernames and session IDs remain router-isolated");
    assert.deepEqual(f.rows("network_pppoe_usage_samples").map(row => [row.router_id, row.customer_id, row.customer_code]),
      [[101, 1, "TEST-1"], [102, 2, "TEST-2"]]);
  } finally { f.sqlite.close(); }
}
{
  const f = fixture();
  try {
    f.customer(2, "foreign-only", 28);
    assert.equal((await ingest(f, [record("foreign-only")], { token: tokenB })).body.accepted, 1);
    const beforeSessions = f.rows("network_pppoe_sessions"), beforeUsage = f.rows("network_pppoe_usage_samples");
    const response = await ingest(f, [record("foreign-only", "test-session-1", "192.0.2.250")]);
    assert.equal(response.status, 200);
    assert.equal(response.body.accepted, 0, "an authenticated router cannot report a different router's unique username");
    assert.deepEqual(f.rows("network_pppoe_sessions"), beforeSessions, "foreign session association and address are preserved");
    assert.deepEqual(f.rows("network_pppoe_usage_samples"), beforeUsage, "no foreign usage sample is inserted or overwritten");
  } finally { f.sqlite.close(); }
}
{
  const f = fixture();
  try {
    f.customer(1, "package-only", null, { packageId: 11, protocol: "PPPoE" });
    f.customer(2, "explicit-wins", 28, { packageId: 11 });
    f.customer(3, "zero-mapping", 0, { packageId: 11 });
    const response = await ingest(f, [record("package-only", "s-package"), record("explicit-wins", "s-explicit"), record("zero-mapping", "s-zero")]);
    assert.equal(response.status, 200);
    assert.equal(response.body.accepted, 1);
    assert.deepEqual(f.rows("network_pppoe_sessions").map(row => row.customer_id), [1], "NULL inherits package router; explicit foreign/zero IDs do not fall back, matching poll semantics");
    assert.equal((await ingest(f, [record("explicit-wins", "s-explicit")], { token: tokenB })).body.accepted, 1,
      "explicit customer router takes precedence over package router");
  } finally { f.sqlite.close(); }
}
{
  const f = fixture();
  try {
    f.customer(1, "archived", 27, { archived: "2026-01-01 00:00:00" });
    f.customer(2, "static-only", 27, { protocol: "static" });
    f.customer(3, "no-router", null);
    f.customer(4, "duplicate", 27);
    f.customer(5, " DUPLICATE ", null, { packageId: 11 });
    const response = await ingest(f, ["archived", "static-only", "no-router", "duplicate", "missing"].map((name, index) => record(name, "s-" + index)));
    assert.equal(response.status, 200);
    assert.equal(response.body.accepted, 0, "archived, non-PPPoE, unmapped, missing and same-router ambiguous customers fail closed");
    assert.deepEqual(f.rows("network_pppoe_sessions"), []);
    assert.deepEqual(f.rows("network_pppoe_usage_samples"), []);
  } finally { f.sqlite.close(); }
}
{
  const f = fixture();
  try {
    f.customer(1, "active-only", 27);
    f.customer(2, "active-only", 27, { archived: "2026-01-01 00:00:00" });
    f.customer(3, "active-only", 27, { protocol: "static" });
    assert.equal((await ingest(f, [record("active-only")])).body.accepted, 1, "ineligible duplicates do not suppress the one eligible mapped client");
    assert.equal(f.rows("network_pppoe_sessions")[0].customer_id, 1);
  } finally { f.sqlite.close(); }
}
{
  const f = fixture();
  try {
    f.customer(1, "mine", 27);
    let response = await ingest(f, [record("mine")], { token: "josmt_" + "c".repeat(64) });
    assert.equal(response.status, 401);
    assert.equal(f.statements.some(sql => /^\s*(?:INSERT|UPDATE|DELETE)/i.test(sql)), false, "unknown token cannot write accounting data");
    f.sqlite.exec("UPDATE mikrotik_router_agent_tokens SET is_active=0 WHERE router_id=27");
    response = await ingest(f, [record("mine")]);
    assert.equal(response.status, 401, "disabled agent credentials remain rejected");
    assert.deepEqual(f.rows("network_pppoe_sessions"), []);
    assert.deepEqual(f.rows("network_pppoe_usage_samples"), []);
  } finally { f.sqlite.close(); }
}
{
  const f = fixture();
  try {
    f.customer(1, "mine", 27);
    f.sqlite.exec("UPDATE btrc_accounting_router_settings SET accounting_enabled=0 WHERE router_id=101");
    const response = await ingest(f, [record("mine")]);
    assert.equal(response.status, 409, "this feature must not silently enable disabled accounting");
    assert.deepEqual(f.rows("network_pppoe_sessions"), []);
    assert.deepEqual(f.rows("network_pppoe_usage_samples"), []);
  } finally { f.sqlite.close(); }
}
console.log("PASS PPPoE accounting customer scope: authenticated router, shared username, foreign rejection, package mapping, ambiguity and disabled sources");

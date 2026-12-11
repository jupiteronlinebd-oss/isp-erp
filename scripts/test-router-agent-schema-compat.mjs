// Regression test for Router Agent polls while optional D1 migrations are pending.
// Run: node scripts/test-router-agent-schema-compat.mjs
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../workers/lib/mikrotik-agent.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  fileName: "mikrotik-agent.ts",
}).outputText;
const exports = {};
const bindingCalls=[];
runInNewContext(js, {
  exports, module: { exports }, crypto: webcrypto, TextEncoder,
  Request, Response, URL, Date, Intl,
  console: { warn() {}, error() {}, log() {} },
  require(name) {
    if (name.endsWith("turbo-boost.server")) return {turboDeliveryProfile:async(_env,_customer,_router,_command,profile)=>profile,acknowledgeTurboBoost:async()=>{}};
    if (name.endsWith("/mikrotik-workspace")) return localModule("mikrotik-workspace");
    if (name.endsWith("/payment-tenant-policy.server")) return localModule("payment-tenant-policy.server");
    if (name.endsWith("ipam-router-binding.server")) return {
      claimAddressBinding:async(_db,id)=>{bindingCalls.push(id);throw Error("D1_ERROR: no such table: ipam_managed_addresses");},
      acknowledgeAddressBinding:async()=>false,
    };
    if (name.endsWith("mikrotik-cascade.server")) return {modesFor:async()=>[]};
    if (name.endsWith("onu-bridge.server")) return {recordBridgeObservations:async()=>0};
    if (name.endsWith("mikrotik-collection.server")) return localModule("mikrotik-collection.server");
    if (name.endsWith("mikrotik-agent-operations-schema.server")) return localModule("mikrotik-agent-operations-schema.server");
    if (name.endsWith("customer-grace")) return localModule("customer-grace");
    if (name.endsWith("pppoe-secret.server")) return { decryptPppoeSecret: async () => "" };
    if (name.endsWith("olt-router-discovery.server")) return { recordRouterOltNeighbors: async () => {} };
    if (name.endsWith("network-discovery.server")) return { recordNetworkDiscovery: async () => ({accepted:0}) };
    if (name.endsWith("router-maintenance.server")) return {routerMaintenance:async()=>({paused:0})};
    throw new Error("Unexpected import " + name);
  },
}, { timeout: 3000 });
function localModule(name){
 const source=readFileSync(new URL("../app/lib/"+name+".ts",import.meta.url),"utf8");
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};
 runInNewContext(js,{exports,require(specifier){
   if(specifier==="./collector-policy.server")return localModule("collector-policy.server");
   if(specifier==="./mikrotik-traffic-read.server")return localModule("mikrotik-traffic-read.server");
   assert.equal(specifier,"./mikrotik-collection");
   return localModule("mikrotik-collection");
 }});
 return exports;
}
const token = "josmt_" + "a".repeat(64);
const tokenHash = createHash("sha256").update(token).digest("hex");

function environment({ collectionRaw=null, legacy = false, unexpected = false, missingOnlineSince = false, heartbeatWriteError = false } = {}) {
  const calls = [], writes = [];
  const identity = {
    collectionRaw, routerId: 27, name: "TEST", isActive: 1, tokenIsActive: 1,
    connectionMode: "router_agent", profilesSyncedAt: null,
    currentTokenHash: tokenHash, pendingTokenHash: null,
  };
  const db = {
    prepare(sql) {
      calls.push(sql);
      return {
        sql,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          if (sql.includes("FROM sqlite_schema") && sql.includes("mikrotik_agent_command_metadata")) return null;
          if (sql.includes("FROM mikrotik_sync_policy")) {
            if (legacy) throw new Error("D1_ERROR: no such table: mikrotik_sync_policy");
            return null;
          }
          if (sql.includes("WHERE t.token_hash=?")) {
            if (unexpected) throw new Error("D1_ERROR: database is locked");
            if (legacy && sql.includes("t.pending_token_hash AS")) {
              throw new Error("D1_ERROR: no such column: t.pending_token_hash");
            }
            return this.values[0] === tokenHash ? identity : null;
          }
          if (sql.includes("WHERE t.pending_token_hash=?")) return null;
          if (sql.includes("SELECT ping_last_requested_at")) {
            if (legacy) throw new Error("D1_ERROR: no such column: ping_last_requested_at");
            return { ping_last_requested_at: null };
          }
          throw new Error("Unexpected first(): " + sql);
        },
        async all() {
          if (sql.includes("FROM mikrotik_agent_commands")) return { results: [] };
          if (sql.includes("JOIN btrc_accounting_router_settings")) {
            if (legacy) throw new Error("D1_ERROR: no such column: t.accounting_last_requested_at");
            return { results: [] };
          }
          if (sql.includes("SELECT id FROM network_ingest_routers")) return { results: [{ id: 11 }] };
          if (sql.includes("FROM network_ping_targets")) {
            if (legacy) throw new Error("D1_ERROR: no such table: network_ping_targets");
            return { results: [] };
          }
          throw new Error("Unexpected all(): " + sql);
        },
        async run() {
          if (sql.includes("online_since_at=CASE")) {
            if (heartbeatWriteError) throw new Error("D1_ERROR: database is locked");
            if (legacy || missingOnlineSince) throw new Error("D1_ERROR: no such column: online_since_at");
          }
          writes.push(sql);
          return { meta: { changes: 1 } };
        },
      };
    },
    async batch(statements) {
      for (const statement of statements) await statement.run();
      return [];
    },
  };
  return { env: { DB: db }, calls, writes };
}

function request(value = token,capability = {}) {
  return new Request("https://erp.jupiterbd.net/api/mikrotik/agent/poll", {
    method: "POST",
    headers: { Authorization: "Bearer " + value, "Content-Type": "application/json" },
    body: JSON.stringify({ agent_version: "1.0", ...capability }),
  });
}

{
  const { env, writes } = environment({ legacy: true });
  const response = await exports.handleMikrotikAgentPoll(request(), env);
  assert.equal(response.status, 200, "legacy authenticated agent must be able to poll");
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.router_id, 27);
  assert.deepEqual(bindingCalls,[],"older pollers must never claim bindings");
  const capable=await exports.handleMikrotikAgentPoll(request(token,{ipam_binding_version:1}),env);
  assert.equal(capable.status,200,"optional IPAM schema must not block heartbeat or billing");
  assert.equal((await capable.json()).ipam_binding,null);
  assert.deepEqual(bindingCalls,[27]);
  assert.equal(body.accounting_due, "false", "do not bypass accounting pacing");
  assert.equal(body.ping_due, "false", "do not run unpaced ping");
  assert.equal(body.telemetry_enabled, "true");
  assert.ok(writes.some(sql => sql.includes("last_seen_at=datetime('now')")), "heartbeat saved");
  assert.ok(writes.some(sql => sql.includes("UPDATE mikrotik_router_agent_tokens SET last_seen_at=datetime('now')")), "legacy schema receives the core heartbeat fallback");
}
{
  const { env, writes } = environment({ legacy: false, missingOnlineSince: true });
  const response = await exports.handleMikrotikAgentPoll(request(), env);
  assert.equal(response.status, 200, "missing uptime metadata must not block authenticated poll");
  assert.equal((await response.json()).ping_due, "true", "independent ping pacing still works");
  assert.ok(writes.some(sql => sql.includes("UPDATE mikrotik_router_agent_tokens SET last_seen_at=datetime('now')")), "fallback must persist liveness");
  assert.ok(writes.some(sql => sql.includes("UPDATE erp_mikrotik_routers SET last_test_at=datetime('now')")), "router test status remains updated");
}
{
  const { env, writes } = environment({ legacy: false });
  const response = await exports.handleMikrotikAgentPoll(request(), env);
  assert.equal(response.status, 200, "fully migrated poll should be unchanged");
  assert.equal((await response.json()).ping_due, "true");
  assert.ok(writes.some(sql => sql.includes("ping_last_requested_at=datetime('now')")));
}
{
  const { env, writes } = environment({ legacy: true });
  const response = await exports.handleMikrotikAgentPoll(
    request("josmt_" + "b".repeat(64)), env);
  assert.equal(response.status, 401, "unknown token must never be accepted");
  assert.equal(writes.length, 0);
}
{
  const { env } = environment({ heartbeatWriteError: true });
  await assert.rejects(exports.handleMikrotikAgentPoll(request(), env), /database is locked/,
    "unexpected heartbeat write failures must not be swallowed");
}
{
  const { env } = environment({ unexpected: true });
  await assert.rejects(exports.handleMikrotikAgentPoll(request(), env), /database is locked/,
    "unexpected DB errors must not be swallowed");
}
{
  const policy={discovery:false,ping:false,graph:false,monitoring:false};
  const {env,writes}=environment({collectionRaw:JSON.stringify(policy)});
  const r=await exports.handleMikrotikAgentPoll(request(),env);
  assert.equal(r.status,200);
  const body=await r.json();assert.deepEqual(body.collection,policy);
  assert.equal(body.ping_due,"false");assert.deepEqual(body.telemetry_targets,[]);
  assert.ok(writes.some(sql=>sql.includes("last_seen_at=datetime('now')")));
  assert.ok(Array.isArray(body.commands));
}
console.log("PASS Router Agent schema compatibility: missing uptime metadata, legacy, modern, rejected key, unexpected DB errors");

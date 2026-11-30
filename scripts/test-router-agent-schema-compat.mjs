// Regression test for Router Agent polls while optional D1 migrations are pending.
// Run: node scripts/test-router-agent-schema-compat.mjs
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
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
    if (name.endsWith("ipam-router-binding.server")) return {
      claimAddressBinding:async(_db,id)=>{bindingCalls.push(id);throw Error("D1_ERROR: no such table: ipam_managed_addresses");},
      acknowledgeAddressBinding:async()=>false,
    };
    if (name.endsWith("router-maintenance.server")) return localModule("router-maintenance.server");
    if (name.endsWith("mikrotik-cascade.server")) return {modesFor:async()=>[]};
    if (name.endsWith("onu-bridge.server")) return {recordBridgeObservations:async()=>0};
    if (name.endsWith("mikrotik-collection.server")) return localModule("mikrotik-collection.server");
    if (name.endsWith("customer-grace")) return localModule("customer-grace");
    if (name.endsWith("pppoe-secret.server")) return { decryptPppoeSecret: async () => "" };
    if (name.endsWith("olt-router-discovery.server")) return { recordRouterOltNeighbors: async () => {} };
    if (name.endsWith("network-discovery.server")) return { recordNetworkDiscovery: async () => ({accepted:0}) };
    throw new Error("Unexpected import " + name);
  },
}, { timeout: 3000 });
function localModule(name){
 const source=readFileSync(new URL("../app/lib/"+name+".ts",import.meta.url),"utf8");
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};runInNewContext(js,{exports});return exports;
}
const token = "josmt_" + "a".repeat(64);
const tokenHash = createHash("sha256").update(token).digest("hex");

function environment({ collectionRaw=null, legacy = false, unexpected = false, missingOnlineSince = false, heartbeatWriteError = false, recoverCommands = null, profileBatch = null, journalDb = null, journalReadError = false, maintenance = null } = {}) {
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
          if (sql.includes("WHERE t.token_hash=?")) {
            if (unexpected) throw new Error("D1_ERROR: database is locked");
            if (legacy && sql.includes("t.pending_token_hash AS")) {
              throw new Error("D1_ERROR: no such column: t.pending_token_hash");
            }
            return this.values[0] === tokenHash ? identity : null;
          }
          if (sql.includes("WHERE t.pending_token_hash=?")) return null;
          if (sql === "SELECT name FROM sqlite_master WHERE type='table' AND name='mikrotik_oracle_command_attempts'") {
            if (journalReadError) throw new Error("D1_ERROR: database is locked");
            // Use real isolated SQLite when supplied; older schemas lack this optional table.
            return journalDb ? journalDb.prepare(sql).get() ?? null : null;
          }
          if (sql.includes("FROM router_maintenance_policies")) {
            assert.deepEqual(this.values,[27]);
            if (legacy) throw new Error("D1_ERROR: no such table: router_maintenance_policies");
            return maintenance;
          }
          if (sql.includes("SELECT ping_last_requested_at")) {
            if (legacy) throw new Error("D1_ERROR: no such column: ping_last_requested_at");
            return { ping_last_requested_at: null };
          }
          throw new Error("Unexpected first(): " + sql);
        },
        async all() {
          if (sql.includes("FROM mikrotik_agent_commands")) return { results: [] };
          if (sql.includes("SELECT c.id,c.username")) return {results:[]};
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
          if (recoverCommands && sql.includes("UPDATE mikrotik_agent_commands") && sql.includes("SET status='pending',claimed_at=NULL,completed_at=NULL,last_error=NULL")) {
            recoverCommands(sql,this.values);
          }
          writes.push(sql);
          return { meta: { changes: 1 } };
        },
      };
    },
    async batch(statements) {
      if (profileBatch && statements.some(s => s.sql.includes("DELETE FROM mikrotik_ppp_profiles"))) return profileBatch(statements);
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
  const {env,writes} = environment({journalReadError:true});
  await assert.rejects(exports.handleMikrotikAgentPoll(request(),env), /database is locked/,
    "a failed ownership lookup must not be treated as absent schema");
  assert.ok(!writes.some(sql=>sql.includes("mikrotik_agent_commands")));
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

{
  // Run the actual poll recovery SQL against isolated SQLite. Emulate the
  // documented D1 50-byte LIKE/GLOB limit so the former query fails here too.
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE mikrotik_agent_commands (id INTEGER PRIMARY KEY, router_id INTEGER NOT NULL, customer_id INTEGER NOT NULL, status TEXT, claimed_at TEXT, completed_at TEXT, last_error TEXT)");
    db.exec("CREATE UNIQUE INDEX idx_mikrotik_agent_one_open_command ON mikrotik_agent_commands(router_id,customer_id) WHERE status IN ('pending','claimed')");
    db.exec("CREATE INDEX idx_mikrotik_agent_command_queue ON mikrotik_agent_commands(router_id,status,id)");
    const selected = "Selected PPPoE profile is not in the latest profile sync";
    const missing = "No MikroTik PPPoE profile is mapped to this client";
    const rows = [
      [1,27,101,"failed",selected+": Home"],
      [2,27,102,"failed",missing],
      [3,27,103,"failed",selected.toUpperCase()],
      [4,28,104,"failed",selected],
      [5,27,105,"failed","Unrelated router failure"],
      [6,27,106,"claimed",selected],
      [7,27,107,"pending",missing],
      [8,27,108,"failed","Prefix: "+selected],
      [9,27,109,"failed",null],
      [10,27,110,"failed",selected.slice(0,-1)],
      [11,27,111,"failed",selected],
      [12,27,111,"failed",missing],
      [13,27,112,"failed",selected],
      [14,27,112,"pending",null],
      [15,27,113,"claimed",null],
      [16,27,113,"failed",missing],
      [17,27,114,"failed",selected],
      [18,27,114,"completed",null],
      [19,27,115,"failed",selected],
      [20,27,115,"failed","Other failure"],
      [21,28,101,"pending",null],
      // Reproduce ten historical warning failures and an existing open
      // command for the same router/customer, without production data.
      ...Array.from({length:10},(_,i)=>[22+i,27,116,"failed",selected]),
      [32,27,116,"pending",null]
    ];
    const insert = db.prepare("INSERT INTO mikrotik_agent_commands VALUES (?,?,?,?,'claimed','completed',?)");
    rows.forEach(row => insert.run(...row));
    const read = () => db.prepare("SELECT id,router_id,customer_id,status,claimed_at,completed_at,last_error FROM mikrotik_agent_commands ORDER BY id").all();
    const before = read();
    let executions = 0;
    const {env} = environment({journalDb:db,recoverCommands(sql,values) {
      for (const match of sql.matchAll(/\b(?:LIKE|GLOB)\s+'([^']*)'/gi)) {
        assert.ok(Buffer.byteLength(match[1])<=50,"D1 pattern exceeds 50 bytes");
      }
      assert.deepEqual(values,[27],"Recovery remains scoped to the authenticated router");
      db.prepare(sql).run(...values);
      executions++;
    }});
    assert.equal((await exports.handleMikrotikAgentPoll(request(token,{agent_version:"1.0"}),env)).status,200);
    assert.equal(executions,0,"Unsupported older agents must not recover warning failures");
    assert.deepEqual(read(),before);
    const response = await exports.handleMikrotikAgentPoll(request(token,{agent_version:"1.21"}),env);
    assert.equal(response.status,200,"Modern agent polls must not hit the D1 pattern limit");
    assert.equal((await response.json()).success,true);
    assert.equal(executions,1);
    const after=read();
    for (const row of after) {
      if ([1,2,3,12].includes(row.id)) {
        assert.equal(row.status,"pending");
        assert.equal(row.claimed_at,null);
        assert.equal(row.completed_at,null);
        assert.equal(row.last_error,null);
      } else {
        assert.deepEqual(row,before[row.id-1],"Unrelated errors, other routers and non-failed commands stay unchanged");
      }
    }
    assert.equal((await exports.handleMikrotikAgentPoll(request(token,{agent_version:"1.21"}),env)).status,200);
    assert.equal(executions,2);
    assert.deepEqual(read(),after,"Repeated polls must preserve the same open commands and never revive older work");
    // A migration becoming available after prior polls must take effect immediately.
    db.exec("CREATE TABLE mikrotik_oracle_command_attempts(command_id INTEGER,customer_id INTEGER,outcome TEXT)");
    db.exec("INSERT INTO mikrotik_agent_commands VALUES(33,27,201,'failed','claimed','completed','No MikroTik PPPoE profile is mapped to this client'),(34,27,202,'failed','claimed','completed','No MikroTik PPPoE profile is mapped to this client'),(35,27,203,'failed','claimed','completed','No MikroTik PPPoE profile is mapped to this client'),(36,27,204,'failed','claimed','completed','No MikroTik PPPoE profile is mapped to this client')");
    db.exec("INSERT INTO mikrotik_oracle_command_attempts VALUES(33,201,'write_rejected'),(900,202,NULL),(901,203,'write_outcome_unconfirmed')");
    assert.equal((await exports.handleMikrotikAgentPoll(request(token,{agent_version:"1.21"}),env)).status,200);
    assert.equal(executions,3);
    assert.deepEqual(read().slice(-4).map(row=>row.status),["failed","failed","failed","pending"],
      "owner, remapped unresolved customer and unconfirmed customer must stay fenced; unrelated legacy recovery still works");
  } finally { db.close(); }
}
{
  const priorBindings=bindingCalls.length;
  const {env,calls,writes}=environment();
  const r=await exports.handleMikrotikAgentPoll(request(token,{agent_version:"1.23",agent_role:"pppoe",active_sessions:[],olt_neighbors:[],ipam_binding_version:1}),env);
  assert.equal(r.status,200);
  const body=await r.json();
  assert.equal(body.agent_role,"pppoe");assert.deepEqual(body.commands,[]);
  assert.equal(body.accounting_due,undefined);assert.equal(body.ping_due,undefined);assert.equal(body.ipam_binding,undefined);
  assert.ok(calls.some(sql=>sql.includes("FROM mikrotik_agent_commands")));
  assert.ok(writes.some(sql=>sql.includes("last_seen_at<=datetime('now','-30 seconds')")));
  assert.ok(!calls.some(sql=>/btrc_accounting_router_settings|network_ping_targets|SELECT id FROM network_ingest_routers|SELECT c.id,c.username|SET status='pending',claimed_at=NULL,completed_at=NULL,last_error=NULL/.test(sql)));
  assert.equal(bindingCalls.length,priorBindings);
}
{
  // Maintenance pauses both the existing legacy recovery and split control delivery.
  for (const capability of [{agent_version:"1.21"},{agent_version:"1.23",agent_role:"pppoe"}]) {
    const {env,calls,writes}=environment({maintenance:{paused:1,revision:2,outage_delay_minutes:null}});
    const r=await exports.handleMikrotikAgentPoll(request(token,capability),env);
    assert.equal(r.status,200);
    assert.deepEqual((await r.json()).commands,[]);
    assert.ok(calls.some(sql=>sql.includes("FROM router_maintenance_policies")));
    assert.ok(!calls.some(sql=>sql.includes("FROM mikrotik_agent_commands")||sql.includes("UPDATE mikrotik_agent_commands")));
    assert.ok(writes.some(sql=>sql.includes("last_seen_at=datetime(\'now\')")));
  }
}
{
  // A successful split control profile refresh must not reopen old failures.
  let recoveryAttempts=0;
  const {env,writes}=environment({recoverCommands(){recoveryAttempts++;}});
  const r=await exports.handleMikrotikAgentPoll(request(token,{agent_version:"1.23",agent_role:"pppoe",profiles:[{name:"fixture"}]}),env);
  assert.equal(r.status,200);
  assert.equal((await r.json()).agent_role,"pppoe");
  assert.ok(writes.some(sql=>sql.includes("INSERT OR REPLACE INTO mikrotik_ppp_profiles")),"actual profile refresh must run");
  assert.ok(writes.some(sql=>sql.includes("SET profiles_synced_at=datetime('now')")));
  assert.equal(recoveryAttempts,0,"profile refresh must not replay historical failed commands");
}
{
  // Execute the actual split profile batch SQL in transactional SQLite,
  // including a failure on the second statement after the scoped delete.
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE mikrotik_ppp_profiles(router_id INTEGER,profile_name TEXT,rate_limit TEXT,local_address TEXT,remote_address TEXT,last_synced_at TEXT,PRIMARY KEY(router_id,profile_name)); CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,profiles_synced_at TEXT); INSERT INTO mikrotik_ppp_profiles VALUES(27,'old',NULL,NULL,NULL,'old'),(28,'other',NULL,NULL,NULL,'old'); INSERT INTO mikrotik_router_agent_tokens VALUES(27,'old'),(28,'old');");
    let batches=0,fail=false;
    const {env}=environment({profileBatch(statements){
      batches++;
      assert.equal(statements.length,3,"profile refresh must use one atomic D1 batch");
      db.exec("BEGIN");
      try {
        for(const [i,statement] of statements.entries()){
          if(fail&&i===1)throw Error("profile insert unavailable");
          db.prepare(statement.sql).run(...statement.values);
        }
        db.exec("COMMIT");
        return [];
      } catch(error){db.exec("ROLLBACK");throw error;}
    }});
    const poll=profiles=>exports.handleMikrotikAgentPoll(request(token,{agent_version:"1.23",agent_role:"pppoe",profiles}),env);
    const read=()=>db.prepare("SELECT router_id,profile_name FROM mikrotik_ppp_profiles ORDER BY router_id,profile_name").all().map(r=>[r.router_id,r.profile_name]);
    for(const profiles of [[],[{}],[{name:"dup"},{name:"dup"}],[{name:"valid"},{}],[{name:42}],[{name:{}}],[{name:"x".repeat(129)}]]){
      assert.equal((await poll(profiles)).status,200);
      assert.equal(batches,0);
    }
    const before=read();
    fail=true;
    await assert.rejects(poll([{name:"new"}]),/profile insert unavailable/);
    assert.deepEqual(read(),before);
    assert.equal(db.prepare("SELECT profiles_synced_at FROM mikrotik_router_agent_tokens WHERE router_id=27").get().profiles_synced_at,"old");
    fail=false;
    const profiles=Array.from({length:500},(_,i)=>({name:"plan-"+i,"rate-limit":"10M/10M"}));
    assert.equal((await poll(profiles)).status,200);
    assert.equal(read().length,501);
    assert.equal(read().at(-1)[1],"other");
    assert.notEqual(db.prepare("SELECT profiles_synced_at FROM mikrotik_router_agent_tokens WHERE router_id=27").get().profiles_synced_at,"old");
    assert.equal(db.prepare("SELECT profiles_synced_at FROM mikrotik_router_agent_tokens WHERE router_id=28").get().profiles_synced_at,"old");
    assert.equal(batches,2);
  }finally{db.close();}
}
{
  const priorBindings=bindingCalls.length;
  const {env,calls,writes}=environment();
  const r=await exports.handleMikrotikAgentPoll(request(token,{agent_version:"1.23",agent_role:"monitor",active_sessions:[],profiles:[{name:"fixture"}],ipam_binding_version:1}),env);
  assert.equal(r.status,200);
  const body=await r.json();
  assert.equal(body.agent_role,"monitor");assert.equal(body.commands,undefined);
  assert.equal(body.accounting_due,"false");assert.equal(body.ipam_binding,undefined);
  assert.ok(calls.some(sql=>sql.includes("JOIN btrc_accounting_router_settings")));
  assert.ok(!calls.some(sql=>/FROM router_maintenance_policies|FROM mikrotik_agent_commands|UPDATE mikrotik_agent_commands|mikrotik_ppp_profiles|SET token_hash=pending_token_hash|last_seen_at=datetime\('now'\)|SELECT ping_last_requested_at/.test(sql)));
  assert.equal(bindingCalls.length,priorBindings);
  assert.equal(writes.length,0);
}
{
  const {env,writes}=environment();
  const r=await exports.handleMikrotikAgentPoll(request(token,{agent_role:"unknown"}),env);
  assert.equal(r.status,400);assert.equal(writes.length,0);
}
{
  // Use the real authenticated ACK handler. Explicit monitor or control-IPAM
  // payloads must be rejected before command lookup, queue writes or IPAM work.
  const ack=(body,value=token)=>new Request("https://erp.jupiterbd.net/api/mikrotik/agent/ack",{
    method:"POST",headers:{Authorization:"Bearer "+value,"Content-Type":"application/json"},body:JSON.stringify(body),
  });
  for(const [body,status] of [
    [{agent_role:"monitor",results:[{id:77,success:true}]},403],
    [{agent_role:"monitor",ipam_binding:{id:77}},403],
    [{agent_role:"pppoe",ipam_binding:{id:77},results:[]},403],
    [{agent_role:"pppoe",ipam_binding:null},403],
    [{agent_role:"unknown",results:[]},400],
  ]){
    const {env,calls,writes}=environment();
    assert.equal((await exports.handleMikrotikAgentAck(ack(body),env)).status,status);
    assert.equal(writes.length,0);
    assert.ok(!calls.some(sql=>sql.includes("mikrotik_agent_commands")||sql.includes("ipam_managed_addresses")));
  }
  for(const body of [{agent_role:"pppoe",agent_version:"1.23",results:[]},{results:[]},[]]){
    const {env,writes}=environment();
    const response=await exports.handleMikrotikAgentAck(ack(body),env);
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{success:true,accepted:0,failed:0});
    assert.equal(writes.length,0);
  }
  const {env,writes}=environment();
  assert.equal((await exports.handleMikrotikAgentAck(ack({ipam_binding:{id:77}}),env)).status,409,"Legacy IPAM ACK remains routed to its existing handler");
  assert.equal((await exports.handleMikrotikAgentAck(ack({agent_role:"pppoe",results:[]},"josmt_"+"b".repeat(64)),env)).status,401);
  assert.equal(writes.length,0);
}
console.log("PASS explicit split ACK role: monitor and control-IPAM denied; legacy envelopes preserved");
console.log("PASS split agent poll: PPPoE commands only, independent monitoring/accounting, legacy compatibility");
console.log("PASS Router Agent D1 pattern limit: current agent poll, exact retry scope, legacy and unrelated commands preserved");
console.log("PASS Router Agent schema compatibility: missing uptime metadata, legacy, modern, rejected key, unexpected DB errors");

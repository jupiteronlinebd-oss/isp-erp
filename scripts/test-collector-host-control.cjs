// Exercise the real control routes and SQLite constraints with an isolated installation.
// The authenticator primitive has its own cryptographic suite; here the fixture controls UV success.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const { DatabaseSync } = require("node:sqlite"),
  ts = require("typescript"),
  { createHash } = require("node:crypto");
const sql = new DatabaseSync(":memory:"),
  digest = async (x) => createHash("sha256").update(x).digest("hex");
const session = "1".repeat(64),
  password = "2".repeat(64),
  tenant = "one",
  origin = "https://erp.example.test";
let actor = { staffId: 1, role: "super_admin" },
  boundTenant = tenant,
  uv = true;
const db = {
  prepare(q) {
    const statement = sql.prepare(q);
    function bound(args) {
      return {
        bind: (...values) => bound(values),
        first: () => statement.get(...args) || null,
        run: () => ({ meta: { changes: Number(statement.run(...args).changes) } }),
        all: () => {
          const results = statement.all(...args);
          return { results, meta: { changes: Number(sql.prepare("SELECT changes() AS c").get().c) } };
        },
      };
    }
    return bound([]);
  },
  async batch(stmts) {
    sql.exec("BEGIN");
    try {
      const result = stmts.map((s) => s.all());
      sql.exec("COMMIT");
      return result;
    } catch (e) {
      sql.exec("ROLLBACK");
      throw e;
    }
  },
};
const read = (p) => fs.readFileSync(p, "utf8");
const mocks = {
  "./auth.server": {
    digestHex: digest,
    isSameOrigin: (r) => r.headers.get("Origin") === origin,
    readSessionToken: () => session,
  },
  "./collector-profiles.server": {
    requireCollectorOperator: () => {
      if (actor.role !== "super_admin") throw new Response(null, { status: 403 });
      return actor;
    },
  },
  "./installation-identity.server": { installationTenant: () => boundTenant },
  "./staff-webauthn.server": {
    configuredPasskeyScope: () => ({ tenantId: boundTenant, origin, rpId: "erp.example.test" }),
    loadStaffPasskey: () => ({ origin, credential_id: "test", sign_count: 0 }),
    toBase64Url: (x) => Buffer.from(x).toString("base64url"),
    verifyNativeAssertion: () => {
      if (!uv) throw Error("invalid assertion");
      return 0;
    },
  },
  "../../scripts/mikrotik/oracle-host-health.py?raw": { default: "fixture" },
  "../../scripts/mikrotik/collector-node.py?raw": { default: "fixture" },
};
function compile(name) {
  const js = ts.transpileModule(read("app/lib/" + name + ".ts"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const mod = { exports: {} };
  Function(
    "module",
    "exports",
    "require",
    js,
  )(mod, mod.exports, (k) => {
    if (!(k in mocks)) throw Error(k);
    return mocks[k];
  });
  return mod.exports;
}
sql.exec(
  "PRAGMA foreign_keys=ON; CREATE TABLE pops(id INTEGER PRIMARY KEY,status TEXT,name TEXT); INSERT INTO pops VALUES(1,'active','One'),(2,'active','Two'); CREATE TABLE staff(id INTEGER PRIMARY KEY); INSERT INTO staff VALUES(1); CREATE TABLE staff_auth(staff_id INTEGER PRIMARY KEY,password_hash TEXT); CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,staff_passkey_required INTEGER); INSERT INTO hrm_staff_account_controls VALUES(1,1); CREATE TABLE staff_passkey_credentials(tenant_id,staff_id,credential_id,sign_count); INSERT INTO staff_passkey_credentials VALUES('one',1,'test',0); CREATE TABLE staff_auth_session_records(tenant_id,staff_id,session_digest,revoked_at_ms,expires_at_ms); CREATE TABLE network_devices(id INTEGER PRIMARY KEY,pop_id,status,name,management_host,ip_address); INSERT INTO network_devices VALUES(1,1,'active','A','192.0.2.1',NULL),(2,2,'active','B','192.0.2.2',NULL);",
);
const ddl = read("migrations/2026-12-09-collector-host-control.sql");
for (const table of [
  "network_router_ping_samples",
  "network_traffic_samples",
  "network_router_link_events",
  "network_accounting_events",
])
  sql.exec("CREATE TABLE " + table + "(router_id,received_at)");
sql.exec(ddl);
sql.exec(ddl);
sql.prepare("INSERT INTO staff_auth VALUES(1,?)").run(password);
async function call(fn, body, bearer, otherHeaders = {}) {
  const req = new Request(origin + "/api/test", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      ...(bearer ? { Authorization: "Bearer " + bearer } : {}),
      ...otherHeaders,
    },
    body: JSON.stringify(body),
  });
  try {
    return await fn(req, { DB: db });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
(async () => {
  mocks["./nms-ingest-body.server.mjs"] = await import("../app/lib/nms-ingest-body.server.mjs");
  mocks["./mikrotik-collection"] = compile("mikrotik-collection");
  mocks["./mikrotik-collection.server"] = compile("mikrotik-collection.server");
  mocks["./collector-operations"] = compile("collector-operations");
  mocks["./nms-snmp-secret.server"] = compile("nms-snmp-secret.server");
  const { hostAdmin, hostMachine, collectionEvidence } = compile("collector-operations.server");
  const admin = (b, h) => call(hostAdmin, b, null, h);
  const begin = async (i) => {
    const r = await admin({ ...i, phase: "challenge" });
    assert.equal(r.status, 200, await r.clone().text());
    return (await r.json()).challenge;
  };
  const confirm = (i, challenge) => admin({ ...i, phase: "confirm", challenge, assertion: {} });
  const enroll = { op: "enroll", node: "", target: "Node A", pop: 1 };
  sql
    .prepare("INSERT INTO staff_auth_session_records VALUES('one',1,?,NULL,?)")
    .run(await digest(session), Date.now() + 600000);
  actor.role = "staff";
  assert.equal((await admin({ ...enroll, phase: "challenge" })).status, 403);
  actor.role = "super_admin";
  assert.equal(
    (await admin({ ...enroll, phase: "challenge" }, { Origin: "https://other.test" })).status,
    403,
  );
  let challenge = await begin(enroll);
  uv = false;
  assert.equal((await confirm(enroll, challenge)).status, 403);
  uv = true;
  assert.equal((await confirm({ ...enroll, pop: 2 }, challenge)).status, 409);
  const issued = await confirm(enroll, challenge);
  assert.equal(issued.status, 200, await issued.clone().text());
  assert.equal((await confirm(enroll, challenge)).status, 409);
  const { id, enrollment: expired } = await issued.json(),
    key = "3".repeat(64);
  assert.equal((await confirm(enroll, await begin(enroll))).status, 409);
  sql.prepare("UPDATE collector_hosts SET enrollment_until=? WHERE id=?").run(Date.now() - 1000, id);
  const reissue = await confirm(enroll, await begin(enroll));
  assert.equal(reissue.status, 200);
  const { id: retriedId, enrollment } = await reissue.json();
  assert.equal(retriedId, id);
  assert.notEqual(enrollment, expired);
  const machine = (b, k = key) => call(hostMachine, { node: id, ...b }, k);
  assert.equal((await machine({ op: "identify" })).status, 401);
  const activate = { op: "activate", key_hash: await digest(key) };
  assert.equal((await machine(activate, expired)).status, 403);
  assert.equal((await machine(activate, enrollment)).status, 200);
  assert.equal((await machine(activate, enrollment)).status, 403);
  assert.equal((await machine({ op: "identify" })).status, 200);
  boundTenant = "two";
  assert.equal((await machine({ op: "identify" })).status, 401);
  boundTenant = tenant;
  const poll = async () => {
    const r = await machine({ op: "poll", capabilities: ["ping"] });
    assert.equal(r.status, 200);
    return (await r.json()).job;
  };
  assert.equal(await poll(), null);
  const ping = { op: "ping", node: id, target: "1" };
  assert.equal((await admin({ ...ping, target: "2", phase: "challenge" })).status, 404);
  assert.equal((await admin({ ...ping, op: "restart", target: "chr", phase: "challenge" })).status, 409);
  assert.equal((await confirm(ping, await begin(ping))).status, 200);
  const ordinaryLifetime = sql.prepare("SELECT expires_ms-created_ms AS lifetime FROM collector_host_actions WHERE operation='ping'").get();
  assert.equal(ordinaryLifetime.lifetime, 120000);
  sql.exec("UPDATE collector_hosts SET last_seen_at=datetime('now','-5 minutes')");
  assert.equal((await machine({ op: "heartbeat", metrics: { cpu_percent: 12.5 } })).status, 200);
  assert.equal(
    JSON.parse(sql.prepare("SELECT metrics FROM collector_hosts").get().metrics).cpu_percent,
    12.5,
  );
  assert.equal(sql.prepare("SELECT status FROM collector_host_actions").get().status, "pending");
  const job = await poll();
  assert.equal(job.address, "192.0.2.1");
  assert.equal(await poll(), null);
  const ack = { op: "ack", id: job.id, lease: job.lease, ok: true, result: "fixture" };
  assert.equal((await machine(ack)).status, 200);
  assert.equal((await machine(ack)).status, 200);
  assert.equal((await machine({ ...ack, ok: false })).status, 409);
  // ACS lifecycle reuses the passkey-bound service lane; it is not a container install capability.
  const { validAction, instanceProfiles } = mocks["./collector-operations"];
  assert.equal(validAction("restart", "genieacs"), true);
  assert.equal(validAction("instance-create", "genieacs"), false);
  assert.equal(instanceProfiles.includes("genieacs"), false);
  const acsIntent = { op: "restart", node: id, target: "genieacs" };
  const acsPoll = (targets) => machine({ op: "poll", capabilities: ["start", "stop", "restart"], targets });
  assert.equal((await acsPoll([])).status, 200);
  assert.equal((await admin({ ...acsIntent, phase: "challenge" })).status, 409);
  assert.equal((await acsPoll(["jupiter-genieacs.service"])).status, 400);
  assert.equal((await acsPoll(["genieacs"])).status, 200);
  const removedServiceChallenge = await begin(acsIntent);
  await acsPoll([]);
  assert.equal((await confirm(acsIntent, removedServiceChallenge)).status, 409);
  await acsPoll(["genieacs"]);
  boundTenant = "two";
  assert.equal((await admin({ ...acsIntent, phase: "challenge" })).status, 404);
  boundTenant = tenant;
  const acsChallenge = await begin(acsIntent);
  uv = false;
  assert.equal((await confirm(acsIntent, acsChallenge)).status, 403);
  uv = true;
  const acsQueued = await confirm(acsIntent, acsChallenge);
  assert.equal(acsQueued.status, 200);
  const acsActionId = (await acsQueued.json()).id;
  assert.equal(sql.prepare("SELECT expires_ms-created_ms AS lifetime FROM collector_host_actions WHERE id=?").get(acsActionId).lifetime,750000);
  assert.equal((await confirm(acsIntent, acsChallenge)).status, 409);
  const acsJob = (await (await acsPoll(["genieacs"])).json()).job;
  assert.equal(acsJob.operation, "restart");
  assert.equal(acsJob.target, "genieacs");
  assert.equal((await (await acsPoll(["genieacs"])).json()).job, null);
  assert.equal((await machine({ op: "ack", id: acsJob.id, lease: acsJob.lease, ok: true, result: "service state active" })).status, 200);
  assert.equal(sql.prepare("SELECT status FROM collector_host_actions WHERE id=?").get(acsJob.id).status, "passed");
  for (const operation of ["start", "stop"]) {
    const intent = { ...acsIntent, op: operation };
    const queued = await confirm(intent, await begin(intent));
    assert.equal(queued.status, 200);
    const queuedId = (await queued.json()).id;
    const receipt = sql.prepare("SELECT created_ms,expires_ms FROM collector_host_actions WHERE id=?").get(queuedId);
    assert.equal(receipt.expires_ms-receipt.created_ms,750000);
    const claimed = (await (await acsPoll(["genieacs"])).json()).job;
    assert.equal(claimed.id,queuedId);
    assert.equal(claimed.expires_ms,receipt.expires_ms);
    assert.equal((await machine({op:"ack",id:claimed.id,lease:claimed.lease,ok:true,result:"fixture completed"})).status,200);
  }
  // The generic maintenance path must never claim or complete CPE support actions.
  const cpeId = crypto.randomUUID(), cpeLease = crypto.randomUUID();
  sql.prepare("INSERT INTO collector_host_actions(tenant_id,id,node_id,operation,target,staff_id,created_ms,expires_ms) VALUES(?,?,?,?,?,?,?,?)")
    .run(tenant,cpeId,id,"cpe-reboot","1",1,Date.now(),Date.now()+600000);
  const cpePoll = await machine({op:"poll",capabilities:["ping","cpe-inspect","cpe-reboot","cpe-wifi"]});
  assert.equal((await cpePoll.json()).job,null);
  assert.equal(sql.prepare("SELECT status FROM collector_host_actions WHERE id=?").get(cpeId).status,"pending");
  sql.prepare("UPDATE collector_host_actions SET status='claimed',lease=? WHERE id=?").run(cpeLease,cpeId);
  assert.equal((await machine({op:"ack",id:cpeId,lease:cpeLease,ok:true,result:"bypass"})).status,409);
  let cpeCalls=0;
  const cpeHandler=async (_env, scope, body)=>{
    cpeCalls++;
    assert.equal(scope.tenant,tenant);
    assert.equal(scope.nodeId,id);
    assert.equal(scope.popId,1);
    assert.equal(scope.tokenHash,await digest(key));
    return Response.json({accepted:true,operation:body.op});
  };
  mocks["./customer-router-support.server"]={claimCpeSupportJob:cpeHandler,authorizeCpeSupportJob:cpeHandler,ackCpeSupportJob:cpeHandler};
  for(const op of ["cpe-poll","cpe-authorize","cpe-ack"]){
    assert.equal((await machine({op})).status,200);
  }
  assert.equal(cpeCalls,3);
  assert.equal((await machine({op:"cpe-poll"},"f".repeat(64))).status,401);
  assert.equal(cpeCalls,3);
  const revoke = { op: "revoke", node: id, target: "host" };
  assert.equal((await confirm(revoke, await begin(revoke))).status, 200);
  assert.equal((await machine({ op: "identify" })).status, 401);
  boundTenant = "owner_standalone";
  sql
    .prepare("INSERT INTO staff_auth_session_records VALUES(?,1,?,NULL,?)")
    .run(boundTenant, await digest(session), Date.now() + 600000);
  sql.prepare("INSERT INTO staff_passkey_credentials VALUES(?,1,'test',0)").run(boundTenant);
  const bootstrapId = crypto.randomUUID(),
    fingerprint = await digest(key);
  const pair = { op: "pair", node: bootstrapId + "." + fingerprint, target: "Oracle fixture", pop: 1 };
  const pairingChallenge = await begin(pair);
  assert.equal((await confirm({ ...pair, pop: 2 }, pairingChallenge)).status, 409);
  assert.equal((await confirm(pair, pairingChallenge)).status, 200);
  const paired = (body) => call(hostMachine, { node: bootstrapId, ...body }, key);
  assert.equal((await paired({ op: "identify" })).status, 200);
  const event = {
    op: "deploy-event",
    id: crypto.randomUUID(),
    event: "deploy 2026-12-01T12:00:00Z " + "a".repeat(40) + " regression failed scripts/test-fixture.py",
  };
  assert.equal((await paired(event)).status, 200);
  assert.equal((await paired(event)).status, 200);
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM collector_host_audit WHERE action_id=?").get(event.id).n,
    1,
  );
  assert.equal((await paired({ ...event, event: "unexpected raw terminal text" })).status, 400);
  assert.equal((await paired({ op: "poll", capabilities: ["deploy-now", "port-check"] })).status, 200);
  const deploy = { op: "deploy-now", node: bootstrapId, target: "host" };
  assert.equal((await confirm(deploy, await begin(deploy))).status, 200);
  assert.equal(
    (await (await paired({ op: "poll", capabilities: ["deploy-now"] })).json()).job.operation,
    "deploy-now",
  );
  boundTenant = tenant;
  assert.throws(() => sql.exec("DELETE FROM collector_host_audit"), /immutable/);
  assert.throws(() => sql.exec("UPDATE collector_host_audit SET event='edit'"), /immutable/);
  sql.exec(
    "CREATE TABLE network_ingest_routers(id,name,is_active,mikrotik_router_id,last_seen_at); CREATE TABLE erp_mikrotik_routers(id,is_active,name); CREATE TABLE settings(key,value); CREATE TABLE network_router_telemetry(router_id,received_at); CREATE TABLE network_ingest_events(router_id,received_at); CREATE TABLE nms_agent_registrations(id,agent_name,is_active); CREATE TABLE nms_ingest_events(agent_id,rejected_reason,received_at); INSERT INTO network_ingest_routers VALUES(1,'new',1,NULL,'2099-01-01'),(2,'retired',0,NULL,NULL); INSERT INTO nms_agent_registrations VALUES(1,'agent',1); INSERT INTO nms_ingest_events VALUES(1,'invalid','2099-01-01');",
  );
  const evidence = async () =>
    (await (await collectionEvidence(new Request(origin), { DB: db })).json()).profiles;
  let rows = await evidence();
  assert.equal(rows[0].collection_active, true);
  assert.equal(rows[0].last_ingest_at, null);
  assert.equal(rows[1].collection_active, false);
  assert.equal(rows[2].last_ingest_at, null);
  sql.exec(
    "INSERT INTO network_router_telemetry VALUES(1,'2026-11-26'); INSERT INTO network_ingest_events VALUES(1,'2026-11-27'); INSERT INTO nms_ingest_events VALUES(1,NULL,'2026-11-28');",
  );
  rows = await evidence();
  assert.equal(rows[0].last_ingest_at, "2026-11-27");
  assert.equal(rows[2].last_ingest_at, "2026-11-28");
  const dbId = crypto.randomUUID(),
    day = "2026-12-01",
    secret = "9".repeat(64),
    encrypted = "isolated ciphertext";
  const folder = "host-vault-v1/" + dbId + "/" + day + "/";
  const manifest = JSON.stringify({
    format: "host-vault-v1",
    database: dbId,
    day,
    ciphertext_sha256: await digest(encrypted),
  });
  const objects = new Map([
    [folder + "database.sql.age", encrypted],
    [folder + "receipt.json", manifest],
    [folder + "verified.sha256", await digest(manifest)],
  ]);
  const vaultEnv = {
    DB: db,
    COLLECTOR_VAULT_DATABASE_ID: dbId,
    BACKUPS: {
      get: async (k) => {
        const text = objects.get(k);
        return text === undefined ? null : { size: text.length, text: async () => text, body: text };
      },
    },
  };
  async function download() {
    const request = new Request(origin + "/api/collector/hosts", {
      method: "POST",
      headers: { Origin: origin },
      body: new URLSearchParams({ ticket: secret }),
    });
    try {
      return await hostAdmin(request, vaultEnv);
    } catch (e) {
      if (e instanceof Response) return e;
      throw e;
    }
  }
  const issueTicket = async (binding) =>
    sql
      .prepare("INSERT INTO collector_vault_downloads VALUES(?,?,?,?,?,?)")
      .run(await digest(secret), "owner_standalone", actor.staffId, binding, day, Date.now() + 60000);
  await issueTicket(await digest(session));
  assert.equal((await download()).status, 403);
  boundTenant = "owner_standalone";
  const saved = actor;
  actor = { ...actor, staffId: 2 };
  assert.equal((await download()).status, 403);
  actor = saved;
  const archive = await download();
  assert.equal(archive.status, 200);
  assert.equal(await archive.text(), encrypted);
  assert.equal(archive.headers.get("X-Content-SHA256"), await digest(encrypted));
  assert.equal((await download()).status, 403);
  await issueTicket(await digest("another-session"));
  assert.equal((await download()).status, 403);
  sql.exec("DELETE FROM collector_vault_downloads");
  await issueTicket(await digest(session));
  objects.set(folder + "verified.sha256", "0".repeat(64));
  assert.equal((await download()).status, 409);
  console.log(
    "PASS renewable enrollment, tenant/POP isolation, session/action-bound UV, installed-only GenieACS lifecycle, busy heartbeat, single claim, ACK replay, revocation, immutable audit, one-time verified vault downloads and ingest evidence.",
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

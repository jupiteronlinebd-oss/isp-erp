import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { readNmsIngestBody } from "../app/lib/nms-ingest-body.server.mjs";

const LIMIT = 1_048_576;
const encoder = new TextEncoder();
const streamRequest = (chunks, headers = {}) => ({
  body: new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  }),
  headers: new Headers(headers),
});

const good = await readNmsIngestBody(streamRequest([encoder.encode('{"event_id":"e1"}') ]));
assert.deepEqual(good, { ok: true, body: { event_id: "e1" } }, "accepts valid JSON without Content-Length");

const multibyte = await readNmsIngestBody(streamRequest([encoder.encode('{"name":"বাংলা"}') ]));
assert.equal(multibyte.ok, true, "decodes valid multibyte UTF-8 by byte count");
assert.equal(multibyte.body.name, "বাংলা");

const digestBytes=encoder.encode('{ "name": "বাংলা" }');
const hashed=await readNmsIngestBody(streamRequest([digestBytes.subarray(0,9),digestBytes.subarray(9)]),1024,true);
assert.equal(hashed.ok,true);
assert.equal(hashed.payloadHash,createHash("sha256").update(digestBytes).digest("hex"));
assert.equal((await readNmsIngestBody(streamRequest([digestBytes]),1024)).payloadHash,undefined);
assert.deepEqual(await readNmsIngestBody(streamRequest([digestBytes]),digestBytes.length-1,true),{ok:false,reason:"too_large"});
const exactBody = `"${"a".repeat(LIMIT - 2)}"`;
assert.equal(encoder.encode(exactBody).byteLength, LIMIT);
const exact = await readNmsIngestBody(streamRequest([encoder.encode(exactBody)]));
assert.equal(exact.ok, true, "accepts exactly 1 MiB");

let cancelled = false;
const overflow = await readNmsIngestBody({
  body: new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(LIMIT));
      controller.enqueue(new Uint8Array([0]));
    },
    cancel() { cancelled = true; },
  }),
  headers: new Headers({ "Content-Length": "1" }),
});
assert.deepEqual(overflow, { ok: false, reason: "too_large" }, "rejects actual bytes above limit despite understated Content-Length");
assert.equal(cancelled, true, "cancels oversized request stream");

const malformedUtf8 = await readNmsIngestBody(streamRequest([new Uint8Array([0x22, 0xff, 0x22])]));
assert.deepEqual(malformedUtf8, { ok: false, reason: "malformed" }, "rejects malformed UTF-8");

const malformedJson = await readNmsIngestBody(streamRequest([encoder.encode("{broken")]));
assert.deepEqual(malformedJson, { ok: false, reason: "malformed" }, "rejects malformed JSON");

const missing = await readNmsIngestBody({ body: null });
assert.deepEqual(missing, { ok: false, reason: "malformed" }, "rejects missing body");


// A forged/missing Content-Length must not bypass the actual stream limit.
const noHeaderOverflow = await readNmsIngestBody(streamRequest([
  new Uint8Array(LIMIT - 1), new Uint8Array([0, 1]),
]));
assert.deepEqual(noHeaderOverflow, { ok: false, reason: "too_large" }, "rejects overflow without Content-Length");

// UTF-8 sequences may span stream chunks without becoming malformed.
const splitUnicode = encoder.encode('{"name":"বাংলা"}');
const split = await readNmsIngestBody(streamRequest([
  splitUnicode.subarray(0, 11), splitUnicode.subarray(11, 13), splitUnicode.subarray(13),
]));
assert.deepEqual(split, { ok: true, body: { name: "বাংলা" } }, "decodes UTF-8 across chunk boundaries");

const ingestRoute = readFileSync("app/routes/api.nms.ingest.tsx", "utf8");
const bearerValidation = ingestRoute.indexOf('if(!/^[0-9a-f]{64}$/i.test(token))');
const tokenLookup = ingestRoute.indexOf('if(!agent||Number(agent.is_active)!==1');
const bodyRead = ingestRoute.indexOf("readNmsIngestBody(request)");
assert.ok(bearerValidation >= 0 && tokenLookup > bearerValidation, "requires bearer authentication and an active registered agent");
assert.ok(bodyRead > tokenLookup, "rejects unauthorized tokens before consuming the request body");

console.log("PASS: NMS ingest body limit, UTF-8/JSON validation and auth-before-body contract");

const { stripTypeScriptTypes } = await import("node:module");
const source = stripTypeScriptTypes(ingestRoute)
  .replace(/^import .*$/gm, "")
  .replace("export async function action", "return async function action");
const alertCalls = [];
const action = new Function("digestHex", "safeSecretEqual", "readNmsIngestBody", "evaluateNmsAlerts", source)(
  value => createHash("sha256").update(value).digest("hex"),
  (a, b) => a === b,
  readNmsIngestBody,
  async (_db, _deviceId, metrics, onus) => { alertCalls.push({metrics, onus}); },
);
let savedEvent;
let failBatch = true;
let loseCommitResponse = false;
let batchCalls = 0;
const DB = {
  prepare(sql) {
    return {
      bind(...params) {
        return {
          sql, params,
          async first() {
            if (sql.includes("token_hash=?")) return { id: 1, token_hash: params[0], is_active: 1 };
            if (sql.includes("nms_agent_device_map")) return { authorized: true };
            if (sql.includes("FROM nms_ingest_events")) return savedEvent;
            throw new Error("Unexpected query");
          },
          async run() {
            assert.match(sql, /^UPDATE nms_agent_registrations/);
          },
        };
      },
    };
  },
  async batch([receipt, observation]) {
    batchCalls++;
    assert.match(receipt.sql, /^INSERT INTO nms_ingest_events/);
    assert.match(observation.sql, /^INSERT INTO nms_metric_samples/);
    if (failBatch) throw new Error("Simulated rolled back batch");
    savedEvent = { agent_id: receipt.params[1], payload_hash: receipt.params[4] };
    if (loseCommitResponse) throw new Error("Simulated committed batch with lost response");
  },
};
const submit = (value = 5) => action({
  context: { cloudflare: { env: { DB } } },
  request: new Request("https://example.test/api/nms/ingest", {
    method: "POST",
    headers: { Authorization: "Bearer " + "a".repeat(64), "Content-Type": "application/json" },
    body: JSON.stringify({
      event_id: "test-event", event_type: "metric", device_id: 1, timestamp: "2026-11-22T00:00:00Z",
      metrics: [{ entity_kind: "device", entity_key: "router", metric_key: "load", value }],
    }),
  }),
});
const rejected = await submit();
assert.equal(rejected.status,503);
assert.equal((await rejected.json()).receipt,undefined);
assert.equal(savedEvent, undefined);
failBatch = false;
const expectedHash = createHash("sha256").update(JSON.stringify({
  event_id:"test-event",event_type:"metric",device_id:1,timestamp:"2026-11-22T00:00:00Z",
  metrics:[{entity_kind:"device",entity_key:"router",metric_key:"load",value:5}],
})).digest("hex");
const expectedReceipt={version:1,scope:"event_commit",event_id:"test-event",device_id:1,payload_hash:expectedHash};
assert.deepEqual(await (await submit()).json(), { success: true, accepted_metrics: 1, receipt:expectedReceipt });
assert.deepEqual(await (await submit()).json(), { success: true, duplicate: true, receipt:expectedReceipt });
const conflict=await submit(6);
assert.equal(conflict.status,409);
assert.equal((await conflict.json()).receipt,undefined);
assert.equal(batchCalls, 2);
// If the batch committed but the storage response was lost, the same
// authenticated event lookup must produce the same receipt, not a new write.
savedEvent=undefined;
loseCommitResponse=true;
assert.deepEqual(await (await submit()).json(),{success:true,duplicate:true,receipt:expectedReceipt});
assert.deepEqual(await (await submit()).json(),{success:true,duplicate:true,receipt:expectedReceipt});
assert.equal(batchCalls,3);
loseCommitResponse=false;
console.log("PASS: NMS ingest retries failed storage and rejects conflicting event replays");


// #524: execute the existing ingest action against real SQLite, including replay
// from two collectors and equal timestamps represented with different offsets.
const { DatabaseSync } = await import("node:sqlite");
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
 CREATE TABLE staff(id INTEGER PRIMARY KEY);
 CREATE TABLE branches(id INTEGER PRIMARY KEY);
 CREATE TABLE pops(id INTEGER PRIMARY KEY);
 CREATE TABLE network_devices(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE customers(id INTEGER PRIMARY KEY);
 CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
 CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER,PRIMARY KEY(role_id,permission_id));
 INSERT INTO branches VALUES(1); INSERT INTO pops VALUES(1);
 INSERT INTO network_devices VALUES(1,1,1); INSERT INTO customers VALUES(1),(2);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
 CREATE TABLE network_device_router_links(device_id INTEGER,router_id INTEGER,removed_at TEXT);
 CREATE TABLE network_ingest_device_map(device_id INTEGER,router_id INTEGER);
 CREATE TABLE network_pppoe_sessions(router_id INTEGER,status TEXT,customer_id INTEGER,pppoe_username TEXT,caller_id TEXT,last_seen_at TEXT);
 INSERT INTO erp_mikrotik_routers VALUES(11,1,1,1);
 INSERT INTO network_ingest_routers VALUES(21,11,1);
 INSERT INTO network_device_router_links VALUES(1,11,NULL);
 INSERT INTO network_pppoe_sessions VALUES(21,'active',1,'first','00:11:22:33:44:55','2026-11-22T00:00:00Z'),(21,'active',2,'second','00:11:22:33:44:66','2026-11-22T00:00:00Z');
`);
sqlite.exec(readFileSync("migrations/0144_nms_runtime_schema.sql","utf8"));
// The later existing migration adds these optional mapping details.
sqlite.exec("ALTER TABLE nms_onu_pppoe_mappings ADD COLUMN router_bridge_interface TEXT; ALTER TABLE nms_onu_pppoe_mappings ADD COLUMN router_vlan_id INTEGER;");
const tokenA="a".repeat(64),tokenB="b".repeat(64);
const hash = v => createHash("sha256").update(v).digest("hex");
for(const [id,token] of [[1,tokenA],[2,tokenB]]){
 sqlite.prepare("INSERT INTO nms_agent_registrations(id,router_device_id,agent_name,token_hash) VALUES(?,1,?,?)").run(id,"fixture-"+id,hash(token));
 sqlite.prepare("INSERT INTO nms_agent_device_map(agent_id,device_id) VALUES(?,1)").run(id);
}
const actual = {
 prepare(sql){return {bind(...params){const stmt=sqlite.prepare(sql);return {
  first:async()=>stmt.get(...params),all:async()=>({results:stmt.all(...params)}),
  execute:()=>({meta:{changes:Number(stmt.run(...params).changes)}}),
  run:async()=>({meta:{changes:Number(stmt.run(...params).changes)}}),
 };}};},
 async batch(stmts){sqlite.exec("BEGIN");try{const result=stmts.map(s=>s.execute());sqlite.exec("COMMIT");return result;}catch(e){sqlite.exec("ROLLBACK");throw e;}}
};
const snapshot = (id,timestamp,counter,oper,status,mac,token=tokenA) => action({
 context:{cloudflare:{env:{DB:actual}}},
 request:new Request("https://example.test/api/nms/ingest",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({event_id:id,event_type:"onu_snapshot",device_id:1,timestamp,
  interfaces:[{if_index:1,if_name:"wan1",rx_octets:counter,tx_octets:counter,oper_status:oper}],
  onus:[{pon_port_key:"pon1",onu_key:"onu1",status,learned_mac:mac,rx_power_dbm:status==="online"?-20:-35}],
 })})
});
const macA="00:11:22:33:44:55",macB="00:11:22:33:44:66";
const t1="2026-11-22T00:00:00Z",t2="2026-11-22T00:01:00Z",t3="2026-11-22T00:02:00Z",t4="2026-11-22T00:03:00Z";
const state=()=>({iface:{...sqlite.prepare("SELECT last_in_octets,last_sample_at,oper_status FROM nms_discovered_interfaces").get()},onu:{...sqlite.prepare("SELECT last_seen_at,status,learned_mac,rx_power_dbm FROM nms_olt_onus").get()},previous:{...sqlite.prepare("SELECT snapshot_at,snapshot_json FROM nms_olt_onu_previous_snapshots").get()},mapping:{...sqlite.prepare("SELECT customer_id,confidence FROM nms_onu_pppoe_mappings").get()}});
assert.equal((await snapshot("s1",t1,100,2,"offline",macA)).status,200);
assert.equal((await snapshot("s3",t3,300,1,"online",macB,tokenB)).status,200);
const latest=state();
assert.equal(latest.iface.last_in_octets,300);
assert.equal(latest.onu.status,"online");
assert.equal(latest.mapping.customer_id,2);
assert.equal(JSON.parse(latest.previous.snapshot_json).status,"offline");
assert.equal(JSON.parse(latest.previous.snapshot_json).synced_at,new Date(t1).toISOString());
assert.equal(alertCalls.at(-1).metrics[0].metric_value,1);
assert.equal(alertCalls.at(-1).onus[0].status,"online");
assert.equal((await snapshot("s2",t2,200,2,"los",macA)).status,200);
assert.deepEqual(state(),latest,"late event may be acknowledged but cannot replace latest snapshots or mapping");
assert.deepEqual(alertCalls.at(-1),{metrics:[],onus:[]},"late snapshot cannot drive derived alerts");
assert.equal((await snapshot("same-time","2026-11-22T06:02:00+06:00",999,2,"offline",macA)).status,200);
assert.deepEqual(state(),latest,"equal instant cannot overwrite current state even if text offset differs");
assert.deepEqual(alertCalls.at(-1),{metrics:[],onus:[]});
assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM nms_ingest_events").get().n,4);
assert.equal(sqlite.prepare("SELECT metric_value FROM nms_metric_samples WHERE metric_key='oper_status' AND source_timestamp=?").get(t2).metric_value,2,"historical port sample retained");
assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM nms_metric_samples WHERE metric_key='rx_bps' AND source_timestamp=?").get(t2).n,0,"no backwards rate computed");
sqlite.exec("UPDATE nms_onu_pppoe_mappings SET confidence='manual'");
assert.equal((await snapshot("s4",t4,400,1,"online",macA)).status,200);
const newest=state();
assert.equal(newest.iface.last_in_octets,400);
assert.equal(JSON.parse(newest.previous.snapshot_json).learned_mac,macB);
assert.deepEqual(newest.mapping,{customer_id:2,confidence:"manual"});
assert.ok(Math.abs(sqlite.prepare("SELECT metric_value FROM nms_metric_samples WHERE metric_key='rx_bps' AND source_timestamp=?").get(t4).metric_value-100*8/60)<1e-6,"next rate uses latest baseline");
const replay=await (await snapshot("s4",t4,400,1,"online",macA)).json();
assert.deepEqual(replay,{success:true,duplicate:true,receipt:{version:1,scope:"event_commit",event_id:"s4",device_id:1,payload_hash:sqlite.prepare("SELECT payload_hash FROM nms_ingest_events WHERE event_id='s4'").get().payload_hash}});
const wrongAgent=await snapshot("s4",t4,400,1,"online",macA,tokenB);
assert.equal(wrongAgent.status,409);
assert.equal((await wrongAgent.json()).receipt,undefined);
assert.deepEqual(state(),newest);
// Exercise the actual alert engine with the already installed NMS schema.
sqlite.exec("ALTER TABLE network_devices ADD COLUMN name TEXT; UPDATE network_devices SET name='Fixture OLT' WHERE id=1; INSERT INTO branches VALUES(2); INSERT INTO network_devices(id,branch_id,pop_id,name) VALUES(2,2,NULL,'Other OLT'); INSERT INTO nms_alert_rules(id,branch_id,pop_id,rule_type,is_enabled) VALUES(101,1,1,'group_power_drop',1),(102,2,NULL,'group_power_drop',1)");
// Keep the actual module exports intact, including synchronous exports added by collector alerts.
const alertSource=stripTypeScriptTypes(readFileSync("workers/lib/nms-alerts.ts","utf8"));
const {evaluatePonLos,evaluateNmsAlerts}=await import(`data:text/javascript;base64,${Buffer.from(alertSource,"utf8").toString("base64")}`);
const recent=new Date(Date.now()-1000).toISOString(),stale=new Date(Date.now()-600000).toISOString();
const setOnu=(device,port,key,status,stamp)=>sqlite.prepare("INSERT INTO nms_olt_onus(olt_device_id,pon_port_key,onu_key,status,last_seen_at) VALUES(?,?,?,?,?) ON CONFLICT(olt_device_id,pon_port_key,onu_key) DO UPDATE SET status=excluded.status,last_seen_at=excluded.last_seen_at").run(device,port,key,status,stamp);
const incidents=()=>sqlite.prepare("SELECT rule_id,device_id,entity_key,resolved_at FROM nms_alert_events WHERE entity_kind='pon' ORDER BY id").all();
setOnu(1,"pon-los","a","los",recent);
setOnu(1,"pon-los","b","los",stale);
setOnu(2,"pon-los","a","los",recent);
await evaluatePonLos(actual,1,["pon-los"]);
assert.equal(incidents().length,0,"stale LOS or another OLT cannot establish a shared outage");
setOnu(1,"pon-los","b","los",recent);
await Promise.all([evaluatePonLos(actual,1,["pon-los"]),evaluatePonLos(actual,1,["pon-los","pon-los"])]);
assert.equal(incidents().length,1,"concurrent collectors create one PON incident");
assert.equal(incidents()[0].rule_id,101,"preserve rule Branch/POP scope");
setOnu(1,"pon-los","a","online",recent);
setOnu(1,"pon-los","b","online",stale);
await evaluatePonLos(actual,1,["pon-los"]);
assert.equal(incidents()[0].resolved_at,null,"stale online status cannot resolve an incident");
setOnu(1,"pon-los","b","unknown",recent);
await evaluatePonLos(actual,1,["pon-los"]);
assert.equal(incidents()[0].resolved_at,null);
setOnu(1,"pon-los","b","online",recent);
await evaluatePonLos(actual,1,["pon-los"]);
assert.ok(incidents()[0].resolved_at,"all known ONUs freshly online establish recovery");
setOnu(1,"pon-los","a","los",recent);setOnu(1,"pon-los","b","los",recent);
const committed=sqlite.prepare("SELECT id,olt_device_id,pon_port_key,onu_key,status,rx_power_dbm FROM nms_olt_onus WHERE olt_device_id=1 AND pon_port_key='pon-los'").all();
await evaluateNmsAlerts(actual,1,[],committed);
assert.equal(incidents().length,2,"next outage creates a new incident via actual alert engine");
assert.equal(incidents()[1].resolved_at,null);
sqlite.close();
console.log("PASS: late/equal NMS snapshot ACK preserves latest state, previous snapshot, rate baseline, alert inputs and manual mapping");
console.log("PASS: fresh PON LOS grouping, concurrent deduplication, Branch/POP scope and evidence-based recovery");

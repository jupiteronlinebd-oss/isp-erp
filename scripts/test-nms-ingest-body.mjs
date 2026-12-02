import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
const { createHash } = await import("node:crypto");
const source = stripTypeScriptTypes(ingestRoute)
  .replace(/^import .*$/gm, "")
  .replace("export async function action", "return async function action");
const alertCalls = [];
const {collectionPermitted}=new Function(stripTypeScriptTypes(readFileSync("app/lib/collector-policy.server.ts","utf8")).replace(/^export /gm,"")+"\nreturn {collectionPermitted};")();
let collectionEnabled=true;
const action = new Function("digestHex", "safeSecretEqual", "readNmsIngestBody", "evaluateNmsAlerts", "collectionPermitted", source)(
  value => createHash("sha256").update(value).digest("hex"),
  (a, b) => a === b,
  readNmsIngestBody,
  async (_db, _deviceId, metrics, onus) => { alertCalls.push({metrics, onus}); },
  collectionPermitted,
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
            if (sql.endsWith(" AS enabled")) return {enabled:collectionEnabled?1:0};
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
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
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
console.log("PASS: late/equal NMS snapshot ACK preserves latest state, previous snapshot, rate baseline, alert inputs and manual mapping");

// Exercise batching against the same real SQLite schema. Each independently
// committed receipt is required before a sender can remove an event from its spool.
const event=(id,device=1)=>({event_id:id,event_type:"metric",device_id:device,timestamp:t4,
 metrics:[{entity_kind:"device",entity_key:"fixture",metric_key:"load",value:12}]});
const sendBatch=(events,token=tokenA,db=actual)=>action({
 context:{cloudflare:{env:{DB:db}}},
 request:new Request("https://example.test/api/nms/ingest",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({events})})
});
const countEvents=()=>sqlite.prepare("SELECT count(*) AS n FROM nms_ingest_events").get().n;
let count=countEvents();
for(const invalid of [[],Array.from({length:17},(_,i)=>event("oversize-"+i)),[{events:[event("nested")]}],[null]]){
 assert.equal((await sendBatch(invalid)).status,400);
 assert.equal(countEvents(),count,"invalid batch envelope creates no event receipts");
}
for(const [field,limit] of [["metrics",120],["interfaces",256],["onus",512]]){
 const oversized=[{...event("budget-a-"+field),[field]:Array.from({length:limit/2},()=>({}))},
  {...event("budget-b-"+field),[field]:Array.from({length:limit/2+1},()=>({}))}];
 const rejected=await sendBatch(oversized);
 assert.equal(rejected.status,413);
 assert.match((await rejected.json()).error,new RegExp(field));
 assert.equal(countEvents(),count,"aggregate work budget rejects before committing any event");
}
assert.equal((await sendBatch([event("no-auth")],"c".repeat(64))).status,401);
assert.equal(countEvents(),count);
const firstEvents=[event("batch-1"),event("batch-2")];
const firstResponse=await sendBatch(firstEvents);assert.equal(firstResponse.status,200);
const firstBatch=await firstResponse.json();
assert.equal(firstBatch.accepted_events,2);assert.equal(firstBatch.results.length,2);
for(const [i,row] of firstBatch.results.entries()){
 assert.equal(row.index,i);assert.equal(row.status,200);
 assert.deepEqual(row.result.receipt,{version:1,scope:"event_commit",event_id:firstEvents[i].event_id,device_id:1,payload_hash:hash(JSON.stringify(firstEvents[i]))});
}
assert.equal(countEvents(),count+2);count+=2;
const repeated=await (await sendBatch(firstEvents)).json();
assert.ok(repeated.results.every(row=>row.result.duplicate===true));assert.equal(countEvents(),count);
const mixed=await sendBatch([event("batch-3"),event("wrong-device",999),{...event("batch-1"),metrics:[]}]);
assert.equal(mixed.status,207);
const partial=await mixed.json();assert.equal(partial.success,false);assert.equal(partial.accepted_events,1);
assert.deepEqual(partial.results.map(row=>row.status),[200,403,409]);
assert.ok(partial.results[0].result.receipt);
assert.equal(partial.results[1].result.receipt,undefined);assert.equal(partial.results[2].result.receipt,undefined);
assert.equal(countEvents(),++count);
const faultDb={...actual,batch:async statements=>{
 // Fault the exact receipt write before the database transaction starts.
 if(statements[0].fixtureEventId==="batch-storage-fail")throw Error("Fixture storage unavailable");
 return actual.batch(statements);
},prepare(sql){const prepared=actual.prepare(sql);return {bind(...params){const stmt=prepared.bind(...params);return {...stmt,fixtureEventId:sql.startsWith("INSERT INTO nms_ingest_events")?params[0]:undefined};}};}};
const interrupted=await sendBatch([event("batch-4"),event("batch-storage-fail")],tokenA,faultDb);
assert.equal(interrupted.status,207);
const failure=await interrupted.json();assert.deepEqual(failure.results.map(row=>row.status),[200,503]);
assert.equal(failure.results[1].result.receipt,undefined);assert.equal(countEvents(),++count);
const retry=await (await sendBatch([event("batch-4"),event("batch-storage-fail")])).json();
assert.equal(retry.accepted_events,2);assert.equal(retry.results[0].result.duplicate,true);assert.equal(countEvents(),++count);
// A paused device keeps new records unacknowledged, while existing receipts
// remain retrievable, so reconnect/replay does not lose already stored data.
sqlite.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("network.collector.device.device.1","0");
const paused=await sendBatch([event("batch-paused"),event("batch-1")]);assert.equal(paused.status,207);
const pauseResult=await paused.json();assert.deepEqual(pauseResult.results.map(row=>row.status),[503,200]);
assert.equal(pauseResult.results[0].result.receipt,undefined);assert.equal(pauseResult.results[0].result.paused,true);
assert.equal(pauseResult.results[1].result.duplicate,true);assert.equal(countEvents(),count);
sqlite.prepare("UPDATE settings SET value='1' WHERE key=?").run("network.collector.device.device.1");
assert.equal((await sendBatch([event("batch-paused")])).status,200);assert.equal(countEvents(),++count);
assert.equal((await sendBatch([event("batch-1")],tokenB)).status,207,"another collector cannot claim this collector's existing receipt");
sqlite.close();
console.log("PASS: bounded telemetry batches, per-event receipts, scope checks, retry after partial storage failure and collection pause");

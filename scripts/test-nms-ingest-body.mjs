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
const {collectionPermitted,collectionAllowedSql,collectionDeviceSql}=new Function(stripTypeScriptTypes(readFileSync("app/lib/collector-policy.server.ts","utf8")).replace(/^export /gm,"")+"\nreturn {collectionPermitted,collectionAllowedSql,collectionDeviceSql};")();
let collectionEnabled=true;
const action = new Function("digestHex", "safeSecretEqual", "readNmsIngestBody", "evaluateNmsAlerts", "collectionPermitted", "collectionAllowedSql", "collectionDeviceSql", source)(
  value => createHash("sha256").update(value).digest("hex"),
  (a, b) => a === b,
  readNmsIngestBody,
  async (_db, _deviceId, metrics, onus) => {
   alertCalls.push({metrics, onus});
   if(metrics.some(m=>m.entity_key==="fixture-alert-processing-failure"))throw Error("private-alert-fixture");
  },
  collectionPermitted, collectionAllowedSql, collectionDeviceSql,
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
  async batch([receipt, observation, liveness]) {
    batchCalls++;
    assert.match(receipt.sql, /^INSERT INTO nms_ingest_events/);
    assert.match(observation.sql, /^INSERT INTO nms_metric_samples/);
    assert.match(liveness.sql, /^UPDATE nms_agent_registrations/);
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
const snapshot = (id,timestamp,counter,oper,status,mac,token=tokenA,db=actual) => action({
 context:{cloudflare:{env:{DB:db}}},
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
// A revocation between preflight and the actual write transaction must abort
// both the receipt and observations. Restore policy in this isolated fixture,
// then retry the identical event to verify no poisoned receipt remains.
const setPolicy=(k,v)=>sqlite.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k,v);
const clearPolicy=k=>sqlite.prepare("DELETE FROM settings WHERE key=?").run(k);
const masterKey="network.collector.control.v1",collectorKey="network.collector.device.collector.1",deviceKey="network.collector.device.device.1";
const disabledMaster=JSON.stringify({enabled:false,primary_node_id:null,backup_node_id:null,failover_enabled:false,offline_after_seconds:180});
const races=[
 ["master-pause",()=>setPolicy(masterKey,disabledMaster),()=>clearPolicy(masterKey)],
 ["malformed-master",()=>setPolicy(masterKey,"{invalid"),()=>clearPolicy(masterKey)],
 ["collector-pause",()=>setPolicy(collectorKey,"0"),()=>clearPolicy(collectorKey)],
 ["device-pause",()=>setPolicy(deviceKey,"0"),()=>setPolicy(deviceKey,"1")],
 ["agent-disabled",()=>sqlite.exec("UPDATE nms_agent_registrations SET is_active=0 WHERE id=1"),()=>sqlite.exec("UPDATE nms_agent_registrations SET is_active=1 WHERE id=1")],
 ["token-rotated",()=>sqlite.prepare("UPDATE nms_agent_registrations SET token_hash=? WHERE id=1").run(hash("d".repeat(64))),()=>sqlite.prepare("UPDATE nms_agent_registrations SET token_hash=? WHERE id=1").run(hash(tokenA))],
 ["assignment-revoked",()=>sqlite.exec("DELETE FROM nms_agent_device_map WHERE agent_id=1 AND device_id=1"),()=>sqlite.exec("INSERT INTO nms_agent_device_map(agent_id,device_id) VALUES(1,1)")],
];
const resetLiveness=()=>sqlite.exec("UPDATE nms_agent_registrations SET last_seen_at='2000-01-01 00:00:00',last_error='fixture' WHERE id=1");
const liveness=()=>({...sqlite.prepare("SELECT last_seen_at,last_error FROM nms_agent_registrations WHERE id=1").get()});
for(const [name,revoke,restore] of races){
 resetLiveness();
 const beforeLiveness=liveness();
 const item=event("admission-race-"+name);
 item.metrics[0].entity_key="race-"+name;
 const before=countEvents(),alertsBefore=alertCalls.length;
 const countMetric=()=>sqlite.prepare("SELECT count(*) AS n FROM nms_metric_samples WHERE entity_key=?").get("race-"+name).n;
 const raceDb={...actual,batch:async statements=>{revoke();try{return await actual.batch(statements);}finally{restore();}}};
 const result=await sendBatch([item],tokenA,raceDb);
 assert.equal(result.status,207,name);
 const row=(await result.json()).results[0];
 assert.equal(row.status,503,name);assert.equal(row.result.receipt,undefined,name);
 assert.equal(countEvents(),before,name);assert.equal(countMetric(),0,name);
 assert.equal(alertCalls.length,alertsBefore,name);
 assert.deepEqual(liveness(),beforeLiveness,name+" denied admission must not update liveness");
 assert.equal((await sendBatch([item])).status,200,name);
 assert.notEqual(liveness().last_seen_at,beforeLiveness.last_seen_at,name);
 assert.equal(liveness().last_error,null,name);
 assert.equal(countEvents(),before+1,name);assert.equal(countMetric(),1,name);
}
console.log("PASS: seven atomic NMS admission revocation races roll back receipts, observations and liveness, with exact retry");
resetLiveness();
const livenessBeforeLostCommit=liveness(),eventCountBeforeLostCommit=countEvents();
const lostEvent=event("liveness-lost-commit");
const lostCommitDb={...actual,batch:async statements=>{await actual.batch(statements);throw Error("Fixture committed but response lost");}};
const lostAck=await sendBatch([lostEvent],tokenA,lostCommitDb);
assert.equal(lostAck.status,200);
assert.equal((await lostAck.json()).results[0].result.duplicate,true);
assert.equal(countEvents(),eventCountBeforeLostCommit+1);
assert.notEqual(liveness().last_seen_at,livenessBeforeLostCommit.last_seen_at);
assert.equal(liveness().last_error,null);
resetLiveness();
const beforeDuplicate=liveness();
assert.equal((await sendBatch([lostEvent])).status,200);
assert.deepEqual(liveness(),beforeDuplicate,"replayed receipt must not extend liveness");
assert.equal(countEvents(),eventCountBeforeLostCommit+1);
console.log("PASS: committed receipt and liveness survive lost storage response; exact replay does not renew liveness");
// An overlapping primary/backup sample at the same stored key must not change
// the first collector's value while leaving its attribution behind, or drive
// an alert from a row that did not commit. New timestamps still permit failover.
const ownershipEvent=(id,value,timestamp=t4)=>({...event(id),timestamp,
 metrics:[{entity_kind:"device",entity_key:"source-ownership",metric_key:"load",value}]});
const ownedSample=()=>({...sqlite.prepare("SELECT metric_value,agent_id FROM nms_metric_samples WHERE entity_key='source-ownership' AND source_timestamp=?").get(t4)});
assert.equal((await sendBatch([ownershipEvent("owned-primary",12)],tokenA)).status,200);
assert.deepEqual(ownedSample(),{metric_value:12,agent_id:1});
assert.equal(alertCalls.at(-1).metrics[0].metric_value,12);
const overlap=await sendBatch([ownershipEvent("owned-backup",99)],tokenB);
assert.equal(overlap.status,200,"event-commit receipt is distinct from per-row admission");
assert.ok((await overlap.json()).results[0].result.receipt);
assert.deepEqual(ownedSample(),{metric_value:12,agent_id:1});
assert.deepEqual(alertCalls.at(-1).metrics,[],"non-admitted overlapping sample cannot drive alerts");
assert.equal((await sendBatch([ownershipEvent("owned-correction",13)],tokenA)).status,200);
assert.deepEqual(ownedSample(),{metric_value:13,agent_id:1});
assert.equal(alertCalls.at(-1).metrics[0].metric_value,13);
const laterStamp=new Date(Date.parse(t4)+60000).toISOString();
assert.equal((await sendBatch([ownershipEvent("owned-failover",21,laterStamp)],tokenB)).status,200);
assert.deepEqual({...sqlite.prepare("SELECT metric_value,agent_id FROM nms_metric_samples WHERE entity_key='source-ownership' AND source_timestamp=?").get(laterStamp)},{metric_value:21,agent_id:2});
assert.equal(alertCalls.at(-1).metrics[0].metric_value,21);
const invalidMetric={...event("invalid-alert-metric"),metrics:[{entity_kind:"invalid",entity_key:"source-ownership",metric_key:"load",value:123}]};
assert.equal((await sendBatch([invalidMetric])).status,200);
assert.deepEqual(alertCalls.at(-1).metrics,[],"rejected metric cannot drive alerts");
console.log("PASS: overlapping NMS sources preserve attribution, non-admitted samples cannot drive alerts, later failover samples commit");
const repeatedMetricEvent=(id,entity,values)=>({...event(id),timestamp:t4,metrics:values.map(value=>({entity_kind:"device",entity_key:entity,metric_key:"temperature_c",value}))});
const repeatedMetricRow=entity=>({...sqlite.prepare("SELECT metric_value,agent_id FROM nms_metric_samples WHERE entity_key=? AND source_timestamp=?").get(entity,t4)});
assert.equal((await sendBatch([repeatedMetricEvent("same-event-final","same-event-final",[99,20])],tokenA)).status,200);
assert.deepEqual(repeatedMetricRow("same-event-final"),{metric_value:20,agent_id:1});
assert.deepEqual(alertCalls.at(-1).metrics.map(m=>m.metric_value),[20],"only the final committed value can drive an alert");
assert.equal((await sendBatch([repeatedMetricEvent("same-event-null","same-event-null",[99,null])],tokenA)).status,200);
assert.deepEqual(repeatedMetricRow("same-event-null"),{metric_value:null,agent_id:1});
assert.deepEqual(alertCalls.at(-1).metrics,[],"an explicit final null cannot emit an overwritten numeric alert");
assert.equal((await sendBatch([repeatedMetricEvent("same-event-zero","same-event-zero",[99,0])],tokenA)).status,200);
assert.deepEqual(repeatedMetricRow("same-event-zero"),{metric_value:0,agent_id:1});
assert.deepEqual(alertCalls.at(-1).metrics.map(m=>m.metric_value),[0],"measured zero remains eligible for alert evaluation");
console.log("PASS: duplicate generic samples in one event drive alerts only from the final committed numeric value");

 // A committed snapshot is not permission to link using a stale session or
 // revoked router/device association. Inject revocation at the actual mapping
 // write boundary, after the observation batch has committed.
 sqlite.exec("UPDATE nms_onu_pppoe_mappings SET confidence='auto_mac',router_bridge_interface='old-bridge',router_vlan_id=10");
 const mappingState=()=>({...sqlite.prepare("SELECT customer_id,confidence,router_bridge_interface,router_vlan_id FROM nms_onu_pppoe_mappings").get()});
 const mappingBefore=mappingState();
 assert.equal(mappingBefore.customer_id,2);
 const mappingWriteDb=(before,after)=>({...actual,prepare(sql){
  const p=actual.prepare(sql);
  if(!sql.startsWith("INSERT INTO nms_onu_pppoe_mappings"))return p;
  return {bind(...params){const stmt=p.bind(...params);return {...stmt,run:async()=>{before();try{return await stmt.run();}finally{after();}}};}};
 }});
 const mappingRaces=[
  ["link",()=>sqlite.exec("UPDATE network_device_router_links SET removed_at='revoked'"),()=>sqlite.exec("UPDATE network_device_router_links SET removed_at=NULL")],
  ["router",()=>sqlite.exec("UPDATE erp_mikrotik_routers SET is_active=0"),()=>sqlite.exec("UPDATE erp_mikrotik_routers SET is_active=1")],
  ["ingest-router",()=>sqlite.exec("UPDATE network_ingest_routers SET is_active=0"),()=>sqlite.exec("UPDATE network_ingest_routers SET is_active=1")],
  ["branch",()=>sqlite.exec("UPDATE erp_mikrotik_routers SET branch_id=2"),()=>sqlite.exec("UPDATE erp_mikrotik_routers SET branch_id=1")],
  ["pop",()=>sqlite.exec("UPDATE erp_mikrotik_routers SET pop_id=2"),()=>sqlite.exec("UPDATE erp_mikrotik_routers SET pop_id=1")],
  ["session",()=>sqlite.exec("UPDATE network_pppoe_sessions SET status='inactive' WHERE customer_id=1"),()=>sqlite.exec("UPDATE network_pppoe_sessions SET status='active' WHERE customer_id=1")],
  ["ambiguity",()=>sqlite.exec("INSERT INTO network_pppoe_sessions VALUES(21,'active',2,'collision','00:11:22:33:44:55','2026-11-22T00:00:00Z')"),()=>sqlite.exec("DELETE FROM network_pppoe_sessions WHERE pppoe_username='collision'")]
 ];
 const afterT4=n=>new Date(Date.parse(t4)+n*60000).toISOString();
 for(const [i,[name,before,after]] of mappingRaces.entries()){
  const response=await snapshot("mapping-race-"+name,afterT4(i+2),500+i*100,1,"online",macA,tokenA,mappingWriteDb(before,after));
  assert.equal(response.status,200,name);
  assert.ok((await response.json()).receipt,name);
  assert.deepEqual(mappingState(),mappingBefore,name+" cannot overwrite the mapping using stale authorization");
 }
 const mappingFaultId="mapping-post-commit-failure",mappingFaultStamp=afterT4(10);
 const mappingFault=await snapshot(mappingFaultId,mappingFaultStamp,1500,1,"online",macA,tokenA,mappingWriteDb(()=>{throw Error("private-mapping-fixture");},()=>{}));
 assert.equal(mappingFault.status,200);
 const mappingFaultBody=await mappingFault.json();
 assert.deepEqual(mappingFaultBody.post_commit_warnings,["onu_mapping_unavailable"]);
 assert.ok(mappingFaultBody.receipt);
 assert.ok(!JSON.stringify(mappingFaultBody).includes("private-mapping-fixture"));
 assert.deepEqual(mappingState(),mappingBefore);
 assert.equal(alertCalls.at(-1).onus[0].status,"online","a mapping failure does not suppress other derived processing");
 const mappingFaultReplay=await (await snapshot(mappingFaultId,mappingFaultStamp,1500,1,"online",macA)).json();
 assert.equal(mappingFaultReplay.duplicate,true);
 assert.deepEqual(mappingFaultReplay.receipt,mappingFaultBody.receipt);
 assert.deepEqual(mappingState(),mappingBefore,"receipt replay does not rerun mapping");
 assert.equal((await snapshot("mapping-authorized",afterT4(11),1600,1,"online",macA)).status,200);
 assert.deepEqual(mappingState(),{customer_id:1,confidence:"auto_mac",router_bridge_interface:null,router_vlan_id:null});
 const alertFailureEvent={...event("alert-post-commit-failure"),timestamp:afterT4(12),metrics:[{entity_kind:"device",entity_key:"fixture-alert-processing-failure",metric_key:"load",value:12}]};
 const alertFailureBatch=await sendBatch([alertFailureEvent,event("after-alert-failure")]);
 assert.equal(alertFailureBatch.status,200);
 const alertFailureRows=(await alertFailureBatch.json()).results;
 assert.deepEqual(alertFailureRows[0].result.post_commit_warnings,["alert_evaluation_unavailable"]);
 assert.ok(alertFailureRows[0].result.receipt);
 assert.ok(alertFailureRows[1].result.receipt);
 assert.equal(alertFailureRows[1].result.post_commit_warnings,undefined);
 assert.ok(!JSON.stringify(alertFailureRows).includes("private-alert-fixture"));
 const alertFailureReplay=(await (await sendBatch([alertFailureEvent])).json()).results[0].result;
 assert.equal(alertFailureReplay.duplicate,true);
 assert.deepEqual(alertFailureReplay.receipt,alertFailureRows[0].result.receipt);
 console.log("PASS: atomic ONU session/association rechecks; committed receipts survive derived processing faults without replay or credential leakage");

// Reused ifIndex and baseline corrections by another collector must not
// produce bandwidth from counters belonging to a different observation.
const portSample=(id,n,name,type,counter)=>({...event(id),timestamp:afterT4(n),metrics:[],interfaces:[{if_index:9,if_name:name,if_type:type,rx_octets:counter,tx_octets:counter,oper_status:1}]});
const rateRows=n=>sqlite.prepare("SELECT entity_key,metric_key,metric_value FROM nms_metric_samples WHERE source_timestamp=? AND metric_key IN ('rx_bps','tx_bps') ORDER BY metric_key").all(afterT4(n));
assert.equal((await sendBatch([portSample("port-original",20,"old-port",6,100)])).status,200);
assert.equal((await sendBatch([portSample("port-reused",21,"new-port",6,10000)],tokenB)).status,200);
assert.equal(rateRows(21).length,0,"a reused interface index cannot inherit the old port counter");
assert.equal((await sendBatch([portSample("port-steady",22,"new-port",6,10120)],tokenB)).status,200);
assert.deepEqual(rateRows(22).map(r=>[r.entity_key,r.metric_key,r.metric_value]),[["new-port","rx_bps",16],["new-port","tx_bps",16]]);
assert.equal((await sendBatch([portSample("port-retyped",23,"new-port",24,20000)],tokenB)).status,200);
assert.equal(rateRows(23).length,0,"a changed interface type establishes its own baseline");
const racedPortDb={...actual,batch:async stmts=>{
 // Simulate a same-timestamp counter correction after the prior read.
 sqlite.exec("UPDATE nms_discovered_interfaces SET last_in_octets=20100 WHERE device_id=1 AND if_index=9");
 return actual.batch(stmts);
}};
assert.equal((await sendBatch([portSample("port-raced",24,"new-port",24,20200)],tokenA,racedPortDb)).status,200);
assert.equal(rateRows(24).length,0,"rates from a superseded baseline cannot commit");
assert.equal((await sendBatch([portSample("port-recovery",25,"new-port",24,20320)],tokenA)).status,200);
assert.deepEqual(rateRows(25).map(r=>r.metric_value),[16,16]);
console.log("PASS: bandwidth derivation rejects reused interface identity and raced baseline; subsequent stable counter intervals recover");

sqlite.close();
console.log("PASS: bounded telemetry batches, per-event receipts, scope checks, retry after partial storage failure and collection pause");

// Execute the real RouterOS snapshot handler too. A canonical monitor's line 49
// posts this event after its heartbeat; JSON-escaped display metadata must not
// be rejected merely because the router identity contains punctuation/Unicode.
const workerSource=readFileSync("workers/app.ts","utf8");
const hashStart=workerSource.indexOf("function ingestHex("),hashEnd=workerSource.indexOf("async function handleNetworkIngestCredentials(",hashStart);
const ingestStart=workerSource.indexOf("async function handleNetworkIngest("),ingestEnd=workerSource.indexOf("function acctText(",ingestStart);
assert.ok(hashStart>=0&&hashEnd>hashStart&&ingestStart>=0&&ingestEnd>ingestStart,"Load the existing Worker handler and credential helpers");
const snapshotDb=new DatabaseSync(":memory:");
snapshotDb.exec(`
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
 CREATE TABLE network_ingest_credentials(router_id INTEGER PRIMARY KEY,token_hash TEXT,last_seen_at TEXT,updated_at TEXT);
 CREATE TABLE network_ingest_rate_limits(router_id INTEGER PRIMARY KEY,window_started_at INTEGER,request_count INTEGER);
 CREATE TABLE network_ingest_events(router_id INTEGER,event_id TEXT,event_type TEXT,device_id INTEGER,status TEXT,latency_ms REAL,packet_loss REAL,source_timestamp TEXT,UNIQUE(router_id,event_id));
 CREATE TABLE network_router_telemetry(router_id INTEGER PRIMARY KEY,event_id TEXT,identity TEXT,board_name TEXT,routeros_version TEXT,uptime TEXT,cpu_load REAL,free_memory INTEGER,total_memory INTEGER,source_timestamp TEXT,received_at TEXT);
 CREATE TABLE network_traffic_samples(router_id INTEGER,event_id TEXT,interface_name TEXT,rx_bps REAL,tx_bps REAL,source_timestamp TEXT,UNIQUE(router_id,event_id));
 INSERT INTO network_ingest_routers VALUES(7,17,1,NULL),(8,18,1,NULL);
`);
// Use repository table definitions for retained inventory/history and the
// incoming mapping/metric FKs exercised by device retirement.
const snapshotTable=(file,table)=>{
 const ddl=readFileSync(file,"utf8").match(new RegExp("CREATE TABLE IF NOT EXISTS "+table+" \\([\\s\\S]*?\\);"));
 assert.ok(ddl,"Original table definition exists: "+table);return ddl[0];
};
snapshotDb.exec("PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON");
snapshotDb.exec(snapshotTable("schema.sql","network_devices"));
snapshotDb.exec(snapshotTable("schema.sql","network_monitoring"));
snapshotDb.exec(snapshotTable("migrations/0027_cloudflare_network_ingest.sql","network_ingest_device_map"));
snapshotDb.exec("CREATE TABLE nms_agent_registrations(id INTEGER PRIMARY KEY)");
snapshotDb.exec(snapshotTable("migrations/0144_nms_runtime_schema.sql","nms_metric_samples"));
snapshotDb.exec(`
 INSERT INTO network_devices(id,name,type,status,last_seen,updated_at) VALUES
  (91,'Retired switch','switch','archived','2000-01-01','2000-01-01'),
  (92,'Active switch','switch','unknown','2000-01-01','2000-01-01'),
  (93,'Other router switch','switch','online','2000-01-01','2000-01-01'),
  (94,'Unmapped switch','switch','online','2000-01-01','2000-01-01');
 INSERT INTO network_ingest_device_map(router_id,device_id) VALUES(7,91),(7,92),(8,93);
 INSERT INTO network_monitoring(id,device_id,status,latency_ms,checked_at) VALUES(1,91,'offline',2,'2000-01-01');
 INSERT INTO nms_metric_samples(device_id,entity_kind,entity_key,metric_key,metric_value,source_timestamp)
  VALUES(91,'device','device','cpu',4,'2000-01-01');
`);
const telemetryToken="c".repeat(64),agentToken="josmt_"+"d".repeat(64);
snapshotDb.prepare("INSERT INTO network_ingest_credentials(router_id,token_hash) VALUES(7,?)").run(hash(telemetryToken));
let snapshotsEnabled=true,afterDeviceMappingRead=null;
const snapshotWarnings=[],snapshotWrites=[];
const snapshotStorage={prepare(sql){return {bind(...params){return {
 async first(){
  const row=snapshotDb.prepare(sql).get(...params)??null;
  if(sql==="SELECT device_id FROM network_ingest_device_map WHERE router_id=? AND device_id=?"&&afterDeviceMappingRead){
   const hook=afterDeviceMappingRead;afterDeviceMappingRead=null;hook();
  }
  return row;
 },
 async run(){snapshotWrites.push(sql);return {meta:{changes:Number(snapshotDb.prepare(sql).run(...params).changes)}};}
};}};}};
const handleSnapshot=new Function("authenticateMikrotikAgentRequest","routerCollection","frozenIngressEnabled","console",
 stripTypeScriptTypes(workerSource.slice(hashStart,hashEnd)+workerSource.slice(ingestStart,ingestEnd))+"\nreturn handleNetworkIngest;"
)(
 async request=>request.headers.get("Authorization")==="Bearer "+agentToken?{routerId:17}:null,
 async()=>({monitoring:snapshotsEnabled,discovery:true,graph:true,ping:true}),
 ()=>false,
 {warn:(message,details)=>snapshotWarnings.push({message,details})},
);
const snapshotBase={event_id:"meta-fixture-2026-12-02",event_type:"router_snapshot",timestamp:new Date().toISOString(),
 identity:"Oracle-CHR",board_name:"CHR",routeros_version:"7.20.4 (stable)",uptime:"2w3d04:05:06",cpu_load:2,free_memory:800000000,total_memory:1024000000};
const snapshotState=()=>({
 telemetry:snapshotDb.prepare("SELECT * FROM network_router_telemetry ORDER BY router_id").all(),
 traffic:snapshotDb.prepare("SELECT * FROM network_traffic_samples ORDER BY router_id,event_id").all(),
 credentials:snapshotDb.prepare("SELECT last_seen_at,updated_at FROM network_ingest_credentials").all(),
 routers:snapshotDb.prepare("SELECT id,last_seen_at FROM network_ingest_routers ORDER BY id").all(),
 devices:snapshotDb.prepare("SELECT * FROM network_devices ORDER BY id").all(),
 mappings:snapshotDb.prepare("SELECT * FROM network_ingest_device_map ORDER BY router_id,device_id").all(),
 metrics:snapshotDb.prepare("SELECT * FROM nms_metric_samples ORDER BY id").all(),
 monitoring:snapshotDb.prepare("SELECT * FROM network_monitoring ORDER BY id").all(),
 events:snapshotDb.prepare("SELECT * FROM network_ingest_events ORDER BY router_id,event_id").all(),
});
async function sendSnapshot(changes={},options={}){
 const {method="POST",token=telemetryToken,id=7,headers={},raw}=options;
 const request=new Request("https://fixture.invalid/api/network-ingest/"+id,{method,
  headers:{...(token?{Authorization:"Bearer "+token}:{}),"Content-Type":"application/json",...headers},
  ...(method==="POST"?{body:raw===undefined?JSON.stringify({...snapshotBase,...changes}):raw}:{}),
  ...(raw instanceof ReadableStream?{duplex:"half"}:{})});
 return handleSnapshot(request,{DB:snapshotStorage},id);
}
const payloadDiagnostic=(code,error,fields=["body"])=>({message:"Router telemetry payload rejected",code,error,fields});
const envelopeDiagnostic=fields=>payloadDiagnostic("invalid_event_envelope","Invalid event_id, event_type, or timestamp.",fields);
async function rejectSnapshot(changes,status=400,diagnostic,options){
 const before=snapshotState(),writes=snapshotWrites.length,warnings=snapshotWarnings.length;
 const response=await sendSnapshot(changes,options);
 assert.equal(response.status,status);
 assert.deepEqual(snapshotState(),before,"Rejected telemetry cannot change stored observations or liveness");
 assert.equal(snapshotWrites.length,writes,"Rejection cannot write snapshot/liveness state");
 const body=await response.json();
 if(diagnostic){
  const expected=Array.isArray(diagnostic)?{message:"Router telemetry snapshot rejected",code:"invalid_router_snapshot_metadata",error:"router_snapshot contains invalid metadata.",fields:diagnostic}:diagnostic;
  assert.deepEqual(body,{success:false,error:expected.error,error_code:expected.code,invalid_fields:expected.fields});
  assert.equal(snapshotWarnings.length,warnings+1);
  assert.deepEqual(snapshotWarnings.at(-1),{message:expected.message,details:{routerId:7,code:expected.code,fields:expected.fields}});
 }else assert.equal(snapshotWarnings.length,warnings,"Auth, method, media, size and rate failures do not emit payload warnings");
 return body;
}
try{
 // A missing RouterOS callback value previously left an empty numeric literal.
 // Exercise that exact bad-body shape and the corrected typed traffic through
 // the real authenticated handler and isolated SQLite, without weakening 400s.
 const traffic={event_id:"traffic-fixture-typed",event_type:"traffic_sample",interface_name:"aggregate",rx_bps:123456,tx_bps:654321};
 const oldTraffic=JSON.stringify({...snapshotBase,...traffic,rx_bps:0}).replace('"rx_bps":0','"rx_bps":');
 await rejectSnapshot({},400,payloadDiagnostic("invalid_request_json","Invalid JSON."),{raw:oldTraffic});
 assert.deepEqual(await (await sendSnapshot(traffic,{token:agentToken})).json(),{success:true,accepted:true});
 const trafficRow=snapshotDb.prepare("SELECT interface_name,rx_bps,tx_bps FROM network_traffic_samples WHERE router_id=7 AND event_id=?").get(traffic.event_id);
 assert.deepEqual({...trafficRow},{interface_name:"aggregate",rx_bps:123456,tx_bps:654321});
 assert.deepEqual(await (await sendSnapshot(traffic,{token:agentToken})).json(),{success:true,duplicate:true},"A repeated traffic receipt cannot create another measurement");
 assert.equal((await sendSnapshot({...traffic,event_id:"traffic-fixture-zero",rx_bps:0,tx_bps:0})).status,200,"An actually measured zero pair remains valid");
 for(const rates of [{rx_bps:-1},{tx_bps:1000000000001},{rx_bps:undefined}])await rejectSnapshot({...traffic,...rates},400);
 for(const identity of ["Oracle-CHR","Oracle-CHR [Jupiter]","Oracle-CHR | Jupiter",'Oracle-CHR "Jupiter"',"জুপিটার-CHR 🌐",String.raw`CHR \\ path; <label> 'quoted'`]){
  assert.equal((await sendSnapshot({identity})).status,200);
  assert.equal(snapshotDb.prepare("SELECT identity FROM network_router_telemetry WHERE router_id=7").get().identity,identity,"Display metadata is preserved as bound text");
 }
 for(const [field,limit] of [["identity",64],["board_name",80],["routeros_version",40],["uptime",80]]){
  for(const value of ["x".repeat(limit),"ক".repeat(limit),"🌐".repeat(limit/2)]){
   assert.equal((await sendSnapshot({[field]:value})).status,200);
   assert.equal(snapshotDb.prepare("SELECT "+field+" AS value FROM network_router_telemetry WHERE router_id=7").get().value,value);
  }
  await rejectSnapshot({[field]:"x".repeat(limit+1)},400,[field]);
  for(const value of [42,false,{},[],"prefix\u0000suffix","prefix\u001fsuffix","prefix\u007fsuffix","prefix\u0085suffix","\r\nleading","trailing\t","line\u2028separator","line\u2029separator","unpaired\ud800","unpaired\udfff"]){
   await rejectSnapshot({[field]:value},400,[field]);
  }
 }
 assert.equal((await sendSnapshot({identity:undefined,board_name:null,routeros_version:"",uptime:" "})).status,200,"Absent optional metadata remains compatible");
 for(const [field,values] of [["cpu_load",[-1,101,"NaN"]],["free_memory",[-1,0.5,"800MiB",Number.MAX_SAFE_INTEGER+1]],["total_memory",[-1,0.5,"NaN",Number.MAX_SAFE_INTEGER+1]]]){
  for(const value of values){
   const fields=[field];
   if(field==="free_memory"&&Number(value)>snapshotBase.total_memory)fields.push("total_memory");
   if(field==="total_memory"&&snapshotBase.free_memory>Number(value))fields.unshift("free_memory");
   await rejectSnapshot({[field]:value},400,fields);
  }
 }
 await rejectSnapshot({free_memory:1024000001},400,["free_memory","total_memory"]);
 assert.equal((await sendSnapshot({cpu_load:0,free_memory:0,total_memory:0})).status,200,"Measured zero remains valid");
 assert.equal((await sendSnapshot({free_memory:"800000000",total_memory:"1024000000"})).status,200,"Existing numeric string compatibility is retained");
 for(const timestamp of ["not-a-date",123456,new Date(Date.now()-360000).toISOString(),new Date(Date.now()+360000).toISOString()])await rejectSnapshot({timestamp},400,envelopeDiagnostic(["timestamp"]));
 await rejectSnapshot({event_id:"bad event id"},400,envelopeDiagnostic(["event_id"]));
 const privateEnvelopeValue="envelope-value-never-logged";
 await rejectSnapshot({event_type:privateEnvelopeValue},400,envelopeDiagnostic(["event_type"]));
 await rejectSnapshot({event_id:null,event_type:null,timestamp:null},400,envelopeDiagnostic(["event_id","event_type","timestamp"]));
 for(const raw of ["null","[]",'"scalar"'])await rejectSnapshot({},400,envelopeDiagnostic(["event_id","event_type","timestamp"]),{raw});
 // Actual RouterOS probe output for unquoted event_id/event_type/cpu_load keys.
 // Valid JSON can still lack the event envelope and fail before metadata checks.
 await rejectSnapshot({},400,envelopeDiagnostic(["event_id","event_type","timestamp"]),{raw:"[false,false,false]"});
 // Keep all otherwise valid CHR resource values and timestamp: absent envelope
 // keys alone must reproduce the earlier rejection without storing a snapshot.
 await rejectSnapshot({event_id:undefined,event_type:undefined},400,envelopeDiagnostic(["event_id","event_type"]));
 const warningsBeforeQuotedFixture=snapshotWarnings.length;
 assert.deepEqual(await (await sendSnapshot()).json(),{success:true,accepted:true},"The correctly keyed scalar snapshot remains accepted");
 assert.equal(snapshotWarnings.length,warningsBeforeQuotedFixture);
 const scalarSnapshot=snapshotDb.prepare("SELECT * FROM network_router_telemetry WHERE router_id=7").get();
 for(const field of ["event_id","identity","board_name","routeros_version","uptime","cpu_load","free_memory","total_memory"])assert.equal(scalarSnapshot[field],snapshotBase[field]);
 await rejectSnapshot({},401,undefined,{token:null});
 await rejectSnapshot({},401,undefined,{token:"e".repeat(64)});
 await rejectSnapshot({},401,undefined,{token:agentToken,id:8});
 snapshotDb.exec("UPDATE network_ingest_routers SET is_active=0 WHERE id=7");
 await rejectSnapshot({},401);
 snapshotDb.exec("UPDATE network_ingest_routers SET is_active=1 WHERE id=7");
 assert.equal((await sendSnapshot({}, {token:agentToken})).status,200,"Correct inventory-to-telemetry linkage remains accepted");
 await rejectSnapshot({},405,undefined,{method:"GET"});
 await rejectSnapshot({},415,undefined,{headers:{"Content-Type":"text/plain"}});
 const privateBodyValue="body-value-never-logged",privateReadError="read-error-never-logged";
 await rejectSnapshot({},400,payloadDiagnostic("invalid_request_json","Invalid JSON."),{raw:"{"+privateBodyValue+agentToken});
 await rejectSnapshot({},400,payloadDiagnostic("invalid_request_utf8","Request body must be valid UTF-8."),{raw:new Uint8Array([...encoder.encode(privateBodyValue),0xff])});
 await rejectSnapshot({},400,payloadDiagnostic("missing_request_body","Request body is required."),{raw:null});
 await rejectSnapshot({},400,payloadDiagnostic("empty_request_body","Invalid JSON."),{raw:""});
 const unreadable=new ReadableStream({start(controller){controller.error(new Error(privateReadError+telemetryToken));}});
 await rejectSnapshot({},400,payloadDiagnostic("request_body_read_failed","Unable to read request body."),{raw:unreadable});
 await rejectSnapshot({},413,undefined,{headers:{"Content-Length":"8193"}});
 await rejectSnapshot({padding:"x".repeat(8192)},413);
 const warningsBeforeHeartbeat=snapshotWarnings.length;
 assert.equal((await sendSnapshot({event_id:"hb-diagnostics-fixture",event_type:"heartbeat"})).status,200,"Valid heartbeats retain their existing successful path");
 assert.equal(snapshotWarnings.length,warningsBeforeHeartbeat);
 const before=snapshotState(),writes=snapshotWrites.length;
 snapshotsEnabled=false;
 assert.deepEqual(await (await sendSnapshot()).json(),{success:true,accepted:false,paused:true});
 assert.deepEqual(snapshotState(),before);assert.equal(snapshotWrites.length,writes,"A paused collector cannot publish a snapshot");
 snapshotsEnabled=true;
 const sensitive="metadata-value-never-logged";
 await rejectSnapshot({identity:sensitive+"\u0000",cpu_load:101},400,["identity","cpu_load"]);
 snapshotDb.exec("UPDATE network_ingest_rate_limits SET request_count=180,window_started_at=unixepoch() WHERE router_id=7");
 await rejectSnapshot({},429,undefined,{raw:"{"+privateBodyValue});
 const diagnostics=JSON.stringify(snapshotWarnings);
 for(const value of [sensitive,privateEnvelopeValue,privateBodyValue,privateReadError,telemetryToken,agentToken,"Oracle-CHR","CHR "]){assert.ok(!diagnostics.includes(value),"Diagnostics contain fixed field names, never payload values, read errors or credentials");}
 // Retirement is an administrative state, independent of a retained device's
 // observed liveness. Exercise the actual handler with FK-backed child rows.
 snapshotDb.exec("UPDATE network_ingest_rate_limits SET request_count=0 WHERE router_id=7");
 const retained=()=>({
  identities:snapshotDb.prepare("SELECT id,name,type FROM network_devices ORDER BY id").all(),
  mappings:snapshotDb.prepare("SELECT * FROM network_ingest_device_map ORDER BY router_id,device_id").all(),
  metrics:snapshotDb.prepare("SELECT * FROM nms_metric_samples ORDER BY id").all(),
  oldMonitoring:snapshotDb.prepare("SELECT * FROM network_monitoring WHERE id=1").get(),
 });
 const retainedBefore=retained();
 const deviceStatus=(id,event_id,status)=>({device_id:id,event_id,event_type:"device_status",status,latency_ms:3,packet_loss:0});
 const acceptDevice=async(id,eventId,status,retirementStatus)=>{
  const beforeEvents=snapshotDb.prepare("SELECT count(*) n FROM network_ingest_events WHERE device_id=?").get(id).n;
  const beforeHistory=snapshotDb.prepare("SELECT count(*) n FROM network_monitoring WHERE device_id=?").get(id).n;
  const response=await sendSnapshot(deviceStatus(id,eventId,status));
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{success:true,accepted:true});
  const device=snapshotDb.prepare("SELECT id,status,last_seen,updated_at FROM network_devices WHERE id=?").get(id);
  assert.equal(device.id,id);assert.equal(device.status,retirementStatus??status,"Telemetry cannot replace an archived parent state");
  assert.notEqual(device.last_seen,"2000-01-01");assert.notEqual(device.updated_at,"2000-01-01","Accepted telemetry still updates liveness timestamps");
  const receipt=snapshotDb.prepare("SELECT device_id,status,latency_ms,packet_loss FROM network_ingest_events WHERE router_id=7 AND event_id=?").get(eventId);
  assert.deepEqual({...receipt},{device_id:id,status,latency_ms:3,packet_loss:0});
  assert.equal(snapshotDb.prepare("SELECT count(*) n FROM network_ingest_events WHERE device_id=?").get(id).n,beforeEvents+1);
  assert.equal(snapshotDb.prepare("SELECT count(*) n FROM network_monitoring WHERE device_id=?").get(id).n,beforeHistory+1);
  assert.equal(snapshotDb.prepare("SELECT status FROM network_monitoring WHERE device_id=? ORDER BY id DESC LIMIT 1").get(id).status,status);
  assert.deepEqual(retained(),retainedBefore,"Retirement and telemetry retain parent keys, child mappings and previous history");
  assert.deepEqual(snapshotDb.prepare("PRAGMA foreign_key_check").all(),[]);
 };
 for(const status of ["online","offline"])await acceptDevice(91,"retired-device-"+status,status,"archived");
 for(const status of ["online","offline"])await acceptDevice(92,"active-device-"+status,status);
 const duplicateBefore=snapshotState();
 assert.deepEqual(await (await sendSnapshot(deviceStatus(91,"retired-device-offline","offline"))).json(),{success:true,duplicate:true});
 assert.deepEqual(snapshotState(),duplicateBefore,"A repeated device event does not append history or touch liveness");
 // A real archive commits after mapping authorization but before the final
 // status mutation. A read-time archived check alone would lose this race.
 let archiveRaceFired=false;
 afterDeviceMappingRead=()=>{
  archiveRaceFired=true;
  snapshotDb.prepare("UPDATE network_devices SET status='archived' WHERE id=92").run();
 };
 await acceptDevice(92,"device-archive-race","online","archived");
 assert.equal(archiveRaceFired,true);assert.equal(afterDeviceMappingRead,null);
 for(const [device,options,status] of [
  [91,{token:null},401],[91,{token:"e".repeat(64)},401],
  [91,{token:agentToken,id:8},401],[93,{},403],[94,{},403],
 ])await rejectSnapshot(deviceStatus(device,"device-rejected-"+device,"online"),status,undefined,options);
 const pausedBefore=snapshotState(),pausedWrites=snapshotWrites.length;
 snapshotsEnabled=false;
 assert.deepEqual(await (await sendSnapshot(deviceStatus(91,"retired-device-paused","online"))).json(),{success:true,accepted:false,paused:true});
 assert.deepEqual(snapshotState(),pausedBefore);assert.equal(snapshotWrites.length,pausedWrites);
 snapshotsEnabled=true;
 assert.deepEqual(retained(),retainedBefore);
}finally{snapshotDb.close();}
console.log("PASS: real RouterOS snapshot ingest accepts bounded printable metadata; fixed body/UTF-8/JSON/envelope diagnostics omit values and credentials; auth/linkage/method/size/rate gates, numeric checks, successful heartbeat and collection pause remain enforced");
console.log("PASS: real traffic ingest rejects the former empty numeric JSON literal with400, accepts authenticated typed rates and measured zeros with200, preserves numeric storage and deduplicates retries");
console.log("PASS: actual device telemetry preserves archived inventory at mutation time, including a mapping-read/archive race; active transitions, accepted history/liveness, stable IDs/FKs, duplicate, authorization/mapping and pause semantics remain intact");

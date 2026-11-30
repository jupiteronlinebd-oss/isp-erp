import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { readVendorDirectory, writeVendorDirectory, getVendorAsset, evaluateUpstreamVendorAlerts } from "../app/lib/upstream-vendor-directory.server.ts";

const migration=await readFile(new URL("../migrations/2026-11-28-upstream-vendor-directory.sql",import.meta.url),"utf8");
function isolate(){
 const sqlite=new DatabaseSync(":memory:");
 const db={prepare(sql){const prepared=sqlite.prepare(sql);
  const bound=(values=[])=>({
   bind(...more){return bound(more);},
   async first(){return prepared.get(...values)??null;},
   async all(){return {success:true,results:prepared.all(...values)};},
   async run(){return {success:true,meta:{changes:Number(prepared.run(...values).changes)}};},
  });
  return bound();
 },async batch(items){sqlite.exec("BEGIN");try{const results=[];for(const item of items)results.push(await item.run());sqlite.exec("COMMIT");return results;}catch(err){sqlite.exec("ROLLBACK");throw err;}}};
 return {sqlite,db};
}
const A=isolate(),B=isolate();
A.sqlite.exec("CREATE TABLE btrc_upstream_records (id INTEGER PRIMARY KEY, operator_name TEXT); INSERT INTO btrc_upstream_records VALUES (12,'Existing upstream');");
assert.equal(await readVendorDirectory(A.db),null);
for(const {sqlite} of [A,B]){sqlite.exec(migration);sqlite.exec(migration);}
const objects=new Map(),bucket={
 async put(key,stream,{httpMetadata}){objects.set(key,{bytes:new Uint8Array(await new Response(stream).arrayBuffer()),httpMetadata});},
 async get(key){const object=objects.get(key);return object?{body:object.bytes,httpMetadata:object.httpMetadata}:null;},
};
const env={DB:A.db,BRAND_ASSETS:bucket,CUSTOMER_DOCUMENTS:bucket};
const other={...env,DB:B.db};
const form=(values={})=>{const f=new FormData();for(const [k,v] of Object.entries(values))f.set(k,v);return f;};
const write=(intent,values)=>writeVendorDirectory(env,form(values),7,intent);
await write("vendor-import-presets");
const presets=await readVendorDirectory(A.db);
assert.equal(presets.presets.length,19);
assert.ok(presets.presets.some(p=>p.value==="90"&&p.kind==="threshold"));
await write("vendor-save-preset",{id:"threshold-0",kind:"threshold",value:"91.25"});
await write("vendor-import-presets");
assert.ok((await readVendorDirectory(A.db)).presets.some(p=>p.value==="91.25"));
assert.equal((await readVendorDirectory(B.db)).presets.length,0);
const vendor={name:"Synthetic Upstream",category:"IIG",asn:"65001",ipv4Peer:"192.0.2.10",ipv6Peer:"2001:db8::a",vlan:"200",ipBlocks:"192.0.2.0/24,2001:db8::/32",threshold:"91.25",rates:"IIG, 1.52, 5, 2",nocPhone:"+12025550123",linkDownChannel:"sms"};
const logo=new File([new Uint8Array([137,80,78,71,13,10,26,10,0])],"logo.png",{type:"image/png"});
const contract=new File(["%PDF-1.7\n"],"contract.pdf",{type:"application/pdf"});
await assert.rejects(write("vendor-save",{...vendor,ipv4Peer:"192.0.2.999"}),/IPv4/);
await assert.rejects(write("vendor-save",{...vendor,ipBlocks:"2001:db8::/129"}),/numeric/);
await assert.rejects(write("vendor-save",{...vendor,rates:"IIG,1,2,3\niig,1,2,3"}),/rate row/);
await assert.rejects(write("vendor-save",{...vendor,logo:new File(["<svg>"],"spoof.png",{type:"image/png"})}),/Use PNG/);
await write("vendor-save",{...vendor,logo,contract});
const [saved]=(await readVendorDirectory(A.db)).vendors;
assert.equal(saved.hasLogo,true);assert.equal(saved.hasContract,true);
assert.equal(Object.hasOwn(saved,"logo_key"),false);assert.equal(saved.details.asn,"65001");
assert.equal((await getVendorAsset(other,saved.id,"contract")).status,404);
const attachment=await getVendorAsset(env,saved.id,"contract");
assert.equal(attachment.headers.get("Content-Type"),"application/pdf");
assert.match(attachment.headers.get("Cache-Control"),/no-store/);
assert.match(attachment.headers.get("Content-Disposition"),/^attachment;/);
assert.match(await attachment.text(),/^%PDF-/);
assert.equal((await getVendorAsset(env,saved.id,"logo")).headers.get("Content-Type"),"image/png");
assert.equal((await getVendorAsset(env,"../../legacy","logo")).status,404);
assert.equal((await readVendorDirectory(B.db)).vendors.length,0);
await write("vendor-save",{...vendor,id:saved.id,revision:"1",name:"Edited Upstream"});
await assert.rejects(write("vendor-save",{...vendor,id:saved.id,revision:"1"}),/changed/);
assert.deepEqual({...A.sqlite.prepare("SELECT revision,name FROM upstream_directory_vendor_history").get()},{revision:1,name:"Synthetic Upstream"});
assert.deepEqual({...A.sqlite.prepare("SELECT * FROM btrc_upstream_records").get()},{id:12,operator_name:"Existing upstream"});
console.log("PASS: editable/idempotent presets, vendor validation and revision preservation, private asset access and separate tenant D1, no legacy row changes");

assert.deepEqual(await evaluateUpstreamVendorAlerts(B.db),{generated:0,resolved:0,ready:false});
const monitoringSchema=`
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER);
 CREATE TABLE network_graph_definitions(id INTEGER PRIMARY KEY,device_type TEXT,device_id INTEGER,interface_name TEXT,graph_title TEXT,enabled INTEGER);
 CREATE TABLE network_router_link_state(router_id INTEGER,interface_name TEXT,link_type TEXT,status TEXT,last_changed_at TEXT,last_seen_at TEXT,PRIMARY KEY(router_id,interface_name));
 CREATE TABLE network_traffic_samples(id INTEGER PRIMARY KEY,router_id INTEGER,interface_name TEXT,event_id TEXT,source_timestamp TEXT,received_at TEXT,rx_bps REAL,tx_bps REAL);
 INSERT INTO network_ingest_routers VALUES(5,'Router fixture',1);
 INSERT INTO network_graph_definitions VALUES(15,'mikrotik',5,'wan-a','WAN A',1),(16,'mikrotik',5,'aggregate','Aggregate',1),(17,'olt',5,'wan-a','OLT graph',1);
`;
for(const {sqlite} of [A,B])sqlite.exec(monitoringSchema);
const time=Date.parse("2026-11-28T10:00:00.000Z");
const at=delta=>new Date(time+delta*60_000).toISOString();
function link({status,time,lastSeen=time,network=A}){
 network.sqlite.prepare("INSERT OR REPLACE INTO network_router_link_state VALUES(5,'wan-a','wan',?,?,?)").run(status,at(time),at(lastSeen));
}
function sample(delta,rx,tx,{received=delta,iface="wan-a",db=A}={}){
 db.sqlite.prepare("INSERT INTO network_traffic_samples(router_id,interface_name,event_id,source_timestamp,received_at,rx_bps,tx_bps) VALUES(5,?,?,?,?,?,?)").run(iface,"fixture-"+delta,at(delta),at(received),rx,tx);
}
const watching={...vendor,name:"Edited Upstream",id:saved.id,revision:"2",monitorGraphId:"15",alertCooldown:"15",bandwidth:"100"};
await assert.rejects(write("vendor-save",{...watching,monitorGraphId:"16"}),/active MikroTik/);
await assert.rejects(write("vendor-save",{...watching,monitorGraphId:"17"}),/active MikroTik/);
assert.deepEqual(await evaluateUpstreamVendorAlerts(A.db,time),{generated:0,resolved:0,ready:true});
await write("vendor-save",watching);
link({status:"down",time:-30});
sample(-20,99e6,99e6);
sample(-1,100e6,100e6,{iface:"other"});
sample(5,100e6,100e6,{received:-2});
assert.deepEqual(await evaluateUpstreamVendorAlerts(A.db,time),{generated:0,resolved:0,ready:true});
link({status:"down",time:-2});
sample(-1,2e6,92e6);
assert.deepEqual(await evaluateUpstreamVendorAlerts(A.db,time),{generated:2,resolved:0,ready:true});
assert.deepEqual(await evaluateUpstreamVendorAlerts(A.db,time),{generated:0,resolved:0,ready:true});
const initial=A.sqlite.prepare("SELECT id,condition,delivery_status,delivery_reason,utilization_pct FROM upstream_directory_alert_candidates ORDER BY condition").all();
assert.equal(initial[0].utilization_pct,92);
assert.equal(initial[0].delivery_status,"internal");
assert.equal(initial[1].delivery_status,"blocked");
assert.match(initial[1].delivery_reason,/No message was sent/);
assert.equal((await readVendorDirectory(A.db)).alerts.length,2);
assert.equal((await readVendorDirectory(B.db)).alerts.length,0);
assert.deepEqual(await evaluateUpstreamVendorAlerts(B.db,time),{generated:0,resolved:0,ready:true});
// Silence does not resolve active history.
assert.deepEqual(await evaluateUpstreamVendorAlerts(A.db,time+30*60_000),{generated:0,resolved:0,ready:true});
link({status:"up",time:30});
sample(30,40e6,40e6);
assert.deepEqual(await evaluateUpstreamVendorAlerts(A.db,time+30*60_000),{generated:0,resolved:2,ready:true});
link({status:"down",time:33});
sample(33,99e6,4e6);
assert.deepEqual(await evaluateUpstreamVendorAlerts(A.db,time+35*60_000),{generated:0,resolved:0,ready:true});
link({status:"down",time:33,lastSeen:46});
sample(46,99e6,4e6);
assert.deepEqual(await evaluateUpstreamVendorAlerts(A.db,time+46*60_000),{generated:2,resolved:0,ready:true});
const later=A.sqlite.prepare("SELECT id FROM upstream_directory_alert_candidates WHERE resolved_at_ms IS NULL").all();
assert.ok(later.every(item=>!initial.some(old=>old.id===item.id)));
console.log("PASS: trusted mapped NMS evidence, threshold/down, freshness, stable IDs, recovery, dedup, configurable cooldown, no external sends");

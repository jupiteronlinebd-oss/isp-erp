// Regression coverage for saved ping target address normalization and metadata reporting.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {stripTypeScriptTypes} from "node:module";
import {runInNewContext} from "node:vm";
import {createHmac} from "node:crypto";
import {normalizePingTargetAddress} from "../app/lib/network-ping-target-address.ts";
import {oracleHistoryEnabled,readOraclePingTargetAcks,readOraclePingTargetObservations} from "../app/lib/oracle-history.server.ts";

import {collectorPolicyRevisionKey,collectorControlKey,collectorDevicePrefix} from "../app/lib/collector-policy.server.ts";

const normalize=normalizePingTargetAddress;
assert.equal(normalize(" EXAMPLE.COM "),"example.com");
assert.equal(normalize("198.51.100.42"),"198.51.100.42");
assert.equal(normalize("2001:0DB8:0000:0000:0000:0000:0000:0001"),"2001:db8::1");
assert.equal(normalize("::ffff:192.0.2.1"),"::ffff:c000:201");
for(const invalid of ["","https://example.com","not a host","example-.com","256.1.1.1","2001:db8:::1","2001:db8::1/64","fe80::1%ether1","[2001:db8::1]"]){
  assert.equal(normalize(invalid),null,`must reject ${invalid}`);
}

const route=readFileSync(new URL("../workers/app.ts",import.meta.url),"utf8");
const history=readFileSync(new URL("../workers/lib/packet-loss-history.ts",import.meta.url),"utf8");
const page=readFileSync(new URL("../app/routes/network.packet-loss.tsx",import.meta.url),"utf8");
assert.ok(route.includes("import { normalizePingTargetAddress } from \"../app/lib/network-ping-target-address\""));
assert.ok(route.includes("const address=normalizePingTargetAddress(body?.address)"));
assert.ok(route.includes("Valid domain, IPv4, or IPv6 address"));
assert.ok(route.includes('import { readPacketLossHistory } from "./lib/packet-loss-history";'));
assert.ok(route.includes("const report=await readPacketLossHistory(env.DB,authorized,filters);"));
assert.ok(history.includes("wan_interfaces:Number(coverage.wan_interfaces||0)"));
assert.ok(page.includes("const normalized=normalizePingTargetAddress(address);return normalized&&(normalized.includes(\":\")"));
assert.ok(page.includes("Domain, IPv4, or IPv6 address"));
assert.ok(page.includes("sample.wan_interface||\"Not recorded\""));
assert.ok(page.includes("p.wan_interface||\"Not Recorded\""));
assert.ok(page.includes("\"WAN interface\""));
// Failed saves must never look like a successful, router-synced target.
assert.ok(page.includes('[siteSaveError,setSiteSaveError]=useState(false)'));
assert.ok(page.includes('setSiteSaveError(true);setSiteMessage(e.message||"Save failed")'));
assert.ok(page.includes('role={siteSaveError?"alert":"status"}'));
assert.ok(page.includes('color:siteSaveError?"#b91c1c":"#14532d"'));
assert.ok(page.includes('Configuration unverified'));
assert.ok(page.includes('Destination observed'));
assert.ok(page.includes('site.sync_status==="failed"?"Failed · ":""'),"Existing recorded failure status remains visible");
assert.ok(!page.includes('Router sync is pending until acknowledged'));
assert.ok(!page.includes('no acknowledged ping sample'));
// A successful POST/PATCH does not prove that the updated list can be read.
// Keep successful feedback visible only after the GET confirmation succeeds;
// if GET fails, retain its error and retry instruction instead of a false toast.
assert.ok(page.includes('setSavedSites(data.targets);setSiteSaveError(false);setSiteMessage("");return true;'));
assert.ok(page.includes('setSiteMessage(error instanceof Error?error.message:"Unable to load saved sites");return false;'));
const saveStart=page.indexOf("const addSite=async()=>");
const saveEnd=page.indexOf("// Recent built-in ping samples", saveStart);
const saveHandler=page.slice(saveStart,saveEnd);
assert.ok(saveHandler.includes("const reloaded=await loadSites();"));
assert.ok(saveHandler.includes('if(reloaded)setSiteMessage(isEdit?"Site updated.'));
assert.ok(saveHandler.indexOf("const reloaded=await loadSites();") < saveHandler.indexOf("if(reloaded)setSiteMessage("), "Show save confirmation only after successful list reload");

// Exercise the actual handler and direct SQL batches against the original
// target/audit/sample table definitions, without touching any live database.
const predicate=route.match(/const allRouterPingDestinationObserved = `([\s\S]*?)`;/)?.[1];
assert.ok(predicate,"Destination observations use the actual Worker predicate");
assert.ok(!route.includes("SET sync_status='synced'"),"Unversioned raw ingestion must never promote a config ACK");
const auth=readFileSync(new URL("../app/lib/auth.server.ts",import.meta.url),"utf8");
const handlerStart=route.indexOf("async function handleNetworkPingTargets(");
const handlerEnd=route.indexOf("async function handlePacketLossHistory(",handlerStart);
const permissionsStart=route.indexOf("function requiredPermission(");
const permissionsEnd=route.indexOf("type InvoiceNoticeRow",permissionsStart);
assert.ok(handlerStart>=0&&handlerEnd>handlerStart&&permissionsStart>=0&&permissionsEnd>permissionsStart);
const helperLines=[route.split("\n").find(line=>line.startsWith("function networkIsAdmin(")),
  ...["hasPermission","isSameOrigin"].map(name=>auth.split("\n").find(line=>line.startsWith("export function "+name+"("))?.replace(/^export /,""))];
assert.ok(helperLines.every(Boolean));
const source=helperLines.join("\n")+"\n"+route.slice(handlerStart,handlerEnd)+"\n"+route.slice(permissionsStart,permissionsEnd)+"\n({handleNetworkPingTargets,requiredPermission})";
let historyTenant="fixture-tenant",currentTargetSession=null;
const currentRequests=[];
const runtime=runInNewContext(stripTypeScriptTypes(source),{
  Request,Response,URL,TextEncoder,crypto,normalizePingTargetAddress,allRouterPingDestinationObserved:predicate,
  oracleHistoryEnabled,readOraclePingTargetObservations,collectorPolicyRevisionKey,collectorControlKey,collectorDevicePrefix,
  tenantForWorkspace:async()=>historyTenant,getStaffSession:async(_env,req)=>{currentRequests.push(req);return currentTargetSession;}
});
const actor=(role,permissions)=>({staffId:101,role,permissions});
const reader=actor("staff",["network.mikrotik.view"]),admin=actor("admin",["*"]);
const request=(method,body={id:1,name:"Updated site",address:"example.com"},origin="https://erp.example.test")=>new Request("https://erp.example.test/api/network-ingest/ping-targets",{
  method,headers:{Origin:origin,"Content-Type":"application/json"},...(["GET","HEAD"].includes(method)?{}:{body:JSON.stringify(body)})});
const targetKey="custom_"+"a".repeat(24);
function fixture(){
  const db=new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,is_active INTEGER,mikrotik_router_id INTEGER);
    CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE staff(id INTEGER PRIMARY KEY);
    INSERT INTO staff VALUES(101);
    INSERT INTO network_ingest_routers VALUES(1,1,10),(2,1,20),(3,0,30);
    INSERT INTO mikrotik_managed_routers VALUES(10,'fixture-tenant'),(20,'fixture-tenant'),(30,'fixture-tenant');`);
  for(const [file,names] of [["0062_packet_loss_sites.sql",["network_ping_targets","network_custom_ping_samples"]],["0012_rbac_payment_approvals.sql",["erp_audit_logs"]]]){
    const sql=readFileSync(new URL("../migrations/"+file,import.meta.url),"utf8");
    for(const name of names){const ddl=sql.match(new RegExp("CREATE TABLE IF NOT EXISTS "+name+" \\([\\s\\S]*?\\n\\);"))?.[0];assert.ok(ddl);db.exec(ddl);}
  }
  db.exec("PRAGMA foreign_keys=ON");
  db.prepare("INSERT INTO network_ping_targets(id,name,address,target_key,updated_at) VALUES(1,'Primary','example.com',?,'2026-12-07 18:00:00')").run(targetKey);
  db.prepare("INSERT INTO network_ping_targets(id,name,address,target_key,is_enabled,sync_status,updated_at) VALUES(2,'Disabled','disabled.example.com',?,0,'failed','2026-12-07 18:00:00')").run("custom_"+"b".repeat(24));
  const reads=[],writes=[];
  let beforeBatch=null,auditReadOverride=null;
  const DB={prepare(sql){let values=[];return{
    sql,bind(...input){values=input;return this;},
    execute(){const q=db.prepare(sql);if(q.columns().length)return{success:true,results:q.all(...values),meta:{changes:0}};
      const r=q.run(...values);return{success:true,results:[],meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};},
    async all(){reads.push(sql);return this.execute();},async first(){reads.push(sql);const row=db.prepare(sql).get(...values)||null;
      if(row&&Object.hasOwn(row,"audit_revision")&&auditReadOverride)row.audit_revision=auditReadOverride.value;return row;}
  };},async batch(statements){if(beforeBatch){const callback=beforeBatch;beforeBatch=null;await callback();}db.exec("BEGIN");try{
    const results=statements.map(statement=>{writes.push(statement.sql);return statement.execute();});db.exec("COMMIT");return results;
  }catch(error){db.exec("ROLLBACK");throw error;}}};
  return{db,reads,writes,DB,setBeforeBatch(callback){beforeBatch=callback;},overrideAuditRead(value){auditReadOverride={value};},close:()=>db.close()};
}
const invoke=(f,method="GET",body,session=reader,extra={},origin)=>{currentTargetSession=session;return runtime.handleNetworkPingTargets(request(method,body,origin),{DB:f.DB,...extra},session);};
const targetRow=async(f,extra={})=>{const response=await invoke(f,"GET",undefined,reader,extra);assert.equal(response.status,200);return(await response.json()).targets.find(row=>row.id===1);};
function add(f,router,event,address="example.com",configured){return f.db.prepare("INSERT OR IGNORE INTO network_custom_ping_samples(router_id,event_id,target_key,target_label,target_address,status,source_timestamp,received_at,raw_payload) VALUES(?,?,?,'Primary',?,'online','2026-12-07T17:00:00Z','2026-12-07 18:00:00',?)")
  .run(router,event,targetKey,address,JSON.stringify({target_address:address,...(configured===undefined?{}:{configured_address:configured})}));}
function audit(f,id=1,lineage="legacy-d1",fence=0){
  const target=f.db.prepare("SELECT id,name,address,target_key,is_enabled,sync_status,updated_at FROM network_ping_targets WHERE id=?").get(id);
  const receipt={...target,sync_status:"pending",observation_receipt:{version:1,source_db_id:lineage,sample_after_id:fence}};
  return Number(f.db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(101,'network_ping_target_created','network','ping_target',?,?)").run(target.target_key,JSON.stringify(receipt)).lastInsertRowid);
}
for(const role of ["manager","staff","reseller"])for(const method of ["POST","PATCH"]){
  const f=fixture();try{assert.equal((await invoke(f,method,undefined,actor(role,["*"]))).status,403);
    assert.equal(f.reads.length,0,"Rejected global mutations never access storage");assert.equal(f.writes.length,0);}finally{f.close();}
}
for(const method of ["GET","HEAD"]){const f=fixture();try{assert.equal((await invoke(f,method)).status,200);assert.equal(f.writes.length,0);}finally{f.close();}}
for(const role of ["admin","super_admin"])for(const method of ["POST","PATCH"]){
  const f=fixture();try{const body={id:1,name:"Updated site",address:method==="POST"?"another.example.com":"example.com"};
    const response=await invoke(f,method,body,actor(role,["*"]));assert.equal(response.status,method==="POST"?201:200);
    assert.equal(f.writes.length,3,"Target mutation, atomic audit and direct SQL receipt all execute");
    assert.equal(f.db.prepare("SELECT COUNT(*) n FROM erp_audit_logs").get().n,1);
    assert.equal((await response.json()).target.configuration_acknowledged,false);
    const before=f.writes.length;
    assert.equal((await invoke(f,method,body,actor(role,["*"]),{},"https://untrusted.example")).status,403);assert.equal(f.writes.length,before);
  }finally{f.close();}
}
for(const method of ["GET","HEAD"])assert.equal(runtime.requiredPermission("/api/tickets",method),"customers.view");
for(const method of ["POST","PATCH","PUT","DELETE"])assert.equal(runtime.requiredPermission("/api/tickets",method),null);
assert.equal(runtime.requiredPermission("/api/tickets/1","GET"),null);

// The regression uses a fixed database clock to force actual route A -> B -> A
// and name-only edits into the same second. Raw event IDs and bytes are retained.
{
 const f=fixture();try{
  f.db.function("current_timestamp",()=>"2026-12-07 18:00:00");
  const initial=audit(f);add(f,1,"old-1");add(f,2,"old-2");
  let row=await targetRow(f);assert.equal(row.destination_observed,true);assert.equal(row.server_revision,initial);
  assert.equal(row.sync_status,"pending");assert.equal(row.configuration_acknowledged,false);
  const old=f.db.prepare("SELECT * FROM network_custom_ping_samples ORDER BY id").all();
  const edit=async(name,address="example.com")=>{const response=await invoke(f,"PATCH",{id:1,name,address},admin);assert.equal(response.status,200);return response;};
  await edit("Primary","b.example.com");await edit("Primary","example.com");
  row=await targetRow(f);assert.equal(row.updated_at,"2026-12-07 18:00:00");assert.equal(row.destination_observed,false,"Same-second ABA cannot reuse old evidence");assert.ok(row.server_revision>initial);
  assert.equal(add(f,1,"old-1").changes,0);assert.equal(add(f,2,"old-2").changes,0);
  assert.equal((await targetRow(f)).destination_observed,false,"Replayed event IDs do not advance observation");
  add(f,1,"late-1");assert.equal((await targetRow(f)).destination_observed,false,"One router does not cover all active routers");
  add(f,2,"wrong-2","example.com","old.example.com");assert.equal((await targetRow(f)).destination_observed,false,"configured_address wins over destination fallback");
  add(f,2,"late-2","different.example.com","example.com");
  row=await targetRow(f);assert.equal(row.destination_observed,true,"Delayed matching reports are observations only");assert.equal(row.configuration_acknowledged,false);assert.equal(row.sync_status,"pending");
  const beforeRename=row.server_revision;await edit("Renamed");row=await targetRow(f);assert.equal(row.destination_observed,false);assert.ok(row.server_revision>beforeRename,"Name-only changes require their own server revision");
  add(f,1,"renamed-1");add(f,2,"renamed-2");assert.equal((await targetRow(f)).destination_observed,true);
  assert.deepEqual(f.db.prepare("SELECT * FROM network_custom_ping_samples WHERE id<=2 ORDER BY id").all(),old,"Existing raw history is byte-for-byte preserved");
  f.db.exec("UPDATE network_ping_targets SET is_enabled=0 WHERE id=1");row=await targetRow(f);assert.equal(row.destination_observed,false);assert.equal(row.server_revision,null,"Enabled snapshot mismatch invalidates audit qualification");
  f.db.exec("UPDATE network_ping_targets SET is_enabled=1,sync_status='synced' WHERE id=1");assert.equal((await targetRow(f)).sync_status,"pending","Historical stored synced status is never exposed as an ACK");
  const exact=f.db.prepare("SELECT after_json FROM erp_audit_logs ORDER BY id DESC LIMIT 1").get().after_json;
  for(const bad of ["{bad",JSON.stringify({name:"Renamed",address:"example.com"}),JSON.stringify({...JSON.parse(exact),name:"wrong"}),JSON.stringify({...JSON.parse(exact),is_enabled:0}),JSON.stringify({...JSON.parse(exact),observation_receipt:{version:1,source_db_id:"other",sample_after_id:0}})]){
    f.db.prepare("INSERT INTO erp_audit_logs(action,module,entity_type,entity_id,after_json) VALUES('network_ping_target_updated','network','ping_target','1',?)").run(bad);
    row=await targetRow(f);assert.equal(row.destination_observed,false);assert.equal(row.server_revision,null,"Latest malformed/mismatched audit cannot fall back to an earlier valid revision");
  }
 }finally{f.close();}
}
// A skipped or failed audit rolls back the target change; a concurrent mutation
// cannot be silently overwritten using a stale before-image.
for(const trigger of ["SELECT RAISE(IGNORE)","SELECT RAISE(ABORT,'fixture audit unavailable')"]){
 const f=fixture();try{
  f.db.exec("CREATE TRIGGER reject_target_audit BEFORE INSERT ON erp_audit_logs BEGIN "+trigger+"; END");
  const before=f.db.prepare("SELECT * FROM network_ping_targets ORDER BY id").all();
  for(const method of ["PATCH","POST"]){assert.equal((await invoke(f,method,{id:1,name:"Updated",address:method==="POST"?"new.example.com":"example.com"},admin)).status,409);
    assert.deepEqual(f.db.prepare("SELECT * FROM network_ping_targets ORDER BY id").all(),before);}
 }finally{f.close();}
}
{
 const f=fixture();try{f.setBeforeBatch(()=>f.db.exec("UPDATE network_ping_targets SET name='Concurrent' WHERE id=1"));
  assert.equal((await invoke(f,"PATCH",{id:1,name:"Stale write",address:"example.com"},admin)).status,409);
  assert.equal(f.db.prepare("SELECT name FROM network_ping_targets WHERE id=1").get().name,"Concurrent");
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM erp_audit_logs").get().n,0);
  // Deleted/ignored row gaps retain a high source sequence; the audit must not
  // treat archived old IDs as new observations when the current raw table is empty.
  f.db.exec("INSERT INTO sqlite_sequence(name,seq) VALUES('network_custom_ping_samples',50)");
  assert.equal((await invoke(f,"PATCH",{id:1,name:"Next",address:"example.com"},admin)).status,200);
  const receipt=JSON.parse(f.db.prepare("SELECT after_json FROM erp_audit_logs").get().after_json);
  assert.equal(receipt.observation_receipt.sample_after_id,50);
 }finally{f.close();}
}
// Suspend the actual PATCH after its before-image/source fence, then complete
// actual A -> B -> A edits inside the same second. Equal row fields must not
// let the suspended request overwrite the later audit revision/fence.
{
 const f=fixture();try{
  f.db.function("current_timestamp",()=>"2026-12-07 18:00:00");
  audit(f);for(let i=1;i<=5;i++)add(f,i%2+1,"before-aba-"+i);
  const original=f.db.prepare("SELECT * FROM network_ping_targets WHERE id=1").get();
  let concurrentAudit,concurrentRows;
  f.setBeforeBatch(async()=>{
    for(let i=6;i<=20;i++)add(f,i%2+1,"during-aba-"+i);
    for(const address of ["b.example.com","example.com"]){
      assert.equal((await invoke(f,"PATCH",{id:1,name:"Primary",address},admin)).status,200);
    }
    assert.deepEqual(f.db.prepare("SELECT * FROM network_ping_targets WHERE id=1").get(),original,
      "The concurrent ABA returns every canonical target field, including the second timestamp, to its old value");
    concurrentAudit=f.db.prepare("SELECT * FROM erp_audit_logs ORDER BY id DESC LIMIT 1").get();
    assert.equal(concurrentAudit.id,3);assert.equal(JSON.parse(concurrentAudit.after_json).observation_receipt.sample_after_id,20);
    concurrentRows=f.db.prepare("SELECT * FROM network_custom_ping_samples ORDER BY id").all();
  });
  const stale=await invoke(f,"PATCH",{id:1,name:"Primary",address:"c.example.com"},admin);
  const latest=f.db.prepare("SELECT * FROM erp_audit_logs ORDER BY id DESC LIMIT 1").get();
  assert.equal(stale.status,409,"A stale PATCH must not replace the concurrent revision/fence: "+JSON.stringify({
    latest_audit_id:latest.id,latest_fence:JSON.parse(latest.after_json).observation_receipt.sample_after_id,
    concurrent_audit_id:concurrentAudit.id,concurrent_fence:20}));
  assert.deepEqual(latest,concurrentAudit,"Rejected stale PATCH appends no audit receipt");
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM erp_audit_logs").get().n,3);
  assert.deepEqual(f.db.prepare("SELECT * FROM network_ping_targets WHERE id=1").get(),original);
  assert.deepEqual(f.db.prepare("SELECT * FROM network_custom_ping_samples ORDER BY id").all(),concurrentRows);
  assert.equal((await invoke(f,"PATCH",{id:1,name:"Primary",address:"c.example.com"},admin)).status,200,
    "A fresh request may edit the now-current revision");
  const fresh=f.db.prepare("SELECT * FROM erp_audit_logs ORDER BY id DESC LIMIT 1").get();
  assert.equal(fresh.id,4);assert.equal(JSON.parse(fresh.after_json).observation_receipt.sample_after_id,20);
  const {created_at,created_by,...originalBefore}=original;
  assert.deepEqual(JSON.parse(fresh.before_json),originalBefore,"Audit CAS metadata does not change the saved before-image shape");
 }finally{f.close();}
}
// The CAS scopes the latest audit exactly like GET: another entity/action,
// module, target, or the opposite create/edit identity convention cannot fence
// this target. A missing legacy revision must compare NULL safely.
for(const hasReceipt of [false,true]){
 const f=fixture();try{
  if(hasReceipt)audit(f);
  f.setBeforeBatch(()=>{
    const insert=f.db.prepare("INSERT INTO erp_audit_logs(action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?, '{}')");
    for(const values of [
      ["network_ping_target_updated","billing","ping_target","1"],
      ["network_ping_target_updated","network","customer","1"],
      ["network_ping_target_viewed","network","ping_target","1"],
      ["network_ping_target_created","network","ping_target","1"],
      ["network_ping_target_updated","network","ping_target",targetKey],
      ["network_ping_target_updated","network","ping_target","2"],
      ["network_ping_target_created","network","ping_target","custom_"+"b".repeat(24)]
    ])insert.run(...values);
  });
  assert.equal((await invoke(f,"PATCH",{id:1,name:"Scoped edit",address:"example.com"},admin)).status,200,
    "Unrelated audit growth must not conflict with "+(hasReceipt?"the current target revision":"a NULL legacy revision"));
  const saved=f.db.prepare("SELECT * FROM erp_audit_logs ORDER BY id DESC LIMIT 1").get();
  assert.equal(Object.hasOwn(JSON.parse(saved.before_json),"audit_revision"),false,"Server CAS revision is not added to before_json");
 }finally{f.close();}
}
{
 const f=fixture();try{
  f.setBeforeBatch(()=>audit(f));
  assert.equal((await invoke(f,"PATCH",{id:1,name:"Stale legacy edit",address:"example.com"},admin)).status,409,
    "A newly recorded creation revision also invalidates a previously NULL before-image");
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM erp_audit_logs").get().n,1);
  assert.equal(f.db.prepare("SELECT name FROM network_ping_targets WHERE id=1").get().name,"Primary");
 }finally{f.close();}
}
// D1 JSON numbers outside the safe integer range can round distinct audit IDs
// to one value. Reject that read before binding; no source fence or write runs.
for(const revision of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1,"1",undefined]){
 const f=fixture();try{
  audit(f);const before=f.db.prepare("SELECT * FROM network_ping_targets WHERE id=1").get();
  f.overrideAuditRead(revision);
  assert.equal((await invoke(f,"PATCH",{id:1,name:"Unsafe revision",address:"example.com"},admin)).status,503);
  assert.equal(f.writes.length,0);assert.equal(f.reads.some(sql=>sql.includes("AS sample_after_id")),false);
  assert.deepEqual(f.db.prepare("SELECT * FROM network_ping_targets WHERE id=1").get(),before);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM erp_audit_logs").get().n,1);
 }finally{f.close();}
}
// Creation uses target_key in the audit entity; edits use the numeric target ID.
{
 const f=fixture();try{
  const response=await invoke(f,"POST",{name:"Created",address:"created.example.com"},admin);assert.equal(response.status,201);
  const created=(await response.json()).target;
  const createdAudit=f.db.prepare("SELECT * FROM erp_audit_logs").get();assert.equal(createdAudit.entity_id,created.target_key);
  const listed=await(await invoke(f)).json();assert.equal(listed.targets.find(row=>row.id===created.id).server_revision,createdAudit.id);
  assert.equal((await invoke(f,"PATCH",{id:created.id,name:"Created renamed",address:"created.example.com"},admin)).status,200);
  assert.equal(f.db.prepare("SELECT entity_id FROM erp_audit_logs ORDER BY id DESC LIMIT 1").get().entity_id,String(created.id));
  assert.equal((await invoke(f,"POST",{name:"Duplicate",address:"created.example.com"},admin)).status,409);
  assert.equal((await invoke(f,"PATCH",{id:1,name:"Duplicate",address:"created.example.com"},admin)).status,409);
 }finally{f.close();}
}

// Actual signed Oracle adapter and actual handler, with only its private HTTP
// peer mocked. Scope, revision, current staff and policy are rechecked after IO.
{
 const f=fixture();const originalFetch=globalThis.fetch;
 const oracleEnv={ORACLE_HISTORY_MODE:"pinned-v1",ORACLE_HISTORY_URL:"https://history.example.test/history/v1",
  ORACLE_HISTORY_SOURCE_ID:"fixture-source",ORACLE_HISTORY_HMAC_KEY:"fixture-only-observation-secret-"+"x".repeat(40)};
 audit(f,1,"fixture-source");audit(f,2,"fixture-source");add(f,1,"oracle-1");add(f,2,"oracle-2");
 let calls=0,changeReply=null,afterReply=null;
 globalThis.fetch=async(url,options)=>{
  calls++;assert.equal(url,oracleEnv.ORACLE_HISTORY_URL);assert.equal(options.redirect,"error");
  const headers=options.headers,signed=headers["X-Jupiter-History-Timestamp"]+"\n"+headers["X-Jupiter-History-Nonce"]+"\nPOST\n/history/v1\n"+options.body;
  assert.equal(headers["X-Jupiter-History-Signature"],createHmac("sha256",oracleEnv.ORACLE_HISTORY_HMAC_KEY).update(signed).digest("hex"));
  const body=JSON.parse(options.body);assert.equal(body.operation,"ping_target_observations");assert.equal(body.tenant_id,"fixture-tenant");
  assert.deepEqual(body.router_ids,[1,2]);assert.equal(body.minimum_through_id,2);
  let result={...body,success:true,coverage:{through_id:2,row_count:2,source_sequence:2},configuration_acknowledged:false,
    observations:body.targets.map(target=>({target_id:target.id,server_revision:target.server_revision,
      destination_observed:target.is_enabled===1&&target.server_revision!==null,raw_payload:"never expose"}))};
  if(changeReply)result=changeReply(result);if(afterReply)await afterReply();return Response.json(result);
 };
 try{
  for(const method of ["GET","HEAD"]){const response=await invoke(f,method,undefined,reader,oracleEnv);assert.equal(response.status,200);
    const data=await response.json();assert.equal(data.targets[0].sync_status,"failed");assert.equal(data.targets[1].sync_status,"pending");
    assert.equal(data.targets[1].destination_observed,true);assert.equal(data.targets[1].configuration_acknowledged,false);assert.equal(JSON.stringify(data).includes("raw_payload"),false);}
  assert.equal(f.reads.some(sql=>sql.includes("json_extract(sample.raw_payload")),false,"Oracle mode never infers observations from an incomplete local tail");
  for(const change of [r=>({...r,tenant_id:"foreign"}),r=>({...r,configuration_acknowledged:true}),r=>({...r,coverage:{...r.coverage,through_id:1}}),
    r=>({...r,coverage:{...r.coverage,row_count:1}}),r=>({...r,observations:r.observations.slice(1)}),r=>({...r,observations:[...r.observations].reverse()}),
    r=>({...r,observations:r.observations.map(row=>({...row,destination_observed:true}))}),r=>({...r,observations:r.observations.map(row=>({...row,destination_observed:"yes"}))}),
    r=>({...r,observations:r.observations.map(row=>({...row,server_revision:999}))})]){
    changeReply=change;assert.equal((await invoke(f,"GET",undefined,reader,oracleEnv)).status,503,"Malformed/incomplete observation response fails closed");}
  changeReply=null;
  for(const [mutate,status] of [[()=>{currentTargetSession=null;},403],[()=>{currentTargetSession={...reader,staffId:102};},403],
    [()=>{currentTargetSession={...reader,permissions:[]};},403],[()=>{historyTenant="another-tenant";},403],
    [()=>f.db.exec("UPDATE network_ingest_routers SET is_active=0 WHERE id=2"),409],
    [()=>f.db.exec("UPDATE network_ping_targets SET address='changed.example.com' WHERE id=1"),409],
    [()=>f.db.exec("UPDATE network_ping_targets SET updated_at='2026-12-07 19:00:00' WHERE id=1"),409],
    [()=>f.db.exec("UPDATE mikrotik_managed_routers SET tenant_id='foreign' WHERE router_id=20"),503]]){
    afterReply=mutate;assert.equal((await invoke(f,"GET",undefined,reader,oracleEnv)).status,status);
    currentTargetSession=reader;historyTenant="fixture-tenant";
    f.db.exec("UPDATE network_ingest_routers SET is_active=1 WHERE id=2;UPDATE network_ping_targets SET address='example.com',updated_at='2026-12-07 18:00:00' WHERE id=1;UPDATE mikrotik_managed_routers SET tenant_id='fixture-tenant' WHERE router_id=20");
  }
  // Canonical values and second timestamp return to their original values,
  // but monotonic audit IDs still invalidate the response captured before ABA.
  afterReply=()=>{audit(f,1,"fixture-source",2);};
  assert.equal((await invoke(f,"GET",undefined,reader,oracleEnv)).status,409);
  for(const key of [collectorControlKey,collectorDevicePrefix+"inventory.10"]){
    afterReply=()=>{f.db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(collectorPolicyRevisionKey(key),crypto.randomUUID());};
    changeReply=r=>({...r,observations:r.observations.map(row=>({...row,destination_observed:false}))});
    assert.equal((await invoke(f,"GET",undefined,reader,oracleEnv)).status,409,"Pause/re-enable policy ABA invalidates a read even when final policy values match");
  }
  afterReply=null;changeReply=null;audit(f,1,"fixture-source");
  let beforeCalls=calls;assert.equal((await invoke(f,"GET",undefined,actor("staff",[]),oracleEnv)).status,403);assert.equal(calls,beforeCalls);
  assert.equal((await invoke(f,"GET",undefined,reader,{...oracleEnv,ORACLE_HISTORY_MODE:"typo"})).status,503);assert.equal(calls,beforeCalls);
  f.db.exec("UPDATE network_ingest_routers SET is_active=0");assert.equal((await targetRow(f,oracleEnv)).destination_observed,false);assert.equal(calls,beforeCalls);
  f.db.exec("UPDATE network_ingest_routers SET is_active=1 WHERE id IN(1,2)");
  for(let id=3;id<=257;id++)f.db.prepare("INSERT INTO network_ping_targets(id,name,address,target_key) VALUES(?,?,?,?)").run(id,"Bound "+id,"bound"+id+".example.com","custom_"+id.toString(16).padStart(24,"0"));
  assert.equal((await invoke(f,"GET",undefined,reader,oracleEnv)).status,503);assert.equal(calls,beforeCalls,"Full scope is never silently truncated");
  f.db.exec("DELETE FROM network_ping_targets WHERE id>2");
  globalThis.fetch=async()=>{calls++;throw Error("fixture outage");};assert.equal((await invoke(f,"GET",undefined,reader,oracleEnv)).status,503);
  assert.equal((await targetRow(f)).destination_observed,false,"A configured source receipt cannot qualify against an unnamed legacy lineage");
  assert.ok(f.reads.some(sql=>sql.includes("json_extract(sample.raw_payload")),"Disabled mode uses complete original raw source observations");
  audit(f,1,"legacy-d1");
  assert.equal((await targetRow(f)).destination_observed,true);
  assert.equal((await targetRow(f,{ORACLE_HISTORY_SOURCE_ID:"fixture-source"})).destination_observed,false,"Enabling a named lineage never reuses legacy-d1 receipts");
  const beforeLegacyCalls=calls;
  assert.equal((await invoke(f,"GET",undefined,reader,{...oracleEnv,ORACLE_HISTORY_SOURCE_ID:"legacy-d1"})).status,503);
  assert.equal(calls,beforeLegacyCalls,"Reserved legacy-d1 fallback cannot be configured as an external history lineage");
  await assert.rejects(()=>readOraclePingTargetAcks(oracleEnv,{tenant:"fixture-tenant",routerIds:[1,2],targets:[],minimumThroughId:0}),/unavailable/,
    "Deprecated ACK transport never issues a false acknowledgement");
 }finally{globalThis.fetch=originalFetch;f.close();}
}
console.log("PASS ping targets: actual audited writes, stale-writer audit-revision CAS, two-router same-second ABA, rename, duplicate replay, delayed observations, disabled/malformed receipts, rollback, signed transport, revocation/policy races and no config ACK");

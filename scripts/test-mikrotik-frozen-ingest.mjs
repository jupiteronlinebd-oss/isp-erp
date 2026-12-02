import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {webcrypto} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
function load(path,imports={}){
 const exports={};const js=ts.transpileModule(read(path),{fileName:path,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 runInNewContext(js,{exports,module:{exports},crypto:webcrypto,Date,Intl,URL,TextEncoder,TextDecoder,Uint8Array,Response,Request,require:id=>{if(!Object.hasOwn(imports,id))throw Error("Unexpected import "+id);return imports[id];}},{filename:path,timeout:5000});return exports;
}
const identity=load("app/lib/payment-tenant-policy.server.ts"),lock=load("app/lib/mikrotik-v7-identity.server.ts",{"./payment-tenant-policy.server":identity}),backup=load("workers/lib/backup-crypto.ts");
const policy=load("app/lib/collector-policy.server.ts");
const scheduledPolicy=load("app/lib/network-backup-schedule-policy.server.ts",{"./collector-policy.server":policy});
const visibility=load("app/lib/device-visibility.server.ts"),blockedFeatures=new Set();let featureReads=0;
const features={featureEnabled:async(_env,id)=>{featureReads++;return !blockedFeatures.has(id);}};
const hash=async token=>Buffer.from(await webcrypto.subtle.digest("SHA-256",Buffer.from(token))).toString("hex");
let ackCalls=0;
const token="josmt_"+"a".repeat(64),tokenHash=await hash(token);
const agent={authenticateMikrotikAgentRequest:async req=>req.headers.get("Authorization")==="Bearer "+token?{routerId:1}:null,hashMikrotikToken:hash,handleMikrotikAgentAck:async req=>{ackCalls++;return Response.json({success:true,results:(await req.json()).results.length});}};
const v7=load("workers/lib/mikrotik-frozen-ingest.ts",{"../../app/lib/auth.server":{hasPermission:(actor,key)=>actor.permissions.includes(key)||actor.permissions.includes("*")},"../../app/lib/payment-tenant-policy.server":identity,"../../app/lib/mikrotik-v7-identity.server":lock,"../../app/lib/collector-policy.server":policy,"../../app/lib/network-backup-schedule-policy.server":scheduledPolicy,"../../app/lib/enterprise-controls.server":features,"../../app/lib/device-visibility.server":visibility,"./mikrotik-agent":agent,"./backup-crypto":backup});
assert.equal(v7.frozenClockUtc("2026-11-29T19:00:00","Asia/Dhaka"),"2026-11-29T13:00:00.000Z");
assert.equal(v7.frozenClockUtc("nov/29/2026T19:00:00","Asia/Dhaka"),"2026-11-29T13:00:00.000Z");
assert.equal(v7.frozenClockUtc("2026-02-30T19:00:00","UTC"),null);
assert.equal(v7.frozenClockUtc("2026-11-01T01:30:00","America/New_York"),null);
assert.equal(v7.frozenClockUtc("2026-03-08T02:30:00","America/New_York"),null);
const sql=new DatabaseSync(":memory:");
sql.exec("PRAGMA foreign_keys=ON;CREATE TABLE staff(id INTEGER PRIMARY KEY);INSERT INTO staff VALUES(1);CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,connection_mode TEXT);CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,token_hash TEXT,is_active INTEGER);CREATE TABLE mikrotik_router_connection_modes(router_id INTEGER,mode_key TEXT,enabled INTEGER);CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);CREATE TABLE network_ingest_rate_limits(router_id INTEGER PRIMARY KEY,window_started_at INTEGER,request_count INTEGER);INSERT INTO erp_mikrotik_routers VALUES(1,1,'router_agent');INSERT INTO network_ingest_routers VALUES(12,1,1);");
sql.exec(read("migrations/2026-11-29-mikrotik-v7-identity-lock.sql"));sql.exec(read("migrations/2026-11-29-mikrotik-v7-ingest-compat.sql"));
sql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)");
sql.prepare("INSERT INTO mikrotik_router_agent_tokens VALUES(1,?,1)").run(tokenHash);
sql.exec("INSERT INTO mikrotik_v7_identity_locks(tenant_id,router_id,isp_slug,mode,interval_seconds,expected_serial_kind,router_clock_timezone) VALUES('tenant-a',1,'fixture','agent',15,'routerboard','UTC')");
const statement=(query,args=[])=>({bind(...next){return statement(query,next);},first:async()=>sql.prepare(query).get(...args)??null,all:async()=>({results:sql.prepare(query).all(...args)}),run:async()=>statement(query,args).runSync(),runSync:()=>({success:true,meta:{changes:Number(sql.prepare(query).run(...args).changes)}})});
const db={prepare:statement,async batch(stmts){sql.exec("BEGIN");try{const out=stmts.map(s=>s.runSync());sql.exec("COMMIT");return out;}catch(e){sql.exec("ROLLBACK");throw e;}}};
const objects=new Map(),bucket={async put(key,bytes){objects.set(key,Uint8Array.from(bytes));},async get(key){const bytes=objects.get(key);return bytes?{arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)}:null;}};
const env={DB:db,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"tenant-a",PAYMENT_POLICY_DB:{},ERP_FROZEN_V7_INGEST_MODE:"opt-in-v1",ERP_FROZEN_V7_INGEST_ORIGIN:"https://erp.example.test",BACKUPS:bucket,BACKUP_ENCRYPTION_KEY:"b".repeat(64)};
const timestamp=new Date().toISOString().slice(0,19);
const hb={event_type:"heartbeat",serial:"SERIAL-123",timestamp,identity:"Fixture Router",board_name:"Fixture",version:"7.24.5",uptime:"1h",cpu_load:3,free_memory:100,total_memory:200};
function req(path,body,serial="SERIAL-123",contentType="application/json"){return new Request(env.ERP_FROZEN_V7_INGEST_ORIGIN+path,{method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":contentType,"X-Router-Serial":serial},body:contentType==="application/json"?JSON.stringify(body):body});}
const heartbeat=(e=env,data=hb,id=12)=>v7.normalizeFrozenHeartbeat(e,req("/api/network-ingest/"+id,data),id,data);
assert.equal(await heartbeat({...env,ERP_FROZEN_V7_INGEST_MODE:undefined}),null);
assert.equal(await heartbeat({...env,PAYMENT_POLICY_TENANT_ID:"tenant-b"}),null);
assert.equal(await heartbeat(env,hb,13),null);
const normalized=await heartbeat();assert.equal(normalized.event_type,"router_snapshot");assert.equal(normalized.routeros_version,hb.version);assert.match(normalized.event_id,/^v7-[a-f0-9]{64}$/);
assert.equal((await heartbeat()).event_id,normalized.event_id);
assert.equal(await heartbeat(env,{...hb,serial:"OTHER-123"}),null);
assert.equal(await heartbeat(env,{...hb,event_id:"legacy-event"}),null);
const sync={event_type:"pppoe_sync",identity:hb.identity,serial:hb.serial,timestamp,active:10,total:20};
const send=(kind,body=sync,serial="SERIAL-123",type="application/json")=>v7.handleFrozenPppoeIngress(req("/api/network-ingest/12/pppoe/"+kind,body,serial,type),env,12,kind);
const first=await send("sync"),j=await first.json();assert.equal(first.status,200);assert.equal(j.accepted,true);assert.equal(j.backup_now,false);assert.equal(j.command_acknowledged,false);
assert.equal((await(await send("sync")).json()).accepted,false);
assert.equal((await send("ack",sync)).status,403);assert.equal(ackCalls,0);
sql.exec("CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id INTEGER,mikrotik_router_id INTEGER,username TEXT);CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY,customer_id INTEGER,router_id INTEGER,status TEXT,claimed_at TEXT);CREATE TABLE customer_connection_control(customer_id INTEGER,requested_pppoe_username TEXT,version INTEGER,requested_at TEXT,sync_state TEXT,desired_state TEXT);INSERT INTO customers VALUES(1,NULL,1,'fixture');INSERT INTO mikrotik_agent_commands VALUES(1,1,1,'claimed','2026-01-01 00:00:00');INSERT INTO customer_connection_control VALUES(1,'fixture',1,'2025-12-31 23:59:00','pending','on')");
const ack={id:1,success:true,username:"fixture",enabled:true,online:true,control_version:1};
assert.equal((await send("ack",{results:[{...ack,username:"wrong"}]})).status,409);
assert.equal((await send("ack",{results:[{...ack,control_version:2}]})).status,409);
assert.equal((await send("ack",{results:[ack,ack]})).status,400);
assert.equal(ackCalls,0);
assert.equal((await send("ack",{results:[ack]})).status,200);assert.equal(ackCalls,1);
const masterOff=JSON.stringify({...policy.collectorControlDefaults(),enabled:false});
const countSnapshot=()=>sql.prepare("SELECT pppoe_event_id,pppoe_observed_at,pppoe_active_count,pppoe_total_count FROM mikrotik_v7_identity_locks WHERE router_id=1").get();
const beforePause=countSnapshot();
const pausedSync={...sync,timestamp:new Date(Date.now()+1000).toISOString().slice(0,19),active:99,total:100};
for(const [key,value] of [[policy.collectorControlKey,masterOff],[policy.collectorDevicePrefix+"inventory.1","0"],[policy.collectorControlKey,"invalid"]]){
 sql.prepare("INSERT INTO settings VALUES(?,?)").run(key,value);
 const paused=await (await send("sync",pausedSync)).json();
 assert.equal(paused.accepted,false);assert.equal(paused.paused,true);assert.equal(paused.backup_now,false);
 assert.equal(paused.command_acknowledged,false);assert.deepEqual(countSnapshot(),beforePause);
 assert.equal((await send("ack",{results:[ack]})).status,200);
 sql.prepare("DELETE FROM settings WHERE key=?").run(key);
}
const resumed={...pausedSync,active:11,total:21};
assert.equal((await (await send("sync",resumed)).json()).accepted,true);
assert.equal(countSnapshot().pppoe_active_count,11);
const beforeRace=countSnapshot(),racing={...resumed,timestamp:new Date(Date.now()+3000).toISOString().slice(0,19),active:98};
const racingDb={...db,prepare(query){
 if(query.startsWith("UPDATE mikrotik_v7_identity_locks SET pppoe_event_id"))
  sql.prepare("INSERT INTO settings VALUES(?,?)").run(policy.collectorControlKey,masterOff);
 return db.prepare(query);
}};
const race=await (await v7.handleFrozenPppoeIngress(req("/api/network-ingest/12/pppoe/sync",racing),{...env,DB:racingDb},12,"sync")).json();
assert.equal(race.accepted,false);assert.equal(race.paused,true);assert.deepEqual(countSnapshot(),beforeRace);
sql.prepare("DELETE FROM settings WHERE key=?").run(policy.collectorControlKey);
sql.prepare("INSERT INTO settings VALUES(?,?)").run(policy.collectorControlKey,masterOff);
const exportBody="# synthetic\n/interface bridge\nadd name=fixture\n";
assert.equal((await send("backup",exportBody,hb.serial,"text/plain")).status,409);
assert.equal(featureReads,0); // no optional feature/visibility reads for legacy manual jobs
sql.exec("CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT)");
const admin={staffId:1,role:"admin",permissions:["backup.manage","network.mikrotik.manage"]};
const input={intent:"request-router-export",router_id:1,confirm:true};
const manage=req("/api/backup-settings",input);
assert.equal((await v7.requestFrozenRouterExport(env,manage,{...admin,role:"staff"},input)).status,403);
assert.equal((await v7.requestFrozenRouterExport(env,manage,admin,{...input,confirm:false})).status,400);
const requested=await v7.requestFrozenRouterExport(env,manage,admin,input);assert.equal(requested.status,201);const job=(await requested.json()).request_id;
assert.equal((await v7.requestFrozenRouterExport(env,manage,admin,input)).status,409);
sql.prepare("DELETE FROM settings WHERE key=?").run(policy.collectorControlKey);
assert.equal((await (await send("sync",resumed)).json()).backup_now,false); // ON duplicate retains its old contract
assert.equal((await (await send("sync",sync)).json()).backup_now,false); // ON stale timestamp likewise
sql.prepare("INSERT INTO settings VALUES(?,?)").run(policy.collectorControlKey,masterOff);
assert.equal((await (await send("sync",resumed)).json()).backup_now,true); // same event can deliver authorized control while paused
const newer={...sync,timestamp:new Date(Date.now()+2000).toISOString().slice(0,19)};
const pausedExport=await(await send("sync",newer)).json();
assert.equal(pausedExport.backup_now,true);assert.equal(pausedExport.accepted,false);assert.equal(pausedExport.paused,true);
assert.equal(countSnapshot().pppoe_active_count,11);
assert.equal(sql.prepare("SELECT count(*) n FROM erp_audit_logs").get().n,1);
assert.equal((await send("backup",exportBody,"OTHER","text/plain")).status,403);
assert.equal((await send("backup",exportBody,hb.serial,"text/plain")).status,200);
const stored=sql.prepare("SELECT status,receipt_json FROM mikrotik_v7_export_requests").get();assert.equal(stored.status,"stored");
const receipt=JSON.parse(stored.receipt_json);assert.ok(!Buffer.from(objects.get(receipt.key)).includes(Buffer.from(exportBody)));
assert.equal(new TextDecoder().decode(await backup.decryptVerifiedBackupChunk(bucket,env.BACKUP_ENCRYPTION_KEY,job,receipt)),exportBody);
assert.equal((await send("backup",exportBody,hb.serial,"text/plain")).status,409);
// Optional automatic jobs keep their current schedule/actor authorization at
// the actual signal and receiving claim; manual requests retain their contract.
sql.exec("ALTER TABLE staff ADD COLUMN role TEXT DEFAULT 'admin';ALTER TABLE staff ADD COLUMN is_active INTEGER DEFAULT 1;CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER);INSERT INTO hrm_staff_account_controls VALUES(1,1,0);CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);CREATE TABLE nms_alert_events(id INTEGER PRIMARY KEY,rule_id INTEGER,entity_kind TEXT,entity_key TEXT,resolved_at TEXT)");
sql.exec(read("migrations/2026-12-02-collector-automation.sql"));
sql.exec("CREATE TABLE network_workspace_visibility(tenant_id TEXT,role TEXT,disabled_json TEXT,revision INTEGER,PRIMARY KEY(tenant_id,role))");
sql.prepare("DELETE FROM settings WHERE key=?").run(policy.collectorControlKey);
const autoResponse=await v7.requestFrozenRouterExport(env,manage,admin,input);
assert.equal(autoResponse.status,201);const autoId=(await autoResponse.json()).request_id,authorizedMs=Date.now();
sql.prepare("INSERT INTO network_config_backup_schedules(tenant_id,family,device_id,enabled,interval_minutes,requested_by,authorized_ms,next_due_ms,last_run_id) VALUES('tenant-a','mikrotik',1,1,60,1,?,?,?)").run(authorizedMs,authorizedMs+3600000,autoId);
sql.prepare("INSERT INTO network_config_backup_schedule_runs(id,tenant_id,family,device_id,schedule_revision,due_ms,claimed_ms,status,capture_id) VALUES(?,'tenant-a','mikrotik',1,1,?,?,'queued',?)").run(autoId,authorizedMs,authorizedMs,autoId);
let observation=20;
const nextSync=()=>({...resumed,timestamp:new Date(Date.now()+1000*observation++).toISOString().slice(0,19)});
assert.equal((await (await send("sync",nextSync())).json()).backup_now,true);
const set=(key,value)=>sql.prepare("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key,value);
const remove=key=>sql.prepare("DELETE FROM settings WHERE key=?").run(key);
const cases=[
 ...["network_config_backup","network_device_workspace","mikrotik_workspace"].map(id=>[()=>blockedFeatures.add(id),()=>blockedFeatures.delete(id)]),
 ...["action.export","family.mikrotik"].flatMap(capability=>["*","admin"].map(role=>[
  ()=>sql.prepare("INSERT INTO network_workspace_visibility VALUES('tenant-a',?,?,1)").run(role,JSON.stringify([capability])),
  ()=>sql.exec("DELETE FROM network_workspace_visibility")
 ])),
 [()=>set(policy.collectorControlKey,masterOff),()=>remove(policy.collectorControlKey)],
 [()=>set(policy.collectorDevicePrefix+"inventory.1","0"),()=>remove(policy.collectorDevicePrefix+"inventory.1")],
 [()=>set(policy.collectorControlKey,"invalid"),()=>remove(policy.collectorControlKey)],
 [()=>sql.exec("UPDATE staff SET is_active=0 WHERE id=1"),()=>sql.exec("UPDATE staff SET is_active=1 WHERE id=1")],
 [()=>sql.exec("UPDATE staff SET role='staff' WHERE id=1"),()=>sql.exec("UPDATE staff SET role='admin' WHERE id=1")],
 [()=>sql.exec("UPDATE hrm_staff_account_controls SET login_enabled=0 WHERE staff_id=1"),()=>sql.exec("UPDATE hrm_staff_account_controls SET login_enabled=1 WHERE staff_id=1")],
 [()=>sql.prepare("UPDATE hrm_staff_account_controls SET revoked_after_ms=? WHERE staff_id=1").run(authorizedMs),()=>sql.exec("UPDATE hrm_staff_account_controls SET revoked_after_ms=0 WHERE staff_id=1")],
 [()=>sql.exec("INSERT INTO enterprise_staff_scopes VALUES(1,8,9)"),()=>sql.exec("DELETE FROM enterprise_staff_scopes WHERE staff_id=1")],
 [()=>sql.exec("UPDATE network_config_backup_schedules SET enabled=0"),()=>sql.exec("UPDATE network_config_backup_schedules SET enabled=1")],
 [()=>sql.exec("UPDATE network_config_backup_schedules SET revision=2"),()=>sql.exec("UPDATE network_config_backup_schedules SET revision=1")],
 [()=>sql.exec("UPDATE network_config_backup_schedule_runs SET status='review'"),()=>sql.exec("UPDATE network_config_backup_schedule_runs SET status='queued'")],
 [()=>sql.exec("UPDATE network_config_backup_schedule_runs SET tenant_id='other-isp'"),()=>sql.exec("UPDATE network_config_backup_schedule_runs SET tenant_id='tenant-a'")],
];
const objectCount=objects.size;
for(const [deny,restore] of cases){
 deny();const blocked=await (await send("sync",nextSync())).json();assert.equal(blocked.backup_now,false);
 assert.equal((await send("backup",exportBody,hb.serial,"text/plain")).status,409);
 assert.equal(objects.size,objectCount);assert.equal(sql.prepare("SELECT status FROM mikrotik_v7_export_requests WHERE request_id=?").get(autoId).status,"pending");restore();
}
sql.exec("INSERT INTO network_workspace_visibility VALUES('other-isp','*','[\"action.export\",\"family.mikrotik\"]',1)");
assert.equal((await (await send("sync",nextSync())).json()).backup_now,true); // another tenant's visibility is isolated
sql.exec("DELETE FROM network_workspace_visibility");
// Recheck feature/visibility after the raw body is read and before receiving.
for(const changed of [()=>blockedFeatures.add("network_config_backup"),()=>sql.exec("INSERT OR IGNORE INTO network_workspace_visibility VALUES('tenant-a','*','[\"action.export\"]',1)")]){
 class ChangedCapabilityRequest extends Request {get body(){changed();return super.body;}}
 const original=req("/api/network-ingest/12/pppoe/backup",exportBody,hb.serial,"text/plain");
 const changedRequest=new ChangedCapabilityRequest(original);
 const denied=await v7.handleFrozenPppoeIngress(changedRequest,env,12,"backup");
 assert.equal(denied.status,409);assert.equal(objects.size,objectCount);
 blockedFeatures.clear();sql.exec("DELETE FROM network_workspace_visibility");
}
// Revocation between SELECT and the final receiving UPDATE must not release data.
const revokedAtClaim={...db,prepare(query){
 if(query.startsWith("UPDATE mikrotik_v7_export_requests AS q SET status='receiving'"))sql.exec("UPDATE staff SET is_active=0 WHERE id=1");
 return db.prepare(query);
}};
const deniedClaim=await v7.handleFrozenPppoeIngress(req("/api/network-ingest/12/pppoe/backup",exportBody,hb.serial,"text/plain"),{...env,DB:revokedAtClaim},12,"backup");
assert.equal(deniedClaim.status,409);assert.equal(objects.size,objectCount);sql.exec("UPDATE staff SET is_active=1 WHERE id=1");
// Once receiving was authorized, finish the existing encrypted receipt even if
// collection is paused while the R2 write is in progress.
const pausingBucket={...bucket,async put(key,bytes){set(policy.collectorControlKey,masterOff);return bucket.put(key,bytes)}};
const acceptedUpload=await v7.handleFrozenPppoeIngress(req("/api/network-ingest/12/pppoe/backup",exportBody,hb.serial,"text/plain"),{...env,BACKUPS:pausingBucket},12,"backup");
assert.equal(acceptedUpload.status,200);assert.equal(sql.prepare("SELECT status FROM mikrotik_v7_export_requests WHERE request_id=?").get(autoId).status,"stored");
const manualAgain=await v7.requestFrozenRouterExport(env,manage,admin,input);assert.equal(manualAgain.status,201);
const readsBeforeManual=featureReads;blockedFeatures.add("network_config_backup");
sql.exec("INSERT INTO network_workspace_visibility VALUES('tenant-a','*','[\"action.export\",\"family.mikrotik\"]',1)");
assert.equal((await (await send("sync",resumed)).json()).backup_now,true);
assert.equal((await send("backup",exportBody,hb.serial,"text/plain")).status,200);
assert.equal(featureReads,readsBeforeManual);blockedFeatures.clear();sql.exec("DELETE FROM network_workspace_visibility");
sql.prepare("UPDATE mikrotik_router_agent_tokens SET is_active=0 WHERE router_id=1").run();
assert.equal(await heartbeat(),null);assert.equal((await send("sync")).status,403);
assert.equal(sql.prepare("SELECT pppoe_active_count FROM mikrotik_v7_identity_locks").get().pppoe_active_count,11);
sql.close();
console.log("PASS frozen v7 adapter: identity/count pause fences; automatic schedule, actor, scope, feature/export visibility and receiving-race guards; preserved manual exports and in-flight encrypted receipt completion; replay denial");

const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {deviceContext,deviceInventory,saveDevice,saveVisibility}=require("../app/lib/device-workspace.server.ts");
const {deviceOperation}=require("../app/lib/device-workspace-jobs.server.ts");
const {collectorTasks}=require("../app/lib/device-collector.server.ts");
const {digestHex}=require("../app/lib/auth.server.ts");
module.exports=async function networkDeviceCases(db,env,admin,base){
 await base(db,`ALTER TABLE branches ADD COLUMN name TEXT;ALTER TABLE pops ADD COLUMN name TEXT;
  CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name TEXT NOT NULL,type TEXT NOT NULL,brand,device_type,vendor,branch_id,pop_id,firmware_version,last_seen,mikrotik_router_id,status,created_by,updated_at);
  CREATE TABLE nms_metric_samples(id INTEGER PRIMARY KEY,device_id,metric_key,entity_kind,source_timestamp,metric_value,metric_text);
  CREATE TABLE olt_pon_ports(id INTEGER PRIMARY KEY,device_id,status,pon_name,pon_number);
  CREATE TABLE nms_olt_onus(id INTEGER PRIMARY KEY,olt_device_id,status,last_seen_at,onu_key,serial_number,pon_port_key);
  CREATE TABLE nms_agent_registrations(id INTEGER PRIMARY KEY,token_hash,is_active);
  CREATE TABLE nms_agent_device_map(agent_id,device_id);
  CREATE TABLE network_router_telemetry(id INTEGER PRIMARY KEY,router_id,received_at,routeros_version,cpu_load,uptime,free_memory,total_memory);
  CREATE TABLE nms_discovered_interfaces(device_id,if_name,if_index,if_descr,oper_status);
  CREATE TABLE nms_onu_pppoe_mappings(onu_id UNIQUE,customer_id,pppoe_username,confidence);
  UPDATE branches SET name='Branch '||id;UPDATE pops SET name='POP '||id;`);
 const ddl=readFileSync("migrations/2026-12-06-network-device-workspace.sql","utf8");await base(db,ddl);await base(db,ddl);
 const catalogDDL=readFileSync("migrations/2026-12-07-network-vendor-profiles.sql","utf8");await base(db,catalogDDL);await base(db,catalogDDL);
 await base(db,readFileSync("migrations/2026-12-02-mikrotik-agent-batch-sync.sql","utf8"));
 await db.prepare("ALTER TABLE mikrotik_router_agent_tokens ADD COLUMN pending_token_hash TEXT").run();
 const scope=await deviceContext(env,admin),key=crypto.randomUUID().replaceAll("-","").repeat(2);
 const mode=key=>({key,enabled:true,host:"device.example.test",port:"8671",username:"operator",secret:"fixture only",verify:true});
 const {vendors,addVendorProfile}=require("../app/lib/network-vendors.server.ts");
 const profile={name:"Independent Networks",family:"switch",modes:["snmp3","ssh"]};
 const custom=await addVendorProfile(db,scope,profile),customOlt=await addVendorProfile(db,scope,{name:"Regional OLT",family:"olt",modes:["snmp2"]});
 assert((await vendors(db,scope.tenant)).some(v=>v.key==="generic_snmp_ssh"));
 assert((await vendors(db,scope.tenant)).some(v=>v.key===custom.key));
 assert(!(await vendors(db,"other")).some(v=>v.key===custom.key));
 await assert.rejects(addVendorProfile(db,scope,{...profile,name:profile.name.toUpperCase()}),e=>e.status===409);
 await assert.rejects(addVendorProfile(db,{...scope,access:{...scope.access,head:false}},profile),e=>e.status===403);
 await assert.rejects(addVendorProfile(db,{...scope,disabled:["action.vendor_profiles"]},profile),e=>e.status===403);
 await assert.rejects(addVendorProfile(db,scope,{...profile,name:"Invalid",modes:["olt_web"]}),e=>e.status===400);
 const saved={};for(const [vendor,modeKeys] of [[custom.key,["ssh"]],[customOlt.key,["snmp2"]],["huawei",["netconf","snmp3"]],["cisco",["ssh"]],["juniper",["restconf"]],["vsol_olt",["snmp2"]],["linux",["heartbeat"]]]){
   const input={name:"Test "+vendor,vendorKey:vendor,role:"Branch",branch_id:1,pop_id:5,direction:"both",interval:43,retries:2,revision:0,modes:modeKeys.map(mode),requestId:crypto.randomUUID()};
   const result=await saveDevice(env,scope,input);assert(result.id);saved[vendor]={...input,id:result.id,revision:result.revision};
 }
 const {readRouterCard}=require("../app/lib/router-card.server.ts");
 const {workspacePolicy}=require("../app/lib/mikrotik-workspace.server.ts");
 const router=await db.prepare("SELECT id FROM erp_mikrotik_routers WHERE is_active=1 ORDER BY id LIMIT 1").first("id");
 const source=await workspacePolicy(db,scope.tenant,router);source.policy.metrics=["poll","cpu","active","ram","version","publicIp","tunnelIp","uptime"];
 source.policy.routes.forEach(r=>r.enabled=true);source.policy.interval=60;
 const collection={monitoring:true,discovery:true,graph:true,ping:true};
 const reads=async(tenant=scope.tenant,rights=true)=>readRouterCard(db,tenant,router,source,collection,rights);
 // A ten-second UI refresh previously made the native API badge go dark
 // between minute polls even with a successful, current scoped check.
 {
  const created=await db.prepare("INSERT INTO erp_mikrotik_routers(name,host,username,password_ciphertext,updated_at) VALUES('Card timing fixture','card.invalid','fixture','fixture',datetime('now','-1 hour')) RETURNING id").first();
  const id=created.id,p=await workspacePolicy(db,scope.tenant,id);p.policy.interval=10;
  p.policy.routes.forEach(r=>r.enabled=r.key==="api");
  const read=async(tenant=scope.tenant)=>readRouterCard(db,tenant,id,p,collection,false);
  const record=(age,status)=>db.prepare("INSERT INTO mikrotik_sync_health(tenant_id,router_id,mode,status,checked_at) VALUES(?,?,'api',?,?) ON CONFLICT(tenant_id,router_id,mode) DO UPDATE SET status=excluded.status,checked_at=excluded.checked_at")
    .bind(scope.tenant,id,status,new Date(Date.now()-age).toISOString()).run();
  for(const age of [20000,70000,119000,240000,299000]){await record(age,"verified");const card=await read();assert.equal(card.states.api,"Active");assert.equal(card.online,true);}
  assert.notEqual((await read("another")).online,true);
  await record(301000,"verified");assert.equal((await read()).online,false);
  await record(1000,"failed");assert.equal((await read()).states.api,"Offline");
  await record(-60000,"verified");assert.notEqual((await read()).online,true);
  await db.prepare("UPDATE erp_mikrotik_routers SET is_active=0 WHERE id=?").bind(id).run();
 }
 assert.equal((await reads()).counts.total,null);
 // An unchanged active-session count is written at most every five minutes,
 // independently of the card's selected 10-second measurement interval.
 const observation=async(age,count=5)=>db.prepare("INSERT INTO mikrotik_sync_observations(tenant_id,router_id,observed_at,active_pppoe) VALUES(?,?,?,?) ON CONFLICT(tenant_id,router_id) DO UPDATE SET observed_at=excluded.observed_at,active_pppoe=excluded.active_pppoe")
  .bind(scope.tenant,router,new Date(Date.now()-age).toISOString(),count).run();
 const agentHeartbeat=async(age=0,enabled=1)=>db.prepare("UPDATE mikrotik_router_agent_tokens SET last_seen_at=?,is_active=? WHERE router_id=?")
  .bind(new Date(Date.now()-age).toISOString(),enabled,router).run();
 const observedCard=async({route=true,metric=true,monitoring=true,discovery=true,rights=true,tenant=scope.tenant}={})=>{
  const current=await workspacePolicy(db,scope.tenant,router);
  current.policy.interval=10;current.policy.metrics=metric?["active"]:[];
  current.policy.routes.forEach(r=>r.enabled=route&&r.key==="outbound_agent");
  return readRouterCard(db,tenant,router,current,{...collection,monitoring,discovery},rights);
 };
 await agentHeartbeat();await observation(80000);
 assert.deepEqual((await observedCard()).counts,{total:null,online:5,offline:null,disabled:null},"Fresh authenticated polling must retain its deduplicated active count beyond the selected interval");
 assert.equal((await observedCard()).countsBasis,"sessions","Legacy raw sessions must not be labeled distinct local accounts");
 // A dashboard heartbeat is not command/Kick authority and does not inherit
 // the selected ten-second metric-refresh interval.
 for(const age of [20000,70000,119000]){
  await agentHeartbeat(age);const live=await observedCard();
  assert.equal(live.states.outbound_agent,"Active","A current active credential keeps the dashboard route live for two minutes");
  assert.equal(live.online,true);
  if(age>45000)assert.equal(live.counts.online,null,"Dashboard liveness cannot loosen the separate session/count authority fence");
 }
 await agentHeartbeat(121000);const staleAgent=await observedCard();
 assert.equal(staleAgent.states.outbound_agent,"Offline");assert.equal(staleAgent.online,false);
 for(const [age,enabled] of [[-60000,1],[0,0]]){
  await agentHeartbeat(age,enabled);const invalid=await observedCard();
  assert.equal(invalid.states.outbound_agent,"Standby","Future timestamps and disabled credentials are unverified");
  assert.notEqual(invalid.online,true);
 }
 await agentHeartbeat();assert.notEqual((await observedCard({tenant:"another"})).online,true,"A foreign installation cannot inherit the supplied source's heartbeat");
 const telemetryId=(await db.prepare("INSERT INTO network_ingest_routers(name,mikrotik_router_id) VALUES('Isolated card telemetry',?) RETURNING id").bind(router).first()).id;
 await agentHeartbeat(121000);
 await db.prepare("INSERT INTO network_router_telemetry(router_id,received_at) VALUES(?,?)").bind(telemetryId,new Date(Date.now()-70000).toISOString()).run();
 const monitored=await observedCard();
 assert.equal(monitored.online,true,"Fresh monitoring evidence can certify overall router presence independently of the card interval");
 assert.equal(monitored.states.outbound_agent,"Offline","Monitoring cannot certify a stale control-agent heartbeat");
 assert.equal((await observedCard({monitoring:false})).online,false,"Disabled monitoring cannot supply router liveness");
 await db.prepare("DELETE FROM network_router_telemetry WHERE router_id=?").bind(telemetryId).run();
 await db.prepare("DELETE FROM network_ingest_routers WHERE id=?").bind(telemetryId).run();
 await agentHeartbeat();
 await observation(330000);assert.equal((await observedCard()).counts.online,5,"Allow the next authenticated poll to refresh a five-minute observation");
 await observation(360000);assert.equal((await observedCard()).counts.online,null,"Expired observations cannot be revived by a fresh heartbeat");
 await observation(-60000);assert.equal((await observedCard()).counts.online,null,"Future observations are not fresh");
 await observation(80000);await agentHeartbeat(46000);assert.equal((await observedCard()).counts.online,null,"A stale authenticated agent cannot certify a cached count");
 await agentHeartbeat(0,0);assert.equal((await observedCard()).counts.online,null,"A disabled agent cannot expose its previous observation");
 await agentHeartbeat();assert.equal((await observedCard({route:false})).counts.online,null);
 assert.equal((await observedCard({tenant:"another"})).counts.online,null);
 for(const options of [{metric:false},{monitoring:false},{rights:false}])assert.equal((await observedCard(options)).counts,null);
 await observation(80000,0);assert.equal((await observedCard()).counts.online,0,"A measured empty active list remains zero");
 await db.prepare("DELETE FROM mikrotik_sync_observations WHERE tenant_id=? AND router_id=?").bind(scope.tenant,router).run();
 const tokenHash=await db.prepare("SELECT token_hash FROM mikrotik_router_agent_tokens WHERE router_id=?").bind(router).first("token_hash");
 const summary=async(age=0,values={total:5000,online:3100,disabled:400},hash=tokenHash,owner=scope.tenant)=>db.prepare(`INSERT INTO mikrotik_agent_pppoe_summaries(tenant_id,router_id,token_hash,total_pppoe,active_pppoe,disabled_pppoe,observed_at)
  VALUES(?,?,?,?,?,?,?) ON CONFLICT(tenant_id,router_id) DO UPDATE SET token_hash=excluded.token_hash,total_pppoe=excluded.total_pppoe,active_pppoe=excluded.active_pppoe,disabled_pppoe=excluded.disabled_pppoe,observed_at=excluded.observed_at`)
  .bind(owner,router,hash,values.total,values.online,values.disabled,new Date(Date.now()-age).toISOString()).run();
 const expectedSummary={total:5000,online:3100,offline:1900,disabled:400};
 await summary();assert.deepEqual((await observedCard()).counts,expectedSummary,"A complete small summary supplies counts without any inventory pages");
 assert.equal((await observedCard()).countsBasis,"accounts");
 assert.deepEqual((await observedCard({discovery:false})).counts,expectedSummary,"Counts-only monitoring does not claim or require detailed discovery");
 for(const options of [{metric:false},{monitoring:false},{rights:false}])assert.equal((await observedCard(options)).counts,null);
 for(const options of [{route:false},{tenant:"another"}])assert.equal((await observedCard(options)).counts.total,null);
 await summary(119000);assert.deepEqual((await observedCard()).counts,expectedSummary);
 for(const age of [121000,-60000]){await summary(age);assert.equal((await observedCard()).counts.total,null,"Stale/future summary cannot become live counts");}
 await summary();await agentHeartbeat(46000);assert.equal((await observedCard()).counts.total,null);
 await agentHeartbeat(0,0);assert.equal((await observedCard()).counts.total,null);await agentHeartbeat();
 await summary(0,undefined,"replaced-token");assert.equal((await observedCard()).counts.total,null,"Revoked receipt credentials cannot certify current counts");
 await db.prepare("UPDATE mikrotik_router_agent_tokens SET pending_token_hash='replaced-token' WHERE router_id=?").bind(router).run();
 assert.deepEqual((await observedCard()).counts,expectedSummary,"The currently staged credential remains an authorized observation source");
 await db.prepare("UPDATE mikrotik_router_agent_tokens SET pending_token_hash=NULL WHERE router_id=?").bind(router).run();
 await summary(0,{total:0,online:0,disabled:0});assert.deepEqual((await observedCard()).counts,{total:0,online:0,offline:0,disabled:0});
 await db.prepare("DELETE FROM mikrotik_agent_pppoe_summaries WHERE tenant_id=? AND router_id=?").bind(scope.tenant,router).run();
 await db.prepare("UPDATE mikrotik_router_agent_tokens SET last_seen_at=NULL WHERE router_id=?").bind(router).run();
 await db.prepare("INSERT INTO mikrotik_sync_snapshots VALUES(?,?,?,CURRENT_TIMESTAMP,?)").bind(scope.tenant,router,"card","direct_rest").run();
 await db.prepare("INSERT INTO mikrotik_pppoe_card_samples VALUES(?,?,?,?,?,?,?)").bind(scope.tenant,router,"card",45,29,16,8).run();
 const card=await reads();assert.deepEqual(card.counts,{total:45,online:29,offline:16,disabled:8});
 await agentHeartbeat();await summary(10000);assert.deepEqual((await observedCard()).counts,card.counts,"A newer completed inventory wins over an older summary");
 await summary(1000);await db.prepare("UPDATE mikrotik_pppoe_card_samples SET online=NULL,offline=NULL WHERE tenant_id=? AND router_id=?").bind(scope.tenant,router).run();
 assert.deepEqual((await observedCard()).counts,expectedSummary,"A fresh complete summary remains usable when a newer inventory lacks complete session counts");
 await db.prepare("UPDATE mikrotik_pppoe_card_samples SET online=29,offline=16 WHERE tenant_id=? AND router_id=?").bind(scope.tenant,router).run();
 await summary();assert.deepEqual((await observedCard()).counts,expectedSummary,"A newer fresh summary updates complete-inventory account counts");
 await db.prepare("DELETE FROM mikrotik_agent_pppoe_summaries WHERE tenant_id=? AND router_id=?").bind(scope.tenant,router).run();
 assert.equal(card.states.direct_rest,"Active");assert.equal(card.states.snmp,"Standby");assert.equal(card.online,true);
 assert.equal((await reads("another")).counts.total,null);assert.equal((await reads(scope.tenant,false)).counts,null);
 // Real card queries use current API evidence, independently of Agent state,
 // the legacy native preference and a one-second display refresh interval.
 const directRouter=Number((await db.prepare("INSERT INTO erp_mikrotik_routers(name,host,port,username,password_ciphertext,connection_mode,updated_at) VALUES('Direct card fixture','card.invalid',0,'','','api_ssl',datetime('now','-10 minutes'))").run()).meta.last_row_id);
 const stamp=age=>new Date(Date.now()-age).toISOString();
 const directSource={...source,legacy:[],policy:{...source.policy,interval:1,routes:source.policy.routes.map(route=>({...route,enabled:route.key==="api"}))}};
 const directCard=(tenant=scope.tenant,policy=directSource.policy)=>readRouterCard(db,tenant,directRouter,{...directSource,policy},collection,false);
 const directHealth=(mode,status="verified",age=70000)=>db.prepare("INSERT INTO mikrotik_sync_health(tenant_id,router_id,mode,status,checked_at) VALUES(?,?,?,?,?) ON CONFLICT(tenant_id,router_id,mode) DO UPDATE SET status=excluded.status,checked_at=excluded.checked_at")
  .bind(scope.tenant,directRouter,mode,status,stamp(age)).run();
 for(const mode of ["api","api_ssl","direct_rest","tunnel_rest"]){
  directSource.policy.routes.forEach(route=>route.enabled=route.key===mode);
  await directHealth(mode);
  const live=await directCard();assert.equal(live.states[mode],"Active");assert.equal(live.online,true,"Fresh "+mode+" keeps an Agent-free card Online beyond the display interval");
  assert.equal(live.states.outbound_agent,undefined);
  await directHealth(mode,"verified",240000);assert.equal((await directCard()).online,true,"A four-minute direct observation is still current");
  await directHealth(mode,"verified",301000);assert.notEqual((await directCard()).online,true,"Stale evidence never becomes Online");
 }
 directSource.policy.routes.forEach(route=>route.enabled=route.key==="direct_rest");
 await db.prepare("INSERT INTO mikrotik_router_connection_modes(router_id,mode_key,enabled,priority,health_status,last_checked_at,updated_at) VALUES(?,'direct_rest',1,1,'connected',?,?)").bind(directRouter,stamp(95000),stamp(600000)).run();
 directSource.legacy=(await workspacePolicy(db,scope.tenant,directRouter)).legacy;
 assert.equal(directSource.legacy.find(mode=>mode.mode_key==="direct_rest").health_status,"stale","The legacy display label changes after 90 seconds");
 assert.equal((await directCard()).states.direct_rest,"Active","Raw verified REST evidence remains Active through the shared 120-second horizon");
 await db.prepare("UPDATE mikrotik_router_connection_modes SET health_status='disconnected' WHERE router_id=?").bind(directRouter).run();
 assert.equal((await directCard()).states.direct_rest,"Offline","A raw legacy failure is not mistaken for successful stale evidence");
 await db.prepare("DELETE FROM mikrotik_router_connection_modes WHERE router_id=?").bind(directRouter).run();directSource.legacy=[];
 directSource.policy.routes.forEach(route=>route.enabled=route.key==="api");
 await directHealth("api","failed",100000);
 await db.prepare("INSERT INTO mikrotik_sync_monitor VALUES(?,?,?)").bind(scope.tenant,directRouter,JSON.stringify({mode:"api",checkedAt:stamp(70000),cpu:7})).run();
 assert.equal((await directCard()).states.api,"Active","A later successful poll supersedes the older failure without needing a source field");
 for(const status of ["failed","unverified"]){await directHealth("api",status,10000);const failed=await directCard();assert.equal(failed.states.api,"Offline");assert.equal(failed.online,false,"A newer "+status+" result defeats an older successful monitor receipt");}
 await db.prepare("UPDATE mikrotik_sync_monitor SET measurement=? WHERE tenant_id=? AND router_id=?").bind(JSON.stringify({mode:"api",startedAt:stamp(70000),checkedAt:stamp(5000),cpu:7}),scope.tenant,directRouter).run();
 await directHealth("api","failed",10000);assert.equal((await directCard()).states.api,"Offline","A delayed monitor response cannot beat a failure from a newer verification");
 await directHealth("api");
 assert.notEqual((await directCard("another")).online,true);
 const off={...directSource.policy,routes:directSource.policy.routes.map(route=>({...route,enabled:false}))};
 assert.deepEqual((await directCard(scope.tenant,off)).states,{});assert.notEqual((await directCard(scope.tenant,off)).online,true,"Disabled modes supply no presence");
 await db.prepare("UPDATE erp_mikrotik_routers SET updated_at=? WHERE id=?").bind(stamp(10000),directRouter).run();
 assert.notEqual((await directCard()).online,true,"Changing endpoint settings invalidates earlier observations");
 await directHealth("api","verified",1000);assert.equal((await directCard()).online,true,"A new successful verification restores presence");
 await db.prepare("DELETE FROM mikrotik_sync_health WHERE router_id=?").bind(directRouter).run();
 await db.prepare("DELETE FROM mikrotik_sync_monitor WHERE router_id=?").bind(directRouter).run();
 await db.prepare("DELETE FROM erp_mikrotik_routers WHERE id=?").bind(directRouter).run();
 console.log("PASS real D1 API-only cards: observed Online/Active for API/API-SSL/REST/Tunnel beyond display interval, fresh poll wins older failure, newer error/OFF/foreign/stale/changed endpoint remains unverified.");
 const h=saved.huawei;await assert.rejects(saveDevice(env,scope,{...h,modes:[mode("olt_web")]}),e=>e.status===400);
 const raw=await db.prepare("SELECT config_json FROM network_workspace_devices WHERE device_id=?").bind(h.id).first("config_json");assert(!raw.includes("fixture only"));
 const actor={...admin,staffId:2,role:"staff"};assert(!(await deviceInventory(env,await deviceContext(env,actor))).devices.some(d=>d.family==="switch"&&d.id===h.id));
 await assert.rejects(saveDevice(env,await deviceContext(env,actor),h),e=>e.status===403);
 await db.prepare("INSERT INTO nms_olt_onus(olt_device_id,status,last_seen_at) VALUES(?,'online',CURRENT_TIMESTAMP),(?,'los',CURRENT_TIMESTAMP)").bind(saved.vsol_olt.id,saved.vsol_olt.id).run();
 await db.prepare("INSERT INTO nms_metric_samples(device_id,entity_kind,metric_key,metric_value,source_timestamp) VALUES(?,'device','CPU %',17,CURRENT_TIMESTAMP),(?,'device','CPU %',39,CURRENT_TIMESTAMP)").bind(h.id,saved.cisco.id).run();
 const visible=await deviceInventory(env,scope);assert.equal(visible.devices.find(d=>d.id===saved.vsol_olt.id&&d.family==="olt").metrics["ONUs LOS"],1);
 assert.equal(visible.devices.find(d=>d.family==="switch"&&d.id===h.id).metrics["CPU %"],17);
 assert.equal(visible.devices.find(d=>d.family==="switch"&&d.id===saved.cisco.id).metrics["CPU %"],39);
 const task={id:h.id,family:"switch",op:"sync",requestId:crypto.randomUUID()};await deviceOperation(env,scope,task);await deviceOperation(env,scope,task);
 assert.equal(await db.prepare("SELECT count(*) n FROM network_workspace_jobs").first("n"),1);
 await db.prepare("INSERT INTO nms_agent_registrations VALUES(1,?,1)").bind(await digestHex(key)).run();
 await db.prepare("INSERT INTO nms_agent_device_map VALUES(1,?)").bind(h.id).run();
 const call=async(body,status=200)=>{const res=await collectorTasks(new Request("https://erp.example.test/api/network/devices/collector",{method:"POST",headers:{Authorization:"Bearer "+key},body:JSON.stringify({device_id:h.id,...body})}),env);const data=await res.json();assert.equal(res.status,status,JSON.stringify(data));return data};
 const poll=()=>call({op:"poll",modes:["snmp3","netconf"]});
 await call({op:"poll",modes:["snmp3"],device_id:saved.cisco.id},403);
 const first=(await poll()).task;assert.equal(first.transport,"netconf");assert.equal((await poll()).task,null);
 await call({op:"ack",job_id:first.id,lease:"wrong",status:"completed"},409);await call({op:"ack",job_id:first.id,lease:first.lease,status:"failed"});
 const retry=(await poll()).task;assert.equal(retry.transport,"snmp3");await call({op:"ack",job_id:retry.id,lease:retry.lease,status:"completed"});
 await saveVisibility(db,scope,["family.switch","mode.snmp2","action.add"]);const limited=await deviceContext(env,admin);
 const reduced=await deviceInventory(env,limited);assert(!reduced.devices.some(d=>d.family==="switch"));assert(!reduced.devices.find(d=>d.family==="olt").modes.length);
 await assert.rejects(saveDevice(env,limited,h),e=>e.status===403);await call({op:"poll",modes:["snmp3"]},403);
 await saveVisibility(db,scope,[]);
 for(const vendor of ["huawei","vsol_olt"]){
   const initial=saved[vendor],choice={discovery:false,ping:true,graph:false,monitoring:true};
   const {commonModes,commonDriver}=require("../app/lib/device-workspace.ts");
   const profile=(await vendors(db,scope.tenant)).find(v=>v.key===vendor);
   const modes=commonModes.map(k=>mode(commonDriver(profile,k,[])));
   const change={...initial,layout:"common",collection:choice,modes,timeout:22,requestId:crypto.randomUUID()};
   await saveDevice(env,scope,change);
   const found=(await deviceInventory(env,scope)).devices.find(d=>d.id===initial.id&&d.vendorKey===vendor);
   assert.deepEqual(found.collection,choice);assert.equal(found.timeout,22);
   assert(modes.every(m=>found.modes.some(n=>m.key===n.key&&n.enabled)));
   if(vendor==="huawei")assert(found.modes.some(m=>m.key==="netconf"));
   await assert.rejects(deviceOperation(env,scope,{id:found.id,family:found.family,op:"sync",requestId:crypto.randomUUID()}),e=>e.status===409);
 }
 const {parseNeighbors}=require("../app/lib/mikrotik-neighbors.ts");
 const {readNeighbors}=require("../app/lib/mikrotik-workspace.server.ts");
 const rows=parseNeighbors([{interface:"ether1",identity:"switch","mac-address":"02:00:00:00:00:03","discovered-by":"mndp,lldp"},{interface:"ether1",identity:"switch","mac-address":"02:00:00:00:00:03","discovered-by":"cdp"}]);
 await db.prepare("INSERT INTO mikrotik_neighbor_state VALUES(?,1,'sample',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,1)").bind(scope.tenant).run();
 await db.prepare("INSERT INTO mikrotik_neighbors VALUES(?,1,?,'sample',?)").bind(scope.tenant,rows[0].key,JSON.stringify(rows[0])).run();
 assert.deepEqual((await readNeighbors(db,scope.tenant,1,0)).rows[0].protocols,["CDP","LLDP","MNDP"]);
 assert.equal((await readNeighbors(db,"other",1,0)).rows.length,0);
 // The All Devices filter must not change the active set used by command APIs.
 await base(db,readFileSync("migrations/0121_mikrotik_router_list_visibility.sql","utf8").replace(/^\s*--[^\n]*/gm,""));
 const fixtureRouters={};
 for(const [name,active,branch,hidden,tenant] of [
   ["Visible inventory router",1,1,false,null],
   ["Hidden inventory router",1,1,true,null],
   ["Scoped hidden router",1,2,true,null],
   ["Archived inventory router",0,1,true,null],
   ["Scoped archived router",0,2,false,null],
   ["Foreign hidden router",1,1,true,"other"],
   ["Foreign archived router",0,1,false,"other"]
 ]){
   const insert=await db.prepare("INSERT INTO erp_mikrotik_routers(name,host,port,username,password_ciphertext,is_active,branch_id) VALUES(?,?,0,'','',?,?)").bind(name,name.toLowerCase().replaceAll(" ","-")+".example.test",active,branch).run();
   const id=Number(insert.meta.last_row_id);fixtureRouters[name]=id;
   if(hidden)await db.prepare("INSERT INTO erp_mikrotik_router_visibility(router_id,is_hidden) VALUES(?,1)").bind(id).run();
   if(tenant)await db.prepare("INSERT INTO mikrotik_managed_routers(tenant_id,router_id,role,endpoints_json,revision,last_operation) VALUES(?,?,'Branch','{}',1,?)").bind(tenant,id,crypto.randomUUID()).run();
 }
 for(const vendor of ["huawei","vsol_olt","linux"])await db.prepare("UPDATE network_devices SET status='archived',last_seen=CURRENT_TIMESTAMP WHERE id=?").bind(saved[vendor].id).run();
 const scopedArchive=Number((await db.prepare("INSERT INTO network_devices(name,type,device_type,branch_id,status) VALUES('Scoped archived switch','switch','switch',2,'archived')").run()).meta.last_row_id);
 const foreignArchive=Number((await db.prepare("INSERT INTO network_devices(name,type,device_type,branch_id,status) VALUES('Foreign archived switch','switch','switch',1,'archived')").run()).meta.last_row_id);
 await db.prepare("INSERT INTO network_workspace_devices(tenant_id,device_id,vendor_key,role,config_json,revision,last_operation) VALUES('other',?,'huawei','Branch','{\"modes\":[],\"direction\":\"off\",\"interval\":null,\"retries\":null}',1,?)").bind(foreignArchive,crypto.randomUUID()).run();
 const readView=(view,access=scope)=>deviceInventory({...env,DB:{prepare(sql){
   assert.match(sql,/^\s*SELECT\b/i,"Inventory filters must only read existing state");
   if(view==="archived")assert.doesNotMatch(sql,/\b(?:nms_metric_samples|nms_olt_onus|olt_pon_ports|network_router_telemetry|mikrotik_sync_snapshots|mikrotik_sync_monitor)\b/i,"Archived records must not load live health or session data");
   return db.prepare(sql);
 }}},access,view);
 const includes=(data,name)=>data.devices.some(d=>d.family==="mikrotik"&&d.id===fixtureRouters[name]);
 const defaults=await deviceInventory(env,scope),activeView=await readView("active"),hiddenView=await readView("hidden"),archivedView=await readView("archived");
 assert.equal(defaults.inventoryView,undefined);
 assert(includes(defaults,"Visible inventory router")&&includes(defaults,"Hidden inventory router"),"Default command/collector inventory must retain active hidden routers");
 assert(!includes(defaults,"Archived inventory router")&&!defaults.devices.some(d=>d.family==="switch"&&d.id===saved.huawei.id));
 assert.equal(activeView.inventoryView,"active");assert(includes(activeView,"Visible inventory router"));assert(!includes(activeView,"Hidden inventory router"));assert(!includes(activeView,"Archived inventory router"));
 assert.equal(hiddenView.inventoryView,"hidden");assert(includes(hiddenView,"Hidden inventory router")&&includes(hiddenView,"Scoped hidden router"));
 assert(!includes(hiddenView,"Visible inventory router")&&!includes(hiddenView,"Archived inventory router")&&!includes(hiddenView,"Foreign hidden router"));
 assert(hiddenView.devices.every(d=>d.family==="mikrotik"),"Only MikroTik has a saved per-record Hidden flag");
 assert.equal(archivedView.inventoryView,"archived");assert(includes(archivedView,"Archived inventory router")&&includes(archivedView,"Scoped archived router"));
 assert(!includes(archivedView,"Foreign archived router")&&!includes(archivedView,"Visible inventory router")&&!includes(archivedView,"Hidden inventory router"));
 for(const [vendor,family] of [["huawei","switch"],["vsol_olt","olt"],["linux","collector"]])assert(archivedView.devices.some(d=>d.id===saved[vendor].id&&d.family===family));
 assert(!archivedView.devices.some(d=>d.family==="switch"&&d.id===foreignArchive),"Archived devices must retain tenant ownership");
 for(const d of archivedView.devices){
   assert.equal(d.canEdit,false);assert.equal(d.online,null);assert.equal(d.interval,null);assert.equal(d.direction,"off");assert.equal(d.card,undefined);
   assert(d.modes.every(m=>!m.host&&!m.port&&!m.username&&!m.hasSecret&&!m.secret),"Archive cards must not expose editable connection details");
   assert(!Object.hasOwn(d.metrics,"CPU %")&&!Object.hasOwn(d.metrics,"ONUs online"));
 }
 const staffScope=await deviceContext(env,actor),staffHidden=await readView("hidden",staffScope),staffArchived=await readView("archived",staffScope);
 assert.deepEqual(staffHidden.devices.map(d=>d.id),[fixtureRouters["Scoped hidden router"]]);
 assert(staffArchived.devices.some(d=>d.family==="switch"&&d.id===scopedArchive)&&includes(staffArchived,"Scoped archived router"));
 assert(staffArchived.devices.every(d=>d.branch_id===2),"Archived views must obey the staff Branch/POP scope");
 for(const view of ["active","hidden","archived"])assert.equal((await readView(view,{...scope,tenant:"unrelated"})).devices.length,0,"Explicit views must remain bound to this installation tenant");
 await saveVisibility(db,scope,["family.mikrotik","family.switch"]);const deniedFamilies=await deviceContext(env,admin);
 assert.equal((await readView("hidden",deniedFamilies)).devices.length,0);
 assert((await readView("archived",deniedFamilies)).devices.every(d=>!["mikrotik","switch"].includes(d.family)));
 await saveVisibility(db,scope,[]);
 await assert.rejects(deviceOperation(env,scope,{id:saved.huawei.id,family:"switch",op:"sync",requestId:crypto.randomUUID()}),e=>e.status===403,"Archive listing must not permit device commands");
 await assert.rejects(saveDevice(env,scope,{...saved.huawei,requestId:crypto.randomUUID()}),e=>e.status===403,"Archive listing must not permit device edits");
 const {normalizeInventoryView}=require("../app/lib/device-workspace.ts");
 for(const view of ["active","hidden","archived"])assert.equal(normalizeInventoryView(view),view);
 for(const unknown of [null,undefined,"all","ARCHIVED","archived' OR 1=1"])assert.equal(normalizeInventoryView(unknown),"active");
 await assert.rejects(deviceInventory(env,scope,"unknown"),e=>e.status===400);
 console.log("PASS real local D1: Active/Hidden/Archived filters, legacy active command scope, tenant/family/Branch isolation, read-only redacted archives and no archive telemetry reads.");
 console.log("PASS real local D1: native neighbor projection, merged protocols and tenant isolation.");
 console.log("PASS real local D1: Huawei/Cisco/Juniper/OLT/Linux persistence, tenant locations, device-specific telemetry, hidden controls, idempotent job creation, agent binding, leased ACK and priority fallback.");
};

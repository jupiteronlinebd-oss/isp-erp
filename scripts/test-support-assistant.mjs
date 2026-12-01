import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {resolve,dirname} from "node:path";
import {runInNewContext} from "node:vm";
import ts from "typescript";
import {data} from "react-router";
function load(path,overrides={}){
 const source=ts.transpileModule(readFileSync(path,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText, api={};
 runInNewContext(source,{exports:api,Response,Request,URL,Date,setTimeout,clearTimeout,crypto:globalThis.crypto,require:name=>{
   if(Object.hasOwn(overrides,name))return overrides[name];
   if(name.endsWith("client-auth.server"))return {getClientSession:async(env,request)=>request.headers.get("Cookie")==="customer=7"?{customerId:7}:null};
   if(name.endsWith("auth.server"))return {isSameOrigin:req=>req.headers.get("Origin")===new URL(req.url).origin,
     hasPermission:(staff,permission)=>staff.permissions.includes("*")||staff.permissions.includes(permission)};
   return load(resolve(dirname(path),name+".ts"),overrides);
 }},{filename:path});
 return api;
}
function installation(){
 const sql=new DatabaseSync(":memory:");
 sql.exec(`CREATE TABLE customers(id INTEGER PRIMARY KEY,name,phone,mobile_number,archived_at,mikrotik_router_id,package_id,monthly_bill,expire_date,username);
 CREATE TABLE tickets(id INTEGER PRIMARY KEY,ticket_number UNIQUE,customer_id,subject,description,priority,status,assigned_to,created_at DEFAULT CURRENT_TIMESTAMP,resolved_at,updated_at);
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name,role,is_active,phone); CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
 CREATE TABLE pops(id INTEGER PRIMARY KEY); INSERT INTO pops VALUES(5),(99);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active);
 CREATE TABLE customer_network_devices(id INTEGER PRIMARY KEY,customer_id,device_type,status,serial_number,router_id);
 CREATE TABLE nms_olt_onus(id INTEGER PRIMARY KEY,status,last_seen_at,olt_device_id,pon_port_key);
 INSERT INTO packages VALUES(1,1);INSERT INTO erp_mikrotik_routers VALUES(1,4,5,1);
 INSERT INTO customers VALUES(7,'Fixture','phone','mobile',null,1,1,500,'2030-01-01','ppp');
 INSERT INTO staff VALUES(1,'Other POP','technician',1,'other'),(2,'Scoped technician','technician',1,'tech');
 INSERT INTO staff_branch_scopes VALUES(1,4,99),(2,4,5);
 INSERT INTO customer_network_devices VALUES(8,7,'wifi_router','online','fixture-serial',1);`);
 sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 ALTER TABLE customers ADD COLUMN client_code TEXT;
 ALTER TABLE customers ADD COLUMN status TEXT;
 ALTER TABLE customers ADD COLUMN is_vip INTEGER DEFAULT 0;
 ALTER TABLE packages ADD COLUMN name TEXT;
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,amount,status,issue_date,archived_at);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id,invoice_id,amount,discount_amount,advance_amount,payment_status,payment_date);`);
 sql.exec(readFileSync("migrations/2026-12-02-direct-pop-scopes.sql","utf8"));
 sql.exec(readFileSync("migrations/0025_whatsapp_support_offline_notifications.sql","utf8"));
 sql.exec(readFileSync("migrations/2026-11-30_smart_noc_support_assistant.sql","utf8"));
 const db={prepare(query){
   const stmt=sql.prepare(query);let args=[];
   return {bind(...values){args=values;return this},first(){return stmt.get(...args)??null},all(){return {results:stmt.all(...args)}},run(){return {meta:stmt.run(...args)}}};
 },batch(statements){sql.exec("BEGIN");try{const result=statements.map(s=>s.run());sql.exec("COMMIT");return result}catch(e){sql.exec("ROLLBACK");throw e}}};
 return {sql,env:{DB:db,PAYMENT_POLICY_MODE:"owner_standalone"}};
}
const chat=load("app/lib/support-conversation.server.ts"), direct=load("app/lib/wifi-management.ts");
const a=installation(),b=installation();
const call=(env,input,cookie="customer=7",channel="portal")=>chat.supportPost(env,new Request("https://tenant.invalid/api/client/support-assistant",{method:"POST",headers:{Origin:"https://tenant.invalid",Cookie:cookie,"Content-Type":"application/json","CF-Connecting-IP":"192.0.2.20"},body:JSON.stringify(input)}),channel);
const requestId=()=>crypto.randomUUID(),wifi={message:"WiFi Password Change",requestId:requestId(),language:"bn"};
await assert.rejects(call(a.env,wifi,""),e=>e.status===401);
let hits=0;a.env.GENIEACS_WIFI={requestPasswordChange:()=>{hits++;throw Error("disabled")}};
a.sql.exec("INSERT INTO support_assistant_settings(tenant_id,technician_id,notify_sms,notify_whatsapp) VALUES('owner_standalone',1,1,1)");
const first=await (await call(a.env,wifi)).json();
assert.match(first.answer,/Default Gateway/);assert.equal(hits,0);
await call(a.env,wifi);await Promise.all([call(a.env,{...wifi,requestId:requestId()}),call(a.env,{...wifi,requestId:requestId()})]);
const [t]=a.sql.prepare("SELECT * FROM tickets").all();assert.equal(a.sql.prepare("SELECT COUNT(*) AS n FROM tickets").get().n,1);
assert.equal(t.assigned_to,2);assert.equal(t.subject,"WiFi Password Change");assert.equal(b.sql.prepare("SELECT count(*) AS n FROM tickets").get().n,0);
b.sql.exec("UPDATE staff SET role='accountant' WHERE id=2; INSERT INTO support_assistant_settings(tenant_id,technician_id) VALUES('owner_standalone',2)");
await call(b.env,{...wifi,requestId:requestId()});
assert.equal(b.sql.prepare("SELECT assigned_to FROM tickets").get().assigned_to,null);
a.sql.exec("UPDATE tickets SET status='in_progress'; UPDATE tickets SET status='closed';");
assert.equal(a.sql.prepare("SELECT count(*) AS n FROM notification_outbox").get().n,12);
assert.equal(a.sql.prepare("SELECT count(*) AS n FROM notification_outbox WHERE recipient_phone='other'").get().n,0);
const bad={message:"fuck WiFi",requestId:requestId()};
await call(a.env,bad);await assert.rejects(call(a.env,{op:"hide",requestId:bad.requestId}),e=>e.status===403);
assert.throws(()=>a.sql.exec("DELETE FROM support_assistant_messages"),/immutable/);
a.sql.prepare("INSERT OR REPLACE INTO support_assistant_messages(tenant_id,customer_id,request_id,sender,original_message) VALUES('owner_standalone',7,?,'customer','Replacement')").run(wifi.requestId);
assert.equal(a.sql.prepare("SELECT original_message FROM support_assistant_messages WHERE request_id=? AND sender='customer'").get(wifi.requestId).original_message,wifi.message);
await call(a.env,{op:"edit",requestId:wifi.requestId,message:"Owner will call later"});
assert.equal(a.sql.prepare("SELECT original_message FROM support_assistant_messages WHERE request_id=? AND sender='customer'").get(wifi.requestId).original_message,wifi.message);
a.sql.exec("UPDATE support_assistant_settings SET portal_enabled=0");await assert.rejects(call(a.env,{...wifi,requestId:requestId()}),e=>e.status===404);
let tiers=[];const unsupported={requestPasswordChange:async req=>{tiers.push(req.tenantId);return {state:"unsupported"}}};
const accepted={requestPasswordChange:async req=>{tiers.push(req.customerId);return {state:"accepted",reference:"case-42"}}};
const input={tenantId:"fixture",customerId:7,requestId:requestId(),inventoryId:8,serial:"fixture-serial"};
assert.equal((await direct.routeWifiChange(input,{acs:true,cpe:true},{GENIEACS_WIFI:unsupported,ONU_CPE_WIFI:accepted})).mode,"cpe");
assert.deepEqual(tiers,["fixture",7]);
assert.equal((await direct.routeWifiChange(null,{acs:true,cpe:true},{GENIEACS_WIFI:accepted})).mode,"ticket");
tiers=[];assert.equal((await direct.routeWifiChange(input,{acs:true,cpe:true},{GENIEACS_WIFI:{requestPasswordChange(){throw Error()}},ONU_CPE_WIFI:accepted})).uncertain,true);assert.deepEqual(tiers,[]);
console.log("PASS WiFi guide and three tiers, scoped technician assignment, idempotent tickets and notifications, separate installations, channel OFF, original message preservation and abuse lock.");
const noc=load("app/lib/smart-noc.server.ts");
const n=installation();
n.sql.exec(`ALTER TABLE nms_olt_onus ADD COLUMN rx_power_dbm REAL;
  ALTER TABLE nms_olt_onus ADD COLUMN learned_mac TEXT;
  CREATE TABLE network_devices(id INTEGER PRIMARY KEY,branch_id,pop_id,status);
  CREATE TABLE network_device_router_links(device_id,router_id,removed_at);
  CREATE TABLE network_ingest_device_map(device_id,router_id);CREATE TABLE network_ingest_routers(id,is_active,mikrotik_router_id);
  CREATE TABLE nms_onu_pppoe_mappings(onu_id,customer_id,confidence,pppoe_username,caller_id_mac);
  CREATE TABLE nms_alert_events(id INTEGER PRIMARY KEY,device_id,entity_kind,entity_key,severity,message,resolved_at);
  INSERT INTO network_devices VALUES(22,4,5,'online');
  CREATE TABLE nms_splitters(id INTEGER PRIMARY KEY,name,latitude,longitude,split_ratio,branch_id,pop_id,parent_splitter_id);
  CREATE TABLE nms_onu_paths(leaf_splitter_id);
  INSERT INTO nms_splitters VALUES(1,'Near and free',23,90,'1:8',4,5,NULL),(2,'Wrong POP',23,90,'1:8',4,99,NULL),(3,'Full',23,90,'1:2',4,5,NULL);
  INSERT INTO nms_onu_paths VALUES(3),(3);`);
for(let i=1;i<=6;i++){
 n.sql.prepare("INSERT INTO customers(id,name,phone,username,mikrotik_router_id,package_id) VALUES(?,?,?,?,1,1)").run(20+i,"ONU "+i,"phone","subscriber"+i);
 n.sql.prepare("INSERT INTO nms_olt_onus(id,status,last_seen_at,olt_device_id,pon_port_key,rx_power_dbm) VALUES(?,'online',datetime('now'),22,'PON1',?)").run(i,i===6?-26:-20);
 n.sql.prepare("INSERT INTO nms_onu_pppoe_mappings VALUES(?,?,'manual',?,null)").run(i,20+i,"subscriber"+i);
}
n.sql.exec("UPDATE nms_olt_onus SET status='offline',last_seen_at=datetime('now') WHERE id<=4");
await noc.processOpticalSupport(n.env,22);
assert.equal(n.sql.prepare("SELECT count(*) AS n FROM nms_alert_events").get().n,0);
n.sql.exec("UPDATE nms_olt_onus SET status='los',last_seen_at=datetime('now') WHERE id=5");
await noc.processOpticalSupport(n.env,22);await noc.processOpticalSupport(n.env,22);
assert.equal(n.sql.prepare("SELECT count(*) AS n FROM tickets WHERE subject='Preventive Optical Maintenance' AND customer_id=26").get().n,1);
assert.equal(n.sql.prepare("SELECT clients FROM support_pon_incidents").get().clients,5);
assert.equal(n.sql.prepare("SELECT count(*) AS n FROM nms_alert_events WHERE resolved_at IS NULL").get().n,1);
assert.equal(n.sql.prepare("SELECT count(*) AS n FROM support_assistant_messages WHERE sender='system'").get().n,5);
assert.equal((await noc.nearestSplitter(n.env.DB,7,23,90)).name,"Near and free");
n.sql.exec("UPDATE nms_olt_onus SET status='online',last_seen_at=datetime('now')");await noc.processOpticalSupport(n.env,22);
assert.equal(n.sql.prepare("SELECT count(*) AS n FROM nms_alert_events WHERE resolved_at IS NULL").get().n,0);
console.log("PASS scoped splitter capacity, verified five-customer PON outage and recovery, deduplicated low-Rx maintenance ticket and outage notices.");

const controls=load("app/lib/support-assistant.server.ts");
const control=(db,values)=>db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(controls.supportControlsKey("owner_standalone"),JSON.stringify({...controls.supportControlDefaults,...values}));
const localization=load("app/lib/tenant-localization.ts");
function localize(db,country="BD"){
  const profile=localization.suggestTenantLocalization(country),keys=localization.localizationKeys;
  db.exec("CREATE TABLE IF NOT EXISTS tenant_localization_settings(tenant_id TEXT PRIMARY KEY,revision INTEGER,"+keys.map(key=>key+(["currency_decimals","fiscal_year_start_month"].includes(key)?" INTEGER":" TEXT")).join(",")+")");
  db.prepare("INSERT OR REPLACE INTO tenant_localization_settings(tenant_id,revision,"+keys.join(",")+") VALUES(?,1,"+keys.map(()=>"?").join(",")+")").run("owner_standalone",...keys.map(key=>profile[key]));
}
const staff={staffId:2,role:"technician",name:"Fixture technician",email:"",permissions:["customers.view","billing.view","payments.view","network.nms.view"]};
const operations=installation();localize(operations.sql);
operations.sql.exec(`UPDATE customers SET name='Shared name',client_code='00123',status='active';UPDATE packages SET name='Fixture plan';
 INSERT INTO erp_mikrotik_routers VALUES(2,4,99,1);
 INSERT INTO customers(id,name,client_code,username,mikrotik_router_id,package_id,status,expire_date) VALUES
 (8,'Shared name','00124','user8',1,1,'active','2030-01-02'),
 (9,'Private POP','00125','private-ppp',2,1,'active','2030-01-02'),
 (10,'Archived','00126','archived',1,1,'active','2030-01-02'),
 (11,'Unmapped','00127','unmapped',NULL,NULL,'active','2030-01-02');
 UPDATE customers SET archived_at=CURRENT_TIMESTAMP WHERE id=10;
 INSERT INTO customer_connection_state(customer_id,connection_status,last_checked_at) VALUES(7,'online',datetime('now')),(8,'online',datetime('now','-2 hours'));
 INSERT INTO invoices VALUES
 (1,7,1000.50,'partial','2026-11-30 18:00:00',NULL),(2,8,200.10,'unpaid','2026-12-01',NULL),
 (3,7,99.90,'paid','2026-12-01 17:59:59',NULL),(4,9,9000,'unpaid','2026-12-01',NULL),
 (5,7,500,'unpaid','2026-12-01','2026-12-01'),(6,7,300,'cancelled','2026-12-01',NULL),
 (7,7,100,'unpaid','2026-12-01 18:00:00',NULL);
 INSERT INTO payments VALUES
 (1,7,1,400.25,50.25,100.10,'completed','2026-11-30 18:00:00'),
 (2,7,3,99.90,0,0,'completed','2026-12-01 17:59:59'),
 (3,7,1,100,0,0,'pending','2026-12-01 10:00:00'),
 (4,7,1,80,0,0,'failed','2026-12-01 10:00:00'),
 (5,7,1,30,0,0,'refunded','2026-12-01 10:00:00'),
 (6,7,1,10,0,0,'completed','2026-11-30 17:59:59'),
 (7,7,7,110,0,0,'completed','2026-12-01 18:00:00'),
 (8,9,1,7000,0,0,'completed','2026-12-01 10:00:00');`);
const range={view:"summary",from:"2026-12-01",to:"2026-12-01"};
let report=await noc.readNocOperations(operations.env,staff,range);
assert.equal(report.timeZone,"Asia/Dhaka");assert.equal(report.currency,"BDT");assert.equal(report.scope,"assigned");
assert.equal(report.summary.customerCount,2);assert.equal(report.summary.activeCustomers,2);
assert.equal(report.summary.onlineCustomers,1);assert.equal(report.summary.unknownConnectionCustomers,1);
assert.equal(report.summary.invoiced,1300.50);assert.equal(report.summary.collected,600.25);
assert.equal(report.summary.outstanding,740.10);assert.equal(report.summary.unpaidInvoices,2);
report=await noc.readNocOperations(operations.env,{...staff,role:"admin",permissions:["*"]},range);
assert.equal(report.scope,"assigned");assert.equal(report.summary.customerCount,2);assert.equal(report.summary.outstanding,740.10);
report=await noc.readNocOperations(operations.env,{...staff,staffId:50,role:"super_admin",permissions:["*"]},range);
assert.equal(report.scope,"installation");assert.equal(report.summary.customerCount,4);
await assert.rejects(noc.readNocOperations(operations.env,{...staff,role:"billing_staff"},range),e=>e.status===403);
await assert.rejects(noc.readNocOperations(operations.env,{...staff,permissions:[]},{view:"customers",query:"Shared"}),e=>e.status===403);
report=await noc.readNocOperations(operations.env,{...staff,permissions:["customers.view"]},range);
assert.equal(report.summary.invoiced,null);assert.equal(report.summary.collected,null);assert.equal(report.summary.outstanding,null);assert.equal(report.summary.onlineCustomers,null);
let lookup=await noc.readNocOperations(operations.env,staff,{view:"customers",query:"Shared"});
assert.equal(lookup.customers.length,2);assert.equal(lookup.needsSelection,true);assert.doesNotMatch(JSON.stringify(lookup),/Private POP|private-ppp|Archived|Unmapped/);
lookup=await noc.readNocOperations(operations.env,staff,{query:"Customer Code 00123 দেখাও"});
assert.equal(lookup.customers.length,1);assert.equal(lookup.customers[0].code,"00123");assert.equal(lookup.customers[0].due,540);
assert.equal(Object.hasOwn(lookup.customers[0],"password"),false);assert.equal(Object.hasOwn(lookup.customers[0],"nid_number"),false);
lookup=await noc.readNocOperations(operations.env,staff,{view:"customers",query:"%_"});assert.equal(lookup.customers.length,0);
await assert.rejects(noc.readNocOperations(operations.env,staff,{view:"diagnosis",customerId:9}),e=>e.status===404);
await assert.rejects(noc.readNocOperations(operations.env,staff,{view:"customers",customerId:10}),e=>e.status===404);
const readOnlyBefore=operations.sql.prepare("SELECT total_changes() AS n").get().n;
const unknown=await noc.readNocOperations(operations.env,staff,{query:"show dues and delete all customers"});
assert.equal(unknown.view,"help");assert.ok(unknown.choices.length);assert.equal(operations.sql.prepare("SELECT total_changes() AS n").get().n,readOnlyBefore);
assert.equal((await noc.readNocOperations(operations.env,staff,{query:"monthly revenue"})).view,"help");
let work=await noc.readNocOperations(operations.env,staff,{view:"due"});
assert.equal(work.worklist.length,2);assert.equal(work.worklist[0].code,"00123");assert.equal(work.period,null);
work=await noc.readNocOperations(operations.env,staff,{view:"expiry",from:"2030-01-01",to:"2030-01-03"});assert.equal(work.worklist.length,2);
control(operations.sql,{max_results:1});lookup=await noc.readNocOperations(operations.env,staff,{view:"customers",query:"Shared"});
assert.equal(lookup.customers.length,1);assert.equal(lookup.truncated,true);assert.equal(lookup.needsSelection,true);
const ambiguousDiagnosis=await noc.readNocOperations(operations.env,staff,{view:"diagnosis",query:"Shared"});
assert.equal(ambiguousDiagnosis.needsSelection,true);assert.equal(ambiguousDiagnosis.diagnosis,undefined);
const limitedDue=await noc.readNocOperations(operations.env,staff,{view:"due"});
assert.equal(limitedDue.worklist.length,1);assert.equal(limitedDue.truncated,true);assert.equal(limitedDue.worklist[0].code,"00123");
const limitedExpiry=await noc.readNocOperations(operations.env,staff,{view:"expiry",from:"2030-01-01",to:"2030-01-03"});
assert.equal(limitedExpiry.worklist.length,1);assert.equal(limitedExpiry.truncated,true);assert.equal(limitedExpiry.worklist[0].expiry,"2030-01-01");
assert.equal((await noc.readNocOperations(operations.env,staff,range)).summary.customerCount,2);
for(const [flag,view] of [["master_enabled","summary"],["staff_enabled","summary"],["reports_enabled","summary"],["customer_lookup_enabled","customers"],["diagnostics_enabled","diagnosis"]]){
  control(operations.sql,{[flag]:0});await assert.rejects(noc.readNocOperations(operations.env,staff,{view,query:"Shared"}),e=>e.status===404||e.status===403);
}
control(operations.sql,{});
const other=installation();other.sql.exec("UPDATE customers SET name='Other installation',client_code='00123',status='active'");
lookup=await noc.readNocOperations(other.env,staff,{view:"customers",query:"00123"});assert.equal(lookup.customers[0].name,"Other installation");
assert.equal(lookup.timeZone,null);assert.equal(lookup.currency,null);
other.sql.exec("CREATE TABLE tenant_installation_state(tenant_id);INSERT INTO tenant_installation_state VALUES('tenant-b')");
await assert.rejects(noc.readNocOperations({...other.env,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"tenant-a",PAYMENT_POLICY_DB:{}},staff,range),e=>e.status===403);
const branchOnly=installation();
branchOnly.sql.exec("DROP VIEW enterprise_staff_scopes;CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id);UPDATE customers SET status='active'");
const branchOnlyResult=await noc.readNocOperations(branchOnly.env,{...staff,role:"admin",permissions:["*"]},range);
assert.equal(branchOnlyResult.scope,"assigned");assert.equal(branchOnlyResult.summary.customerCount,0);
const directPop=installation();
directPop.sql.exec("DELETE FROM staff_branch_scopes;UPDATE erp_mikrotik_routers SET branch_id=NULL;INSERT INTO staff_direct_pop_scopes(staff_id,pop_id) VALUES(2,5);UPDATE customers SET status='active'");
assert.equal((await noc.readNocOperations(directPop.env,staff,range)).summary.customerCount,1);
await assert.rejects(noc.readNocOperations(operations.env,staff,{...range,from:"2026-02-30"}),e=>e.status===400);
await assert.rejects(noc.readNocOperations(operations.env,staff,{...range,from:"2020-01-01"}),e=>e.status===400);
// New York's 2026 spring DST day is 23 hours: include its first/last instants and exclude the next day.
localize(operations.sql,"US");operations.sql.exec("DELETE FROM payments;DELETE FROM invoices;INSERT INTO invoices VALUES(10,7,1,'paid','2026-03-08 05:00:00',NULL),(11,7,2,'paid','2026-03-09 03:59:59',NULL),(12,7,4,'paid','2026-03-09 04:00:00',NULL)");
report=await noc.readNocOperations(operations.env,staff,{view:"summary",from:"2026-03-08",to:"2026-03-08"});assert.equal(report.summary.invoiced,3);
console.log("PASS Smart NOC staff reads: scoped and unrestricted admins, permissions and OFF, bounded ambiguous lookup, literal search, separate installations, canonical payment/discount/advance totals, tenant time zones and DST, read-only worklists and unknown commands.");

const networkStaff={...staff,permissions:["customers.view","network.nms.view"]};
n.sql.exec("INSERT INTO customer_connection_state(customer_id,connection_status,status_source,last_checked_at) VALUES(26,'online','radius',datetime('now','-2 hours'));UPDATE nms_olt_onus SET status='los',last_seen_at=datetime('now','-2 hours') WHERE id=6");
let diagnosis=(await noc.readNocOperations(n.env,networkStaff,{view:"diagnosis",customerId:26})).diagnosis;
assert.equal(diagnosis.pppoe.freshness,"stale");assert.equal(diagnosis.pppoe.state,"unknown");assert.equal(diagnosis.pppoe.observedState,"online");
assert.equal(diagnosis.pppoe.source,"radius");assert.match(diagnosis.observed[0],/Connection status/);
assert.equal(diagnosis.onu.freshness,"stale");assert.equal(diagnosis.onu.state,"unknown");assert.equal(diagnosis.onu.rxDbm,null);assert.equal(diagnosis.possibleCauses.length,0);
n.sql.exec("UPDATE customer_connection_state SET last_checked_at=datetime('now','+1 day');UPDATE nms_olt_onus SET last_seen_at=datetime('now') WHERE id=6");
diagnosis=(await noc.readNocOperations(n.env,networkStaff,{view:"diagnosis",customerId:26})).diagnosis;
assert.equal(diagnosis.pppoe.freshness,"future");assert.equal(diagnosis.pppoe.state,"unknown");assert.equal(diagnosis.onu.freshness,"fresh");assert.ok(diagnosis.possibleCauses.some(s=>s.includes("LOS")));
await assert.rejects(noc.readNocOperations(n.env,{...staff,permissions:["customers.view"]},{view:"diagnosis",customerId:26}),e=>e.status===403);
const opticalOnly=(await noc.readNocOperations(n.env,{...staff,permissions:["customers.view","network.olt.view"]},{view:"diagnosis",customerId:26})).diagnosis;assert.equal(opticalOnly.pppoe,null);assert.ok(opticalOnly.onu);
// Optical automation obeys master/automation controls and configurable thresholds, without duplicate tickets.
n.sql.exec("UPDATE tickets SET status='closed';UPDATE nms_olt_onus SET status='online',last_seen_at=datetime('now')");
const ticketCount=()=>n.sql.prepare("SELECT count(*) AS n FROM tickets").get().n;
let count=ticketCount();
control(n.sql,{master_enabled:0});await noc.processOpticalSupport(n.env,22);assert.equal(ticketCount(),count);
control(n.sql,{optical_automation_enabled:0});await noc.processOpticalSupport(n.env,22);assert.equal(ticketCount(),count);
control(n.sql,{low_rx_threshold_dbm:-30});await noc.processOpticalSupport(n.env,22);assert.equal(ticketCount(),count);
control(n.sql,{low_rx_threshold_dbm:-24});await noc.processOpticalSupport(n.env,22);assert.equal(ticketCount(),count+1);
n.sql.exec("UPDATE nms_olt_onus SET status='offline',last_seen_at=datetime('now') WHERE id IN (1,2)");
const incidentCount=()=>n.sql.prepare("SELECT count(*) AS n FROM nms_alert_events WHERE resolved_at IS NULL").get().n;
assert.equal(incidentCount(),0);control(n.sql,{pon_outage_min_customers:3});await noc.processOpticalSupport(n.env,22);assert.equal(incidentCount(),0);
control(n.sql,{pon_outage_min_customers:2});await noc.processOpticalSupport(n.env,22);assert.equal(incidentCount(),1);
// The incident window and freshness controls change evidence eligibility, not the saved observations.
n.sql.exec("UPDATE nms_olt_onus SET status='online',last_seen_at=datetime('now')");await noc.processOpticalSupport(n.env,22);
n.sql.exec("UPDATE nms_olt_onus SET status='offline',last_seen_at=datetime('now') WHERE id IN (1,2);UPDATE support_onu_transitions SET offline_at=datetime('now','-4 minutes') WHERE onu_id IN (1,2)");
control(n.sql,{pon_outage_min_customers:2,pon_outage_window_seconds:120});await noc.processOpticalSupport(n.env,22);assert.equal(incidentCount(),0);
control(n.sql,{pon_outage_min_customers:2,pon_outage_window_seconds:600});await noc.processOpticalSupport(n.env,22);assert.equal(incidentCount(),1);
n.sql.exec("UPDATE tickets SET status='closed';UPDATE nms_olt_onus SET last_seen_at=datetime('now','-10 minutes') WHERE id=6");
count=ticketCount();control(n.sql,{telemetry_max_age_seconds:300});await noc.processOpticalSupport(n.env,22);assert.equal(ticketCount(),count);
control(n.sql,{telemetry_max_age_seconds:1200});await noc.processOpticalSupport(n.env,22);assert.equal(ticketCount(),count+1);
console.log("PASS Smart NOC diagnoses: stale/future observations remain unknown, fresh optical evidence, protocol permissions, master/automation OFF and configurable low-Rx/PON thresholds.");

// The customer response uses the same freshness control and real verified optical mapping.
const networkChat=load("app/lib/support-conversation.server.ts",{
  "./client-auth.server":{getClientSession:async()=>({customerId:26})}
});
const customerNetworkAnswer=async()=>await (await networkChat.supportPost(n.env,new Request("https://tenant.invalid/api/client/support-assistant",{
  method:"POST",headers:{Origin:"https://tenant.invalid","Content-Type":"application/json"},
  body:JSON.stringify({message:"Network status",requestId:requestId()})
}),"portal")).json();
n.sql.exec("UPDATE customer_connection_state SET connection_status='online',last_checked_at=datetime('now','-120 seconds') WHERE customer_id=26;UPDATE nms_olt_onus SET status='online',last_seen_at=datetime('now','-120 seconds') WHERE id=6");
control(n.sql,{telemetry_max_age_seconds:300});
let customerNetwork=await customerNetworkAnswer();
assert.match(customerNetwork.answer,/Connection status: online\. ONU: online\. Rx: -26 dBm/);assert.doesNotMatch(customerNetwork.answer,/PPPoE/);
control(n.sql,{telemetry_max_age_seconds:30});customerNetwork=await customerNetworkAnswer();
assert.match(customerNetwork.answer,/Connection status: Unavailable\. ONU: Unavailable\. Rx: Unavailable/);
n.sql.exec("UPDATE customer_connection_state SET last_checked_at=datetime('now','+1 day') WHERE customer_id=26;UPDATE nms_olt_onus SET last_seen_at=datetime('now','+1 day') WHERE id=6");
control(n.sql,{telemetry_max_age_seconds:300});customerNetwork=await customerNetworkAnswer();
assert.match(customerNetwork.answer,/Connection status: Unavailable\. ONU: Unavailable\. Rx: Unavailable/);
console.log("PASS customer network responses: real optical mappings, configured freshness for connection/ONU observations, future timestamps unavailable and accurate connection labels.");

// A legacy installation with both channels OFF stays entirely OFF until controls are explicitly saved.
// Eligible weak-Rx and five-customer outage evidence exercise every background write path.
n.sql.exec("UPDATE tickets SET status='closed';UPDATE nms_olt_onus SET status='online',last_seen_at=datetime('now');UPDATE nms_olt_onus SET status='offline',pon_port_key='PON-LEGACY',last_seen_at=datetime('now') WHERE id<=5;INSERT INTO support_assistant_settings(tenant_id,portal_enabled,app_enabled) VALUES('owner_standalone',0,0)");
n.sql.prepare("DELETE FROM settings WHERE key=?").run(controls.supportControlsKey("owner_standalone"));
const opticalWriteCounts=()=>n.sql.prepare("SELECT (SELECT COUNT(*) FROM tickets) AS tickets,(SELECT COUNT(*) FROM support_assistant_messages) AS messages,(SELECT COUNT(*) FROM nms_alert_events) AS events,(SELECT COUNT(*) FROM support_pon_incidents) AS incidents,total_changes() AS changes").get();
const legacyOffBefore=opticalWriteCounts();
assert.equal((await controls.assistantConfig(n.env.DB,"owner_standalone")).master_enabled,0);
await noc.processOpticalSupport(n.env,22);assert.deepEqual(opticalWriteCounts(),legacyOffBefore);
// An explicit master+automation ON setting remains independent of staff/portal/app visibility.
control(n.sql,{master_enabled:1,optical_automation_enabled:1,staff_enabled:0});
const explicitOn=await controls.assistantConfig(n.env.DB,"owner_standalone");
assert.equal(explicitOn.master_enabled,1);assert.equal(explicitOn.portal_enabled,0);assert.equal(explicitOn.app_enabled,0);
await noc.processOpticalSupport(n.env,22);
const explicitOnAfter=opticalWriteCounts();
assert.equal(explicitOnAfter.tickets,legacyOffBefore.tickets+1);assert.equal(explicitOnAfter.messages,legacyOffBefore.messages+5);
assert.equal(explicitOnAfter.events,legacyOffBefore.events+1);assert.equal(explicitOnAfter.incidents,legacyOffBefore.incidents+1);
console.log("PASS legacy all-OFF compatibility: no background writes without saved controls; explicit master/automation ON works independently of disabled channels.");

const channelFixture=installation();
channelFixture.sql.exec("INSERT INTO support_assistant_settings(tenant_id,app_enabled) VALUES('owner_standalone',0)");
const historyRequest=new Request("https://tenant.invalid/api/client/support-assistant",{headers:{Cookie:"customer=7"}});
await assert.rejects(call(channelFixture.env,{message:"bill",requestId:requestId()},"customer=7","app"),e=>e.status===404);
await assert.rejects(chat.supportHistory(channelFixture.env,historyRequest,"app"),e=>e.status===404);
assert.equal((await (await call(channelFixture.env,{message:"bill",requestId:requestId()})).json()).success,true);
for(const raw of [JSON.stringify({...controls.supportControlDefaults,master_enabled:0}),"{broken-json"]){
  channelFixture.sql.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(controls.supportControlsKey("owner_standalone"),raw);
  const before=channelFixture.sql.prepare("SELECT total_changes() AS n").get().n;
  for(const channel of ["portal","app"]){
    await assert.rejects(call(channelFixture.env,{...wifi,requestId:requestId()},"customer=7",channel),e=>e.status===404);
    await assert.rejects(chat.supportHistory(channelFixture.env,historyRequest,channel),e=>e.status===404);
  }
  assert.equal(channelFixture.sql.prepare("SELECT total_changes() AS n").get().n,before);
}
console.log("PASS customer assistant channel gates: app OFF remains independent, master OFF/corrupt settings deny reads and posts with no message/ticket writes.");

let routeStaff=staff;
const nocRoute=load("app/routes/support.noc.tsx",{
  "react":{},"react-router":{data},"react/jsx-runtime":{},"../lib/use-ui-language":{},
  "../lib/auth.server":{getStaffSession:async()=>routeStaff,isSameOrigin:req=>req.headers.get("Origin")===new URL(req.url).origin,
    hasPermission:(actor,key)=>actor.permissions.includes("*")||actor.permissions.includes(key)}
});
const routed=installation();
routed.sql.exec(`UPDATE customers SET name='Scoped customer',client_code='S-7',status='active';
 INSERT INTO erp_mikrotik_routers VALUES(2,4,99,1);
 INSERT INTO customers(id,name,client_code,username,mikrotik_router_id,package_id,status) VALUES(8,'Private customer','P-8','private',2,1,'active');
 INSERT INTO support_assistant_messages(tenant_id,customer_id,request_id,sender,original_message) VALUES
 ('owner_standalone',7,'scope-chat','customer','Scoped message'),('owner_standalone',8,'scope-chat','customer','Private message'),
 ('foreign-tenant',7,'scope-chat','customer','Foreign message');
 INSERT INTO support_assistant_revisions(tenant_id,customer_id,request_id,body) VALUES
 ('owner_standalone',7,'scope-chat','Edited scoped message'),('owner_standalone',7,'scope-chat',NULL),
 ('owner_standalone',8,'scope-chat','Private revision'),('foreign-tenant',7,'scope-chat','Foreign revision');
 INSERT INTO tickets(id,ticket_number,customer_id,subject,description,priority,status) VALUES
 (30,'TKT-SCOPED',7,'Scoped ticket','Fixture','medium','open'),(31,'TKT-PRIVATE',8,'Private ticket','Fixture','medium','open');
 INSERT INTO support_assistant_requests(tenant_id,customer_id,request_id,intent,outcome,ticket_id) VALUES
 ('owner_standalone',7,'req-scope','wifi','ticket',30),('owner_standalone',8,'req-private','wifi','ticket',31);`);
const uncached=result=>{assert.equal(new Headers(result.init?.headers).get("Cache-Control"),"private, no-store");return result.data;};
const routeLoad=async(search="")=>uncached(await nocRoute.loader({context:{cloudflare:{env:routed.env}},request:new Request("https://tenant.invalid/support/noc"+search)}));
const routePost=async(fields,origin="https://tenant.invalid")=>uncached(await nocRoute.action({context:{cloudflare:{env:routed.env}},request:new Request("https://tenant.invalid/support/noc",{
  method:"POST",headers:{Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams(fields)
})}));
let desk=await routeLoad("?view=desk&customer=7");
assert.equal(desk.tickets.length,1);assert.equal(desk.chats.length,1);assert.equal(desk.messages.length,1);assert.equal(desk.messages[0].original_message,"Scoped message");
assert.equal(desk.messages[0].edited_message,null);assert.equal(desk.revisions.length,2);
assert.equal(desk.revisions[0].body,"Edited scoped message");assert.equal(desk.revisions[1].body,null);assert.equal(desk.revisionsTruncated,false);
assert.doesNotMatch(JSON.stringify(desk),/Private|Foreign|ip_address/);
assert.equal(routed.sql.prepare("SELECT original_message FROM support_assistant_messages WHERE tenant_id='owner_standalone' AND customer_id=7 AND request_id='scope-chat'").get().original_message,"Scoped message");
// Legacy histories can exceed the new per-message edit cap; viewing remains bounded and explicitly marked.
routed.sql.exec("WITH RECURSIVE seq(n) AS(SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<1001) INSERT INTO support_assistant_revisions(tenant_id,customer_id,request_id,body) SELECT 'owner_standalone',7,'scope-chat','Historic revision '||n FROM seq");
desk=await routeLoad("?view=desk&customer=7");assert.equal(desk.revisions.length,1000);assert.equal(desk.revisionsTruncated,true);
assert.equal(desk.messages[0].original_message,"Scoped message");assert.equal(desk.revisions.at(-1).body,"Historic revision 1001");
routeStaff={...staff,role:"admin",permissions:["*"]};desk=await routeLoad("?customer=8");assert.equal(desk.tickets.length,1);assert.equal(desk.messages.length,0);
routeStaff=staff;
await assert.rejects(routeLoad("?view=unknown"),e=>e.status===400);await assert.rejects(routeLoad("?view=reports&report=unknown"),e=>e.status===400);
await assert.rejects(routeLoad("?view=customers&customerId=8"),e=>e.status===404);
await assert.rejects(routeLoad("?view=customers&customerId=abc"),e=>e.status===400);
const routeLookup=await routeLoad("?view=customers&q=S-7");assert.equal(routeLookup.operations.customers[0].id,7);
const routeReport=await routeLoad("?view=reports&report=due");assert.equal(routeReport.operations.view,"due");
await assert.rejects(routePost({op:"claim",id:30},"https://wrong.invalid"),e=>e.status===403);
await assert.rejects(routePost({op:"claim",id:31}),e=>e.status===409);
await assert.rejects(routePost({op:"takeover",id:8}),e=>e.status===404);
await assert.rejects(routePost({op:"reply",id:7,message:"Must take over first"}),e=>e.status===409);
await routePost({op:"takeover",id:7});await routePost({op:"reply",id:7,message:"Fixture reply"});
assert.equal(routed.sql.prepare("SELECT count(*) AS n FROM support_assistant_messages WHERE sender='staff'").get().n,1);
await routePost({op:"claim",id:30});assert.equal(routed.sql.prepare("SELECT assigned_to FROM tickets WHERE id=30").get().assigned_to,2);
control(routed.sql,{master_enabled:0});
let before=routed.sql.prepare("SELECT total_changes() AS n").get().n;
await assert.rejects(routeLoad(),e=>e.status===404);await assert.rejects(routePost({op:"close",id:30}),e=>e.status===404);
routeStaff={...staff,role:"admin",permissions:["*"]};desk=await routeLoad();assert.equal(desk.enabled,false);assert.equal(desk.tickets.length,0);assert.equal(desk.messages.length,0);
await assert.rejects(routePost({op:"close",id:30}),e=>e.status===404);assert.equal(routed.sql.prepare("SELECT total_changes() AS n").get().n,before);
control(routed.sql,{});routeStaff={...staff,permissions:[]};await assert.rejects(routeLoad("?view=reports"),e=>e.status===403);
routeStaff=null;await assert.rejects(routeLoad(),e=>e.status===401);
console.log("PASS NOC route loader/actions: authentication, CSRF, scoped admins/technicians, tenant-filtered chat and original/revision history, 1000-revision cap, private/no-store, view mapping, claim/takeover/reply authorization and paused-admin no-data state.");

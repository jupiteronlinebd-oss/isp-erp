import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {collectInvoiceStructureHealth,summarizeLogTime,collectModuleSchemaHealth,collectSystemHealth,readScheduledSystemHealth,runScheduledSystemHealth,systemUpdateMasterLink} from "../app/lib/system-health.server.mjs";
async function runHealthTests(collect,readScheduled,scheduled,assert){
 const now=new Date("2026-11-27T01:00:00Z"),seen=[];
 let logged;
 const db={prepare(sql){seen.push(sql);return {first:async()=>sql==="SELECT 1 AS ok"?{ok:1}:{status:"success",completed_at:"2026-11-27 00:30:00",storage_key:"PRIVATE-BACKUP"},all:async()=>({results:[{level:"ERROR",message:"SECRET-LOG"},{level:"warning"},...Array.from({length:199},()=>({level:"info"}))]})}}};
 const storage=async()=>({d1_bytes:80,d1_quota_bytes:100,d1_usage_percent:80});
 let n=0;const check=(ok,msg)=>{assert(ok,msg);n++};
 const report=await collect(db,storage,now);
 check(report.database.status==="responding","database probe failed");
 check(report.logs.sampled===200&&report.logs.errors===1&&report.logs.warnings===1&&report.logs.truncated,"bounded log sample incorrect");
 check(report.backup.status==="success"&&report.backup.completedAt==="2026-11-27T00:30:00.000Z","backup history incorrect");
 check(report.storage.status==="recorded-warning","storage threshold incorrect");
 check(!JSON.stringify(report).includes("SECRET-LOG")&&!JSON.stringify(report).includes("PRIVATE-BACKUP"),"sensitive field leaked");
 const missing=await collect({prepare(){throw Error("private error")}},storage,now);
 check(missing.database.status==="failed"&&missing.logs.status==="unknown"&&missing.backup.status==="unknown","DB failure incorrectly reports healthy");
 const empty=await collect({prepare(sql){return {first:async()=>sql==="SELECT 1 AS ok"?{ok:1}:null,all:async()=>({results:[]})}}},async()=>({d1_usage_percent:70}),now);
 check(empty.logs.status==="no-records"&&empty.backup.status==="no-records"&&empty.storage.status==="unknown","missing evidence mislabeled");
 const cache={put:async(key,val,options)=>{check(key==="erp:system-health:latest:v1"&&options.expirationTtl===10800,"invalid cache key or TTL");logged=JSON.parse(val)},get:async()=>logged};
 const offHour=await scheduled({DB:db,CACHE:cache},storage,new Date("2026-11-27T01:05:00Z"));
 check(offHour.ran===false&&logged===undefined,"ran outside hourly slot");
 const ran=await scheduled({DB:db,CACHE:cache},storage,now);
 check(ran.ran&&ran.stored&&logged.source==="hourly-cron","scheduled snapshot missing");
 check(Object.keys(logged).length===5&&!JSON.stringify(logged).includes("SECRET-LOG")&&!JSON.stringify(logged).includes("PRIVATE-BACKUP"),"cache has unexpected evidence");
 check(logged.signals.storageReview===true&&logged.signals.schemaReview===null&&logged.signals.invoiceReview===null&&logged.signals.logErrors===1&&logged.signals.logSampled===200&&logged.signals.logFreshness==="unknown","scheduled aggregate signals missing");
 check((await readScheduled(cache,now))?.signals?.storageReview===true,"valid cached aggregate rejected");
 const legacy={...logged};delete legacy.signals;
 check((await readScheduled({get:async()=>legacy},now))?.signals===null,"legacy cache not safely supported");
 for(const signals of [{...logged.signals,logErrors:201},{...logged.signals,logSampled:null},{...logged.signals,schemaReview:"false"},{...logged.signals,logFreshness:"no-records"}]){
  check((await readScheduled({get:async()=>({...logged,signals})},now))?.signals===null,"malformed cached aggregate accepted");
 }
 check(!JSON.stringify((await readScheduled({get:async()=>({...logged,signals:{...logged.signals,privateData:"PRIVATE-DATA"}})},now))).includes("PRIVATE-DATA"),"unapproved cache field exposed");
 check((await readScheduled(cache,now))?.databaseStatus==="responding","current scheduled evidence rejected");
 check(await readScheduled(cache,new Date("2026-11-27T03:05:00Z"))===null,"stale evidence accepted");
 check(await readScheduled(cache,new Date("2026-11-27T00:59:00Z"))===null,"future evidence accepted");
 check(await readScheduled({get:async()=>({...logged,source:"manual"})},now)===null,"untrusted source accepted");
 check((await scheduled({DB:db,CACHE:{put:async()=>{throw Error("private")}}},storage,now)).stored===false,"cache failure mislabeled");
 check(seen.every(sql=>/^SELECT /.test(sql)||sql.startsWith("WITH recent AS (SELECT id,customer_id,amount,archived_at FROM invoices")),"unexpected business-data write");
 return n;
}
console.log("System health probe checks passed:",await runHealthTests(collectSystemHealth,readScheduledSystemHealth,runScheduledSystemHealth,assert.ok));

function runMasterLinkTests(link,assert){
 let n=0;const check=(value,msg)=>{assert(value,msg);n++};
 const own="https://erp.example.test",master="https://recovery.example.test";
 check(link(master,own)===master+"/system-update","configured recovery link failed");
 for(const bad of [undefined,"",own,"https://erp.jupiterbd.net","https://bill.jupiterbd.net","https://portal.jupiterbd.net","http://recovery.example.test",master+"/",master+"?token=secret",master+"#x",master+":444","https://user@recovery.example.test","javascript:alert(1)","https://127.0.0.1","https://recovery.workers.dev","https://recovery.pages.dev",master+"\n","https://Recovery.example.test","https://recovery..example.test"]){
   check(link(bad,own)===null,"unsafe or unconfigured origin accepted");
 }
 return n;
}
console.log("System Update navigation checks passed:",runMasterLinkTests(systemUpdateMasterLink,assert.ok));

 // Run the real fixed schema query against an empty, then synthetic SQLite
 // fixture. Never use a business database or expose table rows.
const schemaDb=new DatabaseSync(":memory:");
const schemaQueries=[];
const schemaAdapter={prepare(sql){schemaQueries.push(sql);return {all:async()=>({success:true,results:schemaDb.prepare(sql).all()})}}};
const knownTables=["customers","customer_identity_documents","invoices","invoice_generation_runs","payments","payment_settlements","gateway_transactions","staff","roles","role_permissions","staff_branch_scopes","branches","pops","zones","mikrotik_routers","network_router_telemetry","nms_metric_samples","btrc_dis_monthly_reports","btrc_upstream_records","network_accounting_events","hrm_staff_profiles","hrm_attendance_events","hrm_payroll_rules","customer_portal_auth","tickets","inventory_items","inventory_transactions"];
try{
 const emptySchema=await collectModuleSchemaHealth(schemaAdapter);
 assert.equal(emptySchema.length,10);
 assert.ok(emptySchema.every(x=>x.status==="schema-incomplete"&&x.present===0));
 for(const name of knownTables.filter(n=>n!=="invoices"))schemaDb.exec("CREATE TABLE "+name+"(id INTEGER)");
 schemaDb.exec("CREATE VIEW invoices AS SELECT id FROM customers");
 const partial=await collectModuleSchemaHealth(schemaAdapter);
 assert.equal(partial.filter(x=>x.status==="schema-incomplete").length,1);
 assert.deepEqual(partial.find(x=>x.module==="billing"),{module:"billing",status:"schema-incomplete",expected:2,present:1});
 // A view is not a substitute for a required business table.
 schemaDb.exec("DROP VIEW invoices");
 schemaDb.exec("CREATE TABLE invoices(id INTEGER,private_note TEXT)");
 schemaDb.exec("INSERT INTO invoices VALUES(1,'SYNTHETIC-PRIVATE-NOTE')");
 const ready=await collectModuleSchemaHealth(schemaAdapter);
 assert.ok(ready.every(x=>x.status==="schema-present"&&x.present===x.expected));
 assert.ok(!JSON.stringify(ready).includes("SYNTHETIC-PRIVATE-NOTE"));
 assert.ok(schemaQueries.every(sql=>sql.startsWith("SELECT name FROM sqlite_schema WHERE type='table'")));
 for(const invalid of [{success:false,results:[]},{results:[{name:"unknown_table"}]},{results:[{name:"invoices"},{name:"invoices"}]}]){
  const unknown=await collectModuleSchemaHealth({prepare(){return {all:async()=>invalid}}});
  assert.ok(unknown.every(x=>x.status==="unknown"&&x.present===null));
 }
 assert.ok((await collectModuleSchemaHealth({prepare(){throw Error("private")}})).every(x=>x.status==="unknown"));
 const report=await collectSystemHealth({prepare(){throw Error("private")}},async()=>({}));
 assert.ok(report.moduleSchema.every(x=>x.status==="unknown"));
 console.log("PASS module schema probes: ten modules, fixed SQLite metadata query, empty/missing/view/complete/failed/malformed evidence, no business rows");
}finally{schemaDb.close()}

// Evidence age must not confuse old or malformed timestamps with current coverage.
const evidenceNow=new Date("2026-11-27T09:37:00Z");
const evidenceCases=[
 [
  [],
  {
   "latestAt": null,
   "freshness": "no-records",
   "invalidTimestamps": 0
  }
 ],
 [
  [
   {
    "created_at": "2026-11-24 18:57:46"
   }
  ],
  {
   "latestAt": "2026-11-24T18:57:46.000Z",
   "freshness": "older-than-24h",
   "invalidTimestamps": 0
  }
 ],
 [
  [
   {
    "created_at": "2026-11-27 09:36:00"
   }
  ],
  {
   "latestAt": "2026-11-27T09:36:00.000Z",
   "freshness": "within-24h",
   "invalidTimestamps": 0
  }
 ],
 [
  [
   {
    "created_at": "2026-11-27 09:37:01"
   },
   {
    "created_at": "2026-11-27 09:36:00"
   }
  ],
  {
   "latestAt": "2026-11-27T09:36:00.000Z",
   "freshness": "unknown",
   "invalidTimestamps": 1
  }
 ],
 [
  [
   {
    "created_at": "2026-02-30 01:00:00"
   },
   {
    "created_at": "bad"
   }
  ],
  {
   "latestAt": null,
   "freshness": "unknown",
   "invalidTimestamps": 2
  }
 ],
 [
  [
   {
    "created_at": "2026-11-26T09:37:00Z"
   }
  ],
  {
   "latestAt": "2026-11-26T09:37:00.000Z",
   "freshness": "within-24h",
   "invalidTimestamps": 0
  }
 ],
 [
  [
   {
    "created_at": "2026-11-27T09:30:00.1Z"
   },
   {
    "created_at": "2026-11-27T09:31:00Z"
   }
  ],
  {
   "latestAt": "2026-11-27T09:31:00.000Z",
   "freshness": "within-24h",
   "invalidTimestamps": 0
  }
 ]
];
for(const [rows,expected] of evidenceCases)assert.deepEqual(summarizeLogTime(rows,evidenceNow),expected);
const receiptDb={prepare(sql){return {first:async()=>sql==="SELECT 1 AS ok"?{ok:1}:sql.includes("network_router_telemetry")?{received_at:"2026-11-27 09:36:55",identity:"PRIVATE-ROUTER"}:null,all:async()=>({results:sql.includes("system_logs")?[{level:"warning",created_at:"2026-11-24 18:57:46",message:"PRIVATE-LOG"}]:[]})}}};
const receiptReport=await collectSystemHealth(receiptDb,async()=>({}),evidenceNow);
assert.equal(receiptReport.logs.freshness,"older-than-24h");
assert.deepEqual(receiptReport.networkReceipt,{status:"recorded",receivedAt:"2026-11-27T09:36:55.000Z"});
assert.ok(!JSON.stringify(receiptReport).includes("PRIVATE-"));
const invalidReceipt=await collectSystemHealth({prepare(sql){return {first:async()=>sql==="SELECT 1 AS ok"?{ok:1}:sql.includes("network_router_telemetry")?{received_at:"2026-11-27 09:37:01"}:null,all:async()=>({results:[]})}}},async()=>({}),evidenceNow);
assert.deepEqual(invalidReceipt.networkReceipt,{status:"unknown",receivedAt:null});
console.log("PASS log evidence age and latest telemetry receipt: seven timestamp cases and read-only integration");

const invoiceDb=new DatabaseSync(":memory:");
try{
 const sqls=[];
 const adapter={prepare(sql){sqls.push(sql);return {first:async()=>invoiceDb.prepare(sql).get()}}};
 invoiceDb.exec("CREATE TABLE customers(id INTEGER PRIMARY KEY); CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,archived_at TEXT);");
 assert.deepEqual(await collectInvoiceStructureHealth(adapter),{status:"no-records",sampled:0,invalidAmounts:0,missingCustomers:0,truncated:false});
 invoiceDb.exec("INSERT INTO customers VALUES(1); INSERT INTO invoices VALUES(1,1,0,NULL),(2,2,12,'2026-11-01'),(3,1,-5,NULL);");
 assert.deepEqual(await collectInvoiceStructureHealth(adapter),{status:"no-sampled-anomalies",sampled:3,invalidAmounts:0,missingCustomers:0,truncated:false});
 invoiceDb.exec("INSERT INTO invoices VALUES(4,1,'invalid',NULL),(5,2,40,NULL),(6,1,NULL,NULL);");
 assert.deepEqual(await collectInvoiceStructureHealth(adapter),{status:"review-needed",sampled:6,invalidAmounts:2,missingCustomers:1,truncated:false});
 const insert=invoiceDb.prepare("INSERT INTO invoices VALUES(?,1,100,NULL)");for(let i=7;i<=206;i++)insert.run(i);
 assert.deepEqual(await collectInvoiceStructureHealth(adapter),{status:"no-sampled-anomalies",sampled:200,invalidAmounts:0,missingCustomers:0,truncated:true});
 for(const row of [null,{sampled:201,recent_count:201,invalid_amounts:0,missing_customers:0},{sampled:5,recent_count:5,invalid_amounts:6,missing_customers:0},{sampled:"5",recent_count:5,invalid_amounts:0,missing_customers:0},{sampled:1,recent_count:2,invalid_amounts:0,missing_customers:0}])assert.equal((await collectInvoiceStructureHealth({prepare(){return {first:async()=>row}}})).status,"unknown");
 assert.equal((await collectInvoiceStructureHealth({prepare(){throw Error("private")}})).status,"unknown");
 assert.ok(sqls.every(sql=>sql.startsWith("WITH recent AS (SELECT")&&!/\b(INSERT|UPDATE|DELETE|DROP)\b/i.test(sql)));
 const integrated=await collectSystemHealth({prepare(sql){return {first:async()=>sql==="SELECT 1 AS ok"?{ok:1}:sql.startsWith("WITH recent AS")?invoiceDb.prepare(sql).get():sql.includes("erp_backup_runs")?{status:"success",completed_at:"2026-11-28T00:00:00Z"}:null,all:async()=>({results:[]})}}},async()=>({}),evidenceNow);
 assert.equal(integrated.invoiceStructure.sampled,200);
 assert.equal(integrated.backup.completedAt,null);
 assert.equal(integrated.backup.status,"unknown");
 console.log("PASS bounded invoice structure: 200 latest rows, archived reference exception, non-numeric amounts, no reconciliation claim, malformed/failed evidence and future backup timestamp");
}finally{invoiceDb.close()}

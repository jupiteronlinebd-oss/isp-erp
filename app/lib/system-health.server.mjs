// Read-only operational probes. No business-data changes or raw-log exposure.
// Core tables already present in the existing ERP schema. This is not a data
// integrity, endpoint, service availability or entitlement test.
const MODULE_SCHEMA_GROUPS={
 "customers": [
  "customers",
  "customer_identity_documents"
 ],
 "billing": [
  "invoices",
  "invoice_generation_runs"
 ],
 "payments": [
  "payments",
  "payment_settlements",
  "gateway_transactions"
 ],
 "security": [
  "staff",
  "roles",
  "role_permissions",
  "staff_branch_scopes"
 ],
 "locations": [
  "branches",
  "pops",
  "zones"
 ],
 "network": [
  "mikrotik_routers",
  "network_router_telemetry",
  "nms_metric_samples"
 ],
 "btrc": [
  "btrc_dis_monthly_reports",
  "btrc_upstream_records",
  "network_accounting_events"
 ],
 "hrm": [
  "hrm_staff_profiles",
  "hrm_attendance_events",
  "hrm_payroll_rules"
 ],
 "portal": [
  "customer_portal_auth",
  "tickets"
 ],
 "inventory": [
  "inventory_items",
  "inventory_transactions"
 ]
};
export async function collectModuleSchemaHealth(db){
 const groups=MODULE_SCHEMA_GROUPS;
 const fallback=()=>Object.entries(groups).map(([module,tables])=>({module,status:"unknown",expected:tables.length,present:null}));
 const names=[...new Set(Object.values(groups).flat())];
 try{
  // Names are fixed internal constants, never request or tenant input.
  const result=await db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ("+names.map(name=>"'"+name+"'").join(",")+")").all();
  if(result?.success===false||!Array.isArray(result?.results)||result.results.length>names.length)return fallback();
  const found=new Set();
  for(const row of result.results){
   if(typeof row?.name!=="string"||!names.includes(row.name)||found.has(row.name))return fallback();
   found.add(row.name);
  }
  return Object.entries(groups).map(([module,tables])=>{
   const present=tables.filter(name=>found.has(name)).length;
   return {module,status:present===tables.length?"schema-present":"schema-incomplete",expected:tables.length,present};
  });
 }catch{return fallback()}
}

function healthTimestamp(value,now){
 if(typeof value!=="string"||value.length>32||!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z?$/.test(value))return null;
 const normalized=value.replace(" ","T").replace(/Z?$/,"Z");
 const ms=Date.parse(normalized);
 if(!Number.isFinite(ms)||ms>now.getTime())return null;
 const canonical=new Date(ms).toISOString();
 if(canonical.slice(0,19)!==normalized.slice(0,19))return null;
 return canonical;
}
export function summarizeLogTime(rows,now){
 if(!rows.length)return {latestAt:null,freshness:"no-records",invalidTimestamps:0};
 let latestAt=null,invalidTimestamps=0;
 for(const row of rows){
  const value=healthTimestamp(row?.created_at,now);
  if(!value){invalidTimestamps++;continue}
  if(latestAt===null||value>latestAt)latestAt=value;
 }
 return {latestAt,freshness:invalidTimestamps?"unknown":now.getTime()-Date.parse(latestAt)>86400000?"older-than-24h":"within-24h",invalidTimestamps};
}

// Bounded, read-only structural checks, not payment reconciliation or full ledger audit.
export async function collectInvoiceStructureHealth(db){
 const unknown={status:"unknown",sampled:null,invalidAmounts:null,missingCustomers:null,truncated:false};
 try{
  const row=await db.prepare(`WITH recent AS (SELECT id,customer_id,amount,archived_at FROM invoices ORDER BY id DESC LIMIT 201),
sample AS (SELECT * FROM recent ORDER BY id DESC LIMIT 200)
SELECT COUNT(*) AS sampled,
 COALESCE(SUM(CASE WHEN typeof(s.amount) NOT IN ('integer','real') THEN 1 ELSE 0 END),0) AS invalid_amounts,
 COALESCE(SUM(CASE WHEN s.archived_at IS NULL AND c.id IS NULL THEN 1 ELSE 0 END),0) AS missing_customers,
 (SELECT COUNT(*) FROM recent) AS recent_count
FROM sample s LEFT JOIN customers c ON c.id=s.customer_id`).first();
  if(!row||![row.sampled,row.invalid_amounts,row.missing_customers,row.recent_count].every(v=>Number.isSafeInteger(v)&&v>=0)||row.recent_count>201||row.sampled!==Math.min(row.recent_count,200)||row.invalid_amounts>row.sampled||row.missing_customers>row.sampled)return unknown;
  return {status:row.sampled===0?"no-records":row.invalid_amounts||row.missing_customers?"review-needed":"no-sampled-anomalies",sampled:row.sampled,invalidAmounts:row.invalid_amounts,missingCustomers:row.missing_customers,truncated:row.recent_count>200};
 }catch{return unknown;}
}

export async function collectSystemHealth(db,readStorage,now=new Date()){
 const checkedAt=now.toISOString();
 const report={schemaVersion:1,checkedAt,moduleSchema:Object.entries(MODULE_SCHEMA_GROUPS).map(([module,tables])=>({module,status:"unknown",expected:tables.length,present:null})),database:{status:"unknown",latencyMs:null},logs:{status:"unknown",sampled:null,errors:null,warnings:null,truncated:false,latestAt:null,freshness:"unknown",invalidTimestamps:null},networkReceipt:{status:"unknown",receivedAt:null},invoiceStructure:{status:"unknown",sampled:null,invalidAmounts:null,missingCustomers:null,truncated:false},backup:{status:"unknown",completedAt:null},storage:{status:"unknown",usagePercent:null}};
 const safeCount=v=>Number.isSafeInteger(v)&&v>=0;
 const t=Date.now();
 try{
  const row=await db.prepare("SELECT 1 AS ok").first();
  if(row?.ok===1){report.database={status:"responding",latencyMs:Math.max(0,Date.now()-t)};}
  else report.database.status="failed";
 }catch{report.database.status="failed";}
 if(report.database.status!=="responding")return report;
 await Promise.all([
  (async()=>{report.moduleSchema=await collectModuleSchemaHealth(db)})(),
  (async()=>{report.invoiceStructure=await collectInvoiceStructureHealth(db)})(),
  (async()=>{try{
    const result=await db.prepare("SELECT level,created_at FROM system_logs ORDER BY id DESC LIMIT 201").all();
    if(result?.success===false||!Array.isArray(result?.results)||result.results.length>201)return;
    const rows=result.results.slice(0,200);
    const levels=rows.map(row=>typeof row?.level==="string"?row.level.toLowerCase().trim():"");
    const errors=levels.filter(l=>["error","critical","fatal"].includes(l)).length,warnings=levels.filter(l=>["warn","warning"].includes(l)).length;
    report.logs={status:levels.length?"sampled":"no-records",sampled:levels.length,errors,warnings,truncated:result.results.length>200,...summarizeLogTime(rows,now)};
  }catch{}})(),
  (async()=>{try{
    // Latest recorded receipt only; this does not establish router health,
    // all-router coverage, device identity or success of a management command.
    const row=await db.prepare("SELECT received_at FROM network_router_telemetry ORDER BY received_at DESC LIMIT 1").first();
    if(!row){report.networkReceipt.status="no-records";return;}
    const receivedAt=healthTimestamp(row.received_at,now);
    if(receivedAt)report.networkReceipt={status:"recorded",receivedAt};
  }catch{}})(),
  (async()=>{try{
    const row=await db.prepare("SELECT status,completed_at FROM erp_backup_runs ORDER BY id DESC LIMIT 1").first();
    if(!row){report.backup.status="no-records";return;}
    if(["queued","running","success","failed"].includes(row.status)){
     report.backup.completedAt=healthTimestamp(row.completed_at,now);
     // A recorded success with no credible completion time is not verified success.
     report.backup.status=row.status==="success"&&!report.backup.completedAt?"unknown":row.status;
    }
  }catch{}})(),
  (async()=>{try{
    const value=await readStorage(db);
    const percent=value?.d1_usage_percent;
    // Existing storage observations are not live Cloudflare measurements.
    if(typeof percent==="number"&&Number.isFinite(percent)&&percent>=0&&safeCount(value.d1_bytes)&&safeCount(value.d1_quota_bytes)&&value.d1_quota_bytes>0&&Math.abs(percent-Math.round(value.d1_bytes/value.d1_quota_bytes*10000)/100)<0.001){
     report.storage={status:percent>=80?"recorded-warning":"recorded-below-threshold",usagePercent:percent};
    }
  }catch{}})()
 ]);
 return report;
}

// Retain only bounded, validated aggregate evidence. No row IDs, logs,
// credentials or customer details enter the existing hourly cache.
function scheduledSignals(report){
 const modules=report.moduleSchema;
 const schemaReview=modules.some(x=>x.status==="schema-incomplete")?true:modules.every(x=>x.status==="schema-present")?false:null;
 return {
  schemaReview,
  invoiceReview:report.invoiceStructure.status==="review-needed"?true:report.invoiceStructure.status==="no-sampled-anomalies"?false:null,
  storageReview:report.storage.status==="recorded-warning"?true:report.storage.status==="recorded-below-threshold"?false:null,
  logErrors:report.logs.sampled>0?report.logs.errors:null,
  logSampled:report.logs.sampled>0?report.logs.sampled:null,
  logFreshness:report.logs.freshness
 };
}
function verifiedScheduledSignals(value){
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const {schemaReview,invoiceReview,storageReview,logErrors,logSampled,logFreshness}=value;
 if(![schemaReview,invoiceReview,storageReview].every(x=>x===null||typeof x==="boolean"))return null;
 if(!["within-24h","older-than-24h","no-records","unknown"].includes(logFreshness))return null;
 if(logSampled===null){
  if(logErrors!==null||!["no-records","unknown"].includes(logFreshness))return null;
 }else if(!Number.isSafeInteger(logSampled)||logSampled<1||logSampled>200||!Number.isSafeInteger(logErrors)||logErrors<0||logErrors>logSampled||logFreshness==="no-records")return null;
 return {schemaReview,invoiceReview,storageReview,logErrors,logSampled,logFreshness};
}

export async function readScheduledSystemHealth(cache,now=new Date()){
 if(!cache||typeof cache.get!=="function")return null;
 try{
  const value=await cache.get("erp:system-health:latest:v1","json");
  if(value?.schemaVersion!==1||value?.source!=="hourly-cron"||typeof value.checkedAt!=="string")return null;
  const timestamp=Date.parse(value.checkedAt),age=now.getTime()-timestamp;
  if(!Number.isFinite(timestamp)||age<0||age>2*60*60*1000)return null;
  if(!["responding","failed","unknown"].includes(value?.database?.status))return null;
  return {checkedAt:new Date(timestamp).toISOString(),databaseStatus:value.database.status,signals:verifiedScheduledSignals(value.signals)};
 }catch{return null;}
}

export async function runScheduledSystemHealth(env,readStorage,scheduledAt){
 if(!(scheduledAt instanceof Date)||!Number.isFinite(scheduledAt.getTime())||scheduledAt.getUTCMinutes()!==0)return {ran:false,stored:false};
 const report=await collectSystemHealth(env.DB,readStorage,scheduledAt);
 if(!env.CACHE||typeof env.CACHE.put!=="function")return {ran:true,stored:false,databaseStatus:report.database.status};
 // One bounded, non-business-data snapshot per hour; no customer IDs, raw log
 // messages, credentials, backup keys or other personal information are stored.
 try{
  await env.CACHE.put("erp:system-health:latest:v1",JSON.stringify({schemaVersion:1,source:"hourly-cron",checkedAt:report.checkedAt,database:{status:report.database.status},signals:verifiedScheduledSignals(scheduledSignals(report))}),{expirationTtl:10800});
  return {ran:true,stored:true,databaseStatus:report.database.status};
 }catch{return {ran:true,stored:false,databaseStatus:report.database.status};}
}

export function systemUpdateMasterLink(configuredOrigin,currentOrigin){
 // Server configuration only. No tenant session, token, path or query is forwarded.
 if(typeof configuredOrigin!=="string"||configuredOrigin.length>253||!configuredOrigin.startsWith("https://")||configuredOrigin===currentOrigin)return null;
 const host=configuredOrigin.slice(8),labels=host.split(".");
 if(labels.length<3||!labels.every(l=>l.length<=63&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(l)&&!/\s/.test(l))||!/^[a-z]{2,63}$/.test(labels.at(-1)))return null;
 if(host.endsWith(".workers.dev")||host.endsWith(".pages.dev")||["erp.jupiterbd.net","bill.jupiterbd.net","portal.jupiterbd.net"].includes(host))return null;
 return configuredOrigin+"/system-update";
}

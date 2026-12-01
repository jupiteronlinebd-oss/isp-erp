import { VERIFIED_CUSTOMER_ONU_SQL } from "./verified-customer-onu.server";
import { assistantConfig,handleServiceRequest,supportTenant,supportError,supportChannelEnabled,type AssistantConfig,type SupportEnv } from "./support-assistant.server";
import { hasPermission,type StaffSession } from "./auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";
import { remainingBalance,addUtcCalendarDays } from "./daily-billing-preflight";
import { rawCustomerGraceSql,validCalendarDate } from "./customer-grace";
import { readTenantLocalization } from "./tenant-localization.server";
import { parseTrafficTimestamp } from "./traffic-graph";

export const verifiedOpticalSource=`FROM customers c LEFT JOIN packages p ON p.id=c.package_id
 JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
 JOIN nms_onu_pppoe_mappings m ON m.customer_id=c.id JOIN nms_olt_onus o ON o.id=m.onu_id
 JOIN network_devices d ON d.id=o.olt_device_id WHERE ${VERIFIED_CUSTOMER_ONU_SQL}`;
export async function nearestSplitter(db:D1Database,customer:number,lat:number,lon:number) {
  const scale=Math.cos(lat*Math.PI/180)**2;
  return db.prepare(`SELECT s.name,s.id FROM customers c LEFT JOIN packages p ON p.id=c.package_id
    JOIN erp_mikrotik_routers r ON r.id=coalesce(nullif(c.mikrotik_router_id,0),p.mikrotik_router_id) AND r.is_active=1
    JOIN nms_splitters s ON s.branch_id=r.branch_id AND s.pop_id IS r.pop_id
    WHERE c.id=? AND c.archived_at IS NULL AND s.latitude BETWEEN -90 AND 90 AND s.longitude BETWEEN -180 AND 180
    AND NOT EXISTS(SELECT 1 FROM customer_network_devices cd WHERE cd.customer_id=c.id AND cd.status!='retired' AND cd.router_id<>r.id)
    AND cast(substr(s.split_ratio,3) AS INTEGER) > (SELECT count(*) FROM nms_onu_paths path WHERE path.leaf_splitter_id=s.id)
      + (SELECT count(*) FROM nms_splitters child WHERE child.parent_splitter_id=s.id)
    ORDER BY (s.latitude-?)*(s.latitude-?) + ?*(s.longitude-?)*(s.longitude-?),s.id LIMIT 1`)
    .bind(customer,lat,lat,scale,lon,lon).first<{name:string;id:number}>();
}
// Called after a verified OLT ingest. Limit work to this OLT and the accepted telemetry window.
export async function processOpticalSupport(env:SupportEnv,olt:number) {
  const tenant=await supportTenant(env),db=env.DB,config=await assistantConfig(db,tenant);
  if(config.master_enabled!==1 || config.optical_automation_enabled!==1)return;
  const freshness="-"+config.telemetry_max_age_seconds+" seconds",window="-"+config.pon_outage_window_seconds+" seconds";
  const low=await db.prepare("SELECT c.id,o.rx_power_dbm,o.id AS onu_id "+verifiedOpticalSource+
    " AND d.id=? AND o.status='online' AND o.rx_power_dbm < ? AND datetime(o.last_seen_at) BETWEEN datetime('now',?) AND datetime('now')"+
    " AND NOT EXISTS(SELECT 1 FROM tickets t WHERE t.customer_id=c.id AND t.subject='Preventive Optical Maintenance' AND t.status IN ('open','pending','in_progress')) ORDER BY o.rx_power_dbm,c.id LIMIT 10")
    .bind(1,0,olt,config.low_rx_threshold_dbm,freshness).all<{id:number;rx_power_dbm:number;onu_id:number}>();
  for(const c of low.results)await handleServiceRequest(env,c.id,crypto.randomUUID(),"optical",config,"en","Verified ONU Rx "+c.rx_power_dbm+" dBm.");
  const affected=await db.prepare("SELECT o.pon_port_key AS pon,COUNT(DISTINCT c.id) AS clients,MIN(tr.offline_at) AS first_seen,MAX(tr.offline_at) AS last_seen "+
    verifiedOpticalSource.replace(" WHERE "," JOIN support_onu_transitions tr ON tr.onu_id=o.id WHERE ")+
    " AND d.id=? AND o.status IN ('offline','los') AND tr.offline_at BETWEEN datetime('now',?) AND datetime('now') GROUP BY o.pon_port_key HAVING COUNT(DISTINCT c.id)>=?")
    .bind(1,0,olt,window,config.pon_outage_min_customers).all<{pon:string;clients:number;first_seen:string;last_seen:string}>();
  for(const row of affected.results){
  await db.prepare(`INSERT INTO support_pon_incidents(tenant_id,olt_id,pon_key,clients,first_seen,last_seen) VALUES(?,?,?,?,?,?)
    ON CONFLICT(tenant_id,olt_id,pon_key) DO UPDATE SET clients=excluded.clients,
    first_seen=CASE WHEN datetime(last_seen,?)<excluded.first_seen THEN excluded.first_seen ELSE first_seen END,last_seen=excluded.last_seen
    WHERE excluded.last_seen>last_seen OR excluded.clients<>clients`).bind(tenant,olt,row.pon,row.clients,row.first_seen,row.last_seen,"+"+config.pon_outage_window_seconds+" seconds").run();
  await db.prepare("INSERT INTO nms_alert_events(device_id,entity_kind,entity_key,severity,message) SELECT ?,'support_pon',?,'critical',? WHERE NOT EXISTS(SELECT 1 FROM nms_alert_events WHERE device_id=? AND entity_kind='support_pon' AND entity_key=? AND resolved_at IS NULL)")
    .bind(olt,row.pon,"PON "+row.pon+" · "+row.clients+" clients offline within "+config.pon_outage_window_seconds+" seconds. Maintenance required.",olt,row.pon).run();
  const alert=await db.prepare("SELECT id,message FROM nms_alert_events WHERE device_id=? AND entity_kind='support_pon' AND entity_key=? AND resolved_at IS NULL ORDER BY id DESC LIMIT 1").bind(olt,row.pon).first<{id:number;message:string}>();
  if(alert)await db.prepare("INSERT OR IGNORE INTO support_assistant_messages(tenant_id,customer_id,request_id,sender,original_message) SELECT ?,c.id,?,'system',? "+verifiedOpticalSource+" AND d.id=? AND o.pon_port_key=? AND o.status IN ('offline','los')").bind(tenant,"pon-"+alert.id,alert.message,1,0,olt,row.pon).run();
  }
  // Resolve only when fresh online evidence exists and no mapped ONU on the PON remains down.
  await db.prepare(`UPDATE nms_alert_events SET resolved_at=datetime('now') WHERE device_id=? AND entity_kind='support_pon' AND resolved_at IS NULL
    AND EXISTS(SELECT 1 FROM nms_olt_onus o WHERE o.olt_device_id=? AND o.pon_port_key=nms_alert_events.entity_key AND o.status='online' AND datetime(o.last_seen_at) BETWEEN datetime('now',?) AND datetime('now'))
    AND NOT EXISTS(SELECT 1 FROM nms_olt_onus o WHERE o.olt_device_id=? AND o.pon_port_key=nms_alert_events.entity_key AND o.status IN ('offline','los','unknown'))`).bind(olt,olt,window,olt).run();
}

export type NocView = "summary"|"customers"|"diagnosis"|"due"|"expiry";
export type NocReadInput = {view?:string;query?:string;customerId?:number;from?:string;to?:string;language?:"bn"|"en"};
export type NocCapabilities = Record<NocView|"billing"|"payments"|"network"|"pppoe"|"optical",boolean>;
export type NocCustomerCard = {
  id:number;code:string|null;name:string;username:string|null;packageName:string|null;status:string|null;
  expiry:string|null;isVip:boolean;graceUntil:string|null;monthlyBill:number|null;due:number|null;lastPaymentAt:string|null;
};
export type NocObservation = {
  state:string;observedState:string|null;lastSeenAt:string|null;ageSeconds:number|null;freshness:"fresh"|"stale"|"missing"|"future";
  source?:string|null;
};
export type NocDiagnosis = {
  customer:NocCustomerCard;pppoe:NocObservation|null;onu:(NocObservation&{rxDbm:number|null;observedRxDbm:number|null;pon:string|null})|null;
  observed:string[];possibleCauses:string[];
};
export type NocSummary = {
  customerCount:number|null;activeCustomers:number|null;onlineCustomers:number|null;unknownConnectionCustomers:number|null;
  invoiced:number|null;collected:number|null;outstanding:number|null;unpaidInvoices:number|null;
};
export type NocOperationsResult = {
  view:NocView|"help";capabilities:NocCapabilities;generatedAt:string;timeZone:string|null;currency:string|null;
  scope:"installation"|"assigned";period:{from:string;to:string}|null;
  choices:{view:NocView;label:string}[];notice:string|null;truncated?:boolean;needsSelection?:boolean;
  summary?:NocSummary;customers?:NocCustomerCard[];diagnosis?:NocDiagnosis;worklist?:NocCustomerCard[];
};

export function nocOperationCapabilities(staff:StaffSession,config:AssistantConfig):NocCapabilities {
  const entry=["admin","super_admin","technician"].includes(staff.role)||hasPermission(staff,"tickets.manage");
  const enabled=entry&&supportChannelEnabled(config,"staff");
  const customers=enabled&&hasPermission(staff,"customers.view");
  const billing=enabled&&hasPermission(staff,"billing.view"),payments=enabled&&hasPermission(staff,"payments.view");
  const pppoe=enabled&&(hasPermission(staff,"network.nms.view")||hasPermission(staff,"network.mikrotik.view"));
  const optical=enabled&&(hasPermission(staff,"network.nms.view")||hasPermission(staff,"network.olt.view"));
  return {summary:enabled&&!!config.reports_enabled&&(customers||billing||payments),
    customers:customers&&!!config.customer_lookup_enabled,diagnosis:customers&&!!config.diagnostics_enabled&&(pppoe||optical),
    due:customers&&billing&&!!config.reports_enabled,expiry:customers&&!!config.reports_enabled,
    billing,payments,network:pppoe||optical,pppoe,optical};
}

const operationLabels:Record<NocView,[string,string]>={summary:["Summary reports","সারসংক্ষেপ রিপোর্ট"],customers:["Find customer","গ্রাহক খুঁজুন"],
  diagnosis:["Connection diagnosis","সংযোগ পরীক্ষা"],due:["Outstanding invoices","বকেয়ার তালিকা"],expiry:["Expiry dates","মেয়াদের তালিকা"]};

/** A small, explicit read-only command vocabulary. No model, SQL or action is supplied by chat text. */
function readIntent(query:string):{view:NocView;lookup?:string}|null {
  const text=query.trim().toLowerCase().replace(/[?!।]+$/u,"");
  if(/^(?:summary|report|reports|today collection|active customers|আজকের আদায়|আজ কত টাকা আদায় হয়েছে|মোট গ্রাহক|সারসংক্ষেপ|রিপোর্ট)$/u.test(text))return {view:"summary"};
  if(/^(?:due|dues|due list|show due invoices|বকেয়া|বকেয়া|বকেয়ার তালিকা|বকেয়া দেখাও|bokeya)$/u.test(text))return {view:"due"};
  if(/^(?:expiry|expiry list|মেয়াদ|মেয়াদ|মেয়াদের তালিকা|meyad)$/u.test(text))return {view:"expiry"};
  const diagnosis=/^(?:diagnose|diagnosis|সংযোগ)\s*[:#]?\s+(.+)$/iu.exec(query.trim());
  if(diagnosis)return {view:"diagnosis",lookup:diagnosis[1].trim()};
  const lookup=/^(?:customer(?: code)?|client(?: code)?|pppoe|গ্রাহক|কাস্টমার|কোড)\s*[:#]?\s+(.+)$/iu.exec(query.trim());
  if(lookup)return {view:"customers",lookup:lookup[1].trim().replace(/\s+(?:দেখাও|দেখান|dekhao|dekhan)$/iu,"")};
  return null;
}

const dayFormatter=(timeZone:string)=>new Intl.DateTimeFormat("en",{timeZone,calendar:"gregory",numberingSystem:"latn",year:"numeric",month:"2-digit",day:"2-digit"});
function tenantDay(when:number,timeZone:string,formatter=dayFormatter(timeZone)):string {
  const fields=Object.fromEntries(formatter.formatToParts(when).map(p=>[p.type,p.value]));
  return [fields.year,fields.month,fields.day].join("-");
}

/** First UTC instant of a tenant calendar day, including offset/DST changes at midnight. */
function dayBoundary(day:string,timeZone:string):string {
  const target=Date.parse(day+"T00:00:00Z"),formatter=dayFormatter(timeZone);
  let lo=target-2*86400000,hi=target+2*86400000;
  while(hi-lo>1){const mid=Math.floor((lo+hi)/2);if(tenantDay(mid,timeZone,formatter)<day)lo=mid;else hi=mid;}
  if(tenantDay(hi,timeZone,formatter)!==day)return supportError(400,"This calendar date does not exist in the installation time zone.");
  return new Date(hi).toISOString();
}

function observation(state:string|null,timestamp:string|null,now:number,maxAgeSeconds:number):NocObservation {
  const time=parseTrafficTimestamp(timestamp),age=Number.isFinite(time)?Math.floor((now-time)/1000):null;
  const freshness=age===null?"missing":age<0?"future":age>maxAgeSeconds?"stale":"fresh";
  return {state:freshness==="fresh"?state||"unknown":"unknown",observedState:state,lastSeenAt:timestamp,ageSeconds:age,freshness};
}

const currentDue=`COALESCE((SELECT SUM(${remainingBalance}) FROM invoices i WHERE i.customer_id=c.id AND i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue')),0)`;
type CustomerRow={id:number;code:string|null;name:string;username:string|null;package_name:string|null;status:string|null;expiry:string|null;is_vip:number|null;grace_until:string|null;monthly_bill:number|null;due:number|null;last_payment:string|null};
const customerCard=(r:CustomerRow):NocCustomerCard=>({id:r.id,code:r.code,name:r.name,username:r.username,packageName:r.package_name,status:r.status,
  expiry:r.expiry,isVip:r.is_vip===1,graceUntil:r.grace_until,monthlyBill:r.monthly_bill,due:r.due===null?null:Math.round(r.due*100)/100,lastPaymentAt:r.last_payment});

/** Authenticated staff only. Uses installation-bound DB + canonical Branch/POP scope on every customer read. */
export async function readNocOperations(env:SupportEnv,staff:StaffSession,input:NocReadInput={}):Promise<NocOperationsResult> {
  if(!staff||!Number.isSafeInteger(staff.staffId)||staff.staffId<=0||!["admin","super_admin","technician"].includes(staff.role)&&!hasPermission(staff,"tickets.manage"))return supportError(403,"Support permission required.");
  const tenant=await supportTenant(env),db=env.DB,config=await assistantConfig(db,tenant);
  if(!supportChannelEnabled(config,"staff"))return supportError(404,"Unavailable");
  const capabilities=nocOperationCapabilities(staff,config),bn=input.language==="bn";
  if(typeof input.query!=="undefined"&&(typeof input.query!=="string"||input.query.length>160))return supportError(400,"Enter a query of at most 160 characters.");
  const query=(input.query||"").trim(),intent=!input.view&&query?readIntent(query):null;
  const view=input.view||(query?intent?.view||"help":capabilities.summary?"summary":"help");
  if(view!=="help"&&!Object.hasOwn(operationLabels,view))return supportError(400,"Unknown read-only view.");
  if(view!=="help"&&!capabilities[view as NocView])return supportError(403,"This view is disabled or outside your permissions.");
  const admin=["admin","super_admin"].includes(staff.role);
  const unrestricted=admin&&!await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(staff.staffId,staff.staffId).first();
  const scope=unrestricted?"1=1":STAFF_CUSTOMER_SCOPE_SQL,args=unrestricted?[]:[staff.staffId];
  const now=Date.now(),localization=await readTenantLocalization(env),profile=localization.profile;
  const today=profile?tenantDay(now,profile.timezone):null;
  const from=input.from||today,to=input.to||from;
  if(input.from&&!validCalendarDate(input.from)||input.to&&!validCalendarDate(input.to)||from&&to&&(from>to||Date.parse(to+"T00:00:00Z")-Date.parse(from+"T00:00:00Z")>366*86400000))return supportError(400,"Choose valid dates covering at most 367 calendar days.");
  const result:NocOperationsResult={view:view as NocView|"help",capabilities,generatedAt:new Date(now).toISOString(),timeZone:profile?.timezone??null,currency:profile?.currency_code??null,
    scope:unrestricted?"installation":"assigned",period:from&&to?{from,to}:null,
    choices:(Object.keys(operationLabels) as NocView[]).filter(key=>capabilities[key]).map(key=>({view:key,label:operationLabels[key][bn?1:0]})),
    notice:profile?null:bn?"সময়ভিত্তিক রিপোর্টের জন্য Settings → ERP Customizer → Localization profile-এ সময় অঞ্চল ও মুদ্রা নির্ধারণ করুন।":"Configure the installation time zone and currency in Settings → ERP Customizer → Localization profile for date-based reports."};
  if(view==="help"){
    result.notice=bn?"অনুরোধটি নিশ্চিতভাবে বোঝা যায়নি। নিচের কাজগুলোর একটি বেছে নিন।":"Choose a supported read-only task below; this request was not interpreted automatically.";
    return result;
  }
  const projection=`SELECT c.id,c.client_code AS code,c.name,c.username,p.name AS package_name,c.status,c.expire_date AS expiry,COALESCE(c.is_vip,0) AS is_vip,
    ${capabilities.billing?rawCustomerGraceSql:"NULL"} AS grace_until,${capabilities.billing?"c.monthly_bill":"NULL"} AS monthly_bill,
    ${capabilities.billing?currentDue:"NULL"} AS due,${capabilities.payments?"(SELECT MAX(py.payment_date) FROM payments py WHERE py.customer_id=c.id AND py.payment_status='completed')":"NULL"} AS last_payment
    FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.archived_at IS NULL AND ${scope}`;
  const limit=config.max_results;
  if(view==="customers"||view==="diagnosis"){
    if(input.customerId!==undefined&&(!Number.isSafeInteger(input.customerId)||input.customerId<=0))return supportError(400,"Choose a valid customer.");
    const lookup=(intent?.lookup??query).trim();
    if(input.customerId===undefined&&lookup.length<2){result.customers=[];result.notice=bn?"Customer Code, PPPoE Username অথবা নাম লিখুন।":"Enter a Customer Code, PPPoE username or name.";return result;}
    const pattern="%"+lookup.replace(/[!%_]/g,ch=>"!"+ch)+"%";
    const condition=input.customerId!==undefined?" AND c.id=?":" AND (c.client_code LIKE ? ESCAPE '!' OR c.username LIKE ? ESCAPE '!' OR c.name LIKE ? ESCAPE '!')";
    const bindings=input.customerId!==undefined?[input.customerId]:[pattern,pattern,pattern];
    const rows=await db.prepare(projection+condition+" ORDER BY c.name COLLATE NOCASE,c.id LIMIT ?").bind(...args,...bindings,limit+1).all<CustomerRow>();
    const cards=rows.results.slice(0,limit).map(customerCard);
    result.customers=cards;result.truncated=rows.results.length>limit;result.needsSelection=rows.results.length>1;
    if(input.customerId!==undefined&&!cards.length)return supportError(404,"Customer unavailable in your assigned scope.");
    if(view!=="diagnosis"||cards.length!==1||result.needsSelection){if(result.needsSelection)result.notice=bn?"একাধিক গ্রাহক পাওয়া গেছে। সঠিক গ্রাহকটি নির্বাচন করুন।":"Several customers match; select the correct customer.";return result;}
    const customer=cards[0];
    // verifiedOpticalSource enforces customer/ONU identity. The additional canonical
    // enterprise scope below handles direct POPs and explicitly scoped administrators.
    const [connection,optical]=await Promise.all([
      capabilities.pppoe?db.prepare(`SELECT cs.connection_status,cs.status_source,cs.last_checked_at FROM customer_connection_state cs JOIN customers c ON c.id=cs.customer_id WHERE c.id=? AND c.archived_at IS NULL AND ${scope}`)
        .bind(customer.id,...args).first<{connection_status:string;status_source:string|null;last_checked_at:string}>():Promise.resolve(null),
      capabilities.optical?db.prepare("SELECT o.status,o.last_seen_at,o.rx_power_dbm,o.pon_port_key "+verifiedOpticalSource+" AND c.id=? AND "+scope)
        .bind(1,0,customer.id,...args).first<{status:string;last_seen_at:string;rx_power_dbm:number|null;pon_port_key:string|null}>():Promise.resolve(null)
    ]);
    const pppoe=capabilities.pppoe?{...observation(connection?.connection_status??null,connection?.last_checked_at??null,now,config.telemetry_max_age_seconds),source:connection?.status_source??null}:null;
    const onu=capabilities.optical?observation(optical?.status??null,optical?.last_seen_at??null,now,config.telemetry_max_age_seconds):null;
    const observed:string[]=[],possibleCauses:string[]=[];
    for(const [label,value] of [[bn?"সংযোগের অবস্থা":"Connection status",pppoe],["ONU",onu]] as const){
      if(!value)continue;
      observed.push(label+": "+(value.freshness==="fresh"?value.state:bn?"সাম্প্রতিক যাচাইকৃত তথ্য নেই":"no fresh verified observation"));
    }
    if(onu?.freshness==="fresh"&&onu.state==="los")possibleCauses.push(bn?"সাম্প্রতিক ONU LOS পাওয়া গেছে; optical পথ ও বিদ্যুৎ পরীক্ষা প্রয়োজন।":"A recent ONU LOS was observed; inspect the optical path and power.");
    if(onu?.freshness==="fresh"&&onu.state==="online"&&optical?.rx_power_dbm!=null&&optical.rx_power_dbm<config.low_rx_threshold_dbm)possibleCauses.push(bn?"Rx নির্ধারিত সীমার নিচে; optical সংযোগ পরীক্ষা প্রয়োজন।":"Rx is below the configured threshold; inspect the optical connection.");
    if(pppoe?.freshness==="fresh"&&pppoe.state==="offline")possibleCauses.push(bn?"সংযোগ offline দেখা গেছে; শুধু এটি দিয়ে নির্দিষ্ট কারণ নিশ্চিত করা যায় না।":"The connection is observed offline; that observation alone does not establish the cause.");
    if(customer.expiry&&today&&customer.expiry.slice(0,10)<today)observed.push(bn?"নথিভুক্ত মেয়াদ অতীত; VIP/গ্রেস ও বিলিং নীতি আলাদাভাবে প্রযোজ্য।":"Recorded expiry is in the past; VIP, grace and billing policy still apply separately.");
    result.diagnosis={customer,pppoe,onu:onu?{...onu,rxDbm:onu.freshness==="fresh"?optical?.rx_power_dbm??null:null,observedRxDbm:optical?.rx_power_dbm??null,pon:optical?.pon_port_key??null}:null,observed,possibleCauses};
    return result;
  }
  if(view==="due"||view==="expiry"){
    if(view==="expiry"&&!result.period){result.worklist=[];return result;}
    const condition=view==="due"?` AND ${currentDue}>0` : " AND lower(trim(c.status))='active' AND date(c.expire_date) BETWEEN date(?) AND date(?)";
    const range=view==="expiry"?[result.period!.from,result.period!.to]:[];
    const order=view==="due"?"due DESC,c.id":"c.expire_date,c.id";
    const rows=await db.prepare(projection+condition+" ORDER BY "+order+" LIMIT ?").bind(...args,...range,limit+1).all<CustomerRow>();
    result.worklist=rows.results.slice(0,limit).map(customerCard);result.truncated=rows.results.length>limit;
    if(view==="due")result.period=null; // All current unpaid balances, not invoices issued only in the selected period.
    return result;
  }
  const summary:NocSummary={customerCount:null,activeCustomers:null,onlineCustomers:null,unknownConnectionCustomers:null,invoiced:null,collected:null,outstanding:null,unpaidInvoices:null};
  if(hasPermission(staff,"customers.view")){
    const counts=await db.prepare(`SELECT COUNT(*) AS total,COALESCE(SUM(lower(trim(c.status))='active'),0) AS active FROM customers c WHERE c.archived_at IS NULL AND ${scope}`).bind(...args).first<{total:number;active:number}>();
    summary.customerCount=counts?.total??0;summary.activeCustomers=counts?.active??0;
    if(capabilities.pppoe){
      const counts=await db.prepare(`SELECT COALESCE(SUM(CASE WHEN cs.connection_status='online' AND julianday(cs.last_checked_at) BETWEEN julianday(?) AND julianday(?) THEN 1 ELSE 0 END),0) AS online,
        COALESCE(SUM(CASE WHEN cs.connection_status IN ('online','offline') AND julianday(cs.last_checked_at) BETWEEN julianday(?) AND julianday(?) THEN 0 ELSE 1 END),0) AS unknown
        FROM customers c LEFT JOIN customer_connection_state cs ON cs.customer_id=c.id WHERE c.archived_at IS NULL AND ${scope}`)
        .bind(new Date(now-config.telemetry_max_age_seconds*1000).toISOString(),result.generatedAt,new Date(now-config.telemetry_max_age_seconds*1000).toISOString(),result.generatedAt,...args).first<{online:number;unknown:number}>();
      summary.onlineCustomers=counts?.online??0;summary.unknownConnectionCustomers=counts?.unknown??0;
    }
  }
  if(capabilities.billing){
    const row=await db.prepare(`SELECT COALESCE(SUM(${remainingBalance}),0) AS due,COUNT(CASE WHEN ${remainingBalance}>0 THEN 1 END) AS invoices FROM invoices i JOIN customers c ON c.id=i.customer_id
      WHERE i.archived_at IS NULL AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') AND ${scope}`).bind(...args).first<{due:number;invoices:number}>();
    summary.outstanding=Math.round((row?.due??0)*100)/100;summary.unpaidInvoices=row?.invoices??0;
  }
  if(profile&&result.period){
    const start=dayBoundary(result.period.from,profile.timezone),end=dayBoundary(addUtcCalendarDays(result.period.to,1),profile.timezone);
    if(capabilities.billing){
      const row=await db.prepare(`SELECT COALESCE(SUM(i.amount),0) AS total FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.archived_at IS NULL AND c.archived_at IS NULL
        AND i.status IN ('unpaid','partial','overdue','paid') AND ${scope}
        AND ((length(i.issue_date)=10 AND i.issue_date BETWEEN ? AND ?) OR (length(i.issue_date)>10 AND julianday(i.issue_date)>=julianday(?) AND julianday(i.issue_date)<julianday(?)))`)
        .bind(...args,result.period.from,result.period.to,start,end).first<{total:number}>();
      summary.invoiced=Math.round((row?.total??0)*100)/100;
    }
    if(capabilities.payments){
      const row=await db.prepare(`SELECT COALESCE(SUM(COALESCE(py.amount,0)+COALESCE(py.advance_amount,0)),0) AS total FROM payments py JOIN customers c ON c.id=py.customer_id
        WHERE c.archived_at IS NULL AND py.payment_status='completed' AND ${scope}
        AND ((length(py.payment_date)=10 AND py.payment_date BETWEEN ? AND ?) OR (length(py.payment_date)>10 AND julianday(py.payment_date)>=julianday(?) AND julianday(py.payment_date)<julianday(?)))`)
        .bind(...args,result.period.from,result.period.to,start,end).first<{total:number}>();
      summary.collected=Math.round((row?.total??0)*100)/100;
    }
  }
  result.summary=summary;return result;
}

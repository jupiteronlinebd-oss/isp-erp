import {attachEntryValues,entryValueTable} from "../lib/customer-entry-storage";
import {readEntryLayout} from "../lib/customer-entry.server";
import { ConnectionDuration } from "../components/connection-duration";
import { CustomerConnectionControl } from "../components/customer-connection-control";
import { CustomerStatusToggle } from "../components/customer-status-toggle";
import "../styles/client-premium.css";
import { useUiLanguage } from "../lib/use-ui-language";
import { useEffect } from "react";
import { Link, useLoaderData, useNavigation, useRevalidator, useSearchParams } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { decryptNid, maskNid } from "../lib/nid-encryption.server";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { getLatestNidBackDocument } from "../lib/customer-documents.server";
import { buildTrafficSeries, parseTrafficTimestamp, trafficPointX } from "../lib/traffic-graph";

// A retained PPPoE session is only historical until a fresh authenticated
// Router Agent observation confirms it. Never turn stale session/device rows
// into live online evidence merely because the old database status is active.
function freshCustomerObservation(value: unknown): boolean {
 if(!value) return false;
 const source=String(value).trim().replace(" ","T");
 const parsed=Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(source)?source:source+"Z");
 const age=Date.now()-parsed;
 return Number.isFinite(age)&&age>=-60000&&age<=5*60000;
}

export async function loader({ context, params, request }: LoaderFunctionArgs) {
 const id=Number(params.customerId);
 if(!Number.isSafeInteger(id)||id<=0) throw new Response("Customer not found",{status:404});
 const env=context.cloudflare.env as Env & { NID_ENCRYPTION_KEY?: string };
 // Authenticate before querying any private customer data, including optional history.
 const staff=await getStaffSession(env as AuthEnv,request);
 if(!staff) throw new Response("Authentication required",{status:401});
 if(!hasPermission(staff,"customers.view")) throw new Response("Customer view permission required",{status:403});
 const db=env.DB;
 if(staff.role!=="admin"&&staff.role!=="super_admin"){
  const scoped=await db.prepare(`SELECT c.id FROM customers c WHERE c.id=? AND ${STAFF_CUSTOMER_SCOPE_SQL}`).bind(id,staff.staffId).first();
  if(!scoped)throw new Response("Customer not found",{status:404});
 }
 const url=new URL(request.url);
 const validDate=(value:string|null)=>value&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value))?value:null;
 const from=validDate(url.searchParams.get("from"));
 const to=validDate(url.searchParams.get("to"));
 const rangeValid=!from||!to||from<=to;

 // Keep the core profile accessible even if optional package/location tables lag a migration.
 let customer:any;
 try {
  customer=await db.prepare(`
 SELECT c.*,p.name AS package_name,p.speed_mbps,p.mikrotik_router_id AS package_mikrotik_router_id,b.name AS box_name,sz.name AS sub_zone_name,z.name AS zone_name
 FROM customers c LEFT JOIN packages p ON p.id=c.package_id
 LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box'
 LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone'
 LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' WHERE c.id=?`).bind(id).first<any>();
 } catch (error) {
  console.error("Customer profile enriched lookup failed; retrying core customer lookup",error);
  customer=await db.prepare("SELECT * FROM customers WHERE id=?").bind(id).first<any>();
 }
 if(!customer) throw new Response("Customer not found",{status:404});
 await attachEntryValues(db,customer);
 customer.connection_status="unknown";
 customer.connection_checked_at=null;
 customer.connection_session_id=null;
 try {
  let state:any;
  try {
   state=await db.prepare("SELECT connection_status,online_since,offline_since,last_checked_at,last_session_id FROM customer_connection_state WHERE customer_id=?").bind(id).first<any>();
  } catch (error) {
   const message=String(error instanceof Error?error.message:error).toLowerCase();
   if(!(/no such column|has no column named/.test(message)&&message.includes("online_since")))throw error;
   // A legacy D1 can still provide verified live status without a duration.
   state=await db.prepare("SELECT connection_status,NULL AS online_since,offline_since,last_checked_at,last_session_id FROM customer_connection_state WHERE customer_id=?").bind(id).first<any>();
  }
  if(state){
   customer.connection_status=freshCustomerObservation(state.last_checked_at)&&["online","offline"].includes(String(state.connection_status||"").toLowerCase())?String(state.connection_status).toLowerCase():"unknown";
   customer.connection_checked_at=state.last_checked_at||null;
   customer.connection_session_id=state.last_session_id||null;
   customer.online_since=state.online_since;
   customer.offline_since=state.offline_since;
  }
 } catch(error){ console.error("Optional connection duration lookup unavailable",error); }
 let canViewNid=hasPermission(staff,"customers.nid.view");
 if(canViewNid && (customer.nid_number_ciphertext || customer.nid_number)){
  try {
   await db.prepare("INSERT INTO customer_nid_staff_access_logs(customer_id,staff_id,access_type) VALUES(?,?,'staff_view')").bind(id,staff!.staffId).run();
  } catch (error) {
   // Fail closed: an unavailable audit table must not reveal sensitive NID data
   // or prevent the rest of the customer profile from rendering.
   console.error("Customer NID access audit unavailable; NID reveal denied",error);
   canViewNid=false;
  }
 }
 if(customer.nid_number_ciphertext){
  try {
   const decrypted=await decryptNid(String(customer.nid_number_ciphertext),env.NID_ENCRYPTION_KEY);
   customer.nid_number=canViewNid?decrypted:maskNid(decrypted);
  } catch { customer.nid_number="[Encrypted NID unavailable]"; }
 } else if(customer.nid_number&&!canViewNid) { customer.nid_number=maskNid(String(customer.nid_number)); }
 delete customer.nid_number_ciphertext;
 let nidBackAvailable=false;
 let nidBackUnavailable=false;
 if(canViewNid){
  try { nidBackAvailable=Boolean(await getLatestNidBackDocument(db,id)); }
  catch { nidBackUnavailable=true; }
 }
 // Secondary customer tabs must never prevent the core profile from opening.
 // Missing optional tables/columns are logged and shown as empty sections until migrated.
 const safeRows = async (label:string, query:any) => {
  try {
   const result=await query;
   return Array.isArray(result?.results)?result.results:[];
  } catch (error) {
   console.error(`Customer profile optional query failed [${label}]`,error);
   return [];
  }
 };
 const [invoices,payments,tickets,legacyUsage,legacySessions,agentUsage,agentSessions,audit,messages,devices,deviceHistory]=await Promise.all([
 safeRows("invoices",db.prepare("SELECT id,invoice_number,amount,status,issue_date,due_date,paid_date FROM invoices WHERE customer_id=? AND (? IS NULL OR date(issue_date)>=?) AND (? IS NULL OR date(issue_date)<=?) ORDER BY id DESC LIMIT 500").bind(id,from,from,to,to).all()),
 safeRows("payments",db.prepare("SELECT p.id,p.invoice_id,(p.amount+p.advance_amount) AS amount,p.advance_amount,p.payment_method,p.transaction_id,p.reference,p.payment_date,p.created_at,p.payment_status,p.entry_by,p.received_by,p.approved_by,eb.name AS entry_by_name,rb.name AS received_by_name,ab.name AS approved_by_name FROM payments p LEFT JOIN staff eb ON eb.id=p.entry_by LEFT JOIN staff rb ON rb.id=p.received_by LEFT JOIN staff ab ON ab.id=p.approved_by WHERE p.customer_id=? AND (? IS NULL OR date(p.payment_date)>=?) AND (? IS NULL OR date(p.payment_date)<=?) ORDER BY p.payment_date DESC,p.id DESC LIMIT 500").bind(id,from,from,to,to).all()),
 safeRows("tickets",db.prepare("SELECT id,ticket_number,subject,priority,status,created_at,updated_at FROM tickets WHERE customer_id=? AND (? IS NULL OR date(created_at)>=?) AND (? IS NULL OR date(created_at)<=?) ORDER BY id DESC LIMIT 500").bind(id,from,from,to,to).all()),
 safeRows("legacyUsage",db.prepare("SELECT date,download_bytes,upload_bytes,total_bytes,peak_download_mbps,online_hours,ip_address FROM bandwidth_usage WHERE customer_id=? AND (? IS NULL OR date>=?) AND (? IS NULL OR date<=?) ORDER BY date DESC LIMIT 500").bind(id,from,from,to,to).all()),
 safeRows("legacySessions",db.prepare("SELECT session_start,session_end,duration_sec,download_bytes,upload_bytes,ip_address,status FROM bandwidth_sessions WHERE customer_id=? AND (? IS NULL OR date(session_start)>=?) AND (? IS NULL OR date(session_start)<=?) ORDER BY session_start DESC LIMIT 500").bind(id,from,from,to,to).all()),
 safeRows("agentUsage",db.prepare(`WITH ordered AS (
  SELECT id,router_id,session_id,date(sampled_at) AS usage_date,sampled_at,remote_ip,
    download_bytes_total,upload_bytes_total,download_bytes_delta,upload_bytes_delta,
    LAG(sampled_at) OVER(PARTITION BY router_id,session_id ORDER BY sampled_at,id) AS previous_sampled_at,
    LAG(download_bytes_total) OVER(PARTITION BY router_id,session_id ORDER BY sampled_at,id) AS previous_download_bytes_total
  FROM network_pppoe_usage_samples
  WHERE customer_id=? AND (? IS NULL OR date(sampled_at)>=?) AND (? IS NULL OR date(sampled_at)<=?)
), ranked AS (
  SELECT *,ROW_NUMBER() OVER(PARTITION BY usage_date ORDER BY sampled_at DESC,id DESC) AS ip_rank FROM ordered
), daily AS (
  SELECT usage_date,SUM(MAX(0,download_bytes_delta)) AS download_bytes,
    SUM(MAX(0,upload_bytes_delta)) AS upload_bytes,
    MAX(CASE WHEN previous_sampled_at IS NOT NULL
      AND (julianday(sampled_at)-julianday(previous_sampled_at))*86400.0 BETWEEN 1 AND 180
      THEN MAX(0,download_bytes_total-previous_download_bytes_total)*8.0/
        ((julianday(sampled_at)-julianday(previous_sampled_at))*86400.0*1000000.0) END) AS peak_download_mbps,
    MAX(CASE WHEN ip_rank=1 THEN remote_ip END) AS ip_address
  FROM ranked GROUP BY usage_date
)
SELECT daily.usage_date AS date,daily.download_bytes,daily.upload_bytes,
  daily.download_bytes+daily.upload_bytes AS total_bytes,daily.peak_download_mbps,
  (SELECT ROUND(SUM(MAX(0,(julianday(
      CASE WHEN s.ended_at IS NULL OR s.ended_at>datetime(daily.usage_date,'+1 day')
        THEN datetime(daily.usage_date,'+1 day') ELSE s.ended_at END)
    - julianday(CASE WHEN s.started_at<datetime(daily.usage_date)
        THEN datetime(daily.usage_date) ELSE s.started_at END))*86400.0))/3600.0,2)
   FROM network_pppoe_sessions s
   WHERE s.customer_id=? AND s.started_at<datetime(daily.usage_date,'+1 day')
     AND COALESCE(s.ended_at,datetime('now'))>datetime(daily.usage_date)) AS online_hours,
  daily.ip_address
FROM daily ORDER BY daily.usage_date DESC LIMIT 500`).bind(id,from,from,to,to,id).all()),
 safeRows("agentSessions",db.prepare("SELECT id,pppoe_username,caller_id,started_at AS session_start,ended_at AS session_end,duration_seconds AS duration_sec,download_bytes,upload_bytes,remote_ip AS ip_address,last_seen_at,updated_at,status FROM network_pppoe_sessions WHERE customer_id=? AND (? IS NULL OR date(started_at)>=?) AND (? IS NULL OR date(started_at)<=?) ORDER BY started_at DESC LIMIT 500").bind(id,from,from,to,to).all()),
 safeRows("audit",db.prepare("SELECT a.id,a.action,a.changes_json,a.created_at,s.name AS created_by_name FROM customer_audit_logs a LEFT JOIN staff s ON s.id=CAST(json_extract(a.changes_json,'$.created_by_staff_id') AS INTEGER) WHERE a.customer_id=? AND (? IS NULL OR date(a.created_at)>=?) AND (? IS NULL OR date(a.created_at)<=?) ORDER BY a.created_at DESC,a.id DESC LIMIT 500").bind(id,from,from,to,to).all()),
 safeRows("messages",db.prepare("SELECT n.id,n.channel,n.recipient,n.status,n.detail,n.created_at,i.invoice_number FROM invoice_notifications n JOIN invoices i ON i.id=n.invoice_id WHERE i.customer_id=? AND (? IS NULL OR date(n.created_at)>=?) AND (? IS NULL OR date(n.created_at)<=?) ORDER BY n.created_at DESC,n.id DESC LIMIT 500").bind(id,from,from,to,to).all()),
 safeRows("devices",db.prepare("SELECT id,customer_id,device_type,ownership,mac_address,ip_address,hostname,brand,model,serial_number,firmware_version,pppoe_username,router_id,olt_name,pon_port,connection_source,status,last_seen_at,notes,created_at,updated_at FROM customer_network_devices WHERE customer_id=? AND status!='retired' ORDER BY CASE status WHEN 'online' THEN 0 WHEN 'offline' THEN 1 ELSE 2 END,last_seen_at DESC,id DESC").bind(id).all()),
 safeRows("deviceHistory",db.prepare("SELECT h.id,h.event_type,h.old_mac_address,h.new_mac_address,h.snapshot_json,h.source,h.created_at FROM customer_connected_device_history h WHERE h.customer_id=? ORDER BY h.created_at DESC,h.id DESC LIMIT 100").bind(id).all())
 ]);
 // Read-only source diagnostics: router heartbeat, session verification and
 // accounting are independent signals. Do not invent client connectivity from
 // a healthy router or enable disabled collectors without admin consent.
 const monitoringSources:any={
   routerName:null,routerAgentLastSeen:null,routerAgentVersion:null,
   telemetryLinked:false,telemetryLastSeen:null,accountingState:"Not configured",
   lastUsageSample:null,
 };
 const sourceRouterId=Number(customer.mikrotik_router_id||customer.package_mikrotik_router_id||0);
 if(Number.isSafeInteger(sourceRouterId)&&sourceRouterId>0){
  try {
   const router=await db.prepare("SELECT r.name,t.last_seen_at AS agent_last_seen_at,t.agent_version FROM erp_mikrotik_routers r LEFT JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id WHERE r.id=?").bind(sourceRouterId).first<any>();
   if(router){
    monitoringSources.routerName=String(router.name||"Router #"+sourceRouterId);
    monitoringSources.routerAgentLastSeen=router.agent_last_seen_at||null;
    monitoringSources.routerAgentVersion=router.agent_version||null;
   }
  }catch(error){console.error("Customer Monitoring router diagnostic unavailable",error);}
  try {
   const source=await db.prepare("SELECT n.id,n.last_seen_at AS last_seen_at,s.accounting_enabled,s.session_enabled,s.usage_enabled FROM network_ingest_routers n LEFT JOIN btrc_accounting_router_settings s ON s.router_id=n.id WHERE n.mikrotik_router_id=? AND n.is_active=1 ORDER BY n.id ASC LIMIT 2").bind(sourceRouterId).all<any>();
   const rows=source.results||[];
   if(rows.length===1){
    monitoringSources.telemetryLinked=true;
    monitoringSources.telemetryLastSeen=rows[0].last_seen_at||null;
    monitoringSources.accountingState=Number(rows[0].accounting_enabled)===1&&
      (Number(rows[0].session_enabled)===1||Number(rows[0].usage_enabled)===1)?"Enabled":"Disabled or not configured";
   } else if(rows.length>1) monitoringSources.accountingState="Multiple active router mappings — review required";
  }catch(error){monitoringSources.accountingState="Configuration unavailable";console.error("Customer Monitoring accounting diagnostic unavailable",error);}
 }
 try {
  const sample=await db.prepare("SELECT MAX(sampled_at) AS last_sample FROM network_pppoe_usage_samples WHERE customer_id=?").bind(id).first<any>();
  monitoringSources.lastUsageSample=sample?.last_sample||null;
 }catch(error){console.error("Customer Monitoring usage freshness diagnostic unavailable",error);}
 // Merge legacy billing telemetry with Router Agent records by date/session; Router Agent values win only when they represent the same period.
 const usageByDate=new Map<string,any>();
 for(const row of legacyUsage) usageByDate.set(String(row.date),row);
 for(const row of agentUsage) usageByDate.set(String(row.date),row);
 const usage=[...usageByDate.values()].sort((a:any,b:any)=>String(b.date).localeCompare(String(a.date))).slice(0,500);
 const liveTrafficSamples=await safeRows("liveTrafficSamples",db.prepare(`WITH recent AS (
 SELECT id,router_id,session_id,sampled_at,download_bytes_total,upload_bytes_total
 FROM network_pppoe_usage_samples WHERE customer_id=? ORDER BY sampled_at DESC,id DESC LIMIT 120
 ), deltas AS (
 SELECT router_id,session_id,sampled_at,download_bytes_total,upload_bytes_total,
 LAG(sampled_at) OVER(PARTITION BY router_id,session_id ORDER BY sampled_at,id) AS prev_at,
 LAG(download_bytes_total) OVER(PARTITION BY router_id,session_id ORDER BY sampled_at,id) AS prev_down,
 LAG(upload_bytes_total) OVER(PARTITION BY router_id,session_id ORDER BY sampled_at,id) AS prev_up
 FROM recent
 )
 SELECT router_id,session_id,sampled_at,prev_at,
 CASE WHEN (julianday(sampled_at)-julianday(prev_at))*86400 BETWEEN 1 AND 180 AND download_bytes_total>=prev_down THEN (download_bytes_total-prev_down)*8.0/((julianday(sampled_at)-julianday(prev_at))*86400) END AS download_bps,
 CASE WHEN (julianday(sampled_at)-julianday(prev_at))*86400 BETWEEN 1 AND 180 AND upload_bytes_total>=prev_up THEN (upload_bytes_total-prev_up)*8.0/((julianday(sampled_at)-julianday(prev_at))*86400) END AS upload_bps
 FROM deltas ORDER BY sampled_at DESC LIMIT 60`).bind(id).all());
 const sessionsByKey=new Map<string,any>();
 for(const row of legacySessions) sessionsByKey.set(String(row.session_start)+"|"+String(row.ip_address||""),row);
 for(const row of agentSessions) sessionsByKey.set(String(row.session_start)+"|"+String(row.ip_address||""),row);
 const sessions=[...sessionsByKey.values()].sort((a:any,b:any)=>String(b.session_start).localeCompare(String(a.session_start))).slice(0,500);
 // Use the authenticated PPPoE caller MAC as a connected endpoint when no richer inventory record exists.
 const knownDeviceMacs=new Set(devices.map((device:any)=>String(device.mac_address||"").replace(/[^0-9a-f]/gi,"").toUpperCase()).filter(Boolean));
 for(const session of sessions){
  const mac=String(session.caller_id||"").trim();
  const normalizedMac=mac.replace(/[^0-9a-f]/gi,"").toUpperCase();
  if(String(session.status||"").toLowerCase()!=="active"||!normalizedMac||knownDeviceMacs.has(normalizedMac))continue;
  knownDeviceMacs.add(normalizedMac);
  const sessionFresh=freshCustomerObservation(session.last_seen_at)&&customer.connection_status==="online";
  devices.push({id:"pppoe-session-"+String(session.id||normalizedMac),customer_id:id,device_type:"PPPoE endpoint",ownership:"unknown",mac_address:mac,ip_address:session.ip_address||null,hostname:"PPPoE endpoint · "+String(session.pppoe_username||customer.username||""),brand:null,model:null,serial_number:null,firmware_version:null,pppoe_username:session.pppoe_username||customer.username||null,router_id:session.router_id||null,olt_name:null,pon_port:null,connection_source:"MikroTik PPPoE session",status:sessionFresh?"online":"stale / unverified",last_seen_at:session.last_seen_at||session.updated_at||session.session_start,notes:null,created_at:session.session_start,updated_at:session.last_seen_at||session.updated_at||session.session_start});
 }
 // The intended ERP profile is not proof that the RouterOS PPP secret applied
 // it. Show the latest acknowledged value and any profile warning separately.
 const routerAgentState = await db.prepare("SELECT profile_name,service_enabled,last_checked_at FROM customer_mikrotik_agent_state WHERE customer_id=?")
   .bind(id).first<any>().catch(() => null);
 const lastPppoeCommand = await db.prepare("SELECT status,last_error,completed_at FROM mikrotik_agent_commands WHERE customer_id=? ORDER BY id DESC LIMIT 1")
   .bind(id).first<any>().catch(() => null);
 const customData:Record<string,string>=JSON.parse(customer.custom_form_data||"{}");
 const extraRows=Object.keys(customData).length?(await readEntryLayout(db)).fields.filter(f=>f.kind!=="standard" && customData[f.id]!==undefined).map(f=>[f.label,customData[f.id]] as [string,string]):[];
 return {extraRows,customer,invoices,payments,tickets,usage,liveTrafficSamples,sessions,audit,messages,devices,deviceHistory,monitoringSources,routerAgentState,lastPppoeCommand,from,to,rangeValid,nidBackAvailable,nidBackUnavailable,canViewSensitiveDocuments:canViewNid,canToggle: Boolean(staff && (staff.role === "admin" || staff.role === "super_admin" || hasPermission(staff,"customers.update"))), canInternet: Boolean(staff && hasPermission(staff,"customers.update") && hasPermission(staff,"network.mikrotik.manage"))};
}
const money=(v:any)=>"৳"+Number(v||0).toLocaleString("en-BD");
const date=(v:any)=>v?String(v).replace("T"," ").slice(0,19):"—";
function monitoringDate(value:unknown,compact=false):string {
 // A billing/usage calendar date is not a UTC timestamp and must not shift days.
 if(typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value))return value;
 const time=parseTrafficTimestamp(value);
 if(!Number.isFinite(time))return "—";
 return new Date(time).toLocaleString("en-GB",{
  timeZone:"Asia/Dhaka",hour12:false,day:"2-digit",month:"short",year:compact?undefined:"numeric",
  hour:"2-digit",minute:"2-digit",second:"2-digit",
 })+(compact?"":" (Asia/Dhaka)");
}
const safeChanges=(value:any)=>{try{const parsed=JSON.parse(String(value||"{}"));return parsed&&typeof parsed==="object"&&!Array.isArray(parsed)?parsed:{}}catch{return {}};};
// Historical audit entries may contain either {from,to} objects or legacy scalar values.
const auditValue=(value:any,side:"from"|"to")=>{const selected=value!==null&&typeof value==="object"&&!Array.isArray(value)?value[side]:side==="to"?value:undefined;return selected===null||selected===undefined||typeof selected==="string"||typeof selected==="number"||typeof selected==="boolean"?selected:undefined;};
const bytes=(v:any)=>{let n=Number(v||0);if(n<1024)return n+" B";const u=["KB","MB","GB","TB"];let i=0;n/=1024;while(n>=1024&&i<3){n/=1024;i++;}return n.toFixed(2)+" "+u[i];};
const formatDuration=(value:any)=>{let seconds=Math.max(0,Math.floor(Number(value)||0));const days=Math.floor(seconds/86400),hours=Math.floor(seconds%86400/3600),minutes=Math.floor(seconds%3600/60);seconds%=60;if(days)return `${days}d ${hours}h ${minutes}m`;if(hours)return `${hours}h ${minutes}m`;if(minutes)return `${minutes}m ${seconds}s`;return `${seconds}s`;};
const th:any={padding:10,background:"#24465e",color:"#fff",fontSize:11,textAlign:"left",whiteSpace:"nowrap"};
const td:any={padding:10,borderBottom:"1px solid #edf1f5",fontSize:12,verticalAlign:"top"};
function Info({items}:any){const {t}=useUiLanguage();return <div className="cp-info">{items.map(([k,v]:any)=><div key={k}><small>{t(String(k))}</small><b>{v==null||v===""?"—":String(v)}</b></div>)}</div>}
function profileStatus(value:any,t:(source:string)=>string){if(typeof value!=="string")return value;const normalized=value.trim().toLowerCase();return ["active","inactive","pending","paid","unpaid","overdue","online","offline","unknown","completed","failed","cancelled","canceled","partial","disabled","enabled","closed","open","stale","resolved"].includes(normalized)?t(normalized):value}
function Table({headers,rows,empty}:any){const {t}=useUiLanguage();
 if(!rows.length)return <p role="status" style={{margin:"8px 0",padding:10,minWidth:0,maxWidth:"100%",boxSizing:"border-box",whiteSpace:"normal",overflowWrap:"anywhere",fontSize:13,lineHeight:1.5,color:"var(--jos-muted, #64748b)"}}>{t(empty||"No records found.")}</p>;
 return <div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:600,borderCollapse:"collapse"}}><thead><tr>{headers.map((x:string)=><th key={x} style={th}>{t(x)}</th>)}</tr></thead><tbody>{rows.map((r:any)=><tr key={r.id}>{r.cells.map((v:any,i:number)=><td key={i} style={td}>{v==null?"—":headers[i]==="Status"||headers[i]==="Connection Status"?profileStatus(v,t):v}</td>)}</tr>)}</tbody></table></div>;
}
type CustomerTrafficSample={sampled_at:string;prev_at?:string|null;router_id?:number|null;session_id?:string|null;download_bps:number|null;upload_bps:number|null};
type CustomerTrafficState={connection_status?:string;connection_checked_at?:string|null;connection_session_id?:string|null;online_since?:string|null;offline_since?:string|null};

function CustomerTrafficGraph({samples,customer}:{samples:CustomerTrafficSample[];customer:CustomerTrafficState}){
 const {t}=useUiLanguage();
 const series=buildTrafficSeries(samples,{
  timestamp:p=>p.sampled_at,rx:p=>p.download_bps,tx:p=>p.upload_bps,
  identity:p=>JSON.stringify([p.router_id??null,p.session_id??null]),
  maxGapMs:180000,
  adjacent:(previous,current)=>parseTrafficTimestamp(current.prev_at)===parseTrafficTimestamp(previous.sampled_at),
 });
 const status=freshCustomerObservation(customer.connection_checked_at)&&["online","offline"].includes(customer.connection_status||"")?customer.connection_status!:"unknown";
 const latest=series.observations[series.observations.length-1];
 const sessionStart=parseTrafficTimestamp(customer.online_since);
 // A reset/first sample must supersede an older valid rate, including after a reconnect.
 const sessionId=customer.connection_session_id;
 const currentSession=latest&&(!sessionId||sessionId===latest.sample.session_id)&&(Number.isFinite(sessionStart)?parseTrafficTimestamp(latest.sample.prev_at)>=sessionStart:Boolean(sessionId));
 const trafficFresh=status==="online"&&latest&&latest.rx!==null&&latest.tx!==null&&freshCustomerObservation(latest.sample.sampled_at)&&currentSession;
 const high=Math.max(1,...series.points.flatMap(p=>[p.rx,p.tx]));
 const width=780,height=225,pad=55;
 const checkedAt=parseTrafficTimestamp(customer.connection_checked_at);
 const start=series.startTime??0;
 // Extend a confirmed offline chart to its check time without inventing zero-rate samples.
 const end=status==="offline"&&Number.isFinite(checkedAt)?Math.max(series.endTime??start,checkedAt):series.endTime??start;
 const x=(time:number)=>trafficPointX(time,start,end,width,pad);
 const y=(rate:number)=>175-rate/high*145;
 const line=(field:"rx"|"tx")=>series.points.map(p=>(p.segmentStart?"M":"L")+x(p.time).toFixed(2)+","+y(p[field]).toFixed(2)).join(" ");
 const stamp=(value:unknown)=>monitoringDate(value,true);
 const notice=status==="offline"?"Offline — the graph below shows recorded history. No current traffic rate is available.":status==="unknown"?"Current connection status is unverified. The graph below shows recorded history.":trafficFresh?"Recent measured traffic — gaps indicate missing samples or session changes.":"Online — waiting for consecutive samples from the current session.";
 return <div data-erp-style="item:customer-traffic-graph" data-traffic-state={status} style={{padding:12,border:"1px solid var(--line, #dfe5eb)",borderRadius:9,marginBottom:16,background:"var(--surface, #fff)",color:"inherit"}}>
  <div style={{display:"flex",gap:14,alignItems:"center",flexWrap:"wrap",fontSize:12}}>
   <strong>{t("PPPoE Traffic Graph")}</strong>
   <strong data-erp-style="item:customer-traffic-status" style={{border:"1px solid var(--line, #dfe5eb)",borderRadius:12,padding:"3px 9px"}}>{t(status==="online"?"Online":status==="offline"?"Offline":"Unknown")}</strong>
   <span>{t("Download")}: <span data-current-rate="download">{trafficFresh?(latest.rx!/1e6).toFixed(2)+" Mbps":"—"}</span></span>
   <span>{t("Upload")}: <span data-current-rate="upload">{trafficFresh?(latest.tx!/1e6).toFixed(2)+" Mbps":"—"}</span></span>
  </div>
  <p data-erp-style="item:customer-traffic-notice" style={{fontSize:12,lineHeight:1.5,color:"var(--muted, #64748b)",margin:"10px 0"}}>{t(notice)}</p>
  {series.points.length?<svg viewBox={"0 0 "+width+" "+height} role="img" aria-label={t("Recorded subscriber download and upload speeds")} style={{width:"100%",height:"auto",display:"block"}}>
   {[0,0.5,1].map(fraction=><g key={fraction}><line x1={pad} y1={y(high*fraction)} x2={width-pad} y2={y(high*fraction)} stroke="var(--line, #dfe5eb)"/><text x={4} y={y(high*fraction)+4} fill="var(--muted, #64748b)" fontSize={10}>{(high*fraction/1e6).toFixed(2)}</text></g>)}
   <text x={4} y={17} fill="var(--muted, #64748b)" fontSize={10}>Mbps</text>
   <path data-recorded-series="download" d={line("rx")} fill="none" stroke="#0284c7" strokeWidth={2.5}/>
   <path data-recorded-series="upload" d={line("tx")} fill="none" stroke="#8b5cf6" strokeWidth={2.5}/>
   {series.points.map((p,index)=><g key={index}>
    <circle cx={x(p.time)} cy={y(p.rx)} r={2.5} fill="#0284c7"><title>{t("Download")+" "+(p.rx/1e6).toFixed(2)+" Mbps · "+stamp(p.time)}</title></circle>
    <circle cx={x(p.time)} cy={y(p.tx)} r={2.5} fill="#8b5cf6"><title>{t("Upload")+" "+(p.tx/1e6).toFixed(2)+" Mbps · "+stamp(p.time)}</title></circle>
   </g>)}
   <text x={pad} y={height-12} fill="var(--muted, #64748b)" fontSize={10}>{stamp(start)}</text>
   <text x={width-pad} y={height-12} textAnchor="end" fill="var(--muted, #64748b)" fontSize={10}>{stamp(end)}</text>
  </svg>:<p style={{fontSize:12,color:"var(--muted, #64748b)"}}>{t("Waiting for consecutive PPPoE accounting samples.")}</p>}
  <div style={{display:"flex",gap:14,flexWrap:"wrap",fontSize:11,color:"var(--muted, #64748b)"}}>
   <span style={{color:"#0284c7"}}>● {t("Download")}</span><span style={{color:"#8b5cf6"}}>● {t("Upload")}</span>
   <span>{series.points.length} {t("measured intervals")} · {latest?stamp(latest.time):t("No sample")}</span>
   <span>{t("Last Verified Check")}: {stamp(customer.connection_checked_at)} (Asia/Dhaka)</span>
   <span>{trafficFresh?t("Fresh"):t("Historical / stale")}</span>
  </div>
  <p style={{fontSize:11,color:"var(--muted, #64748b)",margin:"8px 0 0"}}>{t("Gaps are not measured zero traffic. Recorded zero values remain visible.")}</p>
 </div>;
}

export default function CustomerProfile(){
   const { t } = useUiLanguage();
const {extraRows,customer:c,invoices,payments,tickets,usage,liveTrafficSamples,sessions,audit,messages,devices,deviceHistory,monitoringSources,routerAgentState,lastPppoeCommand,from,to,rangeValid,nidBackAvailable,nidBackUnavailable,canViewSensitiveDocuments,canToggle,canInternet}=useLoaderData<typeof loader>();
 const revalidator=useRevalidator();
 const navigation=useNavigation();
 const [params,setParams]=useSearchParams();
 const tabs=[["service","Service Information"],["monitoring","Monitoring"],["network","Network & Product Information"],["personal","Personal Information"],["invoices","Generated & Updated Bill/Invoices"],["payments","Received Bill History"],["tickets","Complain History"],["remarks","Remarks History"],["messages","Message History"],["changelog","Customer Change Log"],["statuslog","Customer Enable/Disable Log"],["sales","Product & Service Sales Invoices"]];
 const monitoringTabs=[["monitoring","Overview / Live Traffic"],["usage","Usage & Sessions"],["devices","Connected Devices"]];
 const active=params.get("tab")||"service";
 const monitoringActive=monitoringTabs.some(([key])=>key===active);
 useEffect(()=>{
   if(!monitoringActive)return;
   let stopped=false,inFlight=false;
   let timer:ReturnType<typeof window.setInterval>|undefined;
   const refresh=async()=>{
     if(stopped||document.visibilityState!=="visible"||revalidator.state!=="idle"||navigation.state!=="idle"||inFlight)return;
     inFlight=true;
     try{await revalidator.revalidate();}catch{/* React Router owns loader error presentation. */}
     finally{inFlight=false;}
   };
   const startTimer=()=>{timer=window.setInterval(()=>{void refresh();},30_000);};
   const visibilityChanged=()=>{
     if(timer!==undefined)window.clearInterval(timer);
     timer=undefined;
     if(!stopped&&document.visibilityState==="visible"){startTimer();void refresh();}
   };
   if(document.visibilityState==="visible")startTimer();
   document.addEventListener("visibilitychange",visibilityChanged);
   return()=>{stopped=true;if(timer!==undefined)window.clearInterval(timer);document.removeEventListener("visibilitychange",visibilityChanged);};
 },[active,monitoringActive,c.id,revalidator,navigation.state]);
 const setTab=(k:string)=>setParams(k==="service"?{}:{tab:k});
 const monitoringParams=(tab:string)=>{const next=new URLSearchParams(params);next.set("tab",tab);return next;};
 const info=(items:any)=><Info items={items}/>;
 const section=(name:string,body:any)=><section style={{marginBottom:18}}><h2 className="cp-bar">{t(name)}</h2>{body}</section>;
 const invoiceStatusFilter=params.get("invoice_status")||"all";
 const invoiceSearch=(params.get("invoice_q")||"").trim().toLowerCase();
 const filteredInvoices=invoices.filter((i:any)=>(invoiceStatusFilter==="all"||String(i.status||"").toLowerCase()===invoiceStatusFilter)&&(!invoiceSearch||String(i.invoice_number||"").toLowerCase().includes(invoiceSearch)));
 const invoiceRows=filteredInvoices.map((i:any)=>({id:i.id,cells:[i.invoice_number,money(i.amount),i.status,date(i.issue_date),date(i.due_date),date(i.paid_date)]}));
 const paymentRows=payments.map((p:any)=>({id:p.id,cells:[date(p.payment_date),date(p.created_at),money(p.amount),p.payment_method,p.transaction_id||p.reference,p.invoice_id,p.entry_by_name||t("Not recorded"),p.received_by_name||t("Not recorded"),p.approved_by_name||t("Not recorded"),p.payment_status]}));
 const ticketRows=tickets.map((t:any)=>({id:t.id,cells:[t.ticket_number,t.subject,t.priority,t.status,date(t.created_at),date(t.updated_at)]}));
 const formatPeakMbps=(value:any)=>{if(value==null||value==="")return "—";const n=Number(value);return Number.isFinite(n)?n.toFixed(2):"—";};
 const formatOnlineHours=(value:any)=>{if(value==null||value==="")return "—";const n=Number(value);return Number.isFinite(n)?formatDuration(Math.round(Math.max(0,n)*60)*60):"—";};
 const usageRows=usage.map((u:any)=>({id:u.date,cells:[u.date,bytes(u.download_bytes),bytes(u.upload_bytes),bytes(u.total_bytes),formatPeakMbps(u.peak_download_mbps),formatOnlineHours(u.online_hours),u.ip_address]}));

  // Totals are calculated only from recorded daily rows; missing samples remain unknown.
  const usagePeriodTotals=(()=>{
    const bdNow=new Date(Date.now()+6*3600000);
    const today=bdNow.toISOString().slice(0,10);
    const weekStart=new Date(bdNow.getTime()-6*86400000).toISOString().slice(0,10);
    const month=today.slice(0,7);
    const lastMonth=new Date(Date.UTC(bdNow.getUTCFullYear(),bdNow.getUTCMonth()-1,1)).toISOString().slice(0,7);
    const periods=[{label:"Today",match:(d:string)=>d===today},{label:"Last 7 Days",match:(d:string)=>d>=weekStart&&d<=today},{label:"This Month",match:(d:string)=>d.startsWith(month)},{label:"Last Month",match:(d:string)=>d.startsWith(lastMonth)}];
    return periods.map(period=>{
      const rows=usage.filter((u:any)=>period.match(String(u.date||"")));
      return {label:period.label,days:rows.length,download:rows.reduce((sum:number,u:any)=>sum+Math.max(0,Number(u.download_bytes)||0),0),upload:rows.reduce((sum:number,u:any)=>sum+Math.max(0,Number(u.upload_bytes)||0),0)};
    });
  })();
  const usageSummary=<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(160px,1fr))",gap:10,marginBottom:16}}>{usagePeriodTotals.map(p=><div key={p.label} style={{padding:12,border:"1px solid #dfe5eb",borderRadius:9,background:"#f8fafc"}}><strong style={{fontSize:12}}>{t(p.label)}</strong><div style={{fontSize:17,fontWeight:800,marginTop:8}}>{p.days?bytes(p.download+p.upload):"—"}</div><small style={{display:"block",color:"#64748b",marginTop:4}}>{p.days?`↓ ${bytes(p.download)} · ↑ ${bytes(p.upload)}`:t("No recorded usage")}</small><small style={{color:"#64748b"}}>{p.days} {t("recorded days")}</small></div>)}</div>;

  const trafficGraph=<CustomerTrafficGraph samples={liveTrafficSamples} customer={c}/>;
 const monitoringSessionStatus=(s:any)=>{
  const stored=String(s.status||"unknown").toLowerCase();
  if(stored==="active"||stored==="online"){
   return freshCustomerObservation(s.last_seen_at)&&c.connection_status==="online"?"Active (verified)":"Stale / unverified";
  }
  return s.status||"unknown";
 };
 const monitoringDeviceStatus=(d:any)=>{
  const stored=String(d.status||"unknown").toLowerCase();
  return stored==="online"&&!freshCustomerObservation(d.last_seen_at)?"Stale / unverified":d.status||"Unknown";
 };
 const sessionRows=sessions.map((s:any,i:number)=>({id:i,cells:[monitoringDate(s.session_start),monitoringDate(s.session_end),formatDuration(s.duration_sec),bytes(s.download_bytes),bytes(s.upload_bytes),s.ip_address,monitoringSessionStatus(s)]}));
 const deviceRows=devices.map((d:any)=>({id:d.id,cells:[d.hostname||"—",d.mac_address||"—",d.ip_address||"—",d.device_type||"—",d.ownership||"unknown",d.brand||"—",d.model||"—",d.serial_number||"—",d.pppoe_username||"—",monitoringDeviceStatus(d),d.connection_source||"—",monitoringDate(d.last_seen_at)]}));
 const deviceHistoryRows=deviceHistory.map((h:any)=>({id:h.id,cells:[monitoringDate(h.created_at),h.event_type,h.old_mac_address,h.new_mac_address,h.source]}));
 return <main className="customer-profile"><style>{`
 .customer-profile{max-width:1280px;margin:auto;color:#243448;min-width:0}.cp-layout{display:grid;grid-template-columns:225px minmax(0,1fr);gap:15px;align-items:start}.cp-side,.cp-main{background:white;border:1px solid #dfe5eb;border-radius:9px;overflow:hidden}.cp-cover{height:70px;background:#21465e}.cp-avatar{width:92px;height:92px;border-radius:50%;border:5px solid white;background:#e3e9ee;color:#21465e;display:grid;place-items:center;font-size:30px;font-weight:800;margin:-43px auto 10px;position:relative}.cp-name{text-align:center;font-size:18px;margin:0 8px 12px}.cp-summary{padding:0 13px 14px}.cp-summary div{display:flex;justify-content:space-between;gap:8px;padding:8px 0;border-bottom:1px solid #edf1f5;font-size:11px}.cp-summary b{text-align:right;overflow-wrap:anywhere}.cp-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin-top:12px}.cp-summary .cp-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));width:100%;justify-content:stretch;align-items:stretch}.cp-actions a{background:#21465e;color:white;text-align:center;padding:10px 5px;border-radius:5px;font-size:11px;font-weight:700;min-width:0;overflow-wrap:anywhere}.cp-tabs{display:flex;flex-wrap:wrap;gap:0 17px;padding:12px 15px 0;border-bottom:1px solid #e5eaf0}.cp-tabs a{font-size:11px;color:#64748b;padding:9px 0;border-bottom:2px solid transparent}.cp-tabs a.active{color:#21465e;border-color:#159cc1;font-weight:800}.cp-content{padding:15px}.cp-bar{background:#21465e;color:white;border-radius:7px;padding:9px 12px;font-size:12px;margin:0 0 12px}.cp-info{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));border:1px solid #edf1f5}.cp-info>div{display:flex;justify-content:space-between;gap:10px;padding:11px;background:#f6f8fa;border-bottom:1px solid white;font-size:11px}.cp-info>div:nth-child(4n+2),.cp-info>div:nth-child(4n+3){background:#e9eef2}.cp-info small{color:#536273}.cp-info b{text-align:right;overflow-wrap:anywhere;font-weight:600}.cp-muted{font-size:11px;color:#64748b;line-height:1.5}
 .cp-monitoring-nav{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;min-width:0;margin:0 0 16px}
 .cp-monitoring-nav a{display:flex;align-items:center;justify-content:center;box-sizing:border-box;min-width:0;min-height:44px;padding:10px 12px;border:1px solid var(--jos-line,#ded7e1);border-radius:8px;background:var(--jos-paper,#fff);color:var(--jos-ink,#292334);font-size:13px;font-weight:700;line-height:1.4;text-align:center;text-decoration:none;white-space:normal;overflow-wrap:anywhere}
 .cp-monitoring-nav a:hover{background:var(--jos-nav-active,#f0e2ef);color:var(--jos-nav-current,#632567)}
 .cp-monitoring-nav a[aria-current="page"]{background:var(--jos-nav-active,#f0e2ef);color:var(--jos-nav-current,#632567);border-color:var(--jos-plum,#8c258e);box-shadow:inset 0 -2px var(--jos-plum,#8c258e)}
 .cp-monitoring-nav a:focus-visible{outline:2px solid var(--jos-cyan,#0098d2);outline-offset:2px}
 @media(max-width:1100px){
  .customer-profile .cp-layout{grid-template-columns:minmax(0,1fr)!important;gap:12px}
  .customer-profile .cp-side{display:block;width:100%;min-width:0}
  .customer-profile .cp-cover{display:block;height:48px}
  .customer-profile .cp-avatar{width:68px;height:68px;margin:-32px auto 8px;font-size:23px}
  .customer-profile .cp-name{text-align:center;margin:0 8px 10px;font-size:17px}
  .customer-profile .cp-summary{padding:0 12px 12px}
  .customer-profile .cp-summary>div:not(.cp-actions){display:flex;justify-content:space-between;gap:12px}
  .customer-profile .cp-actions{display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:7px;width:100%;margin-top:12px}
  .customer-profile .cp-actions a{display:flex;align-items:center;justify-content:center;min-height:42px;padding:8px 5px;font-size:11px;white-space:normal;overflow-wrap:anywhere}
  .customer-profile .cp-main{width:100%;min-width:0}
  .customer-profile .cp-tabs{display:flex;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;gap:0 18px;padding:8px 12px 0;white-space:nowrap;scrollbar-width:thin;-webkit-overflow-scrolling:touch}
  .customer-profile .cp-tabs a{flex:0 0 auto;white-space:nowrap;padding:11px 0}
  .customer-profile .cp-content{padding:12px;min-width:0}
  .customer-profile .cp-info{grid-template-columns:repeat(2,minmax(0,1fr))}
 }
 @media(max-width:600px){
  .customer-profile .cp-monitoring-nav{grid-template-columns:repeat(2,minmax(0,1fr))}
  .customer-profile .cp-monitoring-nav a:first-child{grid-column:1 / -1}
  .customer-profile .cp-info{grid-template-columns:minmax(0,1fr)}
  .customer-profile .cp-info>div{min-width:0;gap:8px}
  .customer-profile .cp-info small{max-width:48%;overflow-wrap:anywhere}
  .customer-profile .cp-info b{max-width:52%;overflow-wrap:anywhere}
  .customer-profile .cp-bar{font-size:12px}
  .customer-profile .cp-content{padding:10px}
  .customer-profile .cp-actions{grid-template-columns:repeat(2,minmax(0,1fr))!important}
 }
 @media(min-width:1101px){.customer-profile .cp-layout{grid-template-columns:225px minmax(0,1fr)}}

 `}</style>
 <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",marginBottom:12}}><div><Link to="/customers" style={{fontSize:12,color:"#2563eb"}}>{t("← Client List")}</Link><div className="cp-muted">{t("Client > Client List > Profile")}</div></div><Link to={`/customers/${c.id}/edit`} style={{background:"#21465e",color:"#fff",padding:"9px 12px",borderRadius:6,fontSize:11,fontWeight:700}}>{t("Edit Customer")}</Link></div>
 <div className="cp-layout"><aside className="cp-side"><div className="cp-cover"/><div className="cp-avatar">{String(c.name||"C").trim().split(/\\s+/).slice(0,2).map((x:string)=>x[0]).join("").toUpperCase()}</div><div><h1 className="cp-name">{c.name}</h1><div className="cp-summary"><div><span>{t("Customer Code")}</span><b>{c.client_code||"—"}</b></div><div><span>{t("Client ID / PPPoE")}</span><b>{c.username||"—"}</b></div><div><span>{t("Billing Status")}</span><b>{c.billing_status?profileStatus(String(c.billing_status),t):"—"}</b></div><div><span>{t("Client Status")}</span><b>{c.status?profileStatus(String(c.status),t):"—"} <CustomerStatusToggle id={Number(c.id)} status={c.status} allowed={canToggle}/></b></div>{canInternet?<div><span>{t("Internet ON/OFF")}</span><CustomerConnectionControl customerId={Number(c.id)} observedStatus={c.connection_status}/><ConnectionDuration status={c.connection_status} since={c.connection_status==="online"?c.online_since:c.offline_since}/></div>:null}<div><span>{t("Creation Date")}</span><b>{date(c.created_at)}</b></div><div className="cp-actions"><a href={`tel:${encodeURIComponent(c.phone||"")}`}>{t("Call")}</a><a href={`sms:${encodeURIComponent(c.phone||"")}`}>{t("Send SMS")}</a><Link to="/billing">{t("Invoice Management")}</Link><Link to="/billing/list">{t("Billing List")}</Link><Link to="/support">{t("Support Tickets")}</Link><Link to="/customers">{t("Client List")}</Link></div></div></div></aside>
 <section className="cp-main"><nav className="cp-tabs" aria-label={t("Client Profile")}>{tabs.map(([k,label])=>{const current=k==="monitoring"?monitoringActive:active===k;return <a key={k} href={k==="service"?"?":"?tab="+k} className={current?"active":""} aria-current={current?"page":undefined} data-menu-key={k==="monitoring"?"customer-profile-monitoring":undefined} data-erp-style={k==="monitoring"?"item:customer-profile-monitoring":undefined} onClick={e=>{e.preventDefault();setTab(k);}}>{t(label)}</a>;})}</nav><div className="cp-content">
 {monitoringActive&&<div data-erp-style="item:customer-profile-monitoring-navigation">
  <div className="cp-premium-head"><div><h2>{t("Network Monitoring")}</h2><p>{t("Verified current PPPoE state and historical sessions, usage, devices and location")}</p></div><button type="button" data-menu-key="customer-monitoring-refresh" data-erp-style="item:customer-monitoring-refresh" onClick={()=>revalidator.revalidate()} disabled={revalidator.state!=="idle"} style={{padding:"9px 12px",border:"1px solid var(--jos-line, #d4ddf5)",borderRadius:8,background:"var(--jos-paper, #fff)",color:"var(--jos-action, #193c70)",fontWeight:700,cursor:"pointer"}}>{revalidator.state==="idle"?t("Refresh Monitoring"):t("Refreshing…")}</button></div>
  <nav className="cp-monitoring-nav" aria-label={t("Monitoring")}>{monitoringTabs.map(([key,label])=><a key={key} href={"?"+monitoringParams(key)} aria-current={active===key?"page":undefined} data-menu-key={"customer-monitoring-"+key} data-erp-style={"item:customer-monitoring-"+key} onClick={e=>{e.preventDefault();setParams(monitoringParams(key));}}>{t(label)}</a>)}</nav>
 </div>}
 {active==="service"&&<>{section("Internet Service Information",info([["Package",c.package_name],["Client Profile",c.client_profile],["MikroTik / RADIUS Profile",c.mikrotik_profile],["Last Router-Verified Profile",routerAgentState?.profile_name],["Last Router ACK",date(routerAgentState?.last_checked_at)],["PPPoE Command Status",lastPppoeCommand?.status==="completed"?(lastPppoeCommand.last_error?t("Applied with warning"):t("Router acknowledged")):lastPppoeCommand?.status?profileStatus(String(lastPppoeCommand.status),t):"—"],["PPPoE Sync Warning",lastPppoeCommand?.last_error||"—"],["Joining Date",date(c.connection_date)],["Client Type",c.client_type],["Billing Start Month",c.billing_start_month],["Username / IP",c.username],["Expire Date",c.expire_date],["Monthly Bill",money(c.monthly_bill)],["Balance Due",money(c.balance)],["Reference By",c.reference_by],["Connection Setup By",c.connected_by],["Assigned To Employees",c.assigned_to],["Server",c.server_name],["Protocol",c.protocol_type],["Connection Type",c.connection_type]]))}{section("Installation Charge Information",<p className="cp-muted">{t("Installation-charge fields are not currently available in the customer database. No amounts are assumed.")}</p>)}</>}
 {active==="devices"&&<>{section("Connected Devices",<><p className="cp-muted">{t("Show only information from MikroTik/OLT integrations or approved inventory sources. Leave unknown details blank. If ownership is unknown, show Unknown; do not infer Company or Customer ownership.")}</p><Table headers={["Device Name","Device MAC Address","IP Address","Device Type","Ownership","Brand/Vendor","Model","Serial Number","PPPoE Username","Connection Status","Source","Last Seen"]} rows={deviceRows} empty="No verified connected device has been discovered yet. Device data will appear when PPPoE/DHCP/ARP or OLT discovery integration is enabled."/></>)}{section("Device Change History",<Table headers={["Date","Event","Previous MAC","Current MAC","Source"]} rows={deviceHistoryRows} empty="No device history is recorded. History appears after a new device is discovered or changed."/>)}<p className="cp-muted">{t("Live Router/OLT discovery agent/API integration and device ownership assignment must be enabled separately.")}</p></>}
 {active==="network"&&<>{section("Network & Product Information",info([["Zone",c.zone_name],["Sub Zone",c.sub_zone_name],["Box",c.box_name],["Server",c.server_name],["Protocol",c.protocol_type],["Connection",c.connection_type],["Device Type",c.device_type],["Vendor",c.vendor],["Device Serial",c.device_serial],["Fiber Code",c.fiber_code],["Core Number",c.core_number],["Core Color",c.core_color],["Cable Requirement (m)",c.cable_requirement_m],["Latitude",c.latitude],["Longitude",c.longitude]]))}<p className="cp-muted">{t("Live ONU/MikroTik status will appear after the router and OLT integrations are connected.")}</p></>}
 {active==="personal" && extraRows.length>0 && section("Custom fields",info(extraRows))}
 {active==="personal"&&<>{section("Personal Information",info([["Name",c.name],["Phone",c.phone],["Mobile",c.mobile_number],["Email",c.email],["Gender",c.gender],["Date of Birth",c.date_of_birth],["NID",c.nid_number],["Registration Form",c.registration_form_no],["Occupation",c.occupation],["Father",c.father_name],["Mother",c.mother_name],["District",c.district],["Upazila",c.upazila],["Present Address",c.present_address||c.address],["Permanent Address",c.permanent_address],["Road",c.road_number],["House",c.house_number],["Special Note",c.special_note]]))}{section("Customer Documents",<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:14}}>{([["photo","Customer Photo",Boolean(c.customer_photo_key)],["nid","NID Front",Boolean(c.nid_photo_key)],["nid-back","NID Back",nidBackAvailable]] as const).map(([kind,label,key])=><div key={kind}><strong style={{display:"block",marginBottom:8}}>{label}</strong>{kind!=="photo"&&!canViewSensitiveDocuments?<p className="cp-muted">{t("NID view permission required.")}</p>:kind==="nid-back"&&nidBackUnavailable?<p className="cp-muted">{t("Saved back image status is unavailable. Try again later.")}</p>:key?<a href={`/api/customer-documents/${c.id}/${kind}`} target="_blank" rel="noopener noreferrer"><img src={`/api/customer-documents/${c.id}/${kind}`} alt={label} loading="lazy" style={{width:"100%",maxWidth:260,maxHeight:260,objectFit:"contain",border:"1px solid #dfe5eb",borderRadius:8}}/></a>:<p className="cp-muted">Not uploaded.</p>}</div>)}</div>)}</>}
 {["invoices","payments","tickets","remarks","messages","changelog","statuslog","sales","usage","monitoring"].includes(active)&&<form method="get" style={{display:"flex",flexWrap:"wrap",alignItems:"end",gap:10,marginBottom:16,padding:12,background:"#f4f7fb",borderRadius:8}}>
 <input type="hidden" name="tab" value={active}/>
 {active==="invoices"&&<><input type="hidden" name="invoice_status" value={invoiceStatusFilter}/><input type="hidden" name="invoice_q" value={params.get("invoice_q")||""}/></>}
 <label>{t("From Date")} <input type="date" name="from" defaultValue={from||""}/></label>
 <label>{t("To Date")} <input type="date" name="to" defaultValue={to||""}/></label>
 <button type="submit">{t("Filter Dates")}</button><Link to={`/customers/${c.id}?tab=${active}`}>{t("Clear Dates")}</Link>
 {!rangeValid&&<span role="alert">{t("Start date must not be after end date.")}</span>}
 {["remarks","sales"].includes(active)&&<small>{t("Historical records are not yet available for this tab; dates will apply when its data source is connected.")}</small>}
 </form>}
 {active==="invoices"&&<><div className="cp-premium-head"><div><h2>{t("▣ Billing & Invoice Management")}</h2><p>{t("Client billing, invoice, package and payment management")}</p></div><div className="cp-premium-stats"><div className="cp-premium-stat">{t("Monthly Bill")}<strong>{money(c.monthly_bill)}</strong></div><div className="cp-premium-stat">{t("Invoices Loaded")}<strong>{invoices.length}</strong></div><div className="cp-premium-stat">{t("Payments Loaded")}<strong>{payments.length}</strong></div><div className="cp-premium-stat">{t("Client Status")}<strong>{c.billing_status?profileStatus(String(c.billing_status),t):"—"}</strong></div></div></div><div className="cp-premium-actions"><Link to={`/billing?customer_id=${c.id}`}>＋ {t("Generate Manual Invoice")}</Link><Link to={`/billing/collections?customer_id=${c.id}`}>＋ {t("Receive Bill")}</Link><span className="cp-not-ready" title={t("Invoice changes require server-side permission and audit controls")}>✎ {t("Edit Invoice")} · {t("Coming Soon")}</span><Link to={`/customers/${c.id}/edit`}>⇄ {t("Change Package / Client")}</Link><Link to="/billing/collections">▤ {t("Payment Collections")}</Link><span className="cp-not-ready" title={t("Financial adjustments are not enabled until authorization is implemented")}>⚖ {t("Adjustment")} · {t("Coming Soon")}</span></div></>}
 {active==="invoices"&&section("Generated & Updated Bill / Invoices",<><div className="cp-invoice-filter"><label htmlFor="cp-invoice-status">{t("Invoice status")}</label><select id="cp-invoice-status" value={invoiceStatusFilter} onChange={e=>{const next=new URLSearchParams(params);if(e.target.value==="all")next.delete("invoice_status");else next.set("invoice_status",e.target.value);setParams(next);}}><option value="all">{t("All statuses")}</option>{Array.from(new Set(invoices.map((i:any)=>String(i.status||"unknown").toLowerCase()))).sort().map(status=><option key={status} value={status}>{profileStatus(status,t)}</option>)}</select><form method="get" className="cp-invoice-search"><input type="hidden" name="tab" value="invoices"/><input type="hidden" name="from" value={from||""}/><input type="hidden" name="to" value={to||""}/>{invoiceStatusFilter!=="all"&&<input type="hidden" name="invoice_status" value={invoiceStatusFilter}/>}<input name="invoice_q" type="search" aria-label={t("Search invoice number")} placeholder={t("Search invoice number")} defaultValue={params.get("invoice_q")||""}/><button type="submit">{t("Search")}</button>{invoiceSearch&&<Link to={`/customers/${c.id}?tab=invoices${invoiceStatusFilter!=="all"?`&invoice_status=${encodeURIComponent(invoiceStatusFilter)}`:""}`}>{t("Clear")}</Link>}</form><span>{filteredInvoices.length} / {invoices.length} {t("loaded invoices")}</span></div><Table headers={["Invoice","Amount","Status","Issue Date","Due Date","Paid Date"]} rows={invoiceRows}/></>)}
 {active==="payments"&&section("Received Bill History",<Table headers={["Payment Date","Entry Time","Amount","Method","Transaction ID","Invoice ID","Entry By","Received By","Approved By","Status"]} rows={paymentRows}/>)}
 {active==="tickets"&&section("Complain History",<Table headers={["Ticket","Subject","Priority","Status","Created","Updated"]} rows={ticketRows}/>)}
 {active==="usage"&&<>{section("Recorded Traffic Usage",usageSummary)}{section("Daily Data Usage",<Table headers={["Date","Download","Upload","Total","Peak Mbps","Online Hours","IP"]} rows={usageRows} empty="No usage telemetry recorded for this customer."/>)}{section("Session History",<Table headers={["Start","End","Duration","Download","Upload","IP","Status"]} rows={sessionRows} empty="No MikroTik/RADIUS session history available."/>)}</>}
 {active==="monitoring"&&<>
  {section("Live Client Traffic",trafficGraph)}{section("Recorded Traffic Usage",usageSummary)}{section("Monitoring Summary",info([["PPPoE Username",c.username],["Current PPPoE Status",c.connection_status==="online"?t("Online (recent Router Agent observation)"):c.connection_status==="offline"?t("Offline (recent Router Agent observation)"):t("Unknown — no fresh verified session observation")],["Last Verified Check",monitoringDate(c.connection_checked_at)],["Package",c.package_name],["Speed (Mbps)",c.speed_mbps],["Latest Recorded Session",sessions.length?monitoringDate(sessions[0].session_start):t("No session data")],["Latest Usage Date",usage.length?usage[0].date:t("No usage data")],["Device Records (may be historical)",devices.length],["Latitude",c.latitude],["Longitude",c.longitude]]))}
  {(c.connection_status==="online"||c.connection_status==="offline")&&<div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",padding:"10px 12px",marginBottom:14,border:"1px solid #dce6ef",borderRadius:8,background:"#f8fbff"}}><strong style={{fontSize:12}}>{t("Verified")} {profileStatus(c.connection_status,t)} {t("Duration")}</strong><ConnectionDuration status={c.connection_status} since={c.connection_status==="online"?c.online_since:c.offline_since}/><small style={{color:"#64748b"}}>{(c.connection_status==="online"?c.online_since:c.offline_since)?t("Router Agent observation — duration begins at first verified transition"):t("Awaiting the first verified transition timestamp")}</small></div>}
  <p className="cp-muted">{t("Internet ON/Synced is the requested service configuration, not proof of a live PPPoE connection. Current online/offline status needs a Router Agent observation from the last 5 minutes. Older usage, session and device records are historical; no live speed or session uptime is inferred from them.")}</p>
  {section("Monitoring Data Sources",info([
    ["Mapped Router",monitoringSources.routerName||t("Not mapped / unavailable")],
    ["Router Agent",!monitoringSources.routerAgentLastSeen?t("No authenticated poll recorded"):freshCustomerObservation(monitoringSources.routerAgentLastSeen)?t("Online — heartbeat received"):t("Stale — no recent heartbeat")],
    ["Router Agent Last Poll",monitoringDate(monitoringSources.routerAgentLastSeen)],
    ["Router Agent Version",monitoringSources.routerAgentVersion||"—"],
    ["HTTPS Telemetry",!monitoringSources.telemetryLinked?t("Not linked"):freshCustomerObservation(monitoringSources.telemetryLastSeen)?t("Receiving recent samples"):t("Stale — no recent samples")],
    ["PPPoE Accounting Settings",monitoringSources.accountingState],
    ["Latest PPPoE Usage Sample",monitoringDate(monitoringSources.lastUsageSample)],
    ["OLT Optical", t("Separate verified read-only LAN SNMP collector required")],
   ]))}
  <p className="cp-muted">{t("Router Agent Online means the router authenticated with ERP; it does not confirm this customer’s active session or usage. If accounting is disabled or optional D1 tables are missing, no new usage is claimed. Never rotate a working token to refresh this view.")}</p>
  {section("Customer Location",<>{info([["Latitude",c.latitude],["Longitude",c.longitude]])}{Number.isFinite(Number(c.latitude))&&Number.isFinite(Number(c.longitude))&&c.latitude!=null&&c.longitude!=null&&Math.abs(Number(c.latitude))<=90&&Math.abs(Number(c.longitude))<=180?<p><a href={`https://www.openstreetmap.org/?mlat=${encodeURIComponent(String(c.latitude))}&mlon=${encodeURIComponent(String(c.longitude))}#map=16/${encodeURIComponent(String(c.latitude))}/${encodeURIComponent(String(c.longitude))}`} target="_blank" rel="noopener noreferrer">{t("View saved customer pin on map")}</a></p>:<p className="cp-muted">{t("Customer GPS location has not been saved.")}</p>}</>)}
 </>}
 {active==="remarks"&&section("Remarks History",<>{info([["Current Customer Remark",c.special_note||t("No remark recorded")]])}<p className="cp-muted">{t("Historical remarks are not stored in a dedicated customer-remarks table yet. This view does not invent historical entries.")}</p></>)}
 {active==="messages"&&section("Message History",<Table headers={["Date","Channel","Recipient","Status","Invoice","Details"]} rows={messages.map((m:any)=>({id:m.id,cells:[date(m.created_at),m.channel,m.recipient,m.status,m.invoice_number,m.detail]}))} empty="No SMS or email delivery records found."/>) }
  {active==="changelog"&&section("Customer Change Log",<Table headers={["Date","Action","Details"]} rows={(audit.some((a:any)=>a.action==="customer_created")?audit:[{id:"customer-created-fallback",action:"customer_created",created_at:c.created_at,changes_json:"{}"},...audit]).map((a:any)=>{const details=safeChanges(a.changes_json);const created=a.action==="customer_created";const description=created?`${t("Created by")}: ${a.created_by_name||`${t("Staff ID")} ${details.created_by_staff_id??"—"}`} (${profileStatus(details.created_by_role||"staff",t)})`:Object.entries(details).filter(([k])=>!["created_by_staff_id","created_by_role"].includes(k)).map(([k,v]:any)=>`${["status","billing_status"].includes(k)?t(k==="status"?"Client Status":"Billing Status"):k}: ${["status","billing_status"].includes(k)?profileStatus(auditValue(v,"from"),t):auditValue(v,"from")??"—"} → ${["status","billing_status"].includes(k)?profileStatus(auditValue(v,"to"),t):auditValue(v,"to")??"—"}`).join("; ");return {id:a.id,cells:[date(a.created_at),created?t("Customer Created"):a.action,description||"—"]};})} empty="No customer creation or change records found."/>) }
 {active==="statuslog"&&section("Customer Enable/Disable Log",<Table headers={["Date","Status Change"]} rows={audit.filter((a:any)=>{const changes=safeChanges(a.changes_json);return Object.keys(changes).some(k=>["status","billing_status"].includes(k));}).map((a:any)=>({id:a.id,cells:[date(a.created_at),Object.entries(safeChanges(a.changes_json)).filter(([k])=>["status","billing_status"].includes(k)).map(([k,v]:any)=>`${t(k==="status"?"Client Status":"Billing Status")}: ${profileStatus(auditValue(v,"from"),t)??"—"} → ${profileStatus(auditValue(v,"to"),t)??"—"}`).join("; ")]}))} empty="No customer enable/disable changes recorded."/>) }
 {active==="sales"&&section("Product & Service Sales Invoices",<p className="cp-muted">{t("A separate product/service sales invoice source is not yet available in the database. Billing invoices appear in the Generated & Updated Bill/Invoices tab and are not duplicated here.")}</p>)}
 </div></section></div></main>;
}


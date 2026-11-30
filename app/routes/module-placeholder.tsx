import { isSmsModuleEnabled, SMS_MODULE_SETTING, renderSmsTemplate, SMS_GATEWAY_PRESETS, smsGatewayCredentialFields, type SmsGatewayProvider } from "../lib/sms";
import { smsGatewayConfigured, type SmsVaultContext } from "../lib/sms-vault.server";
import {CollectionPresetField,RouterCollectionSettings} from "../components/RouterCollectionSettings";
import OracleSetupCard from "../components/OracleSetupCard";
import { NetworkLocationFields, type NetworkLocationOptions } from "../components/NetworkLocationFields";
import { listTelemetryRegistrations, type TelemetryRegistration } from "../lib/mikrotik-telemetry-registrations.server";
import {RouterFailoverSettings} from "../components/RouterFailoverSettings";
import { useUiLanguage } from "../lib/use-ui-language";
import MikrotikPppoeAgentSetup, { type RegistrationRequest } from "../components/MikrotikPppoeAgentSetup";
import { buildMikrotikRouterAgentInstaller } from "../lib/mikrotik-router-agent-installer";
import type {FrozenV7PreviewData,FrozenV7PreviewEnv} from "../lib/mikrotik-v7-preview.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Form, redirect, useLoaderData, useParams, useRevalidator } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

type RouterRow = { id: number; name: string; host: string; port: number; username: string; protocol_version: string; timeout_seconds: number; routeros_version: string | null; board_name: string | null; last_test_at: string | null; last_test_status: string; last_test_message: string | null; api_ssl_configured?:number; telemetry_router_id:number|null; telemetry_last_seen_at:string|null; telemetry_online:number; connection_mode?:string; router_agent_last_seen_at?:string|null; router_agent_version?:string|null; router_agent_online?:number; ui_hidden?:number; is_active: number; branch_id:number|null; pop_id:number|null; branch_name?:string|null; pop_name?:string|null };
type DeviceScope=NetworkLocationOptions;
type InventoryDevice={id:number;device_type:string;name:string;vendor:string|null;model:string|null;management_host:string|null;management_port:number|null;pon_port_count:number;last_seen?:string|null;serial_number:string|null;branch_name:string|null;pop_name:string|null;status:string;branch_id:number|null;pop_id:number|null;notes?:string|null};
const inventoryBrandOptions=["VSOL","BDCOM","C-Data","Huawei","ZTE","FiberHome","TP-Link","Cisco","Generic","Other"];

function UniversalOltPowerParser({devices,canManage}:{devices:InventoryDevice[];canManage:boolean}){
 const [olt,setOlt]=useState(""),[notice,setNotice]=useState("");
 const [raw,setRaw]=useState(""),[rows,setRows]=useState<Array<{mac_address:string|null;rx_power_dbm:number;status:string;source_line:number;context:string}>>([]),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const parse=async(apply=false)=>{setBusy(true);setError("");setNotice("");try{const r=await fetch("/api/universal-olt?action=parse_olt_power",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({raw_output:raw,apply,olt_device_id:olt})});const j=await r.json() as {success:boolean;error?:string;readings:typeof rows;updated:number;count:number};if(!r.ok||!j.success)throw new Error(j.error||"Could not parse optical power output");setRows(j.readings||[]);setNotice(apply?"Updated ONU readings · "+j.updated:"Matched readings · "+j.count);}catch(e){setError(e instanceof Error?e.message:"Parse failed");}finally{setBusy(false);}};
 return <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,display:"grid",gap:10}}><h2 style={{fontSize:17,margin:0,color:"#18364d"}}>Universal OLT Optical Power Parser</h2><p style={{fontSize:12,color:"#64748b",margin:0}}>Paste OLT output with a MAC and receive power. Preview the readings, then select their source OLT to save matching ONUs.</p><textarea value={raw} onChange={e=>{setRaw(e.target.value);setRows([]);setNotice("");}} rows={5} maxLength={200000} placeholder="Paste VSOL / BDCOM / C-Data / Huawei / ZTE / FiberHome / Cisco output" style={{width:"100%",boxSizing:"border-box",border:"1px solid #cbd5e1",borderRadius:8,padding:10,fontFamily:"monospace",fontSize:12}}/><div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}><button type="button" disabled={busy||!raw.trim()} onClick={()=>void parse()} style={{padding:"9px 14px",border:0,borderRadius:8,background:"#155e75",color:"white",fontWeight:700}}>{busy?"Parsing…":"Parse optical power"}</button><span style={{fontSize:12,color:"#64748b"}}>Below −27 dBm: High Loss · −30 dBm or lower: Fiber LOS</span>{canManage&&rows.length>0&&<><label>Source OLT <select value={olt} onChange={e=>setOlt(e.target.value)}><option value="">Select an OLT</option>{devices.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label><button type="button" disabled={!olt||busy||rows.length>100} onClick={()=>void parse(true)}>Save matching readings</button></>}{notice&&<span role="status">{notice}</span>}{error&&<span role="alert" style={{color:"#b42318",fontSize:12}}>{error}</span>}</div>{rows.length>0&&<div style={{maxHeight:260,overflow:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12}}><thead><tr><th style={{textAlign:"left",padding:7}}>MAC</th><th style={{textAlign:"left",padding:7}}>RX dBm</th><th style={{textAlign:"left",padding:7}}>State</th><th style={{textAlign:"left",padding:7}}>Source</th></tr></thead><tbody>{rows.map((row,i)=><tr key={`${row.source_line}-${i}`} style={{background:row.status==="fiber_los"?"#fee2e2":row.status==="high_loss_warning"?"#fef3c7":"#f0fdf4"}}><td style={{padding:7}}>{row.mac_address||"—"}</td><td style={{padding:7}}>{row.rx_power_dbm.toFixed(2)}</td><td style={{padding:7,fontWeight:700}}>{row.status==="fiber_los"?"Fiber LOS":row.status==="high_loss_warning"?"High Loss Warning":"Online"}</td><td style={{padding:7}}>Line {row.source_line}</td></tr>)}</tbody></table></div>}</section>;
}


type SmsUiEnv=AuthEnv & {SMS_VAULT_ROOT_KEY?:string;SMS_APPROVED_ENDPOINTS_JSON?:string;SMS_VAULT_LIVE_ENABLED?:string};
function smsUiContext(env:SmsUiEnv):SmsVaultContext|null{
 if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB||!/^[a-f0-9]{64}$/i.test(env.SMS_VAULT_ROOT_KEY||""))return null;
 try{
  const raw:unknown=JSON.parse(env.SMS_APPROVED_ENDPOINTS_JSON||"{}");
  if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
  const approvedEndpoints:Partial<Record<SmsGatewayProvider,string>>={};
  for(const key of Object.keys(SMS_GATEWAY_PRESETS) as SmsGatewayProvider[]){
   const v=(raw as Record<string,unknown>)[key];if(typeof v==="string")approvedEndpoints[key]=v;
  }
  return {db:env.DB,tenantId:"owner_standalone",rootSecret:env.SMS_VAULT_ROOT_KEY!,approvedEndpoints};
 }catch{return null;}
}

export async function loader({ context, params, request }: LoaderFunctionArgs) {
 const env=context.cloudflare.env as AuthEnv,db=env.DB;
 const session=await getStaffSession(env,request);
 if(!session)throw new Response("Unauthorized",{status:401});
 const isAdmin=session.role==="admin"||session.role==="super_admin";
 if(params.module==="settings"||params.module==="sms"){
 const enabled=await isSmsModuleEnabled(db),canManageSms=isAdmin&&hasPermission(session,"roles.manage");
 if(params.module==="sms"&&(!enabled||!canManageSms))throw redirect("/modules/settings");
 const ctx=params.module==="sms"?smsUiContext(env as SmsUiEnv):null;
 const smsProviders=ctx?await Promise.all((Object.keys(SMS_GATEWAY_PRESETS) as SmsGatewayProvider[]).map(async provider=>({provider,configured:await smsGatewayConfigured(ctx,provider),approved:Boolean(ctx.approvedEndpoints[provider])}))):[];
 return {routers:[] as RouterRow[],smsModuleEnabled:enabled,canManageSms,smsProviders,smsVaultAvailable:Boolean(ctx),smsLiveEnabled:Boolean(ctx&&(env as SmsUiEnv).SMS_VAULT_LIVE_ENABLED==="1")};
 }
 if(params.module==="mikrotik"||params.module==="olts"||params.module==="switches"){
  // Scoped data read errors must not masquerade as an empty inventory or
  // grant write access while Branch/POP scope information is unavailable.
  const [branchRead,popRead]=await Promise.allSettled([
   Promise.resolve().then(()=>db.prepare("SELECT id,name,branch_code,?1 AS can_unassign,CASE WHEN ?1=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=?2 AND s.branch_id=b.id AND s.pop_id IS NULL) THEN 1 ELSE 0 END AS whole_branch FROM branches b WHERE status='active' AND (?1=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=?2 AND sc.branch_id=b.id)) ORDER BY name").bind(isAdmin?1:0,session.staffId).all()),
   Promise.resolve().then(()=>db.prepare("SELECT id,name,branch_id FROM pops p WHERE status='active' AND branch_id IS NOT NULL AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id))) ORDER BY name").bind(isAdmin?1:0,session.staffId).all())
  ]);
  const scopeLoadError=branchRead.status==="rejected"||popRead.status==="rejected";
  if(scopeLoadError)console.error("Scoped network inventory Branch/POP lookup unavailable",{module:params.module,branches:branchRead.status,pops:popRead.status});
  const branches=branchRead.status==="fulfilled"?branchRead.value:{results:[]};
  const pops=popRead.status==="fulfilled"?popRead.value:{results:[]};
  if(params.module==="mikrotik"){
   try{const result=await db.prepare("SELECT r.id,r.name,r.host,r.port,r.username,r.protocol_version,r.timeout_seconds,r.routeros_version,r.board_name,r.last_test_at,r.last_test_status,r.last_test_message,CASE WHEN r.port BETWEEN 1 AND 65535 AND length(trim(r.host))>0 AND lower(r.host) NOT LIKE '%.invalid' THEN 1 ELSE 0 END AS api_ssl_configured,r.is_active,r.branch_id,r.pop_id,b.name AS branch_name,p.name AS pop_name,r.connection_mode,rt.last_seen_at AS router_agent_last_seen_at,rt.agent_version AS router_agent_version,CASE WHEN rt.is_active=1 AND rt.last_seen_at>=datetime('now','-120 seconds') THEN 1 ELSE 0 END AS router_agent_online,ir.id AS telemetry_router_id,COALESCE(ic.last_seen_at,ir.last_seen_at) AS telemetry_last_seen_at,CASE WHEN COALESCE(ic.last_seen_at,ir.last_seen_at)>=datetime('now','-120 seconds') THEN 1 ELSE 0 END AS telemetry_online FROM erp_mikrotik_routers r LEFT JOIN branches b ON b.id=r.branch_id LEFT JOIN pops p ON p.id=r.pop_id LEFT JOIN mikrotik_router_agent_tokens rt ON rt.router_id=r.id LEFT JOIN network_ingest_routers ir ON ir.mikrotik_router_id=r.id AND ir.is_active=1 LEFT JOIN network_ingest_credentials ic ON ic.router_id=ir.id WHERE (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))) ORDER BY r.name").bind(isAdmin?1:0,session.staffId).all<RouterRow>();const standaloneTelemetry=await listTelemetryRegistrations(db,session.role,true).catch(()=>null);const previewEnv=env as FrozenV7PreviewEnv;const frozenV7=!scopeLoadError&&isAdmin&&hasPermission(session,"network.mikrotik.manage")&&previewEnv.ERP_FROZEN_V7_PREVIEW_MODE==="review-only"?await import("../lib/mikrotik-v7-preview.server").then(m=>m.readFrozenV7Preview(previewEnv,session)).catch(()=>null):null;return {routers:result.results||[],standaloneTelemetry,frozenV7,canEditTelemetry:isAdmin&&hasPermission(session,"network.mikrotik.manage"),routerLoadError:scopeLoadError,branches:branches.results||[],pops:pops.results||[],canManage:!scopeLoadError&&(isAdmin||hasPermission(session,"network.mikrotik.manage"))};}
   catch{return {routers:[] as RouterRow[],routerLoadError:true,branches:branches.results||[],pops:pops.results||[],canManage:false};}
  }
  const allowedTypes=["olt","switch"].filter(type=>isAdmin||hasPermission(session,type==="olt"?"network.olt.view":"network.switch.view"));
  let devices:InventoryDevice[]=[];let deviceLoadError=false;
  try{
   const result=await db.prepare("SELECT d.id,d.device_type,d.name,d.vendor,d.model,d.management_host,d.management_port,d.pon_port_count,d.branch_id,d.pop_id,d.serial_number,d.notes,d.last_seen,CASE WHEN lower(d.status) IN ('online','offline') AND (d.last_seen IS NULL OR d.last_seen<datetime('now','-5 minutes')) THEN 'unknown' ELSE d.status END AS status,b.name AS branch_name,p.name AS pop_name FROM network_devices d LEFT JOIN branches b ON b.id=d.branch_id LEFT JOIN pops p ON p.id=d.pop_id WHERE lower(coalesce(d.status,''))!='archived' AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=d.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=d.pop_id))) ORDER BY d.device_type,d.name").bind(isAdmin?1:0,session.staffId).all<InventoryDevice>();
   devices=(result.results||[]).filter(d=>allowedTypes.includes(d.device_type) && (params.module==="switches"?d.device_type==="switch":d.device_type==="olt"));
  }catch(error){
   deviceLoadError=true;
   console.error("Scoped OLT/Switch inventory unavailable",{module:params.module,error:error instanceof Error?error.message:"Database read failed"});
  }
  const loadError=scopeLoadError||deviceLoadError;
  // Show the problem instead of implying no registered devices. Any failed
  // scoped read disables editing/deleting until a successful fresh page load.
  return {devices,branches:branches.results||[],pops:pops.results||[],allowedTypes,loadError,
   manageTypes:loadError?[]:["olt","switch"].filter(type=>(params.module==="switches"?type==="switch":type==="olt")&&(isAdmin||hasPermission(session,type==="olt"?"network.olt.manage":"network.switch.manage")))};
 }
 return {routers:[] as RouterRow[]};
}

export async function action({context,params,request}:ActionFunctionArgs){
 if((params.module!=="sms"&&params.module!=="settings")||request.method!=="POST")return new Response("Method not allowed",{status:405});
 if(!isSameOrigin(request))return new Response("Forbidden",{status:403});
 const env=context.cloudflare.env as AuthEnv;
 const actor=await getStaffSession(env,request);
 if(!actor)return new Response("Unauthorized",{status:401});
 if(!(actor.role==="admin"||actor.role==="super_admin")||!hasPermission(actor,"roles.manage"))return new Response("Forbidden",{status:403});
 const form=await request.formData();
 if(form.get("intent")==="save_sms_vault"){
  if(params.module!=="sms"||!await isSmsModuleEnabled(env.DB))return new Response("Forbidden",{status:403});
  const ctx=smsUiContext(env as SmsUiEnv),provider=String(form.get("provider")||"");
  if(!ctx||!Object.prototype.hasOwnProperty.call(SMS_GATEWAY_PRESETS,provider))return new Response("Vault unavailable",{status:503});
  const credentials:Record<string,string>={};
  for(const key of ["apiKey","apiSecret","senderId","accountSid","chatId","receiverId"]){
   const v=form.get(key);if(typeof v==="string"&&v.trim())credentials[key]=v.trim();
  }
  // Never overwrite a configured vault from a form with masked or omitted fields.
  // Replacement is deferred until the existing admin password re-auth endpoint
  // supports an atomic update; new configuration also remains disabled until then.
  return new Response("Credential save requires the re-authenticated configuration API.",{status:501});
 }
 const value=form.get("sms_module_enabled");
 if(form.get("intent")!=="update_sms_switch"||(value!=="0"&&value!=="1"))return new Response("Invalid switch",{status:400});
 // The switch and its explicit administrative audit entry commit together.
 await env.DB.batch([
  env.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(SMS_MODULE_SETTING,value),
  env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)").bind(JSON.stringify({action:"sms_master_switch",status:value==="1"?"enabled":"disabled"}),actor.staffId)
 ]);
 return redirect(value==="1"&&params.module==="sms"?"/modules/sms":"/modules/settings",303);
}

const modules:Record<string,{title:string;description:string;status:string}>={
 invoices:{title:"Invoices",description:"Customer invoice listing, generation and due tracking.",status:"Billing module not yet enabled"},
 payments:{title:"Payments",description:"Payment records, gateway verification and reconciliation.",status:"Payment confirmation remains disabled until gateway verification is implemented"},
 packages:{title:"Packages",description:"Internet packages, speed profiles and pricing.",status:"Package management page is planned"},
 mikrotik:{title:"MikroTik Routers",description:"RouterOS API connection, PPPoE clients, and usage accounting.",status:"Configure a public API-SSL endpoint to begin."},
 olts:{title:"OLT Management",description:"ZTE, Huawei, VSOL and other OLT inventory and PON management.",status:"OLT inventory page is planned"},
 onus:{title:"ONU / Splitters",description:"ONU assignment, splitter ports and optical signal information.",status:"Use Network Diagram for existing PON/customer mappings"},
 bandwidth:{title:"Bandwidth",description:"Per-customer usage, sessions and traffic reports.",status:"Live collection is not connected"},
 radius:{title:"RADIUS / PPPoE",description:"RADIUS accounting and session records.",status:"Use MikroTik User Manager on a compatible router; no separate database required"},
 tickets:{title:"Support Tickets",description:"Customer complaints, assignment and resolution.",status:"Support management page is planned"},
 sms:{title:"SMS & Alerts",description:"Bulk SMS, device alerts and payment reminders.",status:"Sending is disabled until provider and spending controls are configured"},
 "ai-kormi":{title:"Jos AI",description:"Super Admin-directed ERP assistant; staff receive permission-scoped usage guidance.",status:"Open Jos AI Assistant from the main menu. Live AI requires the OPENAI_API_KEY Worker Secret."},
 staff:{title:"Staff & HRM",description:"Staff, attendance, leave and payroll.",status:"HRM page is planned"},
 inventory:{title:"Inventory",description:"OLT, ONU, router, cable and stock management.",status:"Inventory page is planned"},
 reports:{title:"Reports",description:"Operational, billing, network and usage reports.",status:"Reports page is planned"},
 settings:{title:"Settings",description:"Company, system and integration settings.",status:"Settings controls are not yet implemented"},
 backup:{title:"Backup & Audit",description:"Backup verification, audit trail and retention controls.",status:"Backup workflow needs configuration"},
 configuration:{title:"Configuration",description:"ISP company, service and operational configuration.",status:"Configuration controls are not yet implemented"},
 vas:{title:"VAS",description:"Value-added services and optional customer services.",status:"VAS module is planned"},
 billing:{title:"Billing",description:"Customer billing cycles, invoices and due tracking.",status:"Billing workflows are not yet enabled"},
 "hr-payroll":{title:"HR & Payroll",description:"Employee records, attendance and payroll.",status:"HR and payroll workflows are planned"},
 leave:{title:"Leave Management",description:"Staff leave requests, approvals and balances.",status:"Leave workflow is planned"},
 pop:{title:"POP",description:"Point of Presence locations and equipment mapping.",status:"POP inventory workflow is planned"},
 events:{title:"Events & Holidays",description:"Company events and holiday calendar.",status:"Calendar workflow is planned"},
 tasks:{title:"Task Management",description:"Assign and track operational tasks.",status:"Task workflow is planned"},
 "bandwidth-buy":{title:"Bandwidth Buy",description:"Upstream bandwidth purchase and provider records.",status:"Upstream purchasing workflow is planned"},
 "bandwidth-sale":{title:"Bandwidth Sale",description:"Bandwidth allocation and sales tracking.",status:"Bandwidth sales workflow is planned"},
 purchase:{title:"Purchase",description:"Purchase orders and supplier records.",status:"Purchase workflow is planned"},
 assets:{title:"Assets",description:"Company assets and assignment tracking.",status:"Asset register is planned"},
 "sales-service":{title:"Sales & Service",description:"Sales pipeline and service orders.",status:"Sales and service workflow is planned"},
 income:{title:"Income",description:"Income entries and collection records.",status:"Income workflow is planned"},
 expense:{title:"Expense",description:"Operating expenses and approvals.",status:"Expense workflow is planned"},
 "daily-account":{title:"Daily Account",description:"Daily account transactions and summaries.",status:"Daily account workflow is planned"},
 accounting:{title:"Accounting",description:"Ledger, chart of accounts and financial reconciliation.",status:"Accounting workflow is planned"},
 affiliation:{title:"Affiliation",description:"Referral and partner affiliation records.",status:"Affiliation workflow is planned"},
 tutorials:{title:"Tutorials",description:"Guides for using JupiterBD ISP ERP.",status:"Tutorial content is planned"},
 release:{title:"Release Notes",description:"Application version and release history.",status:"Release history is planned"},
};

function MikroTikPage({ routers, standaloneTelemetry, canEditTelemetry, routerLoadError, branches, pops, canManage: serverCanManage, frozenV7 }: { routers: RouterRow[]; standaloneTelemetry:TelemetryRegistration[]|null; canEditTelemetry:boolean; routerLoadError: boolean; branches:any[]; pops:any[]; canManage:boolean; frozenV7?:FrozenV7PreviewData|null }) {
  const { t } = useUiLanguage();
  // Do not render cached routers after the live list API explicitly denies access.
  const [routerAccessDenied,setRouterAccessDenied]=useState(false);
  const canManage=serverCanManage&&!routerAccessDenied;
  const [routerRows,setRouterRows]=useState<{source:RouterRow[];rows:RouterRow[];standalone:TelemetryRegistration[]|null}>({source:routers,rows:routers,standalone:standaloneTelemetry});
  const savedRouters=routerAccessDenied?[]:routerRows.source===routers?routerRows.rows:routers;
  const [requestedRegistration,setRequestedRegistration]=useState<RegistrationRequest|null>(null);
  const [routerView,setRouterView]=useState<"active"|"archived"|"hidden">("active");
  const [registrationTransport,setRegistrationTransport]=useState<"api-ssl"|"api"|"https-agent">("api-ssl");
  const [sslRoute,setSslRoute]=useState<"direct"|"oracle">("direct");
  const [oracleSelected,setOracleSelected]=useState("");
  const [connectionDialogOpen,setConnectionDialogOpen]=useState(false);
  const [settingsRouterId,setSettingsRouterId]=useState("");
  const [dialogEditId,setDialogEditId]=useState<number|null>(null);
  const [dialogRevision,setDialogRevision]=useState(0);
  const [inlineSettings,setInlineSettings]=useState({failover:false,collection:false});
  const connectionDialog=useRef<HTMLDialogElement>(null);
  const oracleEndpointEdited=useRef(false);
  // Keep the operator-entered custom API port rather than defaulting to 8728/8729 on selection.
  const [oracleHostDraft,setOracleHostDraft]=useState("");
  const [oraclePortDraft,setOraclePortDraft]=useState("");
  const [oracleStatus,setOracleStatus]=useState<{router_id:number;state:string;registered:boolean;host?:string;port?:number;reason?:string;verified_at?:string;transport?:"api"|"api-ssl";serial_verification?:"matched"|"not_checked"|"not_tested"}|null>(null);
  const oracleView=registrationTransport==="api"||(registrationTransport==="api-ssl"&&sslRoute==="oracle");
  useEffect(()=>{
    if(!connectionDialogOpen||!oracleView||!oracleSelected||!canManage||!canEditTelemetry||routerLoadError)return;
    let cancelled=false;const controller=new AbortController();
    async function refresh(){try{
      const response=await fetch("/api/nms",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},signal:controller.signal,body:JSON.stringify({operation:"oracle_router_status",router_id:Number(oracleSelected)})});
      const status=await response.json() as any;
      if(!cancelled){
        const current=response.ok&&status.success===true&&status.router_id===Number(oracleSelected)?status:null;
        setOracleStatus(current);
        // Restore the actual saved Oracle candidate, not an HTTPS-only inventory placeholder.
        // A background status refresh must never overwrite an operator's pending endpoint edits.
        if(!oracleEndpointEdited.current&&current?.transport===registrationTransport&&typeof current.host==="string"&&Number.isSafeInteger(current.port)&&current.port>=1&&current.port<=65535){
          setOracleHostDraft(current.host);setOraclePortDraft(String(current.port));
        }
      }
    }catch{if(!cancelled)setOracleStatus(null)}}
    void refresh();const timer=window.setInterval(()=>void refresh(),10000);
    return()=>{cancelled=true;controller.abort();window.clearInterval(timer)};
  },[connectionDialogOpen,oracleView,oracleSelected,canManage,canEditTelemetry,routerLoadError,registrationTransport]);
  const [editRouterId,setEditRouterId]=useState<number|null>(null);
  const [editName,setEditName]=useState("");
  const [editTimeout,setEditTimeout]=useState("10");
  const formatBdTimestamp=(value:string|null)=>{
    if(!value)return "—";
    const raw=String(value).trim();
    const normalized=/Z$|[+-]\d{2}:\d{2}$/.test(raw)?raw:raw.replace(" ","T")+"Z";
    const date=new Date(normalized);
    if(Number.isNaN(date.getTime()))return raw;
    return new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Dhaka",day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).format(date);
  };
  const [pending, setPending] = useState(false);
  useEffect(()=>{
    if(connectionDialogOpen&&(!canManage||routerLoadError)){setConnectionDialogOpen(false);return;}
    const dialog=connectionDialog.current;
    if(connectionDialogOpen&&dialog&&!dialog.open){
      dialog.showModal();
      // A reopened native dialog must start at the identity fields, not the
      // previous router's saved scroll position or a focused lower control.
      const body=dialog.querySelector<HTMLElement>(".nm-dialog-body");
      dialog.querySelector<HTMLElement>(".nm-dialog-header h2")?.focus({preventScroll:true});
      if(body)body.scrollTop=0;
    }
    if(!connectionDialogOpen&&dialog?.open){
      // The hidden native dialog retains SSR/form compatibility, but never
      // keep credentials typed during a previous interaction.
      for(const password of dialog.querySelectorAll<HTMLInputElement>('input[type="password"]'))password.value="";
      dialog.close();
    }
  },[connectionDialogOpen,canManage,routerLoadError]);
  const [collectionTarget,setCollectionTarget]=useState<{kind:"inventory"|"telemetry";id:number}|null>(null);
  const [modeSettingsRouter,setModeSettingsRouter]=useState<RouterRow|null>(null);
  const [result, setResult] = useState<{ success?: boolean; message?: string; error?: string }>();
  const [agentTokenResult,setAgentTokenResult]=useState<{routerId:number;routerName:string;token:string}|null>(null);
  const [agentTokenBusy,setAgentTokenBusy]=useState<number|null>(null);
  const [agentTokenError,setAgentTokenError]=useState("");
  const [agentTokenCopied,setAgentTokenCopied]=useState(false);
  const [agentInstallerCopied,setAgentInstallerCopied]=useState(false);
  // A one-time staged key must disappear immediately when the user loses
  // management scope or the server cannot verify the router inventory.
  const stagedAgentToken=canManage&&!routerLoadError&&savedRouters.some(r=>r.id===agentTokenResult?.routerId&&r.telemetry_router_id)?agentTokenResult:null;
  const refreshSequence=useRef(0);
  const reloadRouters = async () => {
    const sequence=++refreshSequence.current;
    const response = await fetch("/api/mikrotik/routers", { credentials: "same-origin", cache:"no-store", headers: { Accept: "application/json" } });
    if(response.status===401||response.status===403){
      // A revoked read scope is different from a temporary transport error.
      // Hide previously cached inventory and any staged installer immediately.
      if(sequence!==refreshSequence.current)return;
      setRouterAccessDenied(true);setRouterRows({source:routers,rows:[],standalone:[]});setAgentTokenResult(null);
      throw new Error("Router inventory permission changed. Refresh and sign in again if needed.");
    }
    const payload = await response.json().catch(() => ({})) as { success?: boolean; data?: RouterRow[]; standaloneTelemetry?:TelemetryRegistration[]|null; error?: string };
    if (!response.ok || !payload.success) throw new Error(payload.error || "Could not refresh the router list.");
    if(sequence===refreshSequence.current)setRouterRows({source:routers,rows:Array.isArray(payload.data)?payload.data:[],standalone:payload.standaloneTelemetry??null});
  };
  const rotateRouterAgentToken=async(router:RouterRow)=>{
    if(!canManage||agentTokenBusy!==null)return;
    if(!Number.isSafeInteger(Number(router.telemetry_router_id))||Number(router.telemetry_router_id)<1){setAgentTokenError(t("First, link this router to its existing HTTPS telemetry registration. No token or script was changed."));return;}
    const confirmed=window.confirm(`${t("Stage a new key and create the two-script Router Agent 1.22 installer for")} ${router.name}? ${t("It updates only jos-erp-router-agent and jos-erp-telemetry-heartbeat, keeps both existing schedules, and leaves Email-BKP untouched. Existing keys remain accepted until the new Router Agent checks in. Nothing changes on the router until you paste it into its terminal.")}`);
    if(!confirmed)return;
    const form=new FormData();form.set("router_id",String(router.id));form.set("action","rotate");
    setAgentTokenBusy(router.id);setAgentTokenResult(null);setAgentTokenError("");setAgentTokenCopied(false);setAgentInstallerCopied(false);
    try{
      const response=await fetch("/api/mikrotik/agent/admin",{method:"POST",body:form,credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}});
      const payload=await response.json().catch(()=>({})) as {success?:boolean;router_id?:number;token?:string;message?:string;error?:string};
      if(!response.ok||!payload.success||typeof payload.token!=="string")throw new Error(payload.error||"Router Agent token rotation could not be staged.");
      if(!/^josmt_[0-9a-f]{64}$/.test(payload.token))throw new Error("The server returned an unexpected Router Agent key format.");
      setAgentTokenResult({routerId:router.id,routerName:router.name,token:payload.token});
      await reloadRouters().catch(()=>{});
    }catch(error){setAgentTokenError(error instanceof Error?error.message:"Router Agent token rotation failed.");}
    finally{setAgentTokenBusy(null);}
  };
  const copyStagedAgentToken=async()=>{
    if(!stagedAgentToken)return;
    try{await navigator.clipboard.writeText(stagedAgentToken.token);setAgentTokenCopied(true);setAgentTokenError("");}
    catch{setAgentTokenError(t("Clipboard access was blocked. Select the token field and copy it manually."));}
  };
  useEffect(()=>{
    void reloadRouters().catch(()=>{});
    const timer=window.setInterval(()=>{void reloadRouters().catch(()=>{});},30000);
    return()=>{window.clearInterval(timer);refreshSequence.current++;};
  },[routers]);
  const buildStagedAgentInstaller=(token:string,part:"both"|"monitor"|"pppoe"="both")=>{
    if(!/^josmt_[0-9a-f]{64}$/.test(token))throw new Error("The staged key format is invalid.");
    const router=savedRouters.find(row=>row.id===stagedAgentToken?.routerId);
    if(!router?.telemetry_router_id)throw new Error("This router has no linked HTTPS telemetry registration; no installer was generated.");
    return buildMikrotikRouterAgentInstaller(token,window.location.origin,router.telemetry_router_id,part);
  };
  const downloadAgentScript=(part:"monitor"|"pppoe")=>{
    if(!stagedAgentToken)return;
    try{
      const script=buildStagedAgentInstaller(stagedAgentToken.token,part);
      const href=URL.createObjectURL(new Blob([script+"\n"],{type:"text/plain"}));
      const anchor=document.createElement("a");anchor.href=href;anchor.download=part==="monitor"?"jos_monitor.rsc":"jos_pppoe.rsc";
      anchor.click();window.setTimeout(()=>URL.revokeObjectURL(href),1000);
    }catch(e){setAgentTokenError(e instanceof Error?e.message:"Could not create script file");}
  };
  const copyStagedAgentInstaller=async()=>{
    if(!stagedAgentToken)return;
    try{await navigator.clipboard.writeText(buildStagedAgentInstaller(stagedAgentToken.token));setAgentInstallerCopied(true);setAgentTokenError("");}
    catch(error){setAgentTokenError(error instanceof Error?error.message:"Clipboard access was blocked. Select the installer and copy it manually.");}
  };
  const saveMetadata=async(event:React.FormEvent<HTMLFormElement>)=>{
    event.preventDefault();if(!canManage||pending)return;
    const form=event.currentTarget;
    setPending(true);setResult(undefined);
    try{
      const response=await fetch("/api/mikrotik/routers",{method:"POST",body:new FormData(form),credentials:"same-origin",headers:{Accept:"application/json"}});
      const payload=await response.json().catch(()=>({})) as {success?:boolean;message?:string;error?:string};
      if(!response.ok||!payload.success)throw new Error(payload.error||"Router edit failed.");
      for(const password of form.querySelectorAll<HTMLInputElement>('input[type="password"]'))password.value="";
      await reloadRouters();setEditRouterId(null);setResult({success:true,message:payload.message||"Router information saved."});
    }catch(error){setResult({error:error instanceof Error?error.message:"Router edit failed."});}
    finally{setPending(false);}
  };
  const saveRouter = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setPending(true);
    setResult(undefined);
    try {
      const response = await fetch("/api/mikrotik/routers", { method: "POST", body: new FormData(form), credentials: "same-origin", headers: { Accept: "application/json" } });
      const payload = await response.json().catch(() => ({})) as { success?: boolean; message?: string; error?: string };
      if (!response.ok || !payload.success) throw new Error(payload.error || "Router API request failed.");
      setResult({ success: true, message: payload.message || "Router connected and saved." });
      form.reset();
      await reloadRouters();
    } catch (error) {
      setResult({ error: error instanceof Error ? error.message : "Router API request failed." });
    } finally {
      setPending(false);
    }
  };
  const changeRouterArchive = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const op=String(new FormData(event.currentTarget).get("op")||"");
    if(op==="archive"&&!window.confirm(t("Remove (Archive) this UNUSED API-SSL router? Connected routers are protected; existing data and mappings will be kept and the router can be restored.")))return;
    setPending(true);
    setResult(undefined);
    try {
      const response = await fetch("/api/mikrotik/routers", { method: "POST", body: new FormData(event.currentTarget), credentials: "same-origin", headers: { Accept: "application/json" } });
      const payload = await response.json().catch(() => ({})) as { success?: boolean; message?: string; error?: string };
      if (!response.ok || !payload.success) throw new Error(payload.error || "Router archive action failed.");
      setResult({ success: true, message: payload.message || "Router archive status updated." });
      await reloadRouters();
    } catch (error) {
      setResult({ error: error instanceof Error ? error.message : "Router removal failed." });
    } finally {
      setPending(false);
    }
  };

  const changeRouterVisibility=async(event:React.FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    if(!canManage||pending)return;
    const data=new FormData(event.currentTarget);
    setPending(true);setResult(undefined);
    try{
      const response=await fetch("/api/mikrotik/routers",{method:"POST",body:data,credentials:"same-origin",headers:{Accept:"application/json"}});
      const payload=await response.json().catch(()=>({})) as {success?:boolean;message?:string;error?:string};
      if(!response.ok||!payload.success)throw new Error(payload.error||"Router visibility update failed.");
      await reloadRouters();setResult({success:true,message:payload.message||"Router visibility updated."});
    }catch(e){setResult({error:e instanceof Error?e.message:"Router visibility update failed."});}
    finally{setPending(false);}
  };
  const inCurrentTab=(r:RouterRow)=>routerView==="archived"?r.is_active!==1:routerView==="hidden"?(r.is_active===1&&r.ui_hidden===1):(r.is_active===1&&r.ui_hidden!==1);
  const standalone=routerAccessDenied||routerLoadError?[]:routerRows.source===routers?routerRows.standalone:standaloneTelemetry;
  const linkedTelemetryIds=new Set(savedRouters.map(r=>r.telemetry_router_id));
  const unlinked=(standalone??[]).filter(r=>r.mikrotik_router_id===null&&!linkedTelemetryIds.has(r.id));
  const visibleTelemetry=unlinked.filter(r=>routerView==="active"?r.is_active===1:routerView==="archived"&&r.is_active!==1);
  const visibleInventory=savedRouters.filter(inCurrentTab);
  const selectedCollectionRouter=collectionTarget && (collectionTarget.kind==="inventory"?visibleInventory:visibleTelemetry).find(r=>r.id===collectionTarget.id&&r.is_active===1);
  const settingsTelemetryId=selectedCollectionRouter && collectionTarget && !routerLoadError && !routerAccessDenied
    ? collectionTarget.kind==="telemetry"?collectionTarget.id:visibleInventory.find(r=>r.id===collectionTarget.id)?.telemetry_router_id : null;
  const collectionButton=(kind:"inventory"|"telemetry",id:number)=><button type="button" aria-controls="router-collection-panel"
    aria-expanded={collectionTarget?.kind===kind&&collectionTarget.id===id}
    onClick={()=>setCollectionTarget(current=>current?.kind===kind&&current.id===id?null:{kind,id})}>{t("Collection settings")}</button>;
  const savedSettingsRouters=savedRouters.filter(r=>r.is_active===1);
  const settingsRouter=savedSettingsRouters.find(r=>String(r.id)===settingsRouterId);
  const dialogRouter=dialogEditId===null?undefined:savedSettingsRouters.find(r=>r.id===dialogEditId);
  const dialogRouterMissing=dialogEditId!==null&&!dialogRouter;
  const openSavedSettings=(kind:"failover"|"collection")=>{
    if(!settingsRouter||!canManage||routerLoadError||pending)return;
    setInlineSettings(current=>({...current,[kind]:!current[kind]}));
    setCollectionTarget(null);setModeSettingsRouter(null);
  };
  const oracleTransport=registrationTransport==="api"?"api":"api-ssl";
  const oracleEligible=savedRouters.filter(r=>r.is_active===1&&Number.isSafeInteger(r.telemetry_router_id)&&Number(r.telemetry_router_id)>0);
  const chooseOracleRouter=(id:string)=>{
    const selected=oracleEligible.find(router=>router.id===Number(id));
    oracleEndpointEdited.current=false;
    setOracleSelected(id);
    setOracleHostDraft(selected?.host&&!selected.host.toLowerCase().endsWith(".invalid")?selected.host:"");
    setOraclePortDraft(selected&&selected.port>0?String(selected.port):"");
    setOracleStatus(null);setResult(undefined);
  };
  const openRouterConnection=(router?:RouterRow)=>{
    if(!canManage||routerLoadError||pending)return;
    setDialogEditId(router?.id??null);setDialogRevision(n=>n+1);
    setInlineSettings({failover:false,collection:false});setEditRouterId(null);
    setCollectionTarget(null);setModeSettingsRouter(null);
    setSettingsRouterId(router?String(router.id):"");
    if(router){
      chooseOracleRouter(String(router.id));
      setRegistrationTransport(router.api_ssl_configured===0||router.port<=0?"api":"api-ssl");
      setSslRoute("oracle");
    }else{
      chooseOracleRouter("");setRegistrationTransport("api-ssl");setSslRoute("direct");
    }
    setConnectionDialogOpen(true);
  };
  const openRouterSettings=(router:RouterRow)=>{
    if(!canManage||routerLoadError||pending||router.is_active!==1)return;
    openRouterConnection(router);
    const hasEndpoint=router.api_ssl_configured!==0&&router.port>0&&!router.host.toLowerCase().endsWith(".invalid");
    setRegistrationTransport(hasEndpoint?"api-ssl":"https-agent");setSslRoute("direct");
    setInlineSettings({failover:true,collection:true});
  };
  const prepareOracleConfig=async(event:React.FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    if(!canManage||routerLoadError||routerAccessDenied||registrationTransport==="https-agent"||
      (registrationTransport==="api-ssl"&&sslRoute!=="oracle"))return;
    const element=event.currentTarget,form=new FormData(element);
    const action=(event.nativeEvent as SubmitEvent).submitter?.getAttribute("value")||"legacy";
    const selected=oracleEligible.find(r=>r.id===Number(form.get("router_id")));
    if(dialogEditId!==null&&selected?.id!==dialogEditId){setResult({error:"Select the same saved router."});return;}
    if(!selected?.telemetry_router_id){setResult({error:"Select an existing active linked router."});return;}
    const host=String(form.get("host")||"").trim(),port=Number(form.get("port"));
    const serial=String(form.get("serial")||"").trim(),iface=String(form.get("interface")||"").trim();
    if(!canEditTelemetry)return;
    if((action==="enroll"||action==="queue")&&serial&&!/^[A-Za-z0-9-]{3,64}$/.test(serial)){
      setResult({error:"Enter a valid RouterBOARD serial or leave it blank."});return;
    }
    const oracleSerial=serial||null;
    if(action==="enroll"){
      const tls=oracleTransport==="api-ssl",serverName=String(form.get("tls_server_name")||"").trim();
      const config={enabled:false,mode:"read-only",oracle_sync:"test",endpoint:window.location.origin+"/api/nms/agent-config",poll_interval_seconds:60,
        routers:[{enabled:false,erp_inventory_router_id:selected.id,telemetry_router_id:selected.telemetry_router_id,expected_routerboard_serial:oracleSerial,
          allowed_transport:oracleTransport,allow_public_dst_nat:false,private_networks:[],allow_pppoe_changes:false,
          ...(tls?{ca_certificate_path:"/etc/jupiterbd/certs/router-ca.pem",...(serverName?{tls_server_name:serverName}:{})}:{})}]};
      const href=URL.createObjectURL(new Blob([JSON.stringify(config,null,2)+"\n"],{type:"application/json"}));
      const anchor=document.createElement("a");anchor.href=href;anchor.download="jupiterbd-oracle-router-enrollment-"+selected.id+".json";anchor.click();
      window.setTimeout(()=>URL.revokeObjectURL(href),1000);
      setResult({success:true,message:"Disabled one-time enrollment downloaded. No endpoint, credentials or service activated."});return;
    }
    if(action==="revoke"){
      if(!window.confirm(t("Revoke only this staged Oracle test? Existing router connections remain unchanged.")))return;
      setPending(true);setResult(undefined);
      try{const response=await fetch("/api/nms",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation:"oracle_router_revoke",router_id:selected.id})});
        const payload=await response.json() as any;if(!response.ok||!payload.success)throw Error(payload.error||"Oracle revoke failed.");
        setOracleStatus(null);setResult({success:true,message:payload.message});
      }catch(e){setResult({error:e instanceof Error?e.message:"Oracle revoke failed."})}finally{setPending(false)}
      return;
    }
    if(action==="queue"){
      setPending(true);setResult(undefined);
      try{
        const response=await fetch("/api/nms",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation:"oracle_router_stage",router_id:selected.id,host,port,transport:oracleTransport,
          expected_routerboard_serial:oracleSerial,tls_server_name:oracleTransport==="api-ssl"?(String(form.get("tls_server_name")||"").trim()||null):null,username:String(form.get("username")||""),password:String(form.get("password")||""),
          read_only_confirmed:form.get("read_only_confirmed")==="on",source_restriction_confirmed:form.get("source_restriction_confirmed")==="on",private_route_confirmed:form.get("private_route_confirmed")==="on"})});
        const payload=await response.json() as any;if(!response.ok||!payload.success)throw Error(payload.error||"Oracle test request failed.");
        setOracleStatus(payload);setResult({success:true,message:payload.message});
        const password=element.querySelector<HTMLInputElement>('input[name="password"]');if(password)password.value="";
      }catch(e){setResult({error:e instanceof Error?e.message:"Oracle test request failed."})}finally{setPending(false)}
      return;
    }
    const octets=host.split(".");
    if(octets.length!==4||octets.some(x=>! /^(0|[1-9][0-9]{0,2})$/.test(x)||Number(x)>255)||
       !Number.isInteger(port)||port<1||port>65535||!/^[A-Za-z0-9-]{3,64}$/.test(serial)||!iface||iface.length>128||/[\u0000-\u001f\u007f]/.test(iface)){
      setResult({error:"Enter an IPv4 address, port, verified RouterBOARD serial and bandwidth interface."});return;
    }
    const [a,b]=octets.map(Number),privateIp=a===10||a===172&&b>=16&&b<=31||a===192&&b===168||a===100&&b>=64&&b<=127;
    if((oracleTransport==="api")!==privateIp){setResult({error:"Plain API needs a protected private IP; Oracle DST-NAT API-SSL needs the forwarded public IP."});return;}
    const tls=oracleTransport==="api-ssl",serverName=String(form.get("tls_server_name")||"").trim();
    const config={enabled:false,mode:"read-only",transport:oracleTransport,tls_verify:tls,default_port:port,poll_interval_seconds:60,
      routers:[{enabled:false,erp_inventory_router_id:selected.id,telemetry_router_id:selected.telemetry_router_id,management_host:host,port,
        access_mode:tls?"dst_nat":"private",private_route_confirmed:false,source_restriction_confirmed:false,alternate_management_hosts:[],
        username_env:"JUPITER_MIKROTIK_API_USER",password_env:"JUPITER_MIKROTIK_API_PASSWORD",
        ...(tls?{ca_certificate_path:"/etc/jupiterbd/certs/router-ca.pem",...(serverName?{tls_server_name:serverName}:{})}:{}),
        allow_pppoe_changes:false,read_router_health:true,read_pppoe_active:true,read_interface_traffic:true,
        expected_routerboard_serial:serial,bandwidth_interface:iface}]};
    const href=URL.createObjectURL(new Blob([JSON.stringify(config,null,2)+"\n"],{type:"application/json"}));
    const anchor=document.createElement("a");anchor.href=href;anchor.download="jupiterbd-oracle-router-"+selected.id+".json";anchor.click();
    window.setTimeout(()=>URL.revokeObjectURL(href),1000);
    setResult({success:true,message:"Disabled local configuration downloaded. No ERP record, connection, token or service was changed."});
  };
  const input: React.CSSProperties = { width:"100%",height:42,border:"1px solid #d8e0e8",borderRadius:8,padding:"0 11px",fontSize:14 };
  const label: React.CSSProperties = { display:"grid",gap:6,fontSize:13,fontWeight:600,color:"#34465a" };
  const button: React.CSSProperties = { border:0,borderRadius:8,padding:"11px 16px",background:"#1e415c",color:"#fff",fontSize:14,fontWeight:700,cursor:"pointer" };
  return <div className="nm-router-setup" style={{width:"100%",minWidth:0,display:"grid",gap:12}}>
    <section className="nm-router-registration" style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:9,padding:16}}>
      <div style={{fontSize:12,color:"#718096"}}>{t("MikroTik Server / RouterOS API")}</div>
      <h1 style={{fontSize:21,margin:"5px 0 5px",color:"#18364d"}}>{t("MikroTik Server")}</h1>
      <p style={{fontSize:14,color:"#64748b",margin:"0 0 16px"}}>{t("Choose the router registration / monitoring transport. Existing router records, agents and customer connections remain independent.")}</p>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
        {canManage&&!routerLoadError&&<button type="button" name="mikrotik-open-connection" disabled={pending} style={button} onClick={()=>openRouterConnection()}>{t("+ Add Server")}</button>}
        <button type="button" name="mikrotik-refresh-list" disabled={pending} onClick={()=>{setResult(undefined);void reloadRouters().then(()=>setResult({success:true,message:"Router list refreshed."})).catch(error=>setResult({error:error instanceof Error?error.message:"Could not refresh router list."}));}}>{t("Refresh status")}</button>
        {!connectionDialogOpen&&result&&<span role="status" style={{fontSize:13,color:result.error?"#b42318":"#087443"}}>{result.error||result.message}</span>}
      </div>
      {canManage&&!routerLoadError&&<dialog className="nm-router-dialog" ref={connectionDialog} aria-labelledby="mikrotik-connection-dialog-title" data-section-key="mikrotik-connection-dialog" onCancel={event=>{event.preventDefault();if(!pending)setConnectionDialogOpen(false);}} onClose={()=>{if(!connectionDialog.current?.open)setConnectionDialogOpen(false);}} >
      <header className="nm-dialog-header">
        <h2 id="mikrotik-connection-dialog-title" tabIndex={-1}>{t(dialogEditId!==null?"Router connection settings":"Add MikroTik Server")}</h2>
        <button className="nm-dialog-x" type="button" aria-label={t("Close")} disabled={pending} onClick={()=>setConnectionDialogOpen(false)}>×</button>
      </header><div className="nm-dialog-body">
      {dialogRouterMissing&&<p role="alert">{t("The selected router is no longer available. Close and refresh the router list.")}</p>}
      {dialogRouter&&<form key={"metadata-"+dialogRouter.id+":"+dialogRevision} onSubmit={saveMetadata} className="nm-router-form">
        <input type="hidden" name="op" value="edit-metadata"/><input type="hidden" name="id" value={dialogRouter.id}/>
        <fieldset className="nm-router-fieldset nm-router-identity"><legend>{t("Server & Location")}</legend>
          <div className="nm-router-fields">
            <label style={label}>{t("Server name")}<input style={input} name="name" defaultValue={dialogRouter.name} maxLength={80} required/></label>
            <label style={label}>{t("Branch / POP")}<input style={input} readOnly value={[dialogRouter.branch_name,dialogRouter.pop_name].filter(Boolean).join(" / ")||t("Main / Unassigned")}/></label>
            <label style={label}>{t("Timeout (seconds)")}<input style={input} name="timeoutSeconds" type="number" defaultValue={dialogRouter.timeout_seconds} min={5} max={30} required/></label>
          </div>
          <button type="submit" className="nm-dialog-close" disabled={pending}>{t("Save router details")}</button>
        </fieldset>
      </form>}
      {!(registrationTransport==="api-ssl"&&sslRoute==="direct")&&<fieldset className="nm-router-fieldset nm-router-protocol" data-section-key="mikrotik-registration-transport"><legend>{t("Connection & Protocol")}</legend><div className="nm-router-fields">
        <label style={label}>{t("Connection Mode")}<select style={input} value={registrationTransport} disabled={pending} onChange={e=>{const mode=e.target.value;if(mode==="api"||mode==="api-ssl"||mode==="https-agent"){setRegistrationTransport(mode);setResult(undefined);}}}>
          {([{value:"api",name:"RouterOS API"},{value:"api-ssl",name:"RouterOS API-SSL · TLS"},{value:"https-agent",name:"HTTPS Agent · CGNAT"}] as const).map(mode=><option key={mode.value} value={mode.value}>{t(mode.name)}{mode.value==="api"?" (8728)":mode.value==="api-ssl"?" (8729)":""}</option>)}
        </select></label>
        {registrationTransport==="api-ssl"&&<label style={label}>{t("API-SSL connection path")}<select style={input} value={sslRoute} disabled={pending} onChange={e=>{setSslRoute(e.target.value==="oracle"?"oracle":"direct");setResult(undefined);}}><option value="direct">{t("Direct ERP · trusted public endpoint")}</option><option value="oracle">{t("Oracle · public DST-NAT")}</option></select></label>}
        <small className="nm-router-help">{t("Choose a supported registration mode. REST and failover priorities are configured per saved router using its connection settings.")}</small>
      </div></fieldset>}
      {registrationTransport==="api-ssl"&&sslRoute==="direct"&&<>
      {canManage&&!dialogRouterMissing&&<form key={"direct-"+dialogRevision} id="nm-direct-router-form" className="nm-router-form" method="post" action="/api/mikrotik/routers" onSubmit={dialogRouter?saveMetadata:saveRouter} style={{display:"grid",gap:10,alignItems:"end"}}>
        <input type="hidden" name="op" value={dialogRouter?"edit-api-ssl":"save-test"}/>{dialogRouter&&<input type="hidden" name="id" value={dialogRouter.id}/>}
        {!dialogRouter&&<fieldset className="nm-router-fieldset nm-router-identity"><legend>{t("Server & Location")}</legend><div className="nm-router-fields">
        <label style={label}>{t("Server name")}<input style={input} name="name" placeholder={t("e.g. Main POP")} required maxLength={80}/></label>
        <NetworkLocationFields branches={branches} pops={pops} allowUnassigned={branches.length===0||branches.some(b=>b.can_unassign===1)}/>
        </div></fieldset>}<fieldset className="nm-router-fieldset nm-router-protocol" data-section-key="mikrotik-primary-connection"><legend>{t("Primary Connection & Protocol")}</legend><div className="nm-router-fields nm-router-primary-fields">
        <label style={label}>{t("Connection Mode")}<select style={input} value={registrationTransport} disabled={pending} onChange={e=>{const mode=e.target.value;if(mode==="api"||mode==="api-ssl"||mode==="https-agent"){setRegistrationTransport(mode);setResult(undefined);}}}>
          {([{value:"api",name:"RouterOS API"},{value:"api-ssl",name:"RouterOS API-SSL · TLS"},{value:"https-agent",name:"HTTPS Agent · CGNAT"}] as const).map(mode=><option key={mode.value} value={mode.value}>{t(mode.name)}{mode.value==="api"?" (8728)":mode.value==="api-ssl"?" (8729)":""}</option>)}
        </select></label>
        {registrationTransport==="api-ssl"&&<label style={label}>{t("API-SSL connection path")}<select style={input} value={sslRoute} disabled={pending} onChange={e=>{setSslRoute(e.target.value==="oracle"?"oracle":"direct");setResult(undefined);}}><option value="direct">{t("Direct ERP · trusted public endpoint")}</option><option value="oracle">{t("Oracle · public DST-NAT")}</option></select></label>}
        <label style={label}>{t("Public IP / DNS")}<input style={input} name="host" defaultValue={dialogRouter&&!dialogRouter.host.endsWith(".invalid")?dialogRouter.host:""} placeholder="router.example.com" required maxLength={253}/></label>
        <label style={label}>{t("API-SSL port")}<input style={input} name="port" type="number" defaultValue={dialogRouter&&dialogRouter.port>0?dialogRouter.port:8729} min={1} max={65535} required/></label>
        </div><h3 className="nm-router-auth-title">{t("Authentication & Timeout")}</h3><div className="nm-router-fields nm-router-auth-fields">
        <label style={label}>{t("API username")}<input style={input} name="username" defaultValue={dialogRouter?.username||""} autoComplete="username" required maxLength={128}/></label>
        <label style={label}>{t("API password")}<input style={input} name="password" type="password" autoComplete="new-password" required={!dialogRouter} placeholder={dialogRouter?t("Leave blank to keep existing password at same endpoint"):undefined} maxLength={256}/></label>
        {!dialogRouter&&<label style={label}>{t("Timeout (seconds)")}<input style={input} name="timeoutSeconds" type="number" defaultValue={10} min={5} max={30} required/></label>}
        </div></fieldset>
        <details className="nm-router-help"><summary>{t("Connection requirements")}</summary><p>{t("Direct ERP → RouterOS API over TLS (API-SSL). Credentials are encrypted before storage. Only a read-only system-resource check runs when you save. If only Oracle has access to the forwarded port, select Oracle instead.")}</p><p>{t("Private IP / CGNAT MikroTik?")} <a href="#https-router-setup" onClick={()=>setConnectionDialogOpen(false)}>{t("Open HTTPS / CGNAT Router Setup")}</a>. {t(". Previously registered HTTPS routers appear below. Never create a duplicate router or rotate its working telemetry token.")}</p></details>
      </form>}
      </>}
      {registrationTransport==="https-agent"&&<div style={{background:"#f0f9ff",border:"1px solid #bae6fd",borderRadius:8,padding:12,fontSize:13}}>{t("Use the existing outbound HTTPS registration for private / CGNAT routers. Reuse a saved router and its existing token.")} <a href="#https-router-setup" onClick={()=>setConnectionDialogOpen(false)}>{t("Open HTTPS / CGNAT Router Setup")}</a></div>}
      {(registrationTransport==="api"||(registrationTransport==="api-ssl"&&sslRoute==="oracle"))&&<div style={{display:"grid",gap:10}}>
        {connectionDialogOpen&&canManage&&canEditTelemetry&&!routerLoadError&&!routerAccessDenied&&<details><summary style={{cursor:"pointer",fontSize:13,fontWeight:600}}>{t("Oracle setup / sync status")}</summary><OracleSetupCard/></details>}
        <h2 style={{fontSize:17,margin:0}}>{t("Router connection")}</h2>
        <p style={{fontSize:13,margin:0,color:"#475569"}}>{t(oracleTransport==="api"?"Plain API does not require a certificate, but sends credentials without encryption. Use only an independently verified protected private route. Never expose plain API publicly.":"Use the external TCP port, trusted TLS certificate and source-restricted DST-NAT. Oracle verifies the certificate and checks the RouterBOARD serial when provided.")}</p>
        <p role="status" style={{fontSize:13,margin:0,color:"#9a6700"}}>{t("Save the router connection here. Oracle receives it automatically after the one-time ERP setup; no router-by-router Oracle installation is needed.")}</p>
        <p style={{fontSize:12,margin:0,color:"#475569"}}>{t("Custom port examples: 2207, 4010, 4011. The port is not forced to 8728 or 8729. Plain API authentication requires a verified protected private route; public IP authentication requires TLS. Connection tests do not enable collection.")}</p>
        {canManage&&canEditTelemetry&&!routerLoadError&&!routerAccessDenied&&oracleEligible.length>0&&(!dialogEditId||oracleEligible.some(r=>r.id===dialogEditId))?<form id="nm-oracle-router-form" className="nm-router-oracle-form" key={oracleTransport+":"+oracleSelected} onSubmit={prepareOracleConfig} data-section-key="mikrotik-oracle-probe-draft" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:12,alignItems:"end"}}>
          <label style={label}>{t("Existing linked router")}<select name="router_id" style={input} required disabled={pending||dialogEditId!==null} value={oracleSelected} onChange={e=>chooseOracleRouter(e.target.value)}><option value="" disabled>{t("Select router")}</option>{oracleEligible.map(r=><option key={r.id} value={r.id}>{r.name} · #{r.id}</option>)}</select>{dialogEditId!==null&&<input type="hidden" name="router_id" value={dialogEditId}/>}</label>
          <label style={label}>{t(oracleTransport==="api"?"Protected private IPv4":"Public DST-NAT / protected private IPv4")}<input name="host" style={input} value={oracleHostDraft} onChange={e=>{oracleEndpointEdited.current=true;setOracleHostDraft(e.target.value);}} required maxLength={15} placeholder={oracleTransport==="api"?"10.0.0.1":"203.0.113.10"}/></label>
          <label style={label}>{t("Custom API port (1–65535)")}<input name="port" style={input} type="number" min={1} max={65535} value={oraclePortDraft} onChange={e=>{oracleEndpointEdited.current=true;setOraclePortDraft(e.target.value);}} placeholder={oracleTransport==="api"?"8728":"8729"} required/></label>

          <label style={label}>{t("Read-only API username")}<input name="username" style={input} autoComplete="off" maxLength={128} required/></label>
          <label style={label}>{t("Read-only API password")}<input name="password" style={input} type="password" autoComplete="new-password" maxLength={256} required/></label>
          <label style={{gridColumn:"1/-1",fontSize:13}}><input type="checkbox" name="read_only_confirmed" required/> {t("Dedicated read-only API credentials independently verified")}</label>
          <label style={{gridColumn:"1/-1",fontSize:13}}><input type="checkbox" name="private_route_confirmed"/> {t("Protected private route verified (private addresses only)")}</label>
          {oracleTransport==="api-ssl"&&<label style={{gridColumn:"1/-1",fontSize:13}}><input type="checkbox" name="source_restriction_confirmed"/> {t("Public forwarded endpoint source restriction independently verified")}</label>}

          <button type="submit" value="queue" hidden tabIndex={-1} aria-hidden="true" disabled={pending}>{t("Test & Save via Oracle")}</button>
          <details style={{gridColumn:"1/-1",fontSize:13}}><summary style={{cursor:"pointer"}}>{t("Advanced setup")}</summary><div style={{display:"grid",gap:8,paddingTop:10}}>
            <label style={label}>{t("RouterBOARD serial (optional)")}<input name="serial" style={input} maxLength={64}/></label>
            <label style={label}>{t("Bandwidth interface name")}<input name="interface" style={input} maxLength={128}/></label>
            {oracleTransport==="api-ssl"&&<label style={label}>{t("Certificate DNS name (optional)")}<input name="tls_server_name" style={input} maxLength={253}/></label>}
            <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
            <button type="submit" value="enroll" formNoValidate disabled={pending}>{t("Download legacy manual enrollment (disabled)")}</button>
            <button type="submit" value="legacy" formNoValidate disabled={pending}>{t("Download disabled Oracle configuration")}</button>
            <button type="submit" value="revoke" formNoValidate disabled={pending}>{t("Revoke Oracle test")}</button>
          </div></div></details>
          {oracleSelected&&<div role="status" style={{gridColumn:"1/-1",fontSize:13,border:"1px solid #d8e0e8",borderRadius:8,padding:10}}>
            {oracleStatus?.router_id===Number(oracleSelected)?<><strong>{t("Oracle test")}: {t(oracleStatus.state)}</strong>{oracleStatus.host?<> · {oracleStatus.host}:{oracleStatus.port}</>:null}{oracleStatus.reason?<> · {t(oracleStatus.reason)}</>:null}{oracleStatus.state==="passed"&&oracleStatus.serial_verification==="not_checked"&&<> · {t("Serial not checked")}</>}{oracleStatus.verified_at?<> · {formatBdTimestamp(oracleStatus.verified_at)}</>:null}<div>{t("No active monitoring or ingestion is enabled by this test.")}</div></>:t("Oracle test status unavailable / loading")}
          </div>}
        </form>:<p style={{fontSize:13}}>{t("Select or link an existing router in HTTPS setup before preparing Oracle configuration.")} <a href="#https-router-setup" onClick={()=>setConnectionDialogOpen(false)}>{t("Open existing setup")}</a></p>}
      </div>}
      <fieldset className="nm-router-fieldset nm-router-protocol" data-section-key="mikrotik-saved-router-settings">
        <legend>{t("Primary & failover connections")}</legend>
        <div className="nm-router-fields">
          <label style={label}>{t("Existing router for settings")}<select style={input} value={settingsRouterId} onChange={e=>{setSettingsRouterId(e.target.value);setInlineSettings({failover:false,collection:false});}} disabled={pending||dialogEditId!==null||!savedSettingsRouters.length}><option value="">{t("Select router")}</option>{savedSettingsRouters.map(r=><option key={r.id} value={r.id}>{r.name} · #{r.id}</option>)}</select></label>
          <button type="button" className="nm-dialog-close" disabled={pending||!settingsRouter} aria-expanded={inlineSettings.failover} onClick={()=>openSavedSettings("failover")}>{t("HTTPS REST / Tunnel / Agent failover")} {inlineSettings.failover?"▴":"▾"}</button>
          <small className="nm-router-help">{t("Register a new router first, or choose an existing active router. Open its saved connection priorities without changing credentials or collection.")}</small>
        </div>
        {connectionDialogOpen&&settingsRouter&&inlineSettings.failover&&<RouterFailoverSettings key={"modal-mode-"+settingsRouter.id} id={settingsRouter.id} name={settingsRouter.name} canManage={canManage} autoProbe={false} compact/>}
      </fieldset>
      <fieldset className="nm-router-fieldset nm-router-protocol" data-section-key="mikrotik-discovery-settings">
        <legend>{t("Auto-discovery & connected devices")}</legend>
        {!dialogRouter&&registrationTransport==="api-ssl"&&sslRoute==="direct"&&<div className="nm-new-router-collection"><CollectionPresetField form="nm-direct-router-form"/><small className="nm-router-help">{t("Configure individual collection features and failover for a saved router below.")}</small></div>}
        <div className="nm-router-fields">
          <button type="button" className="nm-dialog-close" disabled={pending||!settingsRouter} aria-expanded={inlineSettings.collection} onClick={()=>openSavedSettings("collection")}>{t("Discovery / monitoring settings")} {inlineSettings.collection?"▴":"▾"}</button>
          <a href="#https-router-setup" onClick={()=>setConnectionDialogOpen(false)}>{t("Open existing router script setup")} ↗</a>
          <small className="nm-router-help">{t("Enable discovery, ping, traffic and monitoring in the existing collection panel. Live OLT, switch and ONU results require verified reports.")}</small>
        </div>
        {connectionDialogOpen&&settingsRouter&&inlineSettings.collection&&<RouterCollectionSettings key={"modal-collection-"+settingsRouter.id} kind="inventory" id={settingsRouter.id} name={settingsRouter.name} canManage={canManage}/>}
      </fieldset>
      </div>
      <footer className="nm-dialog-footer">
        <a className="nm-dialog-close nm-script-link" href="#https-router-setup" aria-disabled={pending} onClick={event=>{if(pending)event.preventDefault();else setConnectionDialogOpen(false);}}>{t("Generate Router Script")}</a>
        <span role="status" className="nm-dialog-result" style={{color:result?.error?"#b42318":result?.success?"#087443":"var(--nm-form-muted)"}}>{result?.error||result?.message||(registrationTransport==="api-ssl"&&sslRoute==="direct"?t("Saving runs a read-only /system/resource/print check first."):"")}</span>
        <div className="nm-dialog-footer-actions">
          <button type="button" className="nm-dialog-close" disabled={pending} onClick={()=>setConnectionDialogOpen(false)}>{t("Close")}</button>
          {registrationTransport==="api-ssl"&&sslRoute==="direct"&&<button style={button} className="nm-dialog-save" type="submit" form="nm-direct-router-form" disabled={pending||dialogRouterMissing}>{pending?t("Testing…"):t(dialogRouter?"Test & Save Connection":"Test & Save Server")}</button>}
          {oracleView&&canEditTelemetry&&!routerAccessDenied&&oracleEligible.length>0&&(!dialogEditId||oracleEligible.some(r=>r.id===dialogEditId))&&<button type="submit" className="nm-dialog-save" form="nm-oracle-router-form" value="queue" style={button} disabled={pending}>{pending?t("Testing…"):t("Test & Save via Oracle")}</button>}
          {registrationTransport==="https-agent"&&<a className="nm-dialog-save nm-dialog-close" href="#https-router-setup" onClick={()=>setConnectionDialogOpen(false)}>{t("Open HTTPS / CGNAT Router Setup")}</a>}
        </div>
      </footer></dialog>}
      {!canManage&&<p style={{fontSize:13,color:"#64748b"}}>{t("You have read-only access to MikroTik routers in your assigned Branch/POP scope.")}</p>}
    </section>
    <section id="mikrotik-saved-routers" className="nm-router-inventory" style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:9,padding:16}}>
      <h2 style={{fontSize:18,margin:"0 0 6px",color:"#18364d"}}>{t("Saved Routers")}</h2>
      <div role="group" aria-label={t("Router registration status")} style={{display:"flex",gap:8,marginBottom:12,flexWrap:"wrap"}}>
        <button type="button" onClick={()=>setRouterView("active")} style={{...button,padding:"7px 12px",background:routerView==="active"?"#1e415c":"#e5e7eb",color:routerView==="active"?"#fff":"#334155"}}>{t("Active Routers (")}{(routerLoadError||routerAccessDenied||standalone===null)?"?":savedRouters.filter(r=>r.is_active===1&&r.ui_hidden!==1).length+unlinked.filter(r=>r.is_active===1).length})</button>
        <button type="button" onClick={()=>setRouterView("archived")} style={{...button,padding:"7px 12px",background:routerView==="archived"?"#1e415c":"#e5e7eb",color:routerView==="archived"?"#fff":"#334155"}}>{t("Archived Routers (")}{(routerLoadError||routerAccessDenied||standalone===null)?"?":savedRouters.filter(r=>r.is_active!==1).length+unlinked.filter(r=>r.is_active!==1).length})</button>
        <button type="button" onClick={()=>setRouterView("hidden")} style={{...button,padding:"7px 12px",background:routerView==="hidden"?"#1e415c":"#e5e7eb",color:routerView==="hidden"?"#fff":"#334155"}}>Hidden (Still Active) ({(routerLoadError||routerAccessDenied)?"?":savedRouters.filter(r=>r.is_active===1&&r.ui_hidden===1).length})</button>
      </div>
      <p style={{fontSize:13,color:"#64748b",margin:"0 0 12px"}}>{t("RouterOS API-SSL must be reachable from ERP through a public address with a trusted TLS certificate. Private LAN addresses are blocked.")}</p>
      {(routerLoadError||routerAccessDenied) && <div role="alert" style={{padding:12,marginBottom:12,background:"#fff7ed",border:"1px solid #fed7aa",borderRadius:8,color:"#9a3412",fontSize:13}}>{t("Router inventory or Branch/POP information is temporarily unavailable. Changes are disabled for safety; refresh to retry. No saved records were changed.")}</div>}
      {standalone===null&&<p role="status">{t("HTTPS registrations are temporarily unavailable.")}</p>}
      {visibleInventory.length===0&&visibleTelemetry.length===0?<div style={{padding:16,background:"#f6f8fc",borderRadius:8,color:"#64748b",fontSize:14}}>{(routerLoadError||routerAccessDenied)?t("Router list temporarily unavailable; no saved records were changed."):routerView==="archived"?t("No archived routers."):routerView==="hidden"?t("No routers hidden from the API-SSL list."):t("No active routers to display.")}</div>:<div className="nm-router-table-scroll" style={{overflowX:"auto"}}><table className="nm-router-table" role="table" style={{width:"100%",borderCollapse:"collapse",fontSize:13}}><thead role="rowgroup"><tr role="row">{["Server","API endpoint","RouterOS","Live HTTPS Status","PPPoE Agent","Last API Test","Action"].map(x=><th scope="col" role="columnheader" key={x} style={{textAlign:"left",padding:10,background:"#24465d",color:"#fff"}}>{t(x)}</th>)}</tr></thead><tbody role="rowgroup">{visibleInventory.map(router=><tr role="row" key={router.id}>
        <td role="cell" data-label={t("Server")} style={{padding:10,borderBottom:"1px solid #e9edf1"}}><strong>{router.name}</strong><div style={{fontSize:11,color:"#6b7786"}}>User: {router.username} · {router.branch_name||t("Main / Unassigned")}{router.pop_name?" · "+router.pop_name:""}</div></td>
        <td role="cell" data-label={t("API endpoint")} style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{router.api_ssl_configured===0||router.port<=0||router.host.toLowerCase().endsWith(".invalid")?<><strong data-tone="warning" style={{color:"#9a6700"}}>{t("HTTPS-only inventory record")}</strong><div style={{fontSize:11,color:"#64748b"}}>{t("Public API-SSL endpoint is not configured. The placeholder address is not reachable; HTTPS push continues separately.")}</div></>:<>{router.host}:{router.port}<div style={{fontSize:11,color:"#6b7786"}}>API {router.protocol_version} · timeout {router.timeout_seconds}s</div></>}</td>
        <td role="cell" data-label={t("RouterOS")} style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{router.routeros_version||"—"}<div style={{fontSize:11,color:"#6b7786"}}>{router.board_name||""}</div></td>
        <td role="cell" data-label={t("Live HTTPS Status")} style={{padding:10,borderBottom:"1px solid #e9edf1"}}><strong data-tone={router.telemetry_router_id?(router.telemetry_online?"online":router.telemetry_last_seen_at?"offline":"warning"):"unknown"} style={{color:router.telemetry_router_id?(router.telemetry_online?"#087443":"#b42318"):"#64748b"}}>{router.telemetry_router_id?(router.telemetry_online?t("Online"):router.telemetry_last_seen_at?t("Offline"):t("Waiting for first heartbeat")):"Not linked"}</strong><div style={{fontSize:11,color:"#6b7786"}}>Last HTTPS: {formatBdTimestamp(router.telemetry_last_seen_at)}</div><div style={{fontSize:11,color:"#64748b"}}>{router.telemetry_router_id?"Heartbeat-based · 120s window":"Link the existing HTTPS router to see live status"}</div></td>
        <td role="cell" data-label={t("PPPoE Agent")} style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{router.connection_mode==="router_agent"?<><strong data-tone={router.router_agent_online===1?"online":router.router_agent_last_seen_at?"offline":"warning"} style={{color:router.router_agent_online===1?"#087443":"#b42318"}}>{router.router_agent_online===1?"Online":router.router_agent_last_seen_at?"Offline / stale":"Never checked in"}</strong><div style={{fontSize:11,color:"#6b7786"}}>Agent {router.router_agent_version||"—"} · Last poll: {formatBdTimestamp(router.router_agent_last_seen_at||null)}</div><div style={{fontSize:11,color:"#64748b"}}>{t("Authenticated /api/mikrotik/agent/poll · 120s window")}</div></>:<span style={{color:"#64748b"}}>{t("Not in Router Agent mode")}</span>}</td>
        <td role="cell" data-label={t("Last API Test")} style={{padding:10,borderBottom:"1px solid #e9edf1",color:router.last_test_status==="connected"?"#087443":"#9a6700"}}>{router.api_ssl_configured===0||router.port<=0||router.host.toLowerCase().endsWith(".invalid")?<><strong data-tone="warning" style={{color:"#9a6700"}}>{t("API-SSL not configured")}</strong><div style={{fontSize:11,color:"#64748b"}}>{t("Previous test metadata is not evidence of API-SSL connectivity.")}</div></>:<>{router.last_test_status==="connected"?"Last test passed":router.last_test_status||"Not tested"}<div style={{fontSize:11,color:"#6b7786"}}>{formatBdTimestamp(router.last_test_at)}</div><div style={{fontSize:11,color:"#64748b"}}>{t("Historical API test — not live status")}</div></>}</td>
        <td role="cell" data-label={t("Action")} style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{canManage?<div style={{display:"flex",flexWrap:"wrap",gap:6}}>
          {router.is_active===1&&canEditTelemetry&&oracleEligible.some(r=>r.id===router.id)&&<button type="button" name="mikrotik-row-oracle-connection" disabled={pending} onClick={()=>openRouterConnection(router)} style={{...button,padding:"7px 10px"}}>{t("Test / Edit Connection")}</button>}
          {router.is_active===1&&collectionButton("inventory",router.id)}
          <button type="button" disabled={pending} onClick={()=>setModeSettingsRouter(modeSettingsRouter?.id===router.id?null:router)} style={{...button,padding:"7px 10px",background:"#0f766e"}}>3 Modes</button>
          <button type="button" disabled={pending} onClick={()=>{if(router.is_active===1)openRouterSettings(router);else{setEditRouterId(router.id);setEditName(router.name);setEditTimeout(String(router.timeout_seconds));}}} style={{...button,padding:"7px 10px",background:"#226a97"}}>{t("Edit")}</button>
          {router.is_active===1&&router.connection_mode==="router_agent"?<button type="button" disabled={pending||agentTokenBusy!==null} onClick={()=>void rotateRouterAgentToken(router)} title={t("Stage a key and prepare the combined Router Agent 1.22 and read-only telemetry installer. Nothing changes on RouterOS until you paste it into its terminal.")} style={{...button,padding:"7px 10px",background:"#7c3aed"}}>{agentTokenBusy===router.id?"Preparing…":"Install 2 Scripts / Stage Key"}</button>:null}
          <form method="post" action="/api/mikrotik/routers" onSubmit={changeRouterArchive}><input type="hidden" name="op" value={router.is_active?"archive":"restore"}/><input type="hidden" name="id" value={router.id}/><button title={t(router.is_active?"Reversible archive only; active linked routers are protected":"Restore the archived router")} type="submit" style={{...button,background:router.is_active?"#b42318":"#087443",padding:"7px 10px"}} disabled={pending}>{router.is_active?"Remove (Archive)":"Restore"}</button></form>{router.is_active===1?<form onSubmit={changeRouterVisibility}><input type="hidden" name="op" value={router.ui_hidden===1?"show-list":"hide-list"}/><input type="hidden" name="id" value={router.id}/><button type="submit" title={t("UI-only visibility: keeps router active for HTTPS Telemetry, PPPoE and customers")} disabled={pending} style={{...button,padding:"7px 10px",background:router.ui_hidden===1?"#087443":"#475569"}}>{router.ui_hidden===1?"Show Again":"Hide from API-SSL List"}</button></form>:null}</div>:<span style={{color:"#64748b"}}>{t("View only")}</span>}</td>
      </tr>)}{visibleTelemetry.map(router=><tr role="row" key={"https-"+router.id} data-registration-type="standalone-https">
        <td role="cell" data-label={t("Server")} style={{padding:10}}><strong>{router.name}</strong><div>{t("HTTPS registration")} #{router.id}</div></td>
        <td role="cell" data-label={t("API endpoint")} style={{padding:10}}>HTTPS / CGNAT</td><td role="cell" data-label={t("RouterOS")}>—</td>
        <td role="cell" data-label={t("Live HTTPS Status")} style={{padding:10}}>{router.last_seen_at?(router.telemetry_online?t("Online"):t("Offline")):t("Waiting for first heartbeat")}
          {router.last_seen_at&&<div>{t("Last seen")} · {formatBdTimestamp(router.last_seen_at)}</div>}
        </td><td role="cell" data-label={t("PPPoE Agent")}>{t("Inventory not linked")}</td><td role="cell" data-label={t("Last API Test")}>—</td>
        <td role="cell" data-label={t("Action")}><div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
          {canEditTelemetry&&router.is_active===1&&collectionButton("telemetry",router.id)}
          {canManage&&canEditTelemetry&&<button type="button" aria-controls="https-router-setup" onClick={()=>{setEditRouterId(null);setRequestedRegistration({id:router.id,editName:router.name});document.getElementById("https-router-setup")?.scrollIntoView({block:"start"});}} style={{...button,padding:"7px 10px",background:"#226a97"}}>{t("Edit")}</button>}
          <a href="#https-router-setup" onClick={()=>setRequestedRegistration({id:router.id})}>{t("HTTPS router setup")}</a>
        </div></td>
      </tr>)}</tbody></table></div>}
      {selectedCollectionRouter&&collectionTarget&&!routerLoadError&&!routerAccessDenied&&<RouterCollectionSettings
        key={collectionTarget.kind+":"+collectionTarget.id} kind={collectionTarget.kind} id={collectionTarget.id} telemetryId={settingsTelemetryId} name={selectedCollectionRouter.name} canManage={canManage}/>}
      {modeSettingsRouter&&!routerLoadError&&!routerAccessDenied&&savedRouters.some(r=>r.id===modeSettingsRouter.id&&r.is_active===1)&&<RouterFailoverSettings key={modeSettingsRouter.id} id={modeSettingsRouter.id} name={modeSettingsRouter.name} canManage={canManage} onInstall={modeSettingsRouter.connection_mode==="router_agent"?undefined:()=>void rotateRouterAgentToken(modeSettingsRouter)}/>}
      {canManage&&!routerLoadError&&!routerAccessDenied&&frozenV7&&<FrozenV7ReviewPanel data={frozenV7}/>}
      {agentTokenError?<div role="alert" style={{marginTop:12,padding:11,border:"1px solid #fecaca",borderRadius:8,background:"#fff1f2",color:"#991b1b",fontSize:13}}>{agentTokenError}</div>:null}
      {stagedAgentToken?<div role="group" aria-label={t("One-time MikroTik Router Agent installer")} style={{display:"grid",gap:10,marginTop:14,padding:14,border:"1px solid #f0abfc",background:"#fdf4ff",borderRadius:10}}>
        <strong style={{color:"#701a75"}}>{stagedAgentToken.routerName} · two-script MikroTik installer</strong>
        <p style={{margin:0,fontSize:13,lineHeight:1.5,color:"#4a2552"}}>{t("Paste the single block into the MikroTik terminal. It safely adds or updates exactly two core scripts:")} <code>jos-erp-router-agent</code> {t("for PPPoE control and accounting, and")} <code>jos-erp-telemetry-heartbeat</code> {t("for read-only router health, interfaces, traffic, and ping telemetry.")} {t("The second script reuses the staged Router Agent key only for this linked router; no separate telemetry key is generated or rotated. Existing schedules are preserved, a missing monitor schedule is added at 30 seconds, and")} <code>Email-BKP</code> {t("is untouched. If script names, router endpoint or schedule ownership do not match, installation stops safely. Verify Agent 1.22 and fresh telemetry after the router checks in.")}</p>
        <textarea aria-label={t("One-time two-script MikroTik installer")} readOnly autoComplete="off" spellCheck={false} value={buildStagedAgentInstaller(stagedAgentToken.token)} onFocus={event=>event.currentTarget.select()} rows={14} style={{width:"100%",minWidth:0,boxSizing:"border-box",resize:"vertical",border:"1px solid #d8b4fe",borderRadius:8,padding:10,fontFamily:"monospace",fontSize:12,whiteSpace:"pre",background:"#1e293b",color:"#f8fafc"}}/>
        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button type="button" onClick={()=>downloadAgentScript("monitor")}>jos_monitor.rsc</button><button type="button" onClick={()=>downloadAgentScript("pppoe")}>jos_pppoe.rsc</button><button type="button" onClick={()=>void copyStagedAgentInstaller()} style={{...button,padding:"8px 12px",background:"#7c3aed"}}>{agentInstallerCopied?t("Installer copied"):t("Copy MikroTik installer")}</button><button type="button" onClick={()=>{setAgentTokenResult(null);setAgentTokenCopied(false);setAgentInstallerCopied(false);}} style={{...button,padding:"8px 12px",background:"#64748b"}}>{t("Hide installer")}</button></div>
        <details style={{fontSize:12,color:"#6b4b70"}}><summary style={{cursor:"pointer"}}>{t("Manual fallback: show token only")}</summary><div style={{display:"grid",gap:7,marginTop:8}}><input aria-label={t("One-time Router Agent token manual fallback")} readOnly autoComplete="off" spellCheck={false} value={stagedAgentToken.token} onFocus={event=>event.currentTarget.select()} style={{width:"100%",minWidth:0,height:42,border:"1px solid #d8b4fe",borderRadius:8,padding:"0 11px",fontFamily:"monospace",fontSize:13}}/><button type="button" onClick={()=>void copyStagedAgentToken()} style={{...button,padding:"8px 12px",background:"#475569",justifySelf:"start"}}>{agentTokenCopied?"Copied":"Copy token"}</button></div></details>
        <small style={{color:"#6b4b70"}}>{t("Hiding clears the one-time installer and token from this screen. If you lose it before the router checks in, stage a fresh key; the current key remains valid meanwhile.")}</small>
      </div>:null}
      {canManage&&editRouterId!==null?<form onSubmit={saveMetadata} style={{display:"grid",gap:10,marginTop:15,border:"1px solid #cbd5e1",background:"#f8fafc",padding:14,borderRadius:10,gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",alignItems:"end"}}>
        <input type="hidden" name="op" value="edit-metadata"/><input type="hidden" name="id" value={editRouterId}/>
        <label style={label}>{t("Router Display Name")}<input style={input} name="name" value={editName} onChange={e=>setEditName(e.target.value)} maxLength={80} required/></label>
        <label style={label}>{t("API Timeout (seconds)")}<input style={input} name="timeoutSeconds" type="number" min={5} max={30} value={editTimeout} onChange={e=>setEditTimeout(e.target.value)} required/></label>
        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button type="submit" disabled={pending} style={button}>{t("Save Edit")}</button><button type="button" onClick={()=>setEditRouterId(null)} style={{...button,background:"#64748b"}}>{t("Cancel")}</button></div>
        <p style={{gridColumn:"1/-1",fontSize:12,margin:0,color:"#475569"}}>{t("Live-safe edit: name and timeout only. Existing host, credentials, Router ID, HTTPS telemetry, PPPoE mappings and scheduler are unchanged.")}</p>
      </form>:null}
      {canManage&&!routerLoadError&&editRouterId!==null&&savedRouters.find(r=>r.id===editRouterId&&r.is_active===1)&&(()=>{
        const selected=savedRouters.find(r=>r.id===editRouterId)!;
        return <form className="nm-router-oracle-form" key={"api-ssl-"+selected.id} onSubmit={saveMetadata} data-section-key="mikrotik-api-ssl-edit" style={{display:"grid",gap:12,marginTop:14,padding:14,border:"1px solid #cbd5e1",borderRadius:10,gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))"}}>
          <h3 style={{gridColumn:"1/-1",margin:0}}>{t("Device Connection Settings")} · {selected.name}</h3>
          <input type="hidden" name="op" value="edit-api-ssl"/><input type="hidden" name="id" value={selected.id}/>
          <label style={label}>{t("Public IP / DNS")}<input style={input} name="host" defaultValue={selected.host.endsWith(".invalid")?"":selected.host} required maxLength={253}/></label>
          <label style={label}>{t("API-SSL port")}<input style={input} name="port" type="number" defaultValue={selected.port>0?selected.port:8729} min={1} max={65535} required/></label>
          <label style={label}>{t("API username")}<input style={input} name="username" defaultValue={selected.username} required maxLength={128} autoComplete="off"/></label>
          <label style={label}>{t("New API password")}<input style={input} name="password" type="password" autoComplete="new-password" maxLength={256} placeholder={t("Leave blank to keep existing password at same endpoint")}/></label>
          <p style={{gridColumn:"1/-1",fontSize:12,margin:0}}>{t("Test & Save verifies API-SSL before updating this exact Router ID. Changing endpoint requires explicit credentials and matching verified hardware serial. Private / CGNAT continues through the existing outbound agent. Oracle private API-SSL sync is not active yet.")}</p>
          <div style={{gridColumn:"1/-1",display:"flex",gap:8,flexWrap:"wrap"}}><button type="submit" disabled={pending} style={button}>{pending?t("Testing…"):t("Test & Save Connection")}</button><button type="button" disabled={pending} style={{...button,background:"#0f766e"}} onClick={()=>setModeSettingsRouter(selected)}>{t("3 Modes / Failover")}</button></div>
          {result?.error&&<div role="alert" style={{gridColumn:"1/-1",color:"#b42318"}}>{result.error}</div>}
        </form>;
      })()}
    </section>
    {savedRouters.some(r=>r.connection_mode==="router_agent")?<p style={{margin:0,padding:"10px 14px",border:"1px solid #bfdbfe",borderRadius:9,background:"#eff6ff",fontSize:13,color:"#1e3a8a"}}>{t("JOS Router Agent status is shown in the PPPoE Agent column above. The separate")} <code>jos-erp-router-agent</code> {t("script uses")} <code>/api/mikrotik/agent/poll</code> {t("for PPPoE control and accounting. The existing")} <code>jos-erp-telemetry-heartbeat</code> {t("keeps its own telemetry credential and continues independently. The PPPoE Webhook setup below is a separate integration. Do not generate or rotate a separate webhook key for the working Router Agent.")}</p>:null}
    <MikrotikPppoeAgentSetup routers={savedRouters} canManage={canManage} setupVisibleInSettings={Boolean(settingsTelemetryId)} branches={branches} pops={pops} requestedRegistration={requestedRegistration} onRegistrationChanged={reloadRouters}/>
    <section style={{background:"#eff8ff",border:"1px solid #bae6fd",borderRadius:12,padding:18}}>
      <h2 style={{fontSize:17,margin:"0 0 5px",color:"#164e63"}}>{t("RADIUS usage accounting")}</h2>
      <p style={{fontSize:13,lineHeight:1.55,color:"#36546a",margin:0}}>{t("No separate RADIUS server/database is needed if this router supports MikroTik User Manager. The planned setup keeps PPPoE authentication in the router's local secrets and uses RADIUS for accounting only. User Manager package/model support will be checked before enabling it.")}</p>
    </section>
  </div>;
}


type AdminRow={id:number;name:string;email:string;phone?:string|null;is_active:number;created_at?:string};
function AdminSecuritySettings(){
  const { t } = useUiLanguage();
  const [admins,setAdmins]=useState<AdminRow[]>([]);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [error,setError]=useState("");
  const [form,setForm]=useState({name:"",email:"",phone:"",password:""});
  async function load(){
    setLoading(true);setError("");
    try{const response=await fetch("/api/admin-users",{credentials:"same-origin",headers:{Accept:"application/json"}});
      const data=await response.json() as {success?:boolean;admins?:AdminRow[];error?:string};
      if(!response.ok||!data.success)throw new Error(data.error||"Could not load administrator accounts.");
      setAdmins(data.admins||[]);
    }catch(e){setError(e instanceof Error?e.message:"Could not load administrator accounts.");}
    finally{setLoading(false);}
  }
  useEffect(()=>{void load();},[]);
  async function create(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault();setBusy(true);setNotice("");setError("");
    try{
      const response=await fetch("/api/admin-users",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify(form)});
      const data=await response.json() as {success?:boolean;message?:string;error?:string};
      if(!response.ok||!data.success)throw new Error(data.error||"Could not create administrator.");
      setNotice(data.message||"Administrator account created.");setForm({name:"",email:"",phone:"",password:""});await load();
    }catch(e){setError(e instanceof Error?e.message:"Could not create administrator.");}
    finally{setBusy(false);}
  }
  const input:React.CSSProperties={width:"100%",height:43,boxSizing:"border-box",border:"1px solid #d8e2ea",borderRadius:9,padding:"0 12px",fontSize:14,background:"#fff"};
  const label:React.CSSProperties={display:"grid",gap:6,fontSize:12,fontWeight:700,color:"#405568"};
  return <main style={{maxWidth:1100,display:"grid",gap:16,color:"#18364d"}}>
    <header><div style={{fontSize:12,color:"#718096"}}>{t("JupiterBD ERP / Settings / Security")}</div><h1 style={{fontSize:25,margin:"7px 0"}}>{t("Admin & Security")}</h1><p style={{margin:0,color:"#64748b",fontSize:13}}>{t("Manage administrator accounts and protect privileged access.")}</p></header>
    {notice&&<div role="status" style={{padding:12,borderRadius:9,background:"#ecfdf5",color:"#047857",fontSize:13}}>{notice}</div>}
    {error&&<div role="alert" style={{padding:12,borderRadius:9,background:"#fff1f0",color:"#a33b35",fontSize:13}}>{error}</div>}
    <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:13,padding:20}}>
      <h2 style={{fontSize:18,margin:"0 0 6px"}}>{t("Create administrator account")}</h2>
      <p style={{fontSize:13,color:"#64748b",lineHeight:1.6,margin:"0 0 16px"}}>{t("Only an existing Admin or Super Admin can create another administrator account. Administrator accounts have broad ERP access; create them only for trusted personnel. The new user must sign in with the credentials you provide.")}</p>
      <form onSubmit={create} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:12,alignItems:"end"}}>
        <label style={label}>{t("Full name")}<input style={input} value={form.name} onChange={e=>setForm(v=>({...v,name:e.target.value}))} required maxLength={150}/></label>
        <label style={label}>{t("Email address")}<input style={input} type="email" value={form.email} onChange={e=>setForm(v=>({...v,email:e.target.value}))} required maxLength={254}/></label>
        <label style={label}>{t("Phone (optional)")}<input style={input} value={form.phone} onChange={e=>setForm(v=>({...v,phone:e.target.value}))} maxLength={30}/></label>
        <label style={label}>{t("Temporary password")}<input style={input} type="password" autoComplete="new-password" value={form.password} onChange={e=>setForm(v=>({...v,password:e.target.value}))} required minLength={10} maxLength={256}/></label>
        <button type="submit" disabled={busy} style={{height:43,border:0,borderRadius:9,padding:"0 18px",background:"#174b64",color:"#fff",fontWeight:700,cursor:busy?"wait":"pointer"}}>{busy?"Creating…":"Create Admin"}</button>
      </form>
      <p style={{fontSize:11,color:"#8795a3",margin:"12px 0 0"}}>{t("Passwords are stored as salted PBKDF2 hashes. Plain-text passwords are not saved. Duplicate email addresses are rejected.")}</p>
    </section>
    <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:13,padding:20}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}><div><h2 style={{fontSize:18,margin:"0 0 5px"}}>{t("Administrator accounts")}</h2><p style={{fontSize:12,color:"#64748b",margin:0}}>{t("Admin and Super Admin account directory")}</p></div><button onClick={()=>void load()} disabled={loading} style={{border:"1px solid #cbd5e1",background:"#fff",borderRadius:8,padding:"8px 12px",cursor:"pointer"}}>{t("Refresh")}</button></div>
      {loading?<p style={{fontSize:13,color:"#64748b"}}>{t("Loading administrator accounts…")}</p>:admins.length===0?<p style={{fontSize:13,color:"#64748b"}}>{t("No administrator accounts were returned.")}</p>:<div style={{overflowX:"auto",marginTop:14}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:13,minWidth:480}}><thead><tr>{["Administrator","Email","Phone","Status"].map(x=><th key={x} style={{textAlign:"left",padding:10,background:"#f4f7fa",borderBottom:"1px solid #e2e8f0"}}>{t(x)}</th>)}</tr></thead><tbody>{admins.map(a=><tr key={a.id}><td style={{padding:10,borderBottom:"1px solid #edf1f5"}}>{a.name}</td><td style={{padding:10,borderBottom:"1px solid #edf1f5"}}>{a.email}</td><td style={{padding:10,borderBottom:"1px solid #edf1f5"}}>{a.phone||"—"}</td><td style={{padding:10,borderBottom:"1px solid #edf1f5"}}>{a.is_active?"Active":"Inactive"}</td></tr>)}</tbody></table></div>}
    </section>
    <section style={{background:"#f7fafc",border:"1px solid #e2e8f0",borderRadius:12,padding:16,fontSize:12,color:"#526579",lineHeight:1.6}}>
      <strong>{t("Security rules")}</strong><ul style={{margin:"8px 0 0",paddingLeft:18}}><li>{t("Admin creation is enforced on the server and restricted to existing Admin / Super Admin sessions.")}</li><li>{t("Every new administrator account is recorded in the security audit log.")}</li><li>{t("Initial system bootstrap remains token-protected and cannot be repeated after the first account is created.")}</li></ul>
    </section>
  </main>;
}

type HrmDevice={vendor_label?:string|null;firmware_version?:string|null;id:number;device_name:string;vendor:string;model:string|null;serial_number:string|null;device_uid:string;branch_name:string|null;location_name:string|null;connection_mode:string;status:string;last_sync_at:string|null};
function StaffHrmPage(){
 const { t } = useUiLanguage();
 const [devices,setDevices]=useState<HrmDevice[]>([]);const [payroll,setPayroll]=useState<any[]>([]);const [attendance,setAttendance]=useState<any[]>([]);const [month,setMonth]=useState(new Date().toISOString().slice(0,7));const [notice,setNotice]=useState("");const [error,setError]=useState("");const [busy,setBusy]=useState(false);
 const [form,setForm]=useState({device_name:"",vendor:"ZKTeco",model:"",firmware_version:"",adapter_code:"",serial_number:"",device_uid:"",branch_name:"",location_name:""});
 const [selfie,setSelfie]=useState<Blob|null>(null),[selfieAt,setSelfieAt]=useState(0),[preview,setPreview]=useState(""),[cameraOpen,setCameraOpen]=useState(false);
 const videoRef=useRef<HTMLVideoElement|null>(null),streamRef=useRef<MediaStream|null>(null);
 useEffect(()=>{if(cameraOpen&&videoRef.current&&streamRef.current){videoRef.current.srcObject=streamRef.current;void videoRef.current.play().catch(()=>{});}},[cameraOpen]);
 useEffect(()=>()=>{streamRef.current?.getTracks().forEach(track=>track.stop());},[]);
 useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview);},[preview]);
 async function openSelfieCamera(){
  setError("");setNotice("");setSelfie(null);setSelfieAt(0);setPreview("");
  try{if(!navigator.mediaDevices?.getUserMedia)throw Error("Camera access is not available in this browser.");
   streamRef.current?.getTracks().forEach(track=>track.stop());
   streamRef.current=await navigator.mediaDevices.getUserMedia({video:{facingMode:"user",width:{ideal:720},height:{ideal:720}},audio:false});
   setCameraOpen(true);
  }catch(e){setCameraOpen(false);setError(e instanceof Error?e.message:"Camera permission is required for mobile attendance.");}
 }
 async function captureSelfie(){
  const video=videoRef.current;
  if(!video||!video.videoWidth||!video.videoHeight){setError("Camera is not ready. Please try again.");return;}
  const canvas=document.createElement("canvas"),ratio=Math.min(1,640/video.videoWidth);
  canvas.width=Math.round(video.videoWidth*ratio);canvas.height=Math.round(video.videoHeight*ratio);
  const ctx=canvas.getContext("2d");if(!ctx){setError("Could not capture selfie.");return;}
  ctx.drawImage(video,0,0,canvas.width,canvas.height);
  canvas.toBlob(blob=>{if(!blob||blob.size>650000||blob.size<3000){setError("Could not capture a valid selfie under 650 KB. Please retry.");return;}
    setSelfie(blob);setSelfieAt(Date.now());setPreview(URL.createObjectURL(blob));setCameraOpen(false);
    streamRef.current?.getTracks().forEach(track=>track.stop());streamRef.current=null;setError("");
  },"image/jpeg",0.75);
 }
 function closeCamera(){streamRef.current?.getTracks().forEach(track=>track.stop());streamRef.current=null;setCameraOpen(false);}

 async function load(){setError("");try{const [d,p,ar]=await Promise.all([fetch("/api/hrm/devices",{credentials:"same-origin"}),fetch("/api/hrm/payroll?month="+encodeURIComponent(month),{credentials:"same-origin"}),fetch("/api/hrm/attendance?month="+encodeURIComponent(month),{credentials:"same-origin"})]);const [dj,pj,aj]=await Promise.all([d.json(),p.json(),ar.json()]) as [any,any,any];if(d.ok&&dj.success)setDevices(dj.devices||[]);if(p.ok&&pj.success)setPayroll(pj.payroll||[]);if(ar.ok&&aj.success)setAttendance(aj.attendance||[]);if(!ar.ok&&!d.ok&&!p.ok)throw new Error(aj.error||dj.error||pj.error||"HRM access is not enabled for this account.");}catch(e){setError(e instanceof Error?e.message:"HRM data could not be loaded.");}}
 useEffect(()=>{void load();},[month]);
 async function addDevice(e:React.FormEvent<HTMLFormElement>){e.preventDefault();setBusy(true);setNotice("");setError("");try{const r=await fetch("/api/hrm/devices",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(form)});const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Device registration failed.");setNotice(j.message);setForm({device_name:"",vendor:"ZKTeco",model:"",firmware_version:"",adapter_code:"",serial_number:"",device_uid:"",branch_name:"",location_name:""});await load();}catch(e){setError(e instanceof Error?e.message:"Device registration failed.");}finally{setBusy(false);}}
 async function punch(punch_type:"check_in"|"check_out"|"break_start"|"break_end"){
  if(!selfie||Date.now()-selfieAt>120000){setError(t("Take a new selfie before each Check-in, Lunch Out, Lunch In, and Check-out (within 2 minutes)."));return;}
  setBusy(true);setNotice("");setError("");
  if(!navigator.geolocation){setBusy(false);setError(t("GPS location is unavailable on this device."));return;}
  navigator.geolocation.getCurrentPosition(async pos=>{
   try{
    const form=new FormData();
    form.set("punch_type",punch_type);form.set("latitude",String(pos.coords.latitude));form.set("longitude",String(pos.coords.longitude));
    form.set("accuracy",String(pos.coords.accuracy));form.set("position_timestamp",String(pos.timestamp));form.set("selfie_captured_at",String(selfieAt));
    form.set("selfie",new File([selfie],"live-attendance-selfie.jpg",{type:"image/jpeg"}));
    const r=await fetch("/api/hrm/attendance",{method:"POST",credentials:"same-origin",body:form});
    const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Attendance punch failed.");
    setNotice(j.message);setSelfie(null);setSelfieAt(0);setPreview("");
    await load();
   }catch(e){setError(e instanceof Error?e.message:"Attendance punch failed.");}finally{setBusy(false);}
  },e=>{setBusy(false);setError(e.code===1?t("Location permission must be allowed for attendance."):t("GPS location could not be determined. Turn on device location and try again."));},{enableHighAccuracy:true,maximumAge:0,timeout:15000});
 }
 async function approvePayroll(payroll_id:number){setBusy(true);setNotice("");setError("");try{const r=await fetch("/api/hrm/payroll/approve",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({payroll_id})});const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Approval failed.");setNotice(j.message);await load();}catch(e){setError(e instanceof Error?e.message:"Approval failed.");}finally{setBusy(false);}}
 async function generate(){setBusy(true);setNotice("");setError("");try{const r=await fetch("/api/hrm/payroll",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({month})});const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Payroll generation failed.");setNotice(j.message+" Created: "+j.created+", existing unchanged: "+j.existing);await load();}catch(e){setError(e instanceof Error?e.message:"Payroll generation failed.");}finally{setBusy(false);}}
 const input:React.CSSProperties={width:"100%",boxSizing:"border-box",padding:10,border:"1px solid #d5dee7",borderRadius:8,fontSize:13};const label:React.CSSProperties={display:"grid",gap:5,fontSize:12,fontWeight:700,color:"#405568"};
 return <main style={{maxWidth:1200,display:"grid",gap:16,color:"#18364d"}}><header><div style={{fontSize:12,color:"#718096"}}>{t("JupiterBD ERP / HRM")}</div><h1 style={{fontSize:25,margin:"7px 0"}}>{t("Staff, Attendance & Payroll")}</h1><p style={{fontSize:13,color:"#64748b",margin:0}}>{t("ZKTeco, Hikvision and mobile attendance source registration with controlled payroll draft generation.")}</p></header>
 {notice&&<p role="status" style={{padding:12,background:"#ecfdf5",color:"#047857",borderRadius:8,fontSize:13}}>{notice}</p>}{error&&<p role="alert" style={{padding:12,background:"#fff1f0",color:"#a33b35",borderRadius:8,fontSize:13}}>{error}</p>}
 <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:15,display:"flex",gap:9,alignItems:"center",flexWrap:"wrap"}}><a href="/modules/hrm-staff" style={{padding:"10px 13px",background:"#123b59",color:"#fff",borderRadius:8,fontWeight:700,fontSize:13}}>{t("Staff Directory")}</a><a href="/modules/hrm-attendance-report" style={{padding:"10px 13px",background:"#123b59",color:"#fff",borderRadius:8,fontWeight:700,fontSize:13}}>{t("Attendance Report & Payroll Rules")}</a><a href="/modules/hrm-locations" style={{padding:"10px 13px",background:"#e8f3fc",color:"#123b59",borderRadius:8,fontWeight:700,fontSize:13}}>{t("Approved Mobile Attendance Locations")}</a><a href="/modules/hrm-my-attendance" style={{padding:"10px 13px",background:"#e8f8ff",color:"#1565a3",borderRadius:8,fontWeight:700,fontSize:13}}>{t("My Mobile GPS + Selfie Attendance")}</a><a href="/modules/hrm-attendance-history" style={{padding:"10px 13px",background:"#eafaf3",color:"#116b4b",borderRadius:8,fontWeight:700,fontSize:13}}>{t("Mobile + Device Attendance History")}</a><a href="/modules/hrm-device-enrollment" style={{padding:"10px 13px",background:"#ece8fb",color:"#583080",borderRadius:8,fontWeight:700,fontSize:13}}>{t("Biometric Device Enrollment")}</a><a href="/modules/hrm-my-payslips" style={{padding:"10px 13px",background:"#e8f3fc",color:"#123b59",borderRadius:8,fontWeight:700,fontSize:13}}>{t("My Payslips")}</a><a href="/modules/hrm-payroll-payments" style={{padding:"10px 13px",background:"#f1eefb",color:"#423080",borderRadius:8,fontWeight:700,fontSize:13}}>{t("Salary Payment Ledger")}</a><a href="/modules/hrm-final-settlements" style={{padding:"10px 13px",background:"#f0f4ea",color:"#3f6025",borderRadius:8,fontWeight:700,fontSize:13}}>{t("Final Settlement")}</a></section>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:16,display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}><div><strong style={{fontSize:17}}>{t("Leave Management")}</strong><p style={{fontSize:12,color:"#64748b",margin:"4px 0 0"}}>{t("Apply for leave, check balances, and process HR approvals based on permissions.")}</p></div><a href="/modules/leave" style={{background:"#123b59",padding:"11px 15px",borderRadius:9,color:"#fff",fontSize:13,fontWeight:700}}>{t("Open Leave Management")}</a></section>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><h2 style={{fontSize:18,margin:"0 0 6px"}}>{t("My GPS + Selfie Attendance")}</h2><p style={{fontSize:12,color:"#64748b"}}>{t("Mobile attendance requires camera and GPS permission. Take a new selfie for each Check-in, Lunch Out, Lunch In, and Check-out; the selfie and location are stored as private HR attendance records. Net work hours and overtime exclude the lunch break. Attendance is accepted only within an HR-approved office/branch location, and duplicate punches are rejected.")}</p><div style={{display:"grid",gap:10,marginTop:12}}>
   {!cameraOpen?<button disabled={busy} onClick={()=>void openSelfieCamera()} style={{padding:"10px 15px",border:0,borderRadius:8,background:"#684397",color:"#fff",fontWeight:700,justifySelf:"start"}}>{selfie?t("Retake Fresh Selfie"):t("Open Front Camera · Take Selfie")}</button>:null}
   {cameraOpen?<div style={{display:"grid",gap:9,justifyItems:"start"}}><video ref={videoRef} playsInline muted autoPlay style={{width:"min(100%,340px)",borderRadius:10,background:"#152c40",maxHeight:340,objectFit:"contain"}}/><div style={{display:"flex",gap:8}}><button onClick={()=>void captureSelfie()} type="button" style={{padding:10,background:"#684397",border:0,borderRadius:8,color:"#fff",fontWeight:700}}>{t("Capture Selfie")}</button><button onClick={closeCamera} type="button" style={{padding:10,background:"#e9edf3",border:0,borderRadius:8,color:"#345",fontWeight:700}}>{t("Cancel Camera")}</button></div></div>:null}
   {preview?<figure style={{margin:0,display:"grid",gap:5,justifyItems:"start"}}><img src={preview} alt="Fresh attendance selfie preview" style={{maxWidth:180,maxHeight:180,objectFit:"cover",borderRadius:9,border:"1px solid #ccd8e4"}}/><figcaption style={{fontSize:12,color:"#087443"}}>{t("Selfie captured · valid for 2 minutes; submitting attendance stores it privately.")}</figcaption></figure>:null}
  </div>
  <div style={{display:"flex",gap:10,flexWrap:"wrap",margin:"12px 0"}}><button disabled={busy||!selfie||cameraOpen} onClick={()=>void punch("check_in")} style={{padding:"11px 18px",border:0,borderRadius:8,background:"#087f83",color:"#fff",fontWeight:700}}>{t("GPS Check-in")}</button><button disabled={busy||!selfie||cameraOpen} onClick={()=>void punch("check_out")} style={{padding:"11px 18px",border:0,borderRadius:8,background:"#1e415c",color:"#fff",fontWeight:700}}>{t("GPS Check-out")}</button><button disabled={busy||!selfie||cameraOpen} onClick={()=>void punch("break_start")} style={{padding:"11px 18px",border:0,borderRadius:8,background:"#ad6e1e",color:"#fff",fontWeight:700}}>{t("GPS + Selfie Lunch Out")}</button><button disabled={busy||!selfie||cameraOpen} onClick={()=>void punch("break_end")} style={{padding:"11px 18px",border:0,borderRadius:8,background:"#236b81",color:"#fff",fontWeight:700}}>{t("GPS + Selfie Lunch In")}</button></div><div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:540}}><thead><tr style={{background:"#f1f5f9",textAlign:"left"}}>{["Date","Check-in","Check-out","Gross Hours","Lunch Break","Net Hours","Status"].map(x=><th key={x} style={{padding:10}}>{t(x)}</th>)}</tr></thead><tbody>{attendance.map((a:any)=><tr key={a.id} style={{borderTop:"1px solid #edf1f5"}}><td style={{padding:10}}>{a.date}</td><td style={{padding:10}}>{a.check_in||"—"}</td><td style={{padding:10}}>{a.check_out||"—"}</td><td style={{padding:10}}>{Number(a.gross_hours||0).toFixed(2)}</td><td style={{padding:10}}>{Number(a.break_minutes||0).toFixed(0)} min</td><td style={{padding:10}}>{Number(a.work_hours||0).toFixed(2)}</td><td style={{padding:10}}>{a.status}</td></tr>)}{!attendance.length&&<tr><td colSpan={7} style={{padding:16,color:"#718096"}}>{t("No attendance records this month.")}</td></tr>}</tbody></table></div><p style={{fontSize:11,color:"#718096"}}>{t("A GPS punch is not a biometric device attendance record. ZKTeco/Hikvision punches will appear as a separate source when a sync connector is configured.")}</p></section>
 <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><h2 style={{fontSize:18,margin:"0 0 12px"}}>{t("Attendance Device Registry")}</h2><form onSubmit={addDevice} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10,alignItems:"end"}}>
 <label style={label}>{t("Device name")}<input style={input} required value={form.device_name} onChange={e=>setForm(v=>({...v,device_name:e.target.value}))}/></label><label style={label}>{t("Vendor / Brand")}<input style={input} required list="hrm-device-vendors" placeholder={t("e.g. ZKTeco, Hikvision, Anviz, Suprema")} value={form.vendor} onChange={e=>setForm(v=>({...v,vendor:e.target.value}))}/><datalist id="hrm-device-vendors"><option value="ZKTeco"/><option value="Hikvision"/><option value="Anviz"/><option value="Suprema"/><option value="Dahua"/><option value="Realtime"/><option value="Nitgen"/><option value="eSSL"/><option value="Mobile GPS"/></datalist></label><label style={label}>{t("Model")}<input style={input} value={form.model} onChange={e=>setForm(v=>({...v,model:e.target.value}))}/></label><label style={label}>{t("Firmware Version")}<input style={input} value={form.firmware_version} onChange={e=>setForm(v=>({...v,firmware_version:e.target.value}))}/></label><label style={label}>{t("Adapter Code (optional)")}<input style={input} placeholder={t("e.g. zkteco-generic")} value={form.adapter_code} onChange={e=>setForm(v=>({...v,adapter_code:e.target.value}))}/></label><label style={label}>{t("Serial")} number<input style={input} value={form.serial_number} onChange={e=>setForm(v=>({...v,serial_number:e.target.value}))}/></label><label style={label}>{t("Unique Device ID")}<input style={input} required value={form.device_uid} onChange={e=>setForm(v=>({...v,device_uid:e.target.value}))}/></label><label style={label}>{t("Branch")}<input style={input} value={form.branch_name} onChange={e=>setForm(v=>({...v,branch_name:e.target.value}))}/></label><label style={label}>{t("Office / Location")}<input style={input} value={form.location_name} onChange={e=>setForm(v=>({...v,location_name:e.target.value}))}/></label><button disabled={busy} style={{padding:11,border:0,borderRadius:8,background:"#1e415c",color:"#fff",fontWeight:700}}>{t("Register Device")}</button></form>
 <div style={{overflowX:"auto",marginTop:16}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:720}}><thead><tr style={{background:"#f1f5f9",textAlign:"left"}}>{["Device","Vendor / Model","Device ID","Branch / Location","Status","Last Sync"].map(x=><th key={x} style={{padding:10}}>{t(x)}</th>)}</tr></thead><tbody>{devices.map(d=><tr key={d.id} style={{borderTop:"1px solid #edf1f5"}}><td style={{padding:10}}>{d.device_name}</td><td style={{padding:10}}>{d.vendor_label||d.vendor} {d.model||""} {d.firmware_version?(" / FW "+d.firmware_version):""}</td><td style={{padding:10}}>{d.device_uid}</td><td style={{padding:10}}>{d.branch_name||"—"} / {d.location_name||"—"}</td><td style={{padding:10}}>{d.status}</td><td style={{padding:10}}>{d.last_sync_at||t("Not synced")}</td></tr>)}{!devices.length&&<tr><td colSpan={6} style={{padding:16,color:"#718096"}}>{t("No attendance devices registered.")}</td></tr>}</tbody></table></div>
 <p style={{fontSize:11,color:"#718096",lineHeight:1.6}}>{t("Private LAN / CGNAT devices require a secure on-premises connector that sends outbound events. Registering a device does not activate biometric sync; new vendors can be registered now; a matching adapter must be implemented, tested and enabled before live sync. Model, firmware and adapter are stored separately so future models can be added without changing the registry schema.")}</p></section>
 <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,flexWrap:"wrap"}}><div><h2 style={{fontSize:18,margin:0}}>{t("Payroll Drafts")}</h2><p style={{fontSize:12,color:"#64748b"}}>{t("Generate one pending draft per active staff member; existing rows are never overwritten.")}</p></div><div style={{display:"flex",gap:8}}><input aria-label={t("Payroll month")} type="month" value={month} onChange={e=>setMonth(e.target.value)} style={{...input,width:155}}/><button disabled={busy} onClick={()=>void generate()} style={{padding:"9px 13px",border:0,borderRadius:8,background:"#087f83",color:"#fff",fontWeight:700}}>{t("Generate Drafts")}</button></div></div>
 <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:700}}><thead><tr style={{background:"#f1f5f9",textAlign:"left"}}>{["Staff","Month","Present Days","Mobile Days","Device Days","Both Sources","Absent","Overtime","Net Salary","Status"].map(x=><th key={x} style={{padding:10}}>{t(x)}</th>)}</tr></thead><tbody>{payroll.map((p:any)=><tr key={p.id} style={{borderTop:"1px solid #edf1f5"}}><td style={{padding:10}}>{p.staff_name}</td><td style={{padding:10}}>{p.month}</td><td style={{padding:10}}><strong>{p.present_days}</strong></td><td style={{padding:10}}>{p.mobile_days??0}</td><td style={{padding:10}}>{p.device_days??0}</td><td style={{padding:10}}>{p.mixed_days??0}</td><td style={{padding:10}}>{p.absent_days}</td><td style={{padding:10}}>{p.overtime_hours}</td><td style={{padding:10}}>৳{Number(p.net_salary||0).toFixed(2)}</td><td style={{padding:10}}>{p.status}{p.status==="pending"&&<button disabled={busy} onClick={()=>void approvePayroll(p.id)} style={{display:"block",marginTop:5,padding:"5px 8px",border:0,borderRadius:6,background:"#087f83",color:"#fff"}}>{t("Approve")}</button>}</td></tr>)}{!payroll.length&&<tr><td colSpan={10} style={{padding:16,color:"#718096"}}>{t("No payroll draft for this month.")}</td></tr>}</tbody></table></div><p style={{fontSize:11,color:"#718096"}}>{t("Payroll counts each employee/date once even when Mobile GPS and ZKTeco/Hikvision punches occur on the same date. Both Sources shows overlapping days; original source evidence is retained. Calculations use configured working days, overtime and explicitly recorded absent days. Payment is separate.")}</p></section></main>;
}


function NetworkDeviceInventory({devices,branches,pops,allowedTypes,manageTypes,deviceType,loadError}:{devices:InventoryDevice[];branches:any[];pops:any[];allowedTypes:string[];manageTypes:string[];deviceType:"olt"|"switch";loadError:boolean}){
 const { t } = useUiLanguage();
 // Keep optimistic API refreshes only for the same server loader snapshot.
 // A revalidation, permission change or failed read must synchronously show
 // the new loader's rows, not briefly paint stale cached inventory first.
 const [inventoryRows,setInventoryRows]=useState<{source:InventoryDevice[];rows:InventoryDevice[]}>({source:devices,rows:devices});
 const [readAccessDenied,setReadAccessDenied]=useState(false);
 const rows=readAccessDenied?[]:inventoryRows.source===devices?inventoryRows.rows:devices;
 const [pending,setPending]=useState(false),[message,setMessage]=useState("");
 const [editing,setEditing]=useState<InventoryDevice|null>(null);
 const readJson=async(r:Response)=>{
  if(r.status===401||r.status===403){
   setReadAccessDenied(true);setInventoryRows({source:devices,rows:[]});
   throw new Error("Device inventory permission changed. Refresh and sign in again if needed.");
  }
  const contentType=r.headers.get("content-type")||"";
  if(!contentType.includes("application/json"))throw new Error(`Device API returned an unexpected response (HTTP ${r.status}). Check deployment and API routing.`);
  return r.json() as Promise<{success:boolean;error?:string;message:string;data:InventoryDevice[]}>;
 };
 const input:React.CSSProperties={width:"100%",minWidth:0,height:40,border:"1px solid #d5dee8",borderRadius:8,padding:"0 10px"};
 const reload=async()=>{const r=await fetch("/api/network/devices",{credentials:"same-origin"}),j=await readJson(r);if(!r.ok||!j.success)throw new Error(j.error||"Could not reload inventory");setInventoryRows({source:devices,rows:(j.data||[]).filter((d:InventoryDevice)=>d.device_type===deviceType&&d.status!=="archived")});};
 const save=async(e:React.FormEvent<HTMLFormElement>)=>{e.preventDefault();const form=e.currentTarget;setPending(true);setMessage("");try{const r=await fetch("/api/network/devices",{method:"POST",body:new FormData(form),credentials:"same-origin"}),j=await readJson(r);if(!r.ok||!j.success)throw new Error(j.error||"Save failed");setMessage(j.message);form.reset();setEditing(null);await reload();}catch(x){setMessage(x instanceof Error?x.message:"Save failed");}finally{setPending(false);}};
 const remove=async(id:number)=>{if(!window.confirm(t("Remove this inventory record?")))return;const f=new FormData();f.set("op","delete");f.set("id",String(id));setPending(true);try{const r=await fetch("/api/network/devices",{method:"POST",body:f,credentials:"same-origin"}),j=await readJson(r);if(!r.ok||!j.success)throw new Error(j.error||"Delete failed");await reload();}catch(x){setMessage(x instanceof Error?x.message:"Delete failed");}finally{setPending(false);}};
 useEffect(()=>{
  if(readAccessDenied||loadError)return;
  const controller=new AbortController();
  let fetching=false;
  const refresh=async()=>{
   if(document.visibilityState!=="visible"||fetching)return;
   fetching=true;
   try{
    const response=await fetch("/api/network/devices",{credentials:"same-origin",cache:"no-store",signal:controller.signal});
    if(controller.signal.aborted)return;
    const result=await readJson(response);
    if(!controller.signal.aborted&&response.ok&&result.success)setInventoryRows({source:devices,rows:result.data.filter((d:InventoryDevice)=>d.device_type===deviceType&&d.status!=="archived")});
   }catch{}finally{fetching=false;}
  };
  const timer=setInterval(refresh,60000);
  return ()=>{controller.abort();clearInterval(timer);};
 },[devices,deviceType,readAccessDenied,loadError]);
 if(readAccessDenied)return <main role="alert" style={{maxWidth:1100,padding:18,border:"1px solid #fed7aa",borderRadius:10,color:"#92400e"}}>{t("Device inventory access changed or expired. Previously loaded devices and edit controls are hidden; refresh and sign in again if needed.")}</main>;
 return <main style={{maxWidth:1100,display:"grid",gap:16}}>
 {loadError&&<div role="alert" style={{padding:13,borderRadius:10,background:"#fff7ed",border:"1px solid #fed7aa",color:"#92400e",fontSize:13}}>{t("Network inventory or Branch/POP data is temporarily unavailable. Changes are disabled for safety; refresh to retry. No saved records were changed.")}</div>}
 <header><div style={{fontSize:12,color:"#718096"}}>{t("JupiterBD ERP / Network")}</div><h1 style={{fontSize:25,color:"#18364d",margin:"6px 0"}}>{deviceType==="switch"?"Switch Management":"OLT Management"}</h1><p style={{color:"#64748b",fontSize:13}}>{t("Register physical devices and assign each device to its Branch and POP. Live monitoring is kept separate until a vendor connector is configured. Router assignments are managed in")} <a href="/modules/network">{t("Router-wise Discovery & Device Mapping")}</a>.</p></header>
 {deviceType==="olt"&&<section style={{background:"#f2f8fc",border:"1px solid #cde5f2",borderRadius:12,padding:14}}>
   <strong style={{display:"block",fontSize:15,color:"#18364d",marginBottom:10}}>{t("OLT Settings & Monitoring")}</strong>
   <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
    <a href="/network/olt-dashboard" style={{padding:"9px 12px",borderRadius:8,background:"#153f5b",color:"#fff",fontSize:13,fontWeight:700}}>{t("OLT Dashboard")}</a>
     <a href="/network/olt-snmp-monitoring" style={{padding:"9px 12px",borderRadius:8,background:"#edf7ff",border:"1px solid #b3d4ed",color:"#15506b",fontSize:13,fontWeight:700}}>{t("SNMP Read-only Monitoring")}</a>
    <a href="/network/olt-router-discovery" style={{padding:"9px 12px",borderRadius:8,background:"#e6faf3",border:"1px solid #a9e4cc",color:"#0b6552",fontSize:13,fontWeight:700}}>{t("Router-wise Auto Discovery")}</a>
    <a href="/network" style={{padding:"9px 12px",borderRadius:8,background:"#fff",border:"1px solid #cbd5e1",color:"#153f5b",fontSize:13,fontWeight:700}}>{t("PON / ONU Topology")}</a>
    <a href="/network/traffic-graphs" style={{padding:"9px 12px",borderRadius:8,background:"#fff",border:"1px solid #cbd5e1",color:"#153f5b",fontSize:13,fontWeight:700}}>{t("OLT Traffic Graphs")}</a>
   </div>
   <p style={{fontSize:12,color:"#596e81",margin:"11px 0 0"}}>{t("OLT registration, device details and Branch / POP assignment are managed below. Vendor-specific live ONU polling must be verified before enabling it; saving a device does not start polling.")}</p>
  </section>}
 {deviceType==="olt"&&<UniversalOltPowerParser devices={rows} canManage={manageTypes.includes("olt")&&!loadError}/>}
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><h2 style={{fontSize:17,margin:"0 0 12px"}}>{editing?t("Edit")+" "+(deviceType==="switch"?t("Switch"):t("OLT")):deviceType==="switch"?t("Add Switch"):t("Add OLT")}</h2>
 {manageTypes.length>0&&<form key={editing?.id??"new"} onSubmit={save} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10}}>
 <input type="hidden" name="op" value="save"/><input type="hidden" name="id" value={editing?.id??""}/>
 <input type="hidden" name="device_type" value={deviceType}/>
 <label style={{display:"grid",gap:5,fontSize:12}}>{t("Device Name")}<input name="name" defaultValue={editing?.name??""} required maxLength={100} style={input} placeholder={t("e.g. Main POP OLT")}/></label>
 <label style={{display:"grid",gap:5,fontSize:12}}>{t("Vendor / Brand")}<select name="vendor" defaultValue={editing?.vendor??"Other"} style={input}>{[...new Set([...inventoryBrandOptions,...(editing?.vendor?[editing.vendor]:[])])].map(brand=><option key={brand} value={brand}>{brand}</option>)}</select></label>
 <label style={{display:"grid",gap:5,fontSize:12}}>{t("Model")}<input name="model" defaultValue={editing?.model??""} style={input}/></label>
 <label style={{display:"grid",gap:5,fontSize:12}}>{t("Management IP / Host")}<input name="management_host" defaultValue={editing?.management_host??""} style={input}/></label>
 <label style={{display:"grid",gap:5,fontSize:12}}>{t("Management Port")}<input name="management_port" defaultValue={editing?.management_port??""} type="number" min="1" max="65535" style={input}/></label>
 {deviceType==="olt"&&<label style={{display:"grid",gap:5,fontSize:12}}>{t("PON Ports (chassis count)")}<input name="pon_port_count" defaultValue={editing?.pon_port_count??0} type="number" min="0" max="512" style={input}/><small style={{color:"#64748b"}}>{t("Informational chassis count; live PON rows remain managed in the PON topology page.")}</small></label>}
 <label style={{display:"grid",gap:5,fontSize:12}}>{t("Serial Number")}<input name="serial_number" defaultValue={editing?.serial_number??""} style={input}/></label>
 <NetworkLocationFields branches={branches} pops={pops} initial={editing??undefined} allowUnassigned={branches.length===0||branches.some(b=>b.can_unassign===1)}/>
 <label style={{display:"grid",gap:5,fontSize:12}}>{t("Notes")}<input name="notes" defaultValue={editing?.notes??""} maxLength={500} style={input}/></label>
 <div style={{display:"flex",alignItems:"end",gap:10}}><button disabled={pending} style={{height:40,padding:"0 18px",border:0,borderRadius:8,background:"#1e415c",color:"#fff",fontWeight:700}}>{pending?t("Saving…"):editing?t("Save Changes"):t("Save Device")}</button>{editing&&<><button type="button" onClick={()=>{setEditing(null);}} style={{height:40,padding:"0 12px"}}>{t("Cancel Edit")}</button><a href={"/network/nms?device_id="+editing.id+"#nms-devices"} style={{fontWeight:700,color:"#155e75"}}>{t("Connection Settings / SNMP")}</a></>}<span style={{fontSize:12,color:"#64748b"}}>{message}</span></div>
 </form>}{manageTypes.length===0&&<p style={{padding:18,color:"#64748b"}}>{t("You have read-only access to the device categories assigned to your Branch/POP scope.")}</p>}</section>
 <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("Registered Devices")} {loadError?"(unavailable)":`(${rows.length})`}</h2><div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}><thead><tr>{["Type","Device","Vendor / Model","Management","Branch / POP","Status","Action"].map(x=><th key={x} style={{textAlign:"left",padding:10,background:"#24465d",color:"#fff"}}>{t(x)}</th>)}</tr></thead><tbody>{rows.map(d=><tr key={d.id}><td style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{d.device_type.toUpperCase()}</td><td style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{deviceType==="switch"?<a href={"/network/switch/"+d.id} style={{color:"#115e89",fontWeight:800}}>{d.name}</a>:<b>{d.name}</b>}<div style={{fontSize:11,color:"#64748b"}}>{d.serial_number||"No serial"}{deviceType==="olt"?` · ${d.pon_port_count||0} PON` : ""}</div></td><td style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{[d.vendor,d.model].filter(Boolean).join(" / ")||"—"}</td><td style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{d.management_host||"—"}{d.management_port?":"+d.management_port:""}</td><td style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{d.branch_name||"Main / Unassigned"}{d.pop_name?" · "+d.pop_name:""}</td><td style={{padding:10,borderBottom:"1px solid #e9edf1"}}><strong style={{color:d.status==="online"?"#087443":d.status==="offline"?"#b42318":"#64748b"}}>{d.status||"unknown"}</strong>{d.last_seen&&<div>{t("Last seen")} · {d.last_seen} UTC</div>}{d.status!=="online"&&d.status!=="offline"?<div style={{fontSize:11,color:"#64748b"}}>{t("No recent live status")}</div>:null}</td><td style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{manageTypes.includes(d.device_type)?<><button type="button" disabled={pending} onClick={()=>{setEditing(d);window.scrollTo({top:0,behavior:"smooth"});}} style={{border:0,borderRadius:6,padding:"7px 10px",background:"#1e415c",color:"#fff",marginRight:6}}>{t("Edit")}</button><a href={"/network/nms?device_id="+d.id+"#nms-devices"} style={{display:"inline-block",margin:"4px 8px 4px 0",fontWeight:700,color:"#155e75"}}>{t("Connection Settings")}</a><button disabled={pending} onClick={()=>remove(d.id)} style={{border:0,borderRadius:6,padding:"7px 10px",background:"#b42318",color:"#fff"}}>{t("Delete (Archive)")}</button></>:<span style={{color:"#64748b"}}>{t("View only")}</span>}</td></tr>)}{!rows.length&&!loadError&&<tr><td colSpan={7} style={{padding:16,color:"#64748b"}}>No {deviceType==="switch"?"Switch":"OLT"} registered yet.</td></tr>}</tbody></table></div></section></main>;
}

function SmsServicePreview(){
 const [tab,setTab]=useState("SMS Gateway");
 const [provider,setProvider]=useState("Khudebarta (v2.0)");
 const [message,setMessage]=useState("");
 const [recipients,setRecipients]=useState("");
 const providers=["Khudebarta (v2.0)","Khudebarta (v1.0)","SYS SMS","Automass SMS","Anbernet SMS","LSMS BD","BlastSMS","Chithi SMS","Bartabohok (v2.0)","MimSMS","DigitalSquare Bulk SMS","SMS Bangladesh","SMSNET 24 SMS","SSL Wireless","BoomCast","Mobi Reach","Smart-Lab Bulk SMS","24BulkSMSBD","SYS Solution Bulk SMS","IComBD"];
 const unicode=/[^\x00-\x7F]/.test(message),single=unicode?70:160,concat=unicode?67:153;
 const units=Array.from(message).length,segments=units===0?0:units<=single?1:Math.ceil(units/concat);
 const numbers=[...new Set(recipients.split(/[\s,;]+/).map(x=>x.trim()).filter(Boolean))];
 const valid=numbers.filter(n=>/^(?:\+?88)?01[3-9]\d{8}$/.test(n));
 const field={width:"100%",boxSizing:"border-box" as const,padding:10,border:"1px solid #cbd5e1",borderRadius:8,marginTop:5};
 return <section style={{maxWidth:1040,background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:20}}>
  <p style={{color:"#64748b",fontSize:12}}>Settings / SMS Service</p><h1>SMS Service</h1>
  <p style={{padding:12,background:"#fffbeb",border:"1px solid #fde68a",borderRadius:8}}>Configuration and sending are not enabled yet. This is a safe preview; no API keys are saved and no messages are sent.</p>
  <nav style={{display:"flex",flexWrap:"wrap",gap:8,marginBottom:18}}>{["Individual SMS","SMS Template","SMS Group","Send SMS","SMS Gateway"].map(name=><button key={name} type="button" onClick={()=>setTab(name)} style={{padding:"9px 12px",border:"1px solid #cbd5e1",borderRadius:8,cursor:"pointer",background:tab===name?"#dbeafe":"#f8fafc"}}>{name}</button>)}</nav>
  {tab==="SMS Gateway"?<div><h2>Gateway configuration preview</h2><label>SMS Provider<select style={field} value={provider} onChange={e=>setProvider(e.target.value)}>{providers.map(p=><option key={p}>{p}</option>)}</select></label><p>Selected: <strong>{provider}</strong> — adapter not verified. Gateway connection and credential management will be enabled only after secure backend integration.</p><div style={{display:"flex",gap:12,flexWrap:"wrap"}}>{["SMS Balance","Today's Sent","This Month Sent","This Month Failed"].map(x=><div key={x} style={{border:"1px solid #e2e8f0",borderRadius:8,padding:14,minWidth:140}}><small>{x}</small><div style={{fontSize:20}}>Not available</div></div>)}</div></div>:tab==="Individual SMS"||tab==="Send SMS"?<div><h2>{tab} — message preview</h2><label>Mobile numbers (comma or space separated)<textarea style={field} rows={2} value={recipients} onChange={e=>setRecipients(e.target.value)} placeholder="01XXXXXXXXX"/></label><label>SMS message<textarea style={field} rows={5} value={message} onChange={e=>setMessage(e.target.value)}/></label><p>Characters: {units} · SMS segments per recipient: {segments} · Unique valid recipients: {valid.length} · Invalid entries: {numbers.length-valid.length}</p><p>Estimated SMS units: {valid.length*segments}. Actual charges depend on provider tariffs and delivery rules.</p><button type="button" disabled style={{padding:10,borderRadius:8}}>Sending disabled until verified gateway setup</button></div>:<div><h2>{tab}</h2><p>Template and group editing require authenticated server-side storage, branch/POP access checks and audit logging. They are not active yet.</p></div>}
 </section>;
}


function SmsMessagingPanel({providers:status=[],vaultAvailable=false,liveEnabled=false}:{
 providers?:Array<{provider:SmsGatewayProvider;configured:boolean;approved:boolean}>;
 vaultAvailable?:boolean;liveEnabled?:boolean;
}={}){
 const [tab,setTab]=useState("SMS Gateways");
 const revalidator=useRevalidator();
 const [savedProvider,setSavedProvider]=useState<SmsGatewayProvider|null>(null);
 const [provider,setProvider]=useState<SmsGatewayProvider>("ssl_wireless");
 const [message,setMessage]=useState("");
 const [recipients,setRecipients]=useState("");
 const [mode,setMode]=useState("individual");
 const [password,setPassword]=useState("");
 const [showReauth,setShowReauth]=useState(false);
 const [revealed,setRevealed]=useState<Record<string,string>|null>(null);
 const [notice,setNotice]=useState("");
 const [busy,setBusy]=useState(false);
 type ReviewRow={queue_id:number;invoice_id:number;attempts:number;status:string;updated_at:string;review_reason:"interrupted"|"configuration_required"|"delivery_unconfirmed"};
 const [logs,setLogs]=useState<{data:unknown[];manual_review:ReviewRow[]}|null>(null);
 const [schedule,setSchedule]=useState("");
 const labels:Record<SmsGatewayProvider,string>={ssl_wireless:"SSL Wireless",bulksmsbd:"BulkSMSBD",greenweb:"GreenWeb",elitbuzz:"ElitBuzz",mimsms:"MimSMS",alpha_sms:"Alpha SMS",adn_digital:"ADN Digital",custom_bd_http:"Custom BD HTTP",twilio:"Twilio",vonage:"Vonage",infobip:"Infobip",meta_whatsapp_cloud:"Meta WhatsApp Cloud",whatsapp_qr_api:"WhatsApp QR API",telegram_bot:"Telegram Bot",viber:"Viber",android_sim_gateway:"Android SIM Gateway"};
 const selected=status.find(row=>row.provider===provider),ready=Boolean(liveEnabled&&selected?.configured&&selected.approved&&!["telegram_bot","viber"].includes(provider));
 const credentialFields=smsGatewayCredentialFields(provider);
 const fieldLabels:Record<string,string>={apiKey:"API Key",apiSecret:"API Secret",senderId:"Sender ID / Masking",accountSid:"Account SID",chatId:"Chat ID",receiverId:"Receiver ID"};
 const chips=["client_name","pppoe_id","bill_amount","due_date","payment_link"];
 const sample:Record<string,string>={customer_name:"Sample client",customer_code:"C001",client_name:"Sample client",pppoe_id:"sample",bill_amount:"500",due_date:"2026-12-01",payment_link:"[payment link]"};
 // API currently resolves customer_name and customer_code only; other chips
 // remain preview-only until the corresponding authoritative fields are wired.
 const canonical=message.replace(/\{\{client_name\}\}/g,"{{customer_name}}");
 let counts={characterCount:0,parts:0,encoding:"GSM-7" as string};
 let previewError="";
 try{counts=renderSmsTemplate(message,sample);}catch{previewError="Unknown or invalid template variable.";}
 const unsupported=/\{\{\s*(pppoe_id|bill_amount|due_date|payment_link)\s*\}\}/.test(message);
 const field={width:"100%",boxSizing:"border-box" as const,padding:9,border:"1px solid var(--line,#cbd5e1)",borderRadius:7,marginTop:4};
 const panel={border:"1px solid var(--line,#dce6ed)",borderRadius:10,padding:14,background:"var(--surface,#fff)"};
 const ids=recipients.split(/[\s,;]+/).filter(Boolean).map(Number);
 const validIds=ids.length>0&&ids.every(id=>Number.isSafeInteger(id)&&id>0)&&new Set(ids).size===ids.length;
 const send=async(action:"reveal"|"test"|"individual"|"bulk")=>{
  if(busy)return;
  setBusy(true);setNotice("");setRevealed(null);
  try{
   const data=action==="reveal"?{action,provider,password}:{action,provider,request_id:crypto.randomUUID(),customer_id:ids[0],customer_ids:ids,template:canonical};
   const response=await fetch("/api/sms-send",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
   const result=await response.json() as {success?:boolean;error?:string;credentials?:Record<string,string>};
   if(!response.ok||!result.success)throw new Error(result.error||"Request not confirmed; check delivery logs.");
   if(action==="reveal"){setRevealed(result.credentials||null);setShowReauth(false);}
   else setNotice("Gateway accepted the request; delivery is not confirmed.");
  }catch(error){setNotice(error instanceof Error?error.message:"Request unavailable.");}
  finally{setPassword("");setBusy(false);}
 };
 const saveGateway=async(event:FormEvent<HTMLFormElement>)=>{
  event.preventDefault();
  if(busy||!vaultAvailable)return;
  const form=event.currentTarget,values=new FormData(form);
  const credentials=Object.fromEntries(credentialFields.map(key=>[key,String(values.get(key)||"")]));
  const currentPassword=String(values.get("current_password")||"");
  // Full replacement only: no masked values, partial updates or plaintext persistence.
  if(!currentPassword||credentialFields.some(key=>!credentials[key].trim())){form.reset();setNotice("Enter all credential fields and your current password.");return;}
  form.reset();setBusy(true);setNotice("");setSavedProvider(null);setRevealed(null);setPassword("");setShowReauth(false);
  try{
   const response=await fetch("/api/sms-send",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"save_gateway",provider,password:currentPassword,credentials})});
   const result=await response.json() as {success?:boolean;provider?:string;configured?:boolean;error?:string};
   if(!response.ok||result.success!==true||result.provider!==provider||result.configured!==true)throw new Error(result.error||"Credential save not confirmed.");
   setSavedProvider(provider);setNotice("Encrypted credentials saved. Gateway acceptance and delivery are not verified.");
   revalidator.revalidate();
  }catch(error){setNotice(error instanceof Error?error.message:"Credential save unavailable.");}
  finally{setBusy(false);}
 };
 useEffect(()=>{setRevealed(null);setPassword("");setShowReauth(false);setSavedProvider(null);},[provider,tab]);
 useEffect(()=>{if(!revealed)return;const timer=window.setTimeout(()=>setRevealed(null),30000);return()=>window.clearTimeout(timer);},[revealed]);
 const loadLogs=async()=>{
  if(busy)return;
  setLogs(null);setBusy(true);setNotice("");
  try{
   const r=await fetch("/api/sms-logs",{credentials:"same-origin",cache:"no-store"});
   if(!r.ok)throw new Error("Delivery logs unavailable");
   const result=await r.json() as {success?:boolean;data?:unknown[];manual_review?:ReviewRow[]};
   if(result.success!==true||!Array.isArray(result.data)||!Array.isArray(result.manual_review))throw new Error("Delivery logs unavailable");
   setLogs({data:result.data,manual_review:result.manual_review});
  }catch{setLogs(null);setNotice("Delivery logs unavailable");}
  finally{setBusy(false);}
 };
 return <section style={{width:"100%",minWidth:0}}>
  <h1 style={{margin:"4px 0 12px",fontSize:22}}>SMS &amp; Messaging</h1>
  <nav aria-label="SMS sections" style={{display:"flex",flexWrap:"wrap",gap:6,position:"sticky",top:0,zIndex:2,background:"var(--surface,#fff)",padding:8,borderBottom:"1px solid var(--line,#dce6ed)"}}>{["SMS Gateways","Send SMS","Auto Triggers & Templates","Delivery Logs"].map(name=><button key={name} type="button" aria-pressed={tab===name} disabled={busy} onClick={()=>{setLogs(null);setTab(name);}} style={{padding:"9px 12px",border:"1px solid var(--line,#cbd5e1)",borderRadius:7,background:tab===name?"var(--erp-accent,#0088cc)":"var(--surface,#fff)",color:tab===name?"white":"inherit",fontWeight:600}}>{name}</button>)}</nav>
  {notice&&<p role="status">{notice}</p>}
  {tab==="SMS Gateways"?<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,340px),1fr))",gap:12,marginTop:12}}>
   <aside style={panel}><h2 style={{fontSize:16}}>SMS Providers List</h2>{(Object.keys(labels) as SmsGatewayProvider[]).map(key=>{const row=status.find(x=>x.provider===key);return <button key={key} type="button" aria-pressed={provider===key} disabled={busy} onClick={()=>setProvider(key)} style={{display:"flex",alignItems:"center",justifyContent:"space-between",width:"100%",padding:10,marginBottom:5,border:"1px solid var(--line,#dce6ed)",borderRadius:7,background:provider===key?"var(--jupiter-cyan-soft,#e8f8ff)":"var(--surface,#fff)",color:provider===key?"#12344a":"inherit",textAlign:"left"}}><strong>{labels[key]}</strong><small>{liveEnabled&&row?.configured&&row.approved&&!["telegram_bot","viber"].includes(key)?"READY":"OFF"}</small></button>;})}</aside>
   <div style={panel}><h2 style={{fontSize:16}}>{labels[provider]} — Credential Vault &amp; Settings</h2><p>{selected?.configured?"Vault: Configured":"Vault: Not configured"}</p>
    {vaultAvailable?<form method="post" key={provider} onSubmit={event=>void saveGateway(event)} style={{display:"grid",gap:9}} autoComplete="off">
     <input type="hidden" name="intent" value="save_sms_vault"/><input type="hidden" name="provider" value={provider}/>
     <p>Enter every credential to replace the encrypted configuration. Existing values are never prefilled.</p>
     {credentialFields.map(key=><label key={key}>{fieldLabels[key]}<input name={key} type={key==="apiKey"||key==="apiSecret"?"password":"text"} autoComplete="off" required maxLength={2048} style={field}/></label>)}
     <label>Current administrator password<input name="current_password" type="password" autoComplete="current-password" required maxLength={1024} style={field}/></label>
     <button type="submit" disabled={busy||revalidator.state!=="idle"}>Save &amp; Update</button>
     {savedProvider===provider&&<small role="status">Encrypted save confirmed; provider verification remains pending.</small>}
    </form>:<p>Credential management requires an isolated installation and a configured server vault.</p>}
    <label>Gateway Status<select disabled style={field} value={ready?"ready":"off"}><option value="ready">Ready (deployment policy)</option><option value="off">Disabled</option></select></label>
    <label>Routing Priority<select disabled style={field}><option>Primary / Fallback — pending routing engine</option></select></label>
    <button type="button" disabled={!vaultAvailable||!selected?.configured||busy} onClick={()=>setShowReauth(true)}>Reveal Keys</button>
    {showReauth&&<div role="dialog" aria-label="Administrator re-authentication" style={panel}><label>Current password<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} style={field}/></label><button type="button" disabled={!password||busy} onClick={()=>void send("reveal")}>Verify &amp; reveal</button><button type="button" onClick={()=>{setShowReauth(false);setPassword("");}}>Cancel</button></div>}
    {revealed&&<div style={panel}><p>Revealed for 30 seconds.</p>{Object.entries(revealed).map(([key,value])=><div key={key}><strong>{key}: </strong><code style={{overflowWrap:"anywhere"}}>{value}</code></div>)}<button type="button" onClick={()=>setRevealed(null)}>Hide Keys</button></div>}
    <label>Authorized test customer ID<input value={recipients} onChange={e=>setRecipients(e.target.value)} style={field}/></label><label>Test message<textarea value={message} onChange={e=>setMessage(e.target.value)} style={field}/></label>
    <button type="button" disabled={!ready||busy||!validIds||ids.length!==1||!message.trim()||unsupported||!!previewError} onClick={()=>{if(window.confirm("Submit a real test message to the selected customer?"))void send("test");}}>Send Test SMS</button>
   </div></div>:tab==="Delivery Logs"?<div style={{...panel,marginTop:12}}><h2>Delivery Logs</h2><button type="button" disabled={busy} onClick={()=>void loadLogs()}>Load delivery logs</button>{logs!==null&&<>
    <h3>Invoice SMS — Manual review required</h3>
    <p>Read-only worklist, up to 50 records. Verify delivery with the provider before taking any separate action. No automatic resend is available.</p>
    {logs.manual_review.length===0?<p>No attempted SMS requires review in the current worklist.</p>:<div style={{overflowX:"auto"}}><table aria-label="Invoice SMS manual review" style={{width:"100%",borderCollapse:"collapse",textAlign:"left"}}>
     <thead><tr>{["Queue ID","Invoice ID","Attempts","Status","Reason","Updated (UTC)"].map(label=><th key={label} scope="col" style={{padding:8,borderBottom:"1px solid var(--line,#dce6ed)"}}>{label}</th>)}</tr></thead>
     <tbody>{logs.manual_review.map(row=><tr key={row.queue_id}><td>{row.queue_id}</td><td>{row.invoice_id}</td><td>{row.attempts}</td><td>{row.status}</td><td>{row.review_reason==="interrupted"?"Interrupted":row.review_reason==="configuration_required"?"Configuration required":"Delivery unconfirmed"}</td><td>{row.updated_at}</td></tr>)}</tbody>
    </table></div>}
    <h3>Existing delivery logs</h3><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{JSON.stringify(logs.data,null,2)}</pre>
   </>}</div>:<div style={{...panel,marginTop:12}}><h2>{tab}</h2>
   {tab==="Auto Triggers & Templates"?<p>Template preview. Persistent templates and automatic trigger configuration are not enabled yet.</p>:<><label>Send mode<select value={mode} onChange={e=>setMode(e.target.value)} style={field}><option value="individual">Individual</option><option value="bulk">Bulk (up to 5 customer IDs)</option><option value="scheduled">Scheduled</option></select></label><label>Customer IDs (comma-separated)<textarea value={recipients} onChange={e=>setRecipients(e.target.value)} style={field}/></label>{mode==="scheduled"&&<label>Schedule time<input type="datetime-local" value={schedule} onChange={e=>setSchedule(e.target.value)} style={field}/></label>}</>}
   <div style={{display:"flex",gap:5,flexWrap:"wrap",marginTop:10}}>{chips.map(key=><button key={key} type="button" onClick={()=>setMessage(v=>v+" {{"+key+"}}")}>{"{"+key+"}"}</button>)}</div>
   <label>বাংলা / English message<textarea value={message} onChange={e=>setMessage(e.target.value)} rows={6} maxLength={640} style={field}/></label>
   <p>Characters: {counts.characterCount} · SMS parts: {counts.parts} · {counts.encoding}</p>{previewError&&<p role="alert">{previewError}</p>}{unsupported&&<p>Some chips are preview-only; sending is blocked until server-side data mapping is available.</p>}
   {tab==="Send SMS"&&<button type="button" disabled={!ready||busy||!validIds||!message.trim()||!!previewError||unsupported||mode==="scheduled"||(mode==="individual"?ids.length!==1:ids.length>5)} onClick={()=>{if(window.confirm("Submit messages to the selected customers?"))void send(mode==="bulk"?"bulk":"individual");}}>{mode==="scheduled"?"Scheduling unavailable":"Send SMS"}</button>}
  </div>}
 </section>;
}

export default function ModulePlaceholder() {
  const { t } = useUiLanguage();
  const { module = "" } = useParams();
  const data = useLoaderData<typeof loader>();
  if (module === "sms" || module === "settings") {
    const enabled="smsModuleEnabled" in data && data.smsModuleEnabled===true;
    const manage="canManageSms" in data && data.canManageSms===true;
    return <>{manage&&<Form method="post" style={{display:"flex",gap:12,alignItems:"center",flexWrap:"wrap",marginBottom:16}}>
    <input type="hidden" name="intent" value="update_sms_switch"/>
    <label>Master SMS <select key={String(enabled)} name="sms_module_enabled" defaultValue={enabled?"1":"0"}><option value="0">OFF</option><option value="1">ON</option></select></label><button type="submit">Save</button>
    </Form>}{module==="settings"?<AdminSecuritySettings/>:enabled&&manage?<SmsMessagingPanel providers={"smsProviders" in data?data.smsProviders:[]} vaultAvailable={"smsVaultAvailable" in data&&data.smsVaultAvailable===true} liveEnabled={"smsLiveEnabled" in data&&data.smsLiveEnabled===true}/>:null}</>;
  }
  if (module === "staff" || module === "hr-payroll") return <StaffHrmPage/>;
  if (module === "mikrotik") { const moduleData = data as { routers: RouterRow[]; standaloneTelemetry?:TelemetryRegistration[]|null; canEditTelemetry?:boolean; routerLoadError?: boolean; branches:any[]; pops:any[]; canManage:boolean; frozenV7?:FrozenV7PreviewData|null }; return <MikroTikPage routers={moduleData.routers || []} standaloneTelemetry={moduleData.standaloneTelemetry??null} canEditTelemetry={Boolean(moduleData.canEditTelemetry)} routerLoadError={Boolean(moduleData.routerLoadError)} branches={moduleData.branches||[]} pops={moduleData.pops||[]} canManage={Boolean(moduleData.canManage)} frozenV7={moduleData.frozenV7}/>; }
  if (module === "olts" || module === "switches") { const moduleData=data as {devices:InventoryDevice[];branches:any[];pops:any[];allowedTypes:string[];manageTypes:string[];loadError?:boolean}; return <NetworkDeviceInventory key={module} devices={moduleData.devices||[]} branches={moduleData.branches||[]} pops={moduleData.pops||[]} allowedTypes={moduleData.allowedTypes||[]} manageTypes={moduleData.manageTypes||[]} deviceType={module==="switches"?"switch":"olt"} loadError={Boolean(moduleData.loadError)}/>; }
  const item = modules[module] || { title:"Module",description:"ERP module",status:"Not configured" };
  return <div style={{background:"#fff",border:"1px solid #e5eaf2",borderRadius:14,padding:24,maxWidth:760}}><div style={{fontSize:12,color:"#718096"}}>{t("JupiterBD ERP / Module")}</div><h1 style={{fontSize:25,margin:"8px 0"}}>{item.title}</h1><p style={{color:"#64748b"}}>{item.description}</p><div style={{padding:14,background:"#f6f8fc",borderRadius:10,color:"#475569",fontSize:13}}>{item.status}</div><p style={{fontSize:12,color:"#8792a6"}}>{t("This menu remains in navigation. No changes or live actions are available until its page and API are audited and implemented.")}</p></div>;
}


function FrozenV7ReviewPanel({data}:{data:FrozenV7PreviewData}){
 const {t}=useUiLanguage();
 const [mode,setMode]=useState<"agent"|"hybrid">("agent");
 const [interval,setIntervalValue]=useState(15);
 const review=data.reviews.find(r=>r.mode===mode&&r.interval===interval);
 if(!review||review.installAllowed!==false)return null;
 return <details style={{border:"1px solid var(--erp-border,#cbd5e1)",borderRadius:10,padding:14,marginTop:14}}>
  <summary style={{fontWeight:700,cursor:"pointer"}}>{t("RouterOS v7 frozen installer review")}</summary>
  <p role="status">{t("Review only — not installable. Existing routers, scripts, tokens and connection modes are unchanged.")}</p>
  <div style={{display:"flex",gap:12,flexWrap:"wrap"}}>
   <label>{t("Connection mode")} <select value={mode} onChange={e=>setMode(e.currentTarget.value==="hybrid"?"hybrid":"agent")}><option value="agent">RouterOS v7 Agent</option><option value="hybrid">RouterOS v7 Hybrid</option></select></label>
   <label>{t("Sync interval")} <select value={interval} onChange={e=>setIntervalValue(Number(e.currentTarget.value))}>{[10,15,20,30].map(n=><option key={n} value={n}>{n}s</option>)}</select></label>
  </div>
  <p>ISP slug: <code>{review.slug}</code></p>
  {review.templates.map(template=><section key={template.kind} style={{borderTop:"1px solid var(--erp-border,#cbd5e1)",paddingTop:10,marginTop:10}}>
    <strong>{template.name}</strong><p>{t("Matching scheduler")}: {template.schedulerName} · {t("Policy")}: {template.policy}</p>
    <details><summary>{t("Inspect frozen reference (unresolved credentials)")}</summary><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",fontSize:11}}>{template.source}</pre></details>
  </section>)}
  <p>{t("Serial binding, backup transport, RouterOS syntax and command acknowledgments require verified integration. Do not paste this reference into a router.")}</p>
 </details>;
}

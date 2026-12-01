import {installationTenant} from "./installation-identity.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";
import { routeWifiChange, wifiGuide, type WifiBindings } from "./wifi-management";
import type { AuthEnv } from "./auth.server";

export type SupportEnv = AuthEnv & WifiBindings;
export const supportHeaders = {"Cache-Control":"private, no-store"};
export function supportError(status:number, error:string,headers:Record<string,string>={}):never {
  throw Response.json({success:false,error},{status,headers:{...supportHeaders,...headers}});
}
export const supportTenant=installationTenant;
export type SupportControls = {
  master_enabled:0|1; staff_enabled:0|1; reports_enabled:0|1;
  customer_lookup_enabled:0|1; diagnostics_enabled:0|1; optical_automation_enabled:0|1;
  max_results:number; telemetry_max_age_seconds:number; low_rx_threshold_dbm:number;
  pon_outage_min_customers:number; pon_outage_window_seconds:number;
  message_rate_per_minute:number; revision_rate_per_minute:number; max_revisions_per_message:number;
};
export const supportControlDefaults:Readonly<SupportControls> = Object.freeze({
  master_enabled:1,staff_enabled:1,reports_enabled:1,customer_lookup_enabled:1,diagnostics_enabled:1,
  optical_automation_enabled:1,max_results:20,telemetry_max_age_seconds:300,low_rx_threshold_dbm:-25,
  pon_outage_min_customers:5,pon_outage_window_seconds:180,
  message_rate_per_minute:10,revision_rate_per_minute:10,max_revisions_per_message:5
});
export const supportControlFlags = ["master_enabled","staff_enabled","reports_enabled","customer_lookup_enabled","diagnostics_enabled","optical_automation_enabled"] as const;
export const supportControlLimits = {
  max_results:{min:1,max:100,step:1,label:"Maximum results"},
  telemetry_max_age_seconds:{min:30,max:3600,step:1,label:"Telemetry freshness (seconds)"},
  low_rx_threshold_dbm:{min:-40,max:-5,step:0.1,label:"Low optical Rx threshold (dBm)"},
  pon_outage_min_customers:{min:2,max:500,step:1,label:"PON outage customer threshold"},
  pon_outage_window_seconds:{min:30,max:1800,step:1,label:"PON outage window (seconds)"},
  message_rate_per_minute:{min:1,max:30,step:1,label:"Messages per customer per minute"},
  revision_rate_per_minute:{min:1,max:30,step:1,label:"Edits or removals per customer per minute"},
  max_revisions_per_message:{min:1,max:20,step:1,label:"Maximum edits or removals per message"}
} as const;
export const supportSafetyControlKeys=["message_rate_per_minute","revision_rate_per_minute","max_revisions_per_message"] as const;
export function supportControlsKey(tenant:string) {
  if(!tenant.trim())throw new Error("Installation identity required");
  return "support.assistant.controls.v1."+tenant;
}
/** Validate both saved values and form input with the same bounded control contract. */
export function validateSupportControls(input:unknown):SupportControls {
  if(!input || typeof input!=="object" || Array.isArray(input))throw new Error("Invalid assistant controls");
  const value=input as Record<string,unknown>,result={...supportControlDefaults};
  for(const key of supportControlFlags){
    if(value[key]!==0&&value[key]!==1)throw new Error("Check the assistant ON/OFF controls");
    result[key]=value[key];
  }
  for(const key of Object.keys(supportControlLimits) as (keyof typeof supportControlLimits)[]){
    // These additive safety settings did not exist in the initial v1 control document.
    if((supportSafetyControlKeys as readonly string[]).includes(key)&&!Object.hasOwn(value,key))continue;
    const number=value[key],limit=supportControlLimits[key];
    const integer=key!=="low_rx_threshold_dbm";
    if(typeof number!=="number" || !Number.isFinite(number) || integer&&!Number.isInteger(number) || number<limit.min || number>limit.max)
      throw new Error(`${limit.label} must be ${integer?"a whole number":"a number"} from ${limit.min} to ${limit.max}`);
    result[key]=number;
  }
  return result;
}
export function parseSupportControls(raw:string|null|undefined):{controls:SupportControls;invalid:boolean} {
  // No row means a pre-controls installation: preserve its existing enabled behavior.
  if(raw==null)return {controls:{...supportControlDefaults},invalid:false};
  try{return {controls:validateSupportControls(JSON.parse(raw)),invalid:false};}
  catch{
    // A damaged setting is not permission to enable assistant or automation access.
    return {controls:{...supportControlDefaults,master_enabled:0,staff_enabled:0,reports_enabled:0,
      customer_lookup_enabled:0,diagnostics_enabled:0,optical_automation_enabled:0},invalid:true};
  }
}
type LegacyAssistantConfig = {
  portal_enabled:number; app_enabled:number; acs_enabled:number; cpe_enabled:number;
  technician_id:number|null; guide:string; knowledge_rules:string; notify_sms:number; notify_whatsapp:number;
};
export type AssistantConfig = LegacyAssistantConfig & SupportControls & {controls_invalid:boolean};
export function supportChannelEnabled(config:AssistantConfig,channel:"portal"|"app"|"staff"):boolean {
  const key=channel==="portal"?"portal_enabled":channel==="app"?"app_enabled":"staff_enabled";
  return config.master_enabled===1 && config[key]===1;
}
export async function assistantConfig(db:D1Database,tenant:string):Promise<AssistantConfig> {
  const [legacy,stored]=await Promise.all([
    db.prepare("SELECT portal_enabled,app_enabled,acs_enabled,cpe_enabled,technician_id,guide,knowledge_rules,notify_sms,notify_whatsapp FROM support_assistant_settings WHERE tenant_id=?")
      .bind(tenant).first<LegacyAssistantConfig>(),
    db.prepare("SELECT value FROM settings WHERE key=?").bind(supportControlsKey(tenant)).first<{value:string}>()
  ]);
  const parsed=parseSupportControls(stored ? (typeof stored.value==="string"?stored.value:"") : null);
  // Before central controls existed, disabling both customer channels also paused NOC support.
  // Keep that installation paused until an administrator explicitly saves new controls.
  if(!stored&&legacy?.portal_enabled===0&&legacy.app_enabled===0)parsed.controls.master_enabled=0;
  return {...(legacy??{portal_enabled:1,app_enabled:1,acs_enabled:0,cpe_enabled:0,technician_id:null,guide:"",knowledge_rules:"",notify_sms:0,notify_whatsapp:0}),
    ...parsed.controls,controls_invalid:parsed.invalid};
}
export const ticketSubjects={
  wifi:"WiFi Password Change", room:"Internal Room Shifting", cut:"High Priority Fiber Drop Cut", move:"Home / Address Shifting", optical:"Preventive Optical Maintenance"
} as const;
type Intent=keyof typeof ticketSubjects;
type RequestState={request_id:string;intent:string;outcome:string;ticket_id:number|null;reference:string|null;stale:number};
const activeStatuses="('open','pending','in_progress')";
const requestSelect="SELECT request_id,intent,outcome,ticket_id,reference,created_at < datetime('now','-2 minutes') AS stale FROM support_assistant_requests WHERE tenant_id=? AND customer_id=?";
export async function handleServiceRequest(env:SupportEnv,customer:number,requestId:string,intent:Intent,config:AssistantConfig,language:"bn"|"en",description:string) {
  if(config.master_enabled!==1)return supportError(404,"Unavailable");
  const db=env.DB,tenant=await supportTenant(env);
  const args=[tenant,customer,requestId] as const;
  const byRequest=()=>db.prepare(requestSelect+" AND request_id=?").bind(...args).first<RequestState>();
  const ticket=(state:RequestState)=>({mode:state.outcome,ticketId:state.ticket_id,reference:state.reference,
    guide:state.outcome==="ticket"&&intent==="wifi"?[wifiGuide[language],config.guide].filter(Boolean).join("\n\n"):undefined});
  // Serialize concurrent requests for the same work, including separate button clicks.
  const reserved=await db.prepare("INSERT INTO support_assistant_requests(tenant_id,customer_id,request_id,intent) SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM support_assistant_requests WHERE tenant_id=? AND customer_id=? AND intent=? AND outcome='processing') ON CONFLICT(tenant_id,customer_id,request_id) DO NOTHING")
    .bind(...args,intent,tenant,customer,intent).run();
  const fresh=reserved.meta.changes===1;
  const state=await byRequest() ?? await db.prepare(requestSelect+" AND intent=? AND outcome='processing'").bind(tenant,customer,intent).first<RequestState>();
  if(!state) return supportError(409,"Request changed. Please retry.");
  if(state.intent!==intent)return supportError(409,"Request already used for another service");
  if(state.outcome!=="processing" || !fresh&&!state.stale) return ticket(state);
  const key=[tenant,customer,state.request_id] as const;
  const subject=ticketSubjects[intent];
  const openSql="SELECT id FROM tickets WHERE customer_id=? AND subject=? AND status IN "+activeStatuses+" ORDER BY id DESC LIMIT 1";
  const existing=await db.prepare(openSql).bind(customer,subject).first<{id:number}>();
  let handoffUncertain=!fresh;
  if(intent==="wifi" && fresh && !existing && (config.acs_enabled || config.cpe_enabled)) {
    const devices=(await db.prepare("SELECT id,serial_number FROM customer_network_devices WHERE customer_id=? AND status<>'retired' AND device_type IN ('wifi_router','onu_ont','access_point') AND trim(coalesce(serial_number,''))<>'' ORDER BY id LIMIT 2").bind(customer).all<{id:number;serial_number:string}>()).results;
    const device=devices.length===1?devices[0]:null;
    const result=await routeWifiChange(device?{tenantId:tenant,customerId:customer,requestId,inventoryId:device.id,serial:device.serial_number}:null,
      {acs:config.acs_enabled===1,cpe:config.cpe_enabled===1},env);
    if(result.mode!=="ticket"){
      await db.prepare("UPDATE support_assistant_requests SET outcome=?,reference=? WHERE tenant_id=? AND customer_id=? AND request_id=? AND outcome='processing'").bind(result.mode,result.reference,...key).run();
      return ticket((await byRequest())!);
    }
    handoffUncertain=result.uncertain;
  }
  const technician=await db.prepare(`SELECT s.id FROM staff s, customers c WHERE c.id=? AND s.is_active=1 AND lower(s.role)='technician'
    AND ${STAFF_CUSTOMER_SCOPE_SQL.replace("scoped_staff.staff_id=?","scoped_staff.staff_id=s.id")}
    ORDER BY (s.id=?) DESC,(SELECT COUNT(*) FROM tickets t WHERE t.assigned_to=s.id AND t.status IN ${activeStatuses}),s.id LIMIT 1`)
    .bind(customer,config.technician_id).first<{id:number}>();
  const activeRequest="EXISTS(SELECT 1 FROM support_assistant_requests WHERE tenant_id=? AND customer_id=? AND request_id=? AND outcome='processing')";
  const number="TKT-"+crypto.randomUUID();
  const details=description+(handoffUncertain?"\nVerify the device management request before changing settings.":"");
  await db.batch([
    db.prepare(`INSERT INTO tickets(ticket_number,customer_id,subject,description,priority,status,assigned_to)
      SELECT ?,?,?,?,?,'open',? WHERE ${activeRequest} AND NOT EXISTS(${openSql})`)
      .bind(number,customer,subject,details,intent==="cut"?"high":"medium",technician?.id??null,...key,customer,subject),
    db.prepare(`UPDATE support_assistant_requests SET outcome='ticket',ticket_id=(${openSql}) WHERE tenant_id=? AND customer_id=? AND request_id=? AND outcome='processing'`)
      .bind(customer,subject,...key)
  ]);
  const completed=await db.prepare(requestSelect+" AND request_id=?").bind(...key).first<RequestState>();
  return ticket(completed!);
}

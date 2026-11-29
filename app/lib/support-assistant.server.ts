import { paymentPortalTenant } from "./payment-tenant-policy.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";
import { routeWifiChange, wifiGuide, type WifiBindings } from "./wifi-management";
import type { AuthEnv } from "./auth.server";

export type SupportEnv = AuthEnv & WifiBindings;
export const supportHeaders = {"Cache-Control":"private, no-store"};
export function supportError(status:number, error:string):never {
  throw Response.json({success:false,error},{status,headers:supportHeaders});
}
export async function supportTenant(env:SupportEnv) {
  const tenant=paymentPortalTenant(env);
  if(!tenant || env.PAYMENT_POLICY_DB===env.DB)return supportError(503,"Support installation is unavailable");
  if(env.PAYMENT_POLICY_MODE==="central_managed"){
    const installation=await env.DB.prepare("SELECT tenant_id FROM tenant_installation_state LIMIT 2").all<{tenant_id:string}>();
    if(installation.results.length!==1||installation.results[0].tenant_id!==tenant)return supportError(403,"Installation identity mismatch");
  }
  return tenant;
}
export type AssistantConfig = {
  portal_enabled:number; app_enabled:number; acs_enabled:number; cpe_enabled:number;
  technician_id:number|null; guide:string; knowledge_rules:string; notify_sms:number; notify_whatsapp:number;
};
export async function assistantConfig(db:D1Database,tenant:string):Promise<AssistantConfig> {
  return await db.prepare("SELECT portal_enabled,app_enabled,acs_enabled,cpe_enabled,technician_id,guide,knowledge_rules,notify_sms,notify_whatsapp FROM support_assistant_settings WHERE tenant_id=?")
    .bind(tenant).first<AssistantConfig>() ?? {portal_enabled:1,app_enabled:1,acs_enabled:0,cpe_enabled:0,technician_id:null,guide:"",knowledge_rules:"",notify_sms:0,notify_whatsapp:0};
}
export const ticketSubjects={
  wifi:"WiFi Password Change", room:"Internal Room Shifting", cut:"High Priority Fiber Drop Cut", move:"Home / Address Shifting", optical:"Preventive Optical Maintenance"
} as const;
type Intent=keyof typeof ticketSubjects;
type RequestState={request_id:string;intent:string;outcome:string;ticket_id:number|null;reference:string|null;stale:number};
const activeStatuses="('open','pending','in_progress')";
const requestSelect="SELECT request_id,intent,outcome,ticket_id,reference,created_at < datetime('now','-2 minutes') AS stale FROM support_assistant_requests WHERE tenant_id=? AND customer_id=?";
export async function handleServiceRequest(env:SupportEnv,customer:number,requestId:string,intent:Intent,config:AssistantConfig,language:"bn"|"en",description:string) {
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

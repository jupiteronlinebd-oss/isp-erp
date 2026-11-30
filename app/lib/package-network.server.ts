import type {StaffSession} from "./auth.server";
import {readEntryLayout} from "./customer-entry.server";
import {customerPackages} from "./customer-onboarding-options.server";
import {networkFieldNames,protocolNames,type NetworkPolicy,type Protocol,type NetworkField} from "./package-network";

export async function headquarters(db:D1Database,actor:StaffSession){
 return ["admin","super_admin"].includes(actor.role)&&!await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first();
}
export function parseNetworkPolicy(input:{requireConnected?:unknown;mode:unknown;protocols:unknown;fields:unknown}):NetworkPolicy{
 if(!["selectable","package"].includes(String(input.mode))||!Array.isArray(input.protocols)||!input.protocols.length||!input.protocols.every(k=>Object.hasOwn(protocolNames,k))||!Array.isArray(input.fields)||!input.fields.every(k=>Object.hasOwn(networkFieldNames,k)))throw Error("Select a form mode and at least one valid protocol.");
 return {requireConnected:input.requireConnected===true,mode:input.mode as NetworkPolicy["mode"],protocols:[...new Set(input.protocols as Protocol[])],fields:[...new Set(input.fields as NetworkField[])]};
}
export async function networkPolicy(db:D1Database,submission?:{form:FormData;packageId:number}){
 const row=await db.prepare("SELECT value FROM settings WHERE key='customer.package.network'").first<{value:string}>();
 // An already-open legacy form has no mode control. Keep its field contract
 // unless an administrator explicitly selected a global or package policy.
 if(!row&&submission&&!submission.form.has("net_client_form_mode")){
  try{
   const plan=await db.prepare("SELECT client_form_mode FROM packages WHERE id=?").bind(submission.packageId).first<{client_form_mode:string|null}>();
   if(!plan?.client_form_mode)return null;
  }catch(error){if(/no such column: client_form_mode\b/i.test(String(error)))return null;throw error;}
 }
 const policy=parseNetworkPolicy(row?JSON.parse(row.value):{mode:"selectable",protocols:Object.keys(protocolNames),fields:Object.keys(networkFieldNames)});
 const layout=await readEntryLayout(db);
 const hidden=new Set(layout.fields.filter(f=>f.hidden).map(f=>f.id));
 policy.fields=policy.fields.filter(f=>!hidden.has(f==="mikrotik_router_id"?"package_server":f));
 return policy;
}
export async function networkInventory(db:D1Database,actor:StaffSession){
 const all=await headquarters(db,actor);
 const scope=all?"1":"EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND sc.branch_id IS r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))";
 const args=all?[]:[actor.staffId];
 // Telemetry and profile sync are optional on a billing-only installation.
 // A missing collector table supplies no evidence that a router is online.
 const routersForScope=async()=>{
  try{return await db.prepare(`SELECT r.id,r.name,CASE WHEN EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens t WHERE t.router_id=r.id AND t.is_active=1 AND t.last_seen_at BETWEEN datetime('now','-45 seconds') AND datetime('now')) OR EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND m.enabled=1 AND m.health_status='connected' AND m.last_checked_at BETWEEN datetime('now','-45 seconds') AND datetime('now')) THEN 1 ELSE 0 END online FROM erp_mikrotik_routers r WHERE r.is_active=1 AND ${scope} ORDER BY r.name`).bind(...args).all<{id:number;name:string;online:number}>();}
  catch(error){
   if(!/no such table: (?:main\.)?(?:mikrotik_router_agent_tokens|mikrotik_router_connection_modes)\b/i.test(String(error)))throw error;
   return db.prepare(`SELECT r.id,r.name,0 AS online FROM erp_mikrotik_routers r WHERE r.is_active=1 AND ${scope} ORDER BY r.name`).bind(...args).all<{id:number;name:string;online:number}>();
  }
 };
 const profilesForScope=async()=>{
  try{return await db.prepare(`SELECT p.router_id,p.profile_name FROM mikrotik_ppp_profiles p JOIN erp_mikrotik_routers r ON r.id=p.router_id WHERE r.is_active=1 AND ${scope} ORDER BY p.profile_name`).bind(...args).all<{router_id:number;profile_name:string}>();}
  catch(error){
   if(!/no such table: (?:main\.)?mikrotik_ppp_profiles\b/i.test(String(error)))throw error;
   return {results:[] as {router_id:number;profile_name:string}[]};
  }
 };
 const [routers,profiles,packages]=await Promise.all([
  routersForScope(),profilesForScope(),
  customerPackages(db,actor)
 ]);
 return {routers:routers.results,profiles:profiles.results,packages:packages.results};
}

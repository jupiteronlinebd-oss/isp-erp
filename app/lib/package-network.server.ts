import type {StaffSession} from "./auth.server";
import {readEntryLayout} from "./customer-entry.server";
import {customerPackages} from "./customer-onboarding-options.server";
import {networkFieldNames,protocolNames,type NetworkPolicy,type Protocol,type NetworkField} from "./package-network";
import {legacyPolicy,validPolicy} from "./mikrotik-workspace";
import {effectiveRouterPolicy,deviceOverrides} from "./device-visibility.server";
import {parseCollection,effectiveInventoryCollectionSql} from "./mikrotik-collection.server";
import {collectionAllowedSql} from "./collector-policy.server";
import {ROUTER_CONNECTION_MAX_AGE_MS,routerConnectionState,routerTimestamp,type ConnectionObservation} from "./router-card";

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
type EvidenceState="online"|"offline"|"stale"|"unknown";
async function inventorySources(db:D1Database,actor:StaffSession,requiredTenant?:string){
 const all=await headquarters(db,actor);
 const scope=all?"1":"EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND sc.branch_id IS r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))";
 const args=all?[]:[actor.staffId];
 // Telemetry and profile sync are optional on a billing-only installation.
 // Inspect only the known optional tables; unrelated SQL errors still surface.
 const tables=new Set((await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('reseller_wallet_installation','mikrotik_managed_routers','mikrotik_router_agent_tokens','mikrotik_router_connection_modes','mikrotik_sync_policy','mikrotik_sync_health','mikrotik_sync_monitor','mikrotik_sync_snapshots','network_workspace_visibility','network_ingest_routers')").all<{name:string}>()).results.map(row=>row.name));
 const columns=(await db.prepare("PRAGMA table_info(erp_mikrotik_routers)").all<{name:string}>()).results;
 const tenant=tables.has("reseller_wallet_installation")?(await db.prepare("SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1").first<{tenant_id:string}>())?.tenant_id??null:null;
 if(requiredTenant && tenant!==requiredTenant)throw Error("Router installation not verified");
 const tenantSql=tables.has("reseller_wallet_installation")?"(SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1)":"NULL";
 const owned=tables.has("mikrotik_managed_routers")?` AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers owner WHERE owner.router_id=r.id AND owner.tenant_id IS NOT ${tenantSql})`:"";
 const disabled=tenant&&tables.has("network_workspace_visibility")?await deviceOverrides(db,tenant,actor.role):[];
 const optional=(table:string,query:string,fallback="NULL")=>tables.has(table)?query:fallback;
 type Legacy={mode_key:string;enabled:number;priority:number;health_status:string;last_checked_at:string|null;updated_at:string|null};
 type EvidenceRow={id:number;name:string;updated_at:string|null;legacy:string;agent_seen:string|null;policy:string|null;health:string;monitor:string|null;snapshot:string|null;collection:string|null};
 const routersForScope=async()=>{
  const rows=await db.prepare(`SELECT r.id,r.name,${columns.some(column=>column.name==="updated_at")?"r.updated_at":"NULL"} updated_at,
   ${optional("mikrotik_router_connection_modes","(SELECT json_group_array(json_object('mode_key',mode_key,'enabled',enabled,'priority',priority,'health_status',health_status,'last_checked_at',last_checked_at,'updated_at',updated_at)) FROM mikrotik_router_connection_modes WHERE router_id=r.id)","'[]'")} legacy,
   ${optional("mikrotik_router_agent_tokens","(SELECT last_seen_at FROM mikrotik_router_agent_tokens WHERE router_id=r.id AND is_active=1)")} agent_seen,
   ${optional("mikrotik_sync_policy",`(SELECT config_json FROM mikrotik_sync_policy WHERE router_id=r.id AND tenant_id=${tenantSql})`)} policy,
   ${optional("mikrotik_sync_health",`(SELECT json_group_array(json_object('mode',mode,'status',status,'checked_at',checked_at)) FROM mikrotik_sync_health WHERE router_id=r.id AND tenant_id=${tenantSql})`,"'[]'")} health,
   ${optional("mikrotik_sync_monitor",`(SELECT measurement FROM mikrotik_sync_monitor WHERE router_id=r.id AND tenant_id=${tenantSql})`)} monitor,
   ${optional("mikrotik_sync_snapshots",`(SELECT json_object('mode',transport,'checkedAt',collected_at) FROM mikrotik_sync_snapshots WHERE router_id=r.id AND tenant_id=${tenantSql})`)} snapshot,
   ${tables.has("network_ingest_routers")?effectiveInventoryCollectionSql:`CASE WHEN ${collectionAllowedSql("inventory","r.id")} THEN (SELECT value FROM settings WHERE key='network.mikrotik.collection.inventory.'||r.id) ELSE '{"discovery":false,"ping":false,"graph":false,"monitoring":false}' END`} collection
   FROM erp_mikrotik_routers r WHERE r.is_active=1 AND ${scope}${owned} ORDER BY r.name`).bind(...args).all<EvidenceRow>();
  return {results:rows.results.map(row=>{
   const result={id:row.id,name:row.name,online:0,state:"unknown" as EvidenceState,tunnel:null as EvidenceState|null};
   if(tables.has("reseller_wallet_installation")&&!tenant||disabled.includes("family.mikrotik"))return result;
   const legacy:Legacy[]=JSON.parse(row.legacy),saved:unknown=row.policy?JSON.parse(row.policy):null;
   if(row.policy&&!validPolicy(saved))return result;
   const policy=effectiveRouterPolicy(validPolicy(saved)?saved:legacyPolicy(legacy,false),disabled),collection=parseCollection(row.collection);
   const health:{mode:string;status:string;checked_at:string}[]=JSON.parse(row.health);
   const monitor:{mode:string;checkedAt:string;startedAt?:string}|null=row.monitor?JSON.parse(row.monitor):null;
   const snapshot:{mode:string;checkedAt:string}|null=row.snapshot?JSON.parse(row.snapshot):null;
   // A changed endpoint or policy must be checked again. Policy writers update
   // the legacy preference timestamps in the same transaction.
   const boundary=[row.updated_at,...legacy.map(mode=>mode.updated_at)].filter((value):value is string=>Number.isFinite(routerTimestamp(value))).sort((a,b)=>routerTimestamp(b)-routerTimestamp(a))[0];
   const states:EvidenceState[]=[];
   for(const route of policy.routes){
    if(!route.enabled)continue;
    if(route.key==="outbound_agent"){
     const observation=routerConnectionState([{at:row.agent_seen,verified:true}],{maxAge:45000});
     states.push(observation.status==="Active"?"online":observation.seen?"stale":"unknown");continue;
    }
    const mode=legacy.find(mode=>mode.mode_key===route.key),check=health.find(check=>check.mode===route.key);
    const observations:ConnectionObservation[]=[{at:check?.checked_at,verified:check?.status==="verified"},{at:mode?.last_checked_at,verified:mode?.health_status==="connected"}];
    if(collection.monitoring&&monitor?.mode===route.key)observations.push({at:monitor.checkedAt,startedAt:monitor.startedAt,verified:true});
    if(collection.discovery&&snapshot?.mode===route.key)observations.push({at:snapshot.checkedAt,verified:true});
    const observation=routerConnectionState(observations,{notBefore:boundary});
    const state=observation.status==="Active"?"online":!observation.seen?"unknown":Date.now()-routerTimestamp(observation.seen)>ROUTER_CONNECTION_MAX_AGE_MS?"stale":"offline";
    states.push(state);if(route.key==="tunnel_rest")result.tunnel=state;
   }
   result.state=states.includes("online")?"online":states.includes("stale")?"stale":states.length&&states.every(s=>s==="offline")?"offline":"unknown";
   result.online=Number(result.state==="online");
   return result;
  })};
 };
 const profilesForScope=async()=>{
  try{return await db.prepare(`SELECT p.router_id,p.profile_name FROM mikrotik_ppp_profiles p JOIN erp_mikrotik_routers r ON r.id=p.router_id WHERE r.is_active=1 AND ${scope}${owned} ORDER BY p.profile_name`).bind(...args).all<{router_id:number;profile_name:string}>();}
  catch(error){
   if(!/no such table: (?:main\.)?mikrotik_ppp_profiles\b/i.test(String(error)))throw error;
   return {results:[] as {router_id:number;profile_name:string}[]};
  }
 };
 return {routersForScope,profilesForScope};
}
export async function routerOverview(db:D1Database,actor:StaffSession,tenant:string){
 const {routersForScope}=await inventorySources(db,actor,tenant);
 return (await routersForScope()).results;
}
export async function networkInventory(db:D1Database,actor:StaffSession){
 const {routersForScope,profilesForScope}=await inventorySources(db,actor);
 const [routers,profiles,packages]=await Promise.all([
  routersForScope(),profilesForScope(),
  customerPackages(db,actor)
 ]);
 return {routers:routers.results.map(({id,name,online})=>({id,name,online})),profiles:profiles.results,packages:packages.results};
}

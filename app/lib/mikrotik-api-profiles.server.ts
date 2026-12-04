import type {AuthEnv} from "./auth.server";
import {routerTransportTenant,type CascadeEnv} from "./mikrotik-cascade.server";
import {workspacePolicy} from "./mikrotik-workspace.server";
import {orderedPaths} from "./mikrotik-workspace";
import type {DirectTransport} from "./mikrotik-direct-operations.server";
import {readRouterApi} from "./mikrotik-api-observations.server";

type Profile={name:string;rate_limit:string;local_address:string;remote_address:string};
function profilesFromRows(value:unknown):Profile[]{
 if(!Array.isArray(value)||value.length<1||value.length>2048)throw Error("Router did not return a complete bounded profile list.");
 const names=new Set<string>();
 const profiles=value.map(row=>{
  if(!row||typeof row!=="object"||Array.isArray(row)||typeof row.name!=="string"||!row.name||row.name.length>128||row.name.trim()!==row.name||/[\u0000-\u001f\u007f]/.test(row.name)||names.has(row.name))throw Error("Invalid or duplicate RouterOS profile.");
  names.add(row.name);
  const field=(key:string,max:number)=>{const v=row[key]??"";if(typeof v!=="string"||v.length>max||/[\u0000-\u001f\u007f]/.test(v))throw Error("Invalid RouterOS profile fields.");return v;};
  return {name:row.name,rate_limit:field("rate-limit",512),local_address:field("local-address",255),remote_address:field("remote-address",255)};
 });
 if(new TextEncoder().encode(JSON.stringify(profiles)).byteLength>1_048_576)throw Error("Router profile list is too large.");
 return profiles;
}
export async function fetchCanonicalPppProfiles(env:AuthEnv&CascadeEnv,id:number,allowed?:readonly DirectTransport[]){
 const result=await readRouterApi(env,id,async call=>profilesFromRows(await call("/ppp/profile?.proplist=name,rate-limit,local-address,remote-address")),allowed);
 return {profiles:result.value,source:result.transport};
}
const utc=(value:unknown)=>{if(typeof value!=="string"||!value)return NaN;return Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(value)?value:value.replace(" ","T")+"Z");};
/** The Agent cache occupies its saved priority position. A stale/standby cache
 * does not prevent a current API/REST read from the next enabled transport. */
export async function refreshRouterProfiles(env:AuthEnv&CascadeEnv,id:number,location:{branch_id:number|null;pop_id:number|null}){
 const tenant=await routerTransportTenant(env,id),{policy}=await workspacePolicy(env.DB,tenant,id);
 if(!policy.pull)throw Error("Router-to-ERP synchronization is disabled.");
 const snapshot=await env.DB.prepare(`SELECT r.id,m.revision AS managed_revision,p.config_json AS policy_raw FROM erp_mikrotik_routers r
  LEFT JOIN mikrotik_managed_routers m ON m.router_id=r.id AND m.tenant_id=?
  LEFT JOIN mikrotik_sync_policy p ON p.router_id=r.id AND p.tenant_id=?
  WHERE r.id=? AND r.is_active=1 AND r.branch_id IS ? AND r.pop_id IS ?`)
  .bind(tenant,tenant,id,location.branch_id,location.pop_id).first<{id:number;managed_revision:number|null;policy_raw:string|null}>();
 if(!snapshot)throw Error("Router location changed before profile refresh.");
 const paths=orderedPaths(policy,["api","api_ssl","direct_rest","tunnel_rest","outbound_agent"]),agentIndex=paths.indexOf("outbound_agent");
 const groups:DirectTransport[][]=agentIndex<0?[paths as DirectTransport[]]:[paths.slice(0,agentIndex) as DirectTransport[],paths.slice(agentIndex+1) as DirectTransport[]];
 const cached=async()=>{
  const agent=await env.DB.prepare("SELECT is_active,last_seen_at,profiles_synced_at FROM mikrotik_router_agent_tokens WHERE router_id=?").bind(id).first<{is_active:number;last_seen_at:string|null;profiles_synced_at:string|null}>();
  const now=Date.now(),seen=utc(agent?.last_seen_at),synced=utc(agent?.profiles_synced_at);
  if(!agent||agent.is_active!==1||!Number.isFinite(seen)||seen>now||now-seen>120000||!Number.isFinite(synced)||synced>now||now-synced>600000)return null;
  const rows=await env.DB.prepare("SELECT profile_name,rate_limit,local_address,remote_address FROM mikrotik_ppp_profiles WHERE router_id=? ORDER BY profile_name LIMIT 2049").bind(id).all<{profile_name:string;rate_limit:string|null;local_address:string|null;remote_address:string|null}>();
  try{return {profiles:profilesFromRows(rows.results.map(row=>({name:row.profile_name,"rate-limit":row.rate_limit??"","local-address":row.local_address??"","remote-address":row.remote_address??""}))),source:"router_agent",last_synced_at:agent.profiles_synced_at};}catch{return null;}
 };
 let result:Awaited<ReturnType<typeof fetchCanonicalPppProfiles>>|null=null;
 for(let index=0;index<groups.length;index++){
  if(groups[index].length){try{result=await fetchCanonicalPppProfiles(env,id,groups[index]);break;}catch{/* Next saved transport or a fresh Agent cache can answer this read. */}}
  if(agentIndex>=0&&index===0){const current=await cached();if(current)return current;}
 }
 if(!result)throw Error("No enabled API route or fresh Router Agent cache returned a complete profile list.");
 const fence=`EXISTS(SELECT 1 FROM reseller_wallet_installation i JOIN erp_mikrotik_routers r ON r.id=? AND r.is_active=1
  WHERE i.singleton=1 AND i.tenant_id=? AND r.branch_id IS ? AND r.pop_id IS ?
   AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)
   AND COALESCE((SELECT revision FROM mikrotik_managed_routers WHERE tenant_id=i.tenant_id AND router_id=r.id),0)=?
   AND (SELECT config_json FROM mikrotik_sync_policy WHERE tenant_id=i.tenant_id AND router_id=r.id) IS ?)`;
 const bindings=[id,tenant,location.branch_id,location.pop_id,snapshot.managed_revision??0,snapshot.policy_raw],payload=JSON.stringify(result.profiles);
 const writes=await env.DB.batch([
  env.DB.prepare(`INSERT INTO mikrotik_ppp_profiles(router_id,profile_name,rate_limit,local_address,remote_address,last_synced_at)
   SELECT ?,j.value->>'name',NULLIF(j.value->>'rate_limit',''),NULLIF(j.value->>'local_address',''),NULLIF(j.value->>'remote_address',''),datetime('now')
   FROM json_each(?) j WHERE ${fence} ON CONFLICT(router_id,profile_name) DO UPDATE SET rate_limit=excluded.rate_limit,
    local_address=excluded.local_address,remote_address=excluded.remote_address,last_synced_at=excluded.last_synced_at`)
   .bind(id,payload,...bindings),
  env.DB.prepare(`DELETE FROM mikrotik_ppp_profiles WHERE router_id=? AND changes()>0 AND ${fence}
   AND profile_name NOT IN (SELECT value->>'name' FROM json_each(?))`).bind(id,...bindings,payload),
 ]);
 if(!writes[0].meta.changes)throw Error("Router settings changed during profile refresh. Existing profiles were preserved.");
 return result;
}

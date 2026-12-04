import type {AuthEnv} from "./auth.server";
import {directHealthStatement} from "./router-connection-evidence.server";
import {validPolicy} from "./mikrotik-workspace";
import {assertRouterIpBinding} from "./mikrotik-ip-binding";
import {routerEndpointCredentialScope,savedRouterEndpointCredentialScope,routerCredentialEnvelopePresent} from "./mikrotik-credentials.server";

type Endpoint={host:string;port:string;username:string;cipher:string;tlsVerify:boolean};
type LegacySnapshot={policyRaw:string|null;tenant:string;id:number;revision:number;raw:string|null;created:string|null;role:string;endpoints:Record<string,Endpoint>};
/** Legacy API-SSL editors and the Modes editor share one canonical credential
 * record. No Agent credential, enrollment or mode priority is changed here. */
export async function legacyApiSslSnapshot(env:AuthEnv,id:number){
 const verified=await savedRouterEndpointCredentialScope(env,id,"api_ssl");
 const row=await env.DB.prepare("SELECT role,endpoints_json,revision,created_operation FROM mikrotik_managed_routers WHERE tenant_id=? AND router_id=?")
  .bind(verified.tenantId,id).first<{role:string;endpoints_json:string;revision:number;created_operation:string|null}>();
 const endpoints:Record<string,Endpoint>=row?JSON.parse(row.endpoints_json):{};
 if(!row){
  const inventory=await env.DB.prepare("SELECT host,port,username,password_ciphertext,connection_mode FROM erp_mikrotik_routers WHERE id=? AND is_active=1")
   .bind(id).first<{host:string;port:number;username:string;password_ciphertext:string;connection_mode:string}>();
  if(inventory&&inventory.port>0&&routerCredentialEnvelopePresent(inventory.password_ciphertext)){
   const mode=["api","direct_api"].includes(inventory.connection_mode)?"api":"api_ssl";
   endpoints[mode]={host:inventory.host,port:String(inventory.port),username:inventory.username,cipher:inventory.password_ciphertext,tlsVerify:mode==="api_ssl"};
  }
  const modes=await env.DB.prepare("SELECT mode_key,endpoint_url,rest_username,rest_ciphertext FROM mikrotik_router_connection_modes WHERE router_id=? AND mode_key IN ('direct_rest','tunnel_rest')")
   .bind(id).all<{mode_key:string;endpoint_url:string|null;rest_username:string|null;rest_ciphertext:string|null}>();
  for(const mode of modes.results){if(!mode.endpoint_url)continue;const url=new URL(mode.endpoint_url);
   const cipher=mode.rest_ciphertext??(url.hostname===inventory?.host?inventory.password_ciphertext:"");
   endpoints[mode.mode_key]={host:url.hostname,port:url.port||"443",username:mode.rest_username??inventory?.username??"",cipher,tlsVerify:true};
  }
 }
 const policy=await env.DB.prepare("SELECT config_json FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?").bind(verified.tenantId,id).first<{config_json:string}>();
 const snapshot:LegacySnapshot={policyRaw:policy?.config_json??null,tenant:verified.tenantId,id,revision:row?.revision??0,raw:row?.endpoints_json??null,created:row?.created_operation??null,role:row?.role??"Core",endpoints};
 return {snapshot,scope:routerEndpointCredentialScope(snapshot.tenant,id,snapshot.created,"api_ssl")};
}
/** Include this snapshot in the inventory CAS, then write metadata in the same
 * D1 transaction. A concurrent Modes save cannot be overwritten by an old probe. */
export function legacyApiSslFence(s:LegacySnapshot){
 return {sql:`EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)
  AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers WHERE router_id=? AND tenant_id<>?)
  AND (SELECT endpoints_json FROM mikrotik_managed_routers WHERE tenant_id=? AND router_id=?) IS ?
  AND COALESCE((SELECT revision FROM mikrotik_managed_routers WHERE tenant_id=? AND router_id=?),0)=?
  AND (SELECT created_operation FROM mikrotik_managed_routers WHERE tenant_id=? AND router_id=?) IS ?
  AND (SELECT config_json FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?) IS ?`,
  args:[s.tenant,s.id,s.tenant,s.tenant,s.id,s.raw,s.tenant,s.id,s.revision,s.tenant,s.id,s.created,s.tenant,s.id,s.policyRaw]};
}
export async function assertLegacyApiSslBinding(env:AuthEnv,s:LegacySnapshot,host:string){
 const fence=legacyApiSslFence(s);
 if(!await env.DB.prepare("SELECT 1 WHERE "+fence.sql).bind(...fence.args).first())throw Error("Router settings changed before API verification.");
 if(s.policyRaw!==null){const policy:unknown=JSON.parse(s.policyRaw);if(!validPolicy(policy))throw Error("Invalid saved router policy.");assertRouterIpBinding(policy.ipBinding,host);}
}
export function legacyApiSslMetadata(db:D1Database,s:LegacySnapshot,endpoint:Endpoint,operation:string){
 return db.prepare(`INSERT INTO mikrotik_managed_routers(tenant_id,router_id,role,endpoints_json,revision,last_operation)
  SELECT ?,?,?,?,1,? WHERE changes()=1 ON CONFLICT(tenant_id,router_id) DO UPDATE SET
   endpoints_json=excluded.endpoints_json,revision=revision+1,last_operation=excluded.last_operation`)
  .bind(s.tenant,s.id,s.role,JSON.stringify({...s.endpoints,api_ssl:endpoint}),operation);
}
export function legacyNewApiSslMetadata(db:D1Database,tenant:string,endpoint:Endpoint,operation:string){
 return db.prepare(`INSERT INTO mikrotik_managed_routers(tenant_id,router_id,role,endpoints_json,revision,last_operation)
  SELECT ?,r.id,'Core',?,1,? FROM erp_mikrotik_routers r WHERE changes()=1 AND r.host=? AND r.port=? AND r.is_active=1
   AND EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)`)
  .bind(tenant,JSON.stringify({api_ssl:endpoint}),operation,endpoint.host,Number(endpoint.port),tenant);
}
// Append to the same batch after all changes()-dependent statements. A lost
// compare-and-swap never owns this operation and cannot publish its receipt.
export async function legacyApiSslReceipts(db:D1Database,tenant:string,operation:string,checkedAt:string,version:string){
 // Keep older installations' existing verified save available. Their router
 // row still carries the API-SSL receipt until the next test or Agent poll.
 const health=await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mikrotik_sync_health'").first();
 return health?[directHealthStatement(db,tenant,{operation},"api_ssl",{checkedAt,status:"verified",version})]:[];
}

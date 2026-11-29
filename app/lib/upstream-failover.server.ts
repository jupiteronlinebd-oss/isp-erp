import {getStaffSession,hasPermission,type AuthEnv} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
export type UpstreamEnv=AuthEnv & {UPSTREAM_AGENT_TOKEN?:string};
export async function upstreamAdmin(env:UpstreamEnv,request:Request){
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor)throw new Response("Sign in required",{status:401});
 if(!["admin","super_admin"].includes(actor.role)||!hasPermission(actor,"network.nms.devices.manage")||await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first())throw new Response("Installation administrator required",{status:403});
 return actor;
}
type Observation={status:string|null;stamp:string|null;rx:number|null;tx:number|null};
export function desiredPath(primary:Observation,backup:Observation,ceiling:number|null,now=Date.now()){
 const fresh=(v:Observation)=>{const age=now-Date.parse(v.stamp||"");return age>=-5000&&age<=120000 && (v.status==="up"||v.status==="down")};
 if(!fresh(primary)||!fresh(backup))return "hold";
 if(backup.status==="down")return primary.status==="up"?"primary":"hold";
 if(primary.status==="down")return "backup";
 if(ceiling!==null){
   if(primary.rx==null||primary.tx==null)return "hold";
   const rate=Math.max(primary.rx,primary.tx);
   if(rate>=ceiling*1e6)return "backup";
   // A shifted interface no longer measures offered load; only restore after
   // the total on both links fits below the configured ceiling with headroom.
   if(backup.rx==null||backup.tx==null||rate+Math.max(backup.rx,backup.tx)>=ceiling*800000)return "hold";
 }
 return "primary";
}
export type RuleRow={rule_key:string;label:string;enabled:number;revision:number;primary_device:number;primary_if:number;backup_device:number;backup_if:number;ceiling_mbps:number|null;ps:string|null;pt:string|null;prx:number|null;ptx:number|null;bs:string|null;bt:string|null;brx:number|null;btx:number|null;applied:string|null};
export async function upstreamRules(env:UpstreamEnv){
 const tenant=await installationTenant(env);
 const {results}=await env.DB.prepare(`SELECT r.rule_key,r.label,r.enabled,r.revision,r.primary_device,r.primary_if,r.backup_device,r.backup_if,r.ceiling_mbps,
 p.status ps,p.source_timestamp pt,p.rx_bps prx,p.tx_bps ptx,b.status bs,b.source_timestamp bt,b.rx_bps brx,b.tx_bps btx,
 (SELECT state FROM upstream_failover_receipts a WHERE a.tenant_id=r.tenant_id AND a.rule_key=r.rule_key AND a.revision=r.revision ORDER BY a.observed_at DESC,a.source_stamp DESC LIMIT 1) applied
 FROM upstream_failover_rules r LEFT JOIN switch_snmp_ports_latest p ON p.device_id=r.primary_device AND p.if_index=r.primary_if
 LEFT JOIN switch_snmp_ports_latest b ON b.device_id=r.backup_device AND b.if_index=r.backup_if WHERE r.tenant_id=? ORDER BY r.rule_key`).bind(tenant).all<RuleRow>();
 return {tenant,rules:results.map(r=>({...r,desired:r.enabled?desiredPath({status:r.ps,stamp:r.pt,rx:r.prx,tx:r.ptx},{status:r.bs,stamp:r.bt,rx:r.brx,tx:r.btx},r.ceiling_mbps):"hold"}))};
}

import type {StaffSession} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {canManageVpnNodes,loadVpnNodePrivate,loadVpnNodePublic,type VpnNodeEnv} from "./vpn-nodes.server";
import type {VpnNode,VpnNodeDraft} from "./vpn-nodes";

export type RouterVpnNodeOption=Pick<VpnNode,"id"|"name"|"lifecycle"|"vpnEndpoint"|"subnetCidr"|"gateway"|"configurationRevision"|"configurationSha256">;
export type RouterVpnNodePage={nodes:RouterVpnNodeOption[];nextCursor:string|null};
export type RouterVpnNodeBinding={nodeId?:string|null;nodeConfigurationSha256?:string|null;state?:string};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const deny=(status:number,error:string):never=>{throw Response.json({success:false,error},{status,headers:{"Cache-Control":"private, no-store"}});};
async function scope(env:VpnNodeEnv,tenant:string){if(await installationTenant(env)!==tenant)return deny(403,"VPN node belongs to another installation.");}
function missingRegistry(error:unknown){return /no such table: (?:vpn_nodes|vpn_node_defaults)\b/i.test(String(error));}
export function vpnNodeUsable(node:VpnNode){
  return node.lifecycle==="active"&&!!node.enrollment&&Date.parse(node.enrollment.certificateExpiresAt)>Date.now();
}
/** Default is a suggestion for a new profile only. It is never a route lookup
 * for an existing peer, even if the saved profile predates the registry. */
export async function readVpnNodeDefault(env:VpnNodeEnv,tenantId:string):Promise<string|null>{
  await scope(env,tenantId);
  try{return(await env.DB.prepare("SELECT node_id FROM vpn_node_defaults WHERE tenant_id=?").bind(tenantId).first<{node_id:string}>())?.node_id??null;}
  catch(error){if(missingRegistry(error))return null;throw error;}
}
export async function setVpnNodeDefault(env:VpnNodeEnv,actor:StaffSession,id:string,revision:number):Promise<string>{
  if(!canManageVpnNodes(actor))return deny(403,"Administrator and network management permission required.");
  const node=await loadVpnNodePublic(env,actor,id);
  if(!Number.isSafeInteger(revision)||node.revision!==revision)return deny(409,"VPN node changed. Refresh before continuing.");
  if(!vpnNodeUsable(node))return deny(409,"Activate this enrolled VPN node before selecting it for new tunnels.");
  const now=Date.now();
  const results=await env.DB.batch([
    env.DB.prepare(`INSERT INTO vpn_node_defaults(tenant_id,node_id,updated_by,updated_at_ms)
      SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM vpn_nodes WHERE tenant_id=? AND id=? AND revision=? AND lifecycle='active')
      AND EXISTS(SELECT 1 FROM staff WHERE id=? AND is_active=1 AND role=?
        AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=staff.id)
        AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=staff.id))
      ON CONFLICT(tenant_id) DO UPDATE SET node_id=excluded.node_id,updated_by=excluded.updated_by,updated_at_ms=excluded.updated_at_ms`)
      .bind(node.tenantId,id,actor.staffId,now,node.tenantId,id,revision,actor.staffId,actor.role),
    env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
      SELECT ?,'vpn.node.default','network','vpn_node',?,? WHERE changes()=1`)
      .bind(actor.staffId,id,JSON.stringify({tenantId:node.tenantId,nodeId:id,revision,newProfilesOnly:true})),
  ]);
  if(results[0].meta.changes!==1)return deny(409,"VPN node or administrator access changed. Refresh before continuing.");
  return id;
}
export async function routerVpnNodeChoices(env:VpnNodeEnv,tenantId:string,cursor?:string|null):Promise<RouterVpnNodePage>{
  await scope(env,tenantId);if(cursor&&!uuid.test(cursor))return deny(400,"Invalid VPN node page.");
  try{
    const rows=await env.DB.prepare("SELECT id,config_json,lifecycle,configuration_revision,configuration_sha256,enrollment_json FROM vpn_nodes WHERE tenant_id=? AND id>? ORDER BY id LIMIT 101")
      .bind(tenantId,cursor??"").all<{id:string;config_json:string;lifecycle:VpnNode["lifecycle"];configuration_revision:number;configuration_sha256:string;enrollment_json:string|null}>();
    return{nodes:rows.results.slice(0,100).map(row=>{const config=JSON.parse(row.config_json) as VpnNodeDraft;return{id:row.id,name:config.name,lifecycle:row.lifecycle,vpnEndpoint:config.vpnEndpoint,
      subnetCidr:config.subnetCidr,gateway:config.gateway,configurationRevision:row.configuration_revision,configurationSha256:row.configuration_sha256};}),
      nextCursor:rows.results.length>100?rows.results[99].id:null};
  }catch(error){if(missingRegistry(error))return{nodes:[],nextCursor:null};throw error;}
}
export async function selectVpnNodeForTunnel(env:VpnNodeEnv,tenantId:string,existing:RouterVpnNodeBinding|null,requested?:unknown,options:{allowUnavailable?:boolean}={}):Promise<VpnNode|null>{
  await scope(env,tenantId);
  if(requested!==undefined&&requested!==null&&(typeof requested!=="string"||!uuid.test(requested)))return deny(400,"Select a valid tenant VPN node.");
  // A retired profile may explicitly choose a new node. All other existing
  // profiles keep their original route, including the legacy null binding.
  const retained=!!existing&&existing.state!=="retired";
  const saved=existing?.nodeId??null;
  if(retained&&requested!==undefined&&requested!==saved)return deny(409,"Retire the existing tunnel before changing its VPN node.");
  const selected=requested!==undefined?requested:existing?saved:await readVpnNodeDefault(env,tenantId);
  if(selected===null)return null;
  const {node}=await loadVpnNodePrivate(env,tenantId,String(selected));
  if(!options.allowUnavailable&&!vpnNodeUsable(node))return deny(409,"The selected VPN node is inactive or its enrollment certificate has expired. Verify the node before continuing.");
  if(!options.allowUnavailable&&retained&&saved&&(!existing.nodeConfigurationSha256||existing.nodeConfigurationSha256!==node.configurationSha256))
    return deny(409,"The saved VPN node configuration changed. Restore or retire the original peer before replacing its route.");
  return node;
}

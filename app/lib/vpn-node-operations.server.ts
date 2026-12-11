import {getStaffSession,isSameOrigin,currentStaffPermissions,type StaffSession} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {canManageFeatures,centralControls,featureEnabled} from "./enterprise-controls.server";
import {sidebarPublication,staffProjection} from "./ui-settings.server";
import {menuNodes} from "./sidebar-menu";
import {deviceOverrides} from "./device-visibility.server";
import {canManageVpnNodes,listVpnNodes,loadVpnNodePublic,recordVpnNodeHealth,renewVpnNodeIdentity,type VpnNodeEnv} from "./vpn-nodes.server";
import {issueVpnNodeIdentity} from "./vpn-node-pki.server";
import {readVpnNodeDefault} from "./vpn-node-routing.server";
import {probeVpnNodeIngress,importVpnNodeIngress,importOciIngressRules,vpnNodeIngressTemplates} from "./vpn-node-ingress.server";
import {probeVpnNodeController} from "./router-tunnel-bridge.server";
import {readVpnNodeHostReport} from "./vpn-node-host-report.server";
import type {VpnNode,VpnNodeDraft,VpnNodePort} from "./vpn-nodes";
import type {VpnNodeIngressReport} from "./vpn-node-ingress";

export type VpnAdminEnv=VpnNodeEnv&{ERP_INSTALL_ORIGIN?:string};
export const vpnReply=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"}});
export const vpnFail=(status:number,error:string,code?:string):never=>{throw vpnReply({ok:false,error,...(code?{code}:{})},status);};
export function vpnFault(error:unknown){
  if(error instanceof Response)return error;
  return vpnReply({ok:false,error:"VPN node operation could not be verified. Check node setup and database migration status.",code:"vpn_node_unavailable"},503);
}
export function vpnErpOrigin(request:Request,env:VpnAdminEnv){
  const url=new URL(request.url),origin=env.ERP_INSTALL_ORIGIN||url.origin;
  if(url.protocol!=="https:"||origin!==url.origin||new URL(origin).origin!==origin)return vpnFail(403,"Trusted installation HTTPS origin required.");
  return origin;
}
export async function vpnNodeAdmin(request:Request,env:VpnAdminEnv,write=false){
  if(write&&(request.method!=="POST"||!isSameOrigin(request)))return vpnFail(403,"Same-origin POST required.");
  const actor=await getStaffSession(env,request,false,{throwOnError:true});
  if(!actor)return vpnFail(401,"Sign in required.");
  return vpnNodePolicy(env,actor);
}
async function vpnNodePolicy(env:VpnAdminEnv,actor:StaffSession){
  if(!canManageVpnNodes(actor)||!await canManageFeatures(env,actor))return vpnFail(403,"Unscoped installation administrator and network management access required.");
  const tenant=await installationTenant(env);
  if(!await featureEnabled(env,"network_device_workspace"))return vpnFail(404,"VPN node workspace is hidden.");
  const [publication,controls,overrides]=await Promise.all([sidebarPublication(env),centralControls(env),deviceOverrides(env.DB,tenant,actor.role)]);
  const projection=await staffProjection(env.DB,actor,publication,undefined,controls);
  if(!menuNodes(projection.navigation.items).some(item=>item.routeKey==="network-vpn-nodes"))return vpnFail(404,"VPN node workspace is hidden.");
  const disabled=[...new Set(overrides.filter(key=>key.startsWith("vpn.")).map(key=>key.slice(4)))];
  for(const key of ["action.add","action.edit","action.refresh"]){if(overrides.includes(key)&&!disabled.includes(key))disabled.push(key);}
  for(const [key,policy] of Object.entries(controls)){
    if(key.startsWith("vpn.")&&(policy==="locked"||policy==="default_off")&&!disabled.includes(key.slice(4)))disabled.push(key.slice(4));
  }
  if(disabled.includes("workspace"))return vpnFail(404,"VPN node workspace is hidden.");
  return {actor,tenant,disabled};
}
/** Host grant redemption has no browser session. The issuing administrator's
 * current account, role and published visibility still govern the operation. */
export async function vpnNodeEnrollmentPolicy(env:VpnAdminEnv,staffId:number){
  const stored=await env.DB.prepare("SELECT id,name,email,role,is_active FROM staff WHERE id=?").bind(staffId)
    .first<{id:number;name:string;email:string;role:string;is_active:number}>();
  if(!stored||Number(stored.is_active)!==1)return vpnFail(409,"The enrollment issuer is no longer authorized.");
  const actor:StaffSession={staffId:Number(stored.id),name:stored.name,email:stored.email,role:stored.role,
    permissions:await currentStaffPermissions(env.DB,staffId,stored.role)};
  const policy=await vpnNodePolicy(env,actor);
  requireVpnAction(policy.disabled,"enrollment");
  return policy;
}
export function requireVpnAction(disabled:string[],action:string){
  const section=(["add","edit"].includes(action)?"details":["enrollment","renew_identity"].includes(action)?"enrollment":
    ["check_ingress","import_diagnostic"].includes(action)?"ingress":["activate","disable","set_default"].includes(action)?"activation":null);
  if(disabled.includes("action."+action)||action!=="refresh"&&disabled.includes("action.edit")&&!["add","check_ingress","import_diagnostic"].includes(action))
    return vpnFail(403,"This VPN node action is hidden by the installation policy.");
  if(section&&disabled.includes("section."+section)||action==="import_diagnostic"&&disabled.includes("section.import")||
    action==="renew_identity"&&disabled.includes("section.identity_renewal"))
    return vpnFail(403,"This VPN node section is hidden by the installation policy.");
}
const protocolGroup=(protocol:string)=>protocol.startsWith("l2tp_")?"l2tp":protocol;
function visiblePort(disabled:string[],port:VpnNodePort){return !disabled.includes("protocol."+protocolGroup(port.protocol))&&!disabled.includes("field.port."+port.protocol);}
function diagnosticNode(node:VpnNode,disabled:string[]){return {...node,allowedPorts:node.allowedPorts.filter(port=>visiblePort(disabled,port))};}
function portValues(value:unknown){
  return Array.isArray(value)?value.map(port=>port&&typeof port==="object"?
    Object.fromEntries(Object.entries(port).sort(([a],[b])=>a.localeCompare(b))):port)
    .sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))):value;
}
function sameDraftField(field:string,left:unknown,right:unknown){
  return JSON.stringify(field==="allowedPorts"?portValues(left):left)===JSON.stringify(field==="allowedPorts"?portValues(right):right);
}
/** Hidden inputs cannot be changed through a direct POST. Existing values are
 * retained when an authorized editor omits a hidden top-level field. */
export function protectVpnNodeDraft(disabled:string[],draft:VpnNodeDraft,old:VpnNode|null):VpnNodeDraft{
  const effective={...draft};
  for(const field of disabled.filter(key=>key.startsWith("field.")&&!key.startsWith("field.port.")).map(key=>key.slice(6))){
    if(!["name","vpnEndpoint","publicAddress","controlOrigin","controlPort","subnetCidr","gateway","hostId","namespace","allowedPorts"].includes(field))continue;
    const key=field as keyof VpnNodeDraft;
    if(Object.hasOwn(draft,key)&&(!old||!sameDraftField(field,draft[key],old[key])))return vpnFail(403,"A hidden node field cannot be changed.");
    if(old&&!Object.hasOwn(draft,key))Object.assign(effective,{[key]:old[key]});
  }
  if(!Array.isArray(effective.allowedPorts))return effective; // The registry validates the full draft schema.
  const previous=old?.allowedPorts??[];
  const policies=["wireguard","l2tp_ike","l2tp_nat_t","sstp","openvpn","controller"];
  for(const protocol of policies){
    const frozen=disabled.includes("protocol."+protocolGroup(protocol))||disabled.includes("field.port."+protocol)||
      protocol!=="controller"&&disabled.includes("section.protocols");
    if(!frozen)continue;
    const before=previous.filter(port=>port.protocol===protocol),after=effective.allowedPorts.filter(port=>port?.protocol===protocol);
    if(!sameDraftField("allowedPorts",before,after))return vpnFail(403,"A hidden protocol or listener port cannot be changed.");
    if(protocol==="controller"&&old&&effective.controlPort!==old.controlPort)return vpnFail(403,"A hidden controller port cannot be changed.");
  }
  return effective;
}
export function publicVpnNodeDiagnostics(node:VpnNode,disabled:string[],value:Record<string,unknown>):Record<string,unknown>{
  const result={...value};
  if(disabled.includes("section.ingress")){delete result.ingress;delete result.controller;delete result.probePlan;return result;}
  const visible=diagnosticNode(node,disabled);
  if(result.ingress&&typeof result.ingress==="object"){
    const report=result.ingress as VpnNodeIngressReport;
    const ingress={...report,checks:report.checks.filter(port=>visiblePort(disabled,port)),
      templates:disabled.includes("section.firewall")?{ociJson:"",ufw:"",nftables:"",notes:[]}:vpnNodeIngressTemplates(visible)};
    if(disabled.includes("section.import"))delete ingress.importedCloudRules;
    else if(ingress.importedCloudRules)ingress.importedCloudRules={...ingress.importedCloudRules,matches:ingress.importedCloudRules.matches.filter(port=>visiblePort(disabled,port))};
    result.ingress=ingress;
  }
  if(result.controller&&typeof result.controller==="object"&&Array.isArray((result.controller as {protocols?:unknown}).protocols)){
    const controller=result.controller as {protocols:{protocol:string}[]};
    result.controller={...controller,protocols:controller.protocols.filter(item=>visible.allowedPorts.some(port=>protocolGroup(port.protocol)===item.protocol))};
  }
  if(result.probePlan&&typeof result.probePlan==="object")result.probePlan={...result.probePlan,allowedPorts:visible.allowedPorts};
  return result;
}
type DiagnosticRow={configuration_revision:number;configuration_sha256:string;challenge:string;report_json:string|null;controller_json:string|null;started_at_ms:number;checked_at_ms:number|null};
export async function readVpnNodeDiagnostics(env:VpnNodeEnv,node:VpnNode){
  const row=await env.DB.prepare("SELECT * FROM vpn_node_diagnostics WHERE tenant_id=? AND node_id=?").bind(node.tenantId,node.id).first<DiagnosticRow>();
  if(!row||row.configuration_revision!==node.configurationRevision||row.configuration_sha256!==node.configurationSha256)return null;
  return row;
}
export async function vpnNodeBoard(env:VpnNodeEnv,actor:StaffSession,disabled:string[],options:{cursor?:string|null;selectedNodeId?:string|null}={}){
  const page=await listVpnNodes(env,actor,{cursor:options.cursor,limit:25});
  const id=options.selectedNodeId||page.nodes[0]?.id;
  const selected=id?(page.nodes.find(node=>node.id===id)||await loadVpnNodePublic(env,actor,id)):null;
  if(selected&&!page.nodes.some(node=>node.id===selected.id))page.nodes.unshift(selected);
  const diagnostics=selected?await readVpnNodeDiagnostics(env,selected):null;
  const hostReport=selected&&!disabled.includes("section.enrollment")?await readVpnNodeHostReport(env,selected):null;
  const publicDiagnostics=selected?publicVpnNodeDiagnostics(selected,disabled,{
    ...(diagnostics?.report_json?{ingress:JSON.parse(diagnostics.report_json) as VpnNodeIngressReport}:{}),
    ...(diagnostics?.controller_json?{controller:JSON.parse(diagnostics.controller_json)}:{})}):{};
  return {page,mayManage:true,disabled,defaultNodeId:await readVpnNodeDefault(env,page.tenantId),selectedNodeId:selected?.id??null,
    ...publicDiagnostics,...(hostReport?{hostReport}:{})};
}
export function nodeProbePlan(node:VpnNode,report:VpnNodeIngressReport){
  return {schemaVersion:1,nodeId:node.id,configurationRevision:node.configurationRevision,configurationSha256:node.configurationSha256,
    publicAddress:node.publicAddress,vpnEndpoint:node.vpnEndpoint,challenge:report.challenge,allowedPorts:node.allowedPorts,
    wireguardPublicKey:node.enrollment?.wireguardPublicKey??null};
}
export async function renewVpnNodeIdentityForAdmin(env:VpnAdminEnv,actor:StaffSession,id:string,revision:number,disabled:string[]=[]){
  requireVpnAction(disabled,"renew_identity");
  const node=await loadVpnNodePublic(env,actor,id);
  if(node.revision!==revision||!node.enrollment||node.lifecycle==="disabled"||Date.parse(node.enrollment.certificateExpiresAt)<=Date.now())
    return vpnFail(409,"Renew the current enrolled identity before it expires, while its controller is reachable.");
  const controller=await probeVpnNodeController(env,node,crypto.randomUUID());
  if(!controller.health.signatureVerified||!controller.health.tlsVerified)
    return vpnFail(409,"A fresh signed controller response over verified HTTPS is required to renew this identity.","identity_renewal_proof_required");
  const material=await issueVpnNodeIdentity(env,node,node.enrollment.csrPem);
  // Network/PKI work can outlive an administrator or policy change. The
  // registry additionally enforces current role, identity and revision in CAS.
  const current=await vpnNodePolicy(env,actor);requireVpnAction(current.disabled,"renew_identity");
  const updated=await renewVpnNodeIdentity(env,actor,id,revision,material,controller.health);
  return {node:updated,identityRenewal:{certificateSha256:updated.enrollment!.certificateSha256,
    certificateExpiresAt:updated.enrollment!.certificateExpiresAt,controllerVerifiedAt:controller.health.checkedAt,hostSnapshotUpdated:false}};
}
export async function checkVpnNodeIngress(env:VpnNodeEnv,actor:StaffSession,id:string,revision:number,disabled:string[]=[]){
  requireVpnAction(disabled,"check_ingress");
  const node=await loadVpnNodePublic(env,actor,id);
  if(node.revision!==revision)return vpnFail(409,"VPN node changed. Refresh before checking it.");
  const now=Date.now(),challenge=crypto.randomUUID();
  const started=await env.DB.prepare(`INSERT INTO vpn_node_diagnostics(tenant_id,node_id,configuration_revision,configuration_sha256,challenge,started_at_ms)
    SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM vpn_nodes WHERE tenant_id=? AND id=? AND revision=?)
    ON CONFLICT(tenant_id,node_id) DO UPDATE SET configuration_revision=excluded.configuration_revision,configuration_sha256=excluded.configuration_sha256,
      challenge=excluded.challenge,started_at_ms=excluded.started_at_ms,report_json=NULL,controller_json=NULL,checked_at_ms=NULL
    WHERE vpn_node_diagnostics.started_at_ms<=?`).bind(node.tenantId,id,node.configurationRevision,node.configurationSha256,challenge,now,node.tenantId,id,revision,now-30000).run();
  if(Number(started.meta.changes)!==1)return vpnFail(429,"Wait 30 seconds between ingress checks, then refresh the node.","probe_rate_limit");
  const visible=diagnosticNode(node,disabled);
  const [report,controller]=await Promise.all([probeVpnNodeIngress(visible),probeVpnNodeController(env,node,challenge)]);
  // The external import challenge is issued only by this authenticated ERP
  // operation and stored with the exact node/configuration before use.
  const ingress:VpnNodeIngressReport={...report,challenge};
  const saved=await env.DB.prepare(`UPDATE vpn_node_diagnostics SET report_json=?,controller_json=?,checked_at_ms=?
    WHERE tenant_id=? AND node_id=? AND challenge=? AND EXISTS(SELECT 1 FROM vpn_nodes n WHERE n.tenant_id=? AND n.id=? AND n.revision=? AND n.configuration_sha256=?)`)
    .bind(JSON.stringify(ingress),JSON.stringify(controller),Date.now(),node.tenantId,id,challenge,node.tenantId,id,revision,node.configurationSha256).run();
  if(Number(saved.meta.changes)!==1)return vpnFail(409,"The node changed while the probe was running. Its old result was discarded.");
  const updated=node.enrollment&&node.lifecycle!=="disabled"?await recordVpnNodeHealth(env,actor,id,revision,controller.health):node;
  return publicVpnNodeDiagnostics(updated,disabled,{node:updated,ingress,controller,probePlan:nodeProbePlan(visible,ingress)});
}
export async function importVpnNodeDiagnostic(env:VpnNodeEnv,actor:StaffSession,id:string,revision:number,kind:unknown,input:unknown,disabled:string[]=[]){
  requireVpnAction(disabled,"import_diagnostic");
  const node=await loadVpnNodePublic(env,actor,id);
  if(node.revision!==revision)return vpnFail(409,"VPN node changed. Refresh before importing diagnostics.");
  const stored=await readVpnNodeDiagnostics(env,node);
  if(!stored?.report_json||Date.now()-stored.started_at_ms>600000)return vpnFail(409,"Run an ingress check before importing current diagnostics.");
  const prior=JSON.parse(stored.report_json) as VpnNodeIngressReport;
  let ingress:VpnNodeIngressReport;
  const visible=diagnosticNode(node,disabled);
  try{
    if(kind==="host")ingress=importVpnNodeIngress(visible,stored.challenge,input);
    else if(kind==="oci")ingress={...prior,importedCloudRules:importOciIngressRules(visible,input)};
    else return vpnFail(400,"Choose a host diagnostic or OCI ingress-rule export.");
  }catch(error){if(error instanceof Response)throw error;return vpnFail(400,error instanceof Error?error.message:"Invalid diagnostic import.");}
  const result=await env.DB.prepare(`UPDATE vpn_node_diagnostics SET report_json=? WHERE tenant_id=? AND node_id=? AND challenge=? AND configuration_sha256=? AND report_json=?
    AND EXISTS(SELECT 1 FROM vpn_nodes WHERE tenant_id=? AND id=? AND revision=?)`)
    .bind(JSON.stringify(ingress),node.tenantId,id,stored.challenge,node.configurationSha256,stored.report_json,node.tenantId,id,revision).run();
  if(Number(result.meta.changes)!==1)return vpnFail(409,"The probe changed during import. Run the latest check again.");
  // Imported cloud rules/packets are useful diagnostics, not signed acceptance
  // from an independent enrolled probe. They cannot elevate activation state.
  return publicVpnNodeDiagnostics(node,disabled,{node,ingress,probePlan:nodeProbePlan(visible,ingress)});
}

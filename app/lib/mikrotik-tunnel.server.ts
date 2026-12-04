import {currentStaffPermissions,digestHex,getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "./auth.server";
import {hardwareAllowed} from "./hardware-permissions";
import {installationTenant} from "./installation-identity.server";
import {featureEnabled} from "./enterprise-controls.server";
import {routerTransportTenant,type CascadeEnv} from "./mikrotik-cascade.server";
import {routerAccess,workspacePolicy} from "./mikrotik-workspace.server";
import {deviceOverrides,effectiveRouterPolicy} from "./device-visibility.server";
import {encryptRouterPassword,decryptRouterPassword,routerTunnelCredentialScope} from "./mikrotik-credentials.server";
import {readConfirmedRouterIdentity} from "./mikrotik-transport-identity.server";
import {readNmsIngestBody} from "./nms-ingest-body.server.mjs";
import {cidrRange} from "./ipam-prefix";
import {approvedTunnelProvisioner,type TunnelBridgeEnv,type TunnelNodeBinding} from "./router-tunnel-bridge.server";
import {readVpnNodeDefault,routerVpnNodeChoices,selectVpnNodeForTunnel} from "./vpn-node-routing.server";
import {
  buildTunnelScript,nextTunnelAddress,tunnelInstallerLine,tunnelProtocols,tunnelText,tunnelCompatibilityMajor,
  validateTunnelConfig,validateTunnelPool,validateTunnelSecrets,validateTunnelAccount,validTunnelReceipt,tunnelKeyValid,tunnelCaDer,validateTunnelTrustBundle,
  type TunnelConfig,type TunnelIdentity,type TunnelPool,type TunnelProtocol,type TunnelReceipt,type TunnelSecrets,type TunnelCapabilityMetadata,type TunnelListener,type TunnelTrustBundle,
} from "./mikrotik-tunnel";

export type TunnelEnv=AuthEnv & CascadeEnv & TunnelBridgeEnv & {
  ERP_INSTALL_ORIGIN?:string;
  // Installed through the normal approved host/bootstrap path. An absent binding
  // never becomes a simulated server or an arbitrary host/root command.
  ROUTER_TUNNEL_PROVISIONER?:Fetcher;
};
type PoolRecord=TunnelPool & {tenantId:string;revision:number};
type RetirementReceipt={schemaVersion:1;tenantId:string;routerId:number;profileId:string;generation:string;address:string;protocol:TunnelProtocol;
  state:"retired";checkedAt:string;code:"retired_verified";transports:[];alreadyRetired?:true};
type Profile={
  version:1;tenantId:string;routerId:number;profileId:string;generation:string;revision:number;
  nodeId?:string|null;nodeConfigurationSha256?:string|null;
  pool:TunnelPool;poolRevision:number;address:string;config:TunnelConfig;ciphertext:string;
  publicKey:string;username:string;createdOperation:string|null;
  state:"prepared"|"dispatching"|"server_ready"|"connected"|"unconfirmed"|"failed"|"retiring"|"retire_unconfirmed"|"retired";
  receipt:TunnelReceipt|null;ticketHash:string|null;ticketExpires:number;ticketIdentity:TunnelIdentity|null;
  ticketActor:{staffId:number;issuedAt:number}|null;updatedAt:string;serverRouterOsVersion?:string|null;retirement?:RetirementReceipt|null;
  ticketTrustDigest?:string|null;
};
type ProviderStatus={available:boolean;protocols:TunnelProtocol[];reason:string|null;metadata:TunnelCapabilityMetadata|null};
type Context={tenant:string;routerId:number;actor:StaffSession;key:string;poolKey:string;leasePrefix:string;mayEdit:boolean;mayInstall:boolean;mayManagePool:boolean;ipBindingEnabled:boolean;origin:string;nodeSelectionVisible:boolean};
const headers={"Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"};
const json=(value:unknown,status=200)=>Response.json(value,{status,headers});
const fail=(status:number,error:string,code?:string):never=>{throw json({success:false,error,...(code?{code}:{})},status)};
const providerErrors:Record<string,string>={
  protocol_not_available:"This VPN protocol is not available on the approved server. Complete its server setup before preparing the peer.",
  assignment_mismatch:"The VPN server assignment does not match this tenant's configured endpoint, pool or management networks.",
  assignment_changed:"The approved VPN server assignment changed. Review the existing peer before continuing.",
  openvpn_trust_unverified:"The VPN server has not approved this OpenVPN authentication mode. Use an approved password-over-TLS server or its verified client certificate.",
  openvpn_version_incompatible:"The selected OpenVPN compatibility, observed router version and server authentication settings must agree. Review the RouterOS v6/v7 choice and approved server listener.",
  l2tp_shared_psk_mismatch:"The L2TP/IPsec shared secret does not match the approved server assignment.",
  routeros_identity_required:"The known RouterOS version is invalid or incompatible with this VPN protocol. Review the selected protocol and router version.",
  invalid_tunnel_account:"The tunnel account must start with a letter or number and use only letters, numbers, '.', '_', '@' or '-'. Use at most 27 characters for OpenVPN or 128 for L2TP/SSTP.",
  generation_conflict:"This VPN generation conflicts with an existing server peer. Verify or retire that exact peer before replacing it.",
  generation_retired:"This VPN generation is already retired. Verify retirement, then save a new configuration.",
  retirement_in_progress:"Server retirement is still being verified. The address remains reserved; verify retirement before retrying.",
  retirement_unconfirmed:"The server has not confirmed that the VPN peer is absent. The address remains reserved; verify retirement before retrying.",
  adapter_unconfirmed:"The VPN server could not verify the native protocol state. No connection or retirement was assumed.",
  observation_mismatch:"The VPN server observation did not match this exact peer. No connection or retirement was assumed.",
  observation_stale:"The VPN server observation is stale. Verify the peer again before continuing.",
  profile_not_found:"The VPN server has no matching peer record. The address remains reserved until its absence is verified.",
  host_busy:"The VPN server is processing another operation. Refresh its status before trying again.",
  state_unavailable:"The VPN server's protected state is unavailable. Restore the approved backend before continuing.",
  request_unconfirmed:"The previous VPN request has an uncertain outcome. Verify its status before trying another operation.",
  bridge_config_invalid:"The approved VPN bridge configuration needs review.",
  tenant_not_assigned:"No approved VPN host is assigned to this tenant.",
  bridge_receipt_unverified:"The signed VPN server receipt could not be verified. No connection or retirement was assumed.",
  bootstrap_trust_unverified:"The approved public CA material or ERP certificate enrollment is unavailable or expired. Review the server's public certificate enrollment before generating a connect command.",
  enrollment_unavailable:"The approved server could not provide its scoped L2TP/IPsec enrollment. Enter its existing shared secret or complete server enrollment.",
  node_binding_unavailable:"The selected VPN node is inactive, expired or changed. Verify its saved identity and configuration.",
};
const own=`EXISTS(SELECT 1 FROM reseller_wallet_installation i JOIN erp_mikrotik_routers r ON r.id=?
  WHERE i.singleton=1 AND i.tenant_id=? AND r.is_active=1
  AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id))`;
const freshTime=()=>new Date().toISOString();
const randomToken=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,"0")).join("");
const settingsRow=(db:D1Database,key:string)=>db.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<{value:string}>();
function checkedOrigin(request:Request,env:TunnelEnv){
  const url=new URL(request.url),origin=env.ERP_INSTALL_ORIGIN||url.origin;
  if(url.protocol!=="https:"||url.origin!==origin||new URL(origin).origin!==origin)return fail(403,"Trusted HTTPS installation origin required.");
  return origin;
}
async function keys(tenant:string,routerId:number){
  const hash=await digestHex(tenant);
  return {key:"mikrotik.tunnel.profile.v1."+hash+"."+routerId,poolKey:"mikrotik.tunnel.pool.v1."+hash,leasePrefix:"mikrotik.tunnel.lease.v1."+hash+"."};
}
async function access(request:Request,env:TunnelEnv,routerId:number,write:boolean):Promise<Context>{
  if(!Number.isSafeInteger(routerId)||routerId<1)return fail(400,"Select a valid router.");
  const actor=await getStaffSession(env,request,false,{throwOnError:true});if(!actor)return fail(401,"Sign in required.");
  const ctx=await routerAccess(env,actor,routerId,write),off=await deviceOverrides(env.DB,ctx.tenant,actor.role);
  const {policy}=await workspacePolicy(env.DB,ctx.tenant,routerId);
  if(off.includes("family.mikrotik")||!effectiveRouterPolicy(policy,off).routes.some(r=>r.key==="tunnel_rest"&&r.enabled))return fail(404,"Tunnel setup is hidden for this router.");
  const mayEdit=ctx.mayWrite&&hardwareAllowed(ctx.access,"mikrotik.edit",ctx.router.branch_id,ctx.router.pop_id)&&
    (ctx.access.head||hasPermission(actor,"network.mikrotik.manage"))&&!off.includes("action.edit");
  const mayInstall=mayEdit&&!off.includes("action.installer");
  if(write&&!mayEdit)return fail(403,"Tunnel editing is unavailable for this router.");
  return {tenant:ctx.tenant,routerId,actor,...await keys(ctx.tenant,routerId),mayEdit,mayInstall,
    mayManagePool:mayEdit&&ctx.access.head&&["admin","super_admin"].includes(actor.role),ipBindingEnabled:policy.ipBinding?.enabled===true,origin:checkedOrigin(request,env),
    nodeSelectionVisible:!off.includes("vpn.workspace")&&!off.includes("vpn.field.routerNode")};
}
function parsePool(raw:string|null,tenant:string):PoolRecord|null{
  if(!raw)return null;
  const p=JSON.parse(raw) as PoolRecord;validateTunnelPool(p);
  if(p.tenantId!==tenant||!Number.isSafeInteger(p.revision)||p.revision<1)throw Error("Invalid tunnel pool record.");
  return p;
}
function parseProfile(raw:string|null,ctx:Pick<Context,"tenant"|"routerId">):Profile|null{
  if(!raw)return null;
  const p=JSON.parse(raw) as Profile;
  if(p.version!==1||p.tenantId!==ctx.tenant||p.routerId!==ctx.routerId||!Number.isSafeInteger(p.revision)||p.revision<1||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.profileId)||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.generation)||
    !["prepared","dispatching","server_ready","connected","unconfirmed","failed","retiring","retire_unconfirmed","retired"].includes(p.state))throw Error("Invalid tunnel profile record.");
  validateTunnelPool(p.pool);validateTunnelConfig(p.config,p.pool);
  if(p.nodeId!==undefined&&p.nodeId!==null&&(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.nodeId)||typeof p.nodeConfigurationSha256!=="string"||!/^[a-f0-9]{64}$/.test(p.nodeConfigurationSha256)))throw Error("Invalid tunnel node binding.");
  return p;
}
const profileBinding=(p:Pick<Profile,"tenantId"|"nodeId"|"nodeConfigurationSha256">|null):TunnelNodeBinding|undefined=>p?.nodeId?{tenantId:p.tenantId,nodeId:p.nodeId,configurationSha256:p.nodeConfigurationSha256!}:undefined;
const profileLeasePrefix=(ctx:Pick<Context,"leasePrefix">,p:Pick<Profile,"nodeId">)=>ctx.leasePrefix+(p.nodeId?"node."+p.nodeId+".":"");
async function readProfile(env:TunnelEnv,ctx:Pick<Context,"tenant"|"routerId"|"key">){
  const row=await settingsRow(env.DB,ctx.key);return {raw:row?.value??null,profile:parseProfile(row?.value??null,ctx)};
}
async function createdIdentity(env:TunnelEnv,tenant:string,routerId:number){
  await routerTransportTenant(env,routerId,tenant);
  return (await env.DB.prepare("SELECT created_operation FROM mikrotik_managed_routers WHERE tenant_id=? AND router_id=?").bind(tenant,routerId).first<{created_operation:string|null}>())?.created_operation??null;
}
async function openSecrets(env:TunnelEnv,p:Profile){
  const current=await createdIdentity(env,p.tenantId,p.routerId);
  if(current!==p.createdOperation)return fail(409,"Router creation identity changed. Review the existing tunnel before continuing.");
  const value=JSON.parse(await decryptRouterPassword(p.ciphertext,env.NID_ENCRYPTION_KEY,routerTunnelCredentialScope(p.tenantId,p.routerId,current,p.generation))) as TunnelSecrets;
  validateTunnelSecrets(p.config.protocol,value);return value;
}
async function saveCas(env:TunnelEnv,ctx:Context,previous:string|null,next:Profile,action:string){
  const [write]=await env.DB.batch([
    env.DB.prepare(`INSERT INTO settings(key,value,updated_at) SELECT ?,?,datetime('now') WHERE ${own}
      AND (SELECT value FROM settings WHERE key=?) IS ?
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE settings.value IS ?`)
      .bind(ctx.key,JSON.stringify(next),ctx.routerId,ctx.tenant,ctx.key,previous,previous),
    env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
      SELECT ?,?,'network','router',?,? WHERE changes()=1`).bind(ctx.actor.staffId,action,String(ctx.routerId),JSON.stringify({tenantId:ctx.tenant,revision:next.revision,protocol:next.config.protocol,address:next.address,state:next.state})),
  ]);
  if(write.meta.changes!==1)return fail(409,"Tunnel setup changed in another session. Refresh before trying again.");
}
async function providerJson(env:TunnelEnv,ctx:Pick<Context,"tenant"|"routerId"|"origin">,operation:"capabilities"|"prepare"|"status"|"retire"|"enrollment",body:Record<string,unknown>={},binding?:TunnelNodeBinding){
  const provider=approvedTunnelProvisioner(env,binding);
  if(!provider)return fail(409,"No approved VPN server provisioner is installed. Configuration can be saved, but server activation is unavailable.");
  const response=await provider.fetch(new Request(new URL("/v1/router-tunnels/"+operation,ctx.origin),{
    method:"POST",redirect:"manual",headers:{"Content-Type":"application/json","Accept":"application/json"},
    body:JSON.stringify({schemaVersion:1,tenantId:ctx.tenant,routerId:ctx.routerId,...body}),signal:AbortSignal.timeout(15000),
  }));
  if(!response.headers.get("content-type")?.startsWith("application/json")){await response.body?.cancel();return fail(502,"Tunnel provisioner returned an invalid content type.");}
  const reader=response.body?.getReader();if(!reader)return fail(502,"Tunnel provisioner returned no receipt.");
  const decoder=new TextDecoder(),chunks:string[]=[];let size=0;
  try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>(operation==="capabilities"?28672:16384)){await reader.cancel();return fail(502,"Tunnel provisioner receipt exceeded its limit.");}chunks.push(decoder.decode(part.value,{stream:true}));}chunks.push(decoder.decode());}
  finally{reader.releaseLock();}
  let value:unknown;try{value=JSON.parse(chunks.join(""));}catch{return fail(502,"Tunnel provisioner returned invalid JSON.");}
  if(!response.ok){
    const code=value&&typeof value==="object"&&!Array.isArray(value)?(value as Record<string,unknown>).code:null;
    return typeof code==="string"&&Object.hasOwn(providerErrors,code)?fail(502,providerErrors[code],code):fail(502,"Tunnel provisioner HTTP "+response.status+". No connection or retirement was assumed.");
  }
  if(!value||typeof value!=="object"||Array.isArray(value))return fail(502,"Tunnel provisioner returned an invalid receipt.");
  return value as Record<string,unknown>;
}
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
const exact=(value:Record<string,unknown>,fields:string[])=>Object.keys(value).length===fields.length&&fields.every(key=>Object.hasOwn(value,key));
async function verifiedBundle(value:unknown):Promise<TunnelTrustBundle>{
  const bundle=validateTunnelTrustBundle(value);
  for(const item of bundle.certificates){
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",tunnelCaDer(item))),v=>v.toString(16).padStart(2,"0")).join("");
    if(digest!==item.sha256)throw Error("Invalid approved CA fingerprint.");
  }
  return bundle;
}
async function capabilityMetadata(receipt:Record<string,unknown>,protocols:TunnelProtocol[]):Promise<TunnelCapabilityMetadata|null>{
  if(!Object.hasOwn(receipt,"listeners")&&!Object.hasOwn(receipt,"installerTrust"))return null;
  if(!Array.isArray(receipt.listeners)||receipt.listeners.length!==protocols.length||receipt.listeners.length>4)throw Error("Invalid server listener metadata.");
  let installerTrust:TunnelCapabilityMetadata["installerTrust"]=null;
  if(receipt.installerTrust!==null){
    const trust=receipt.installerTrust;if(!object(trust)||!exact(trust,["origin","certificates"])||typeof trust.origin!=="string")throw Error("Invalid installer trust.");
    const origin=new URL(trust.origin);if(origin.protocol!=="https:"||origin.origin!==trust.origin||origin.username||origin.password)throw Error("Invalid installer trust origin.");
    installerTrust={origin:trust.origin,...await verifiedBundle({certificates:trust.certificates})};
  }
  const listeners:TunnelListener[]=[];
  for(const value of receipt.listeners){
    if(!object(value)||typeof value.protocol!=="string"||!protocols.includes(value.protocol as TunnelProtocol)||listeners.some(item=>item.protocol===value.protocol)||
      typeof value.endpoint!=="string"||!value.endpoint.length||value.endpoint.length>253||!value.endpoint.split(".").every(part=>/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(part))||
      !Number.isInteger(value.port)||Number(value.port)<1||Number(value.port)>65535)throw Error("Invalid server listener metadata.");
    const protocol=value.protocol as TunnelProtocol,fields=["protocol","endpoint","port"],listener:TunnelListener={protocol,endpoint:value.endpoint,port:Number(value.port)};
    if(protocol==="wireguard"){
      fields.push("serverPublicKey");if(!tunnelKeyValid(value.serverPublicKey))throw Error("Invalid approved WireGuard key.");listener.serverPublicKey=value.serverPublicKey;
    }
    if(protocol==="sstp"||protocol==="openvpn"){fields.push("serverTrust");listener.serverTrust=await verifiedBundle(value.serverTrust);}
    if(protocol==="openvpn"){
      fields.push("openvpnCompatibility","auth","allowPasswordTls");
      if(!["routeros6","routeros7"].includes(String(value.openvpnCompatibility))||value.auth!==(value.openvpnCompatibility==="routeros6"?"SHA1":"SHA256")||typeof value.allowPasswordTls!=="boolean")throw Error("Invalid approved OpenVPN profile.");
      listener.openvpnCompatibility=value.openvpnCompatibility as "routeros6"|"routeros7";listener.auth=value.auth as "SHA1"|"SHA256";listener.allowPasswordTls=value.allowPasswordTls;
    }
    if(protocol==="l2tp"&&listener.port!==1701||!exact(value,fields))throw Error("Invalid server listener metadata.");
    listeners.push(listener);
  }
  return {installerTrust,listeners};
}
async function providerStatus(env:TunnelEnv,ctx:Pick<Context,"tenant"|"routerId"|"origin">,binding?:TunnelNodeBinding):Promise<ProviderStatus>{
  if(!approvedTunnelProvisioner(env,binding))return {available:false,protocols:[],metadata:null,reason:"No approved VPN server provisioner is installed on the registered backend."};
  try{
    const p=await providerJson(env,ctx,"capabilities",{},binding),protocols=p.protocols,age=Date.now()-Date.parse(String(p.checkedAt));
    if(p.schemaVersion!==1||p.tenantId!==ctx.tenant||p.routerId!==ctx.routerId||!Array.isArray(protocols)||!protocols.length||new Set(protocols).size!==protocols.length||
      !protocols.every(v=>typeof v==="string"&&Object.hasOwn(tunnelProtocols,v))||p.idempotent!==true||!Number.isFinite(age)||age< -5000||age>90000)
      return {available:false,protocols:[],metadata:null,reason:"The VPN server capability receipt did not match this tenant and router."};
    return {available:true,protocols:protocols as TunnelProtocol[],reason:null,metadata:await capabilityMetadata(p,protocols as TunnelProtocol[])};
  }catch(error){
    const body=error instanceof Response?await error.clone().json().catch(()=>null) as {code?:unknown}|null:null;
    return {available:false,protocols:[],metadata:null,reason:typeof body?.code==="string"&&Object.hasOwn(providerErrors,body.code)?providerErrors[body.code]:"The VPN server provisioner did not provide a verified capability receipt or approved public trust material."};
  }
}
function approvedListener(provider:ProviderStatus,p:Pick<Profile,"config"|"serverRouterOsVersion">,observedVersion?:string|null){
  const listener=provider.metadata?.listeners.find(item=>item.protocol===p.config.protocol);
  if(!provider.available||!listener)return fail(409,"The approved VPN server has not supplied this protocol's verified listener settings.");
  if(listener.endpoint!==p.config.endpoint||listener.port!==p.config.port||p.config.protocol==="wireguard"&&listener.serverPublicKey!==p.config.serverPublicKey)return fail(409,providerErrors.assignment_mismatch,"assignment_mismatch");
  if(p.config.protocol==="openvpn"){
    const target=tunnelCompatibilityMajor(p.config,p.serverRouterOsVersion===undefined?observedVersion:p.serverRouterOsVersion);
    if(listener.openvpnCompatibility!==(target===6?"routeros6":"routeros7"))return fail(409,providerErrors.openvpn_version_incompatible,"openvpn_version_incompatible");
    if(!p.config.clientCertificate&&!listener.allowPasswordTls)return fail(409,providerErrors.openvpn_trust_unverified,"openvpn_trust_unverified");
  }
  return listener;
}
async function installerTrust(ctx:Pick<Context,"tenant"|"routerId"|"origin">,p:Profile,provider:ProviderStatus,observedVersion?:string|null){
  const listener=approvedListener(provider,p,observedVersion),frontdoor=provider.metadata?.installerTrust;
  if(!frontdoor||frontdoor.origin!==ctx.origin)return fail(409,providerErrors.bootstrap_trust_unverified,"bootstrap_trust_unverified");
  const erp={certificates:frontdoor.certificates},server=listener.serverTrust;
  const scope={tenantId:ctx.tenant,routerId:ctx.routerId,profileId:p.profileId,generation:p.generation,origin:ctx.origin,
    protocol:p.config.protocol,endpoint:p.config.endpoint,port:p.config.port,compatibility:listener.openvpnCompatibility??null,erp,server:server??null,
    ...(p.nodeId?{nodeId:p.nodeId,nodeConfigurationSha256:p.nodeConfigurationSha256}:{})};
  return {erp,server,digest:await digestHex(JSON.stringify(scope))};
}
async function view(env:TunnelEnv,ctx:Context,requestedNode?:unknown,nodeCursor?:string|null){
  const [{profile},pool,identity,nodes,defaultNodeId]=await Promise.all([
    readProfile(env,ctx),settingsRow(env.DB,ctx.poolKey),readConfirmedRouterIdentity(env,ctx.tenant,ctx.routerId),routerVpnNodeChoices(env,ctx.tenant,nodeCursor),readVpnNodeDefault(env,ctx.tenant),
  ]);
  if(!ctx.nodeSelectionVisible&&requestedNode!==undefined&&requestedNode!==(profile?.nodeId??null))return fail(403,"VPN node selection is hidden for this router.");
  const selected=await selectVpnNodeForTunnel(env,ctx.tenant,profile,requestedNode,{allowUnavailable:true});
  const binding=profile&&profile.state!=="retired"?profileBinding(profile):selected?{tenantId:ctx.tenant,nodeId:selected.id,configurationSha256:selected.configurationSha256}:undefined;
  const provider=await providerStatus(env,ctx,binding);
  const selectedPool=selected?{...(profile&&profile.state!=="retired"?profile.pool:{cidr:selected.subnetCidr,gateway:selected.gateway}),tenantId:ctx.tenant,revision:selected.configurationRevision}:parsePool(pool?.value??null,ctx.tenant);
  const p=profile,receipt=p?.receipt&&validTunnelReceipt(p.receipt,{tenantId:ctx.tenant,routerId:ctx.routerId,generation:p.generation,address:p.address,protocol:p.config.protocol})?p.receipt:null;
  return {
    success:true,routerId:ctx.routerId,pool:selectedPool,mayEdit:ctx.mayEdit,mayInstall:ctx.mayInstall,mayManagePool:ctx.mayManagePool&&!selected,
    ...(ctx.nodeSelectionVisible?{nodeChoices:nodes,mayManageNodes:ctx.mayManagePool}:{}),selectedNodeId:selected?.id??null,selectedNode:selected?{id:selected.id,name:selected.name,lifecycle:selected.lifecycle,vpnEndpoint:selected.vpnEndpoint,
      subnetCidr:selected.subnetCidr,gateway:selected.gateway,configurationRevision:selected.configurationRevision,configurationSha256:selected.configurationSha256}:null,
    defaultNodeId,nodePoolManaged:!!selected,
    provider:{available:provider.available,protocols:provider.protocols,reason:provider.reason,
      installerTrustReady:provider.metadata?.installerTrust?.origin===ctx.origin,
      installerCaFingerprints:provider.metadata?.installerTrust?.origin===ctx.origin?provider.metadata.installerTrust.certificates.map(c=>c.sha256):[],
      listeners:provider.metadata?.listeners.map(({serverTrust,...listener})=>({...listener,serverCaFingerprints:serverTrust?.certificates.map(c=>c.sha256)??[]}))??[]},
    identityConfirmed:!!identity,routerOsVersion:identity?.version??null,ipBindingEnabled:ctx.ipBindingEnabled,
    profile:p?{revision:p.revision,nodeId:p.nodeId??null,config:p.config,pool:p.pool,address:p.address,publicKey:p.publicKey,username:p.username,secretConfigured:!!p.ciphertext,
      state:p.state==="connected"&&!receipt?"unconfirmed":p.state,receipt,retirement:p.state==="retired"?p.retirement??null:null,updatedAt:p.updatedAt}:null,
  };
}
async function savePool(env:TunnelEnv,ctx:Context,input:Record<string,unknown>){
  if(!ctx.mayManagePool)return fail(403,"Installation administrator access is required to change the shared private pool.");
  if(input.nodeId||(await readProfile(env,ctx)).profile?.nodeId)return fail(409,"This tunnel uses its VPN node's private pool. Manage that pool in VPN Nodes.");
  const pool=validateTunnelPool(input.pool),prior=await settingsRow(env.DB,ctx.poolKey),record=parsePool(prior?.value??null,ctx.tenant);
  if(input.revision!==(record?.revision??0))return fail(409,"The private pool changed. Refresh and try again.");
  if(record?.cidr===pool.cidr&&record.gateway===pool.gateway)return;
  if(await env.DB.prepare("SELECT 1 FROM settings WHERE key LIKE ? LIMIT 1").bind(ctx.leasePrefix+"%").first())return fail(409,"Existing tunnel addresses are reserved. Keep this pool until their approved retirement is complete.");
  // Reuse the existing IPAM registry; tunnel reservations cannot overlap live
  // customer/management subnets by accident. No IPAM row is rewritten.
  const networks=await env.DB.prepare("SELECT network_cidr FROM ip_networks WHERE status<>'inactive'").all<{network_cidr:string}>(),range=cidrRange(pool.cidr)!;
  if(networks.results.some(n=>{const r=cidrRange(n.network_cidr);return r?.bits===32&&r.start<=range.end&&r.end>=range.start;}))return fail(409,"This pool overlaps an existing IPAM network. Select an unused private subnet.");
  const next:PoolRecord={...pool,tenantId:ctx.tenant,revision:(record?.revision??0)+1};
  const [write]=await env.DB.batch([
    env.DB.prepare(`INSERT INTO settings(key,value,updated_at) SELECT ?,?,datetime('now') WHERE ${own}
      AND NOT EXISTS(SELECT 1 FROM settings WHERE key LIKE ?) AND (SELECT value FROM settings WHERE key=?) IS ?
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE settings.value IS ?`)
      .bind(ctx.poolKey,JSON.stringify(next),ctx.routerId,ctx.tenant,ctx.leasePrefix+"%",ctx.poolKey,prior?.value??null,prior?.value??null),
    env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
      SELECT ?,'router.tunnel.pool.saved','network','tenant',?,? WHERE changes()=1`).bind(ctx.actor.staffId,ctx.tenant,JSON.stringify(next)),
  ]);
  if(write.meta.changes!==1)return fail(409,"The private pool or its reservations changed. Refresh and try again.");
}
async function newSecrets(protocol:TunnelProtocol,input:Record<string,unknown>,previous:TunnelSecrets|null):Promise<TunnelSecrets>{
  if(protocol==="wireguard"){
    if(previous?.privateKey&&previous.publicKey)return previous;
    const pair=await crypto.subtle.generateKey({name:"X25519"},true,["deriveBits"]) as CryptoKeyPair;
    const jwk=await crypto.subtle.exportKey("jwk",pair.privateKey),b64=(v:string)=>v.replace(/-/g,"+").replace(/_/g,"/")+"=";
    return {privateKey:b64(jwk.d!),publicKey:b64(jwk.x!)};
  }
  const field=(name:string,max:number)=>{const v=input[name];if(v===undefined||v==="")return undefined;if(!tunnelText(v,max))throw Error("Invalid tunnel credential field.");return v;};
  const next={username:field("username",protocol==="openvpn"?27:128)??previous?.username??("router-"+crypto.randomUUID().replace(/-/g,"").slice(0,20)),password:field("password",protocol==="openvpn"?233:256)??previous?.password??randomToken(),
    ...(protocol==="l2tp"?{ipsecSecret:field("ipsecSecret",256)??previous?.ipsecSecret}:{} )};
  if(!previous||input.username!==undefined&&input.username!=="")validateTunnelAccount(protocol,next.username);
  validateTunnelSecrets(protocol,next);return next;
}
async function saveProfile(env:TunnelEnv,ctx:Context,input:Record<string,unknown>,request:Request){
  const {raw,profile:prior}=await readProfile(env,ctx);
  if(input.revision!==(prior?.revision??0))return fail(409,"Tunnel configuration changed. Refresh and try again.");
  // Reconfiguration of an already dispatched server peer needs the provisioner's
  // explicit retirement workflow. Never silently orphan a live route/credential.
  if(prior&&prior.state!=="prepared"&&prior.state!=="retired")return fail(409,"The existing server peer requires approved retirement before its configuration can be replaced.");
  if(!ctx.nodeSelectionVisible&&input.nodeId!==undefined&&input.nodeId!==(prior?.nodeId??null))return fail(403,"VPN node selection is hidden for this router.");
  const selected=await selectVpnNodeForTunnel(env,ctx.tenant,prior,input.nodeId),binding=selected?{tenantId:ctx.tenant,nodeId:selected.id,configurationSha256:selected.configurationSha256}:undefined;
  const poolRow=selected?null:await settingsRow(env.DB,ctx.poolKey),pool:PoolRecord|null=selected?{cidr:selected.subnetCidr,gateway:selected.gateway,tenantId:ctx.tenant,revision:selected.configurationRevision}:parsePool(poolRow?.value??null,ctx.tenant);
  if(!pool||input.poolRevision!==pool.revision)return fail(409,"Save or refresh the private tunnel pool first.");
  const config=validateTunnelConfig(input.config,pool);
  if(selected&&config.endpoint!==selected.vpnEndpoint)return fail(409,"Use the saved VPN node endpoint for this tunnel.");
  const leasePrefix=profileLeasePrefix(ctx,{nodeId:selected?.id});
  const poolGuard=selected?"EXISTS(SELECT 1 FROM vpn_nodes WHERE tenant_id=? AND id=? AND configuration_sha256=? AND lifecycle='active')":"(SELECT value FROM settings WHERE key=?) IS ?";
  const poolArgs=selected?[ctx.tenant,selected.id,selected.configurationSha256]:[ctx.poolKey,poolRow!.value];
  const createdOperation=await createdIdentity(env,ctx.tenant,ctx.routerId),generation=crypto.randomUUID(),profileId=prior?.profileId??crypto.randomUUID();
  const oldSecrets=prior&&prior.state!=="retired"?await openSecrets(env,prior):null,previousSecrets=prior?.config.protocol===config.protocol?oldSecrets:null;
  let secretInput=input;
  if(config.protocol==="l2tp"&&(input.ipsecSecret===undefined||input.ipsecSecret==="")&&!previousSecrets?.ipsecSecret){
    const enrollmentScope={schemaVersion:1,tenantId:ctx.tenant,routerId:ctx.routerId,profileId,generation,protocol:"l2tp",endpoint:config.endpoint,port:config.port,pool:{cidr:pool.cidr,gateway:pool.gateway}};
    const enrolled=await providerJson(env,ctx,"enrollment",enrollmentScope,binding);
    const age=Date.now()-Date.parse(String(enrolled.checkedAt));
    if(!exact(enrolled,[...Object.keys(enrollmentScope),"ipsecSecret","checkedAt"])||
      Object.entries(enrollmentScope).some(([key,value])=>key==="pool"?!object(enrolled.pool)||!exact(enrolled.pool,["cidr","gateway"])||enrolled.pool.cidr!==pool.cidr||enrolled.pool.gateway!==pool.gateway:enrolled[key]!==value)||
      !tunnelText(enrolled.ipsecSecret,256)||!Number.isFinite(age)||age< -5000||age>60000)return fail(502,"The L2TP enrollment receipt did not match this router generation.","enrollment_unavailable");
    secretInput={...input,ipsecSecret:enrolled.ipsecSecret};
    // Only the existing encrypted-generation envelope receives this secret.
    // No browser response, audit record or public capability includes it.
  }
  const secrets=await newSecrets(config.protocol,secretInput,previousSecrets);
  const currentAccess=await access(request,env,ctx.routerId,true);
  if(currentAccess.tenant!==ctx.tenant||await createdIdentity(env,ctx.tenant,ctx.routerId)!==createdOperation)return fail(409,"Router ownership changed during enrollment. Refresh before saving.");
  const ciphertext=await encryptRouterPassword(JSON.stringify(secrets),env.NID_ENCRYPTION_KEY,routerTunnelCredentialScope(ctx.tenant,ctx.routerId,createdOperation,generation));
  const leases=(await env.DB.prepare("SELECT key FROM settings WHERE key LIKE ?").bind(leasePrefix+"%").all<{key:string}>()).results.map(r=>r.key.slice(leasePrefix.length));
  for(let attempt=0;attempt<8;attempt++){
    const allocated=prior&&prior.state!=="retired"?prior.address:nextTunnelAddress(pool,leases),leaseKey=leasePrefix+allocated;
    const previousLease=await settingsRow(env.DB,leaseKey);
    if(prior&&prior.state!=="retired"&&!ownedLease(previousLease?.value??null,prior))return fail(409,"The tunnel address reservation changed. Review the current profile before saving.");
    const leaseValue=JSON.stringify({tenantId:ctx.tenant,routerId:ctx.routerId,profileId,generation,address:allocated,pool:pool.cidr,...(selected?{nodeId:selected.id,nodeConfigurationSha256:selected.configurationSha256}:{})});
    const next:Profile={version:1,tenantId:ctx.tenant,routerId:ctx.routerId,profileId,generation,revision:(prior?.revision??0)+1,pool:{cidr:pool.cidr,gateway:pool.gateway},poolRevision:pool.revision,
      ...(selected?{nodeId:selected.id,nodeConfigurationSha256:selected.configurationSha256}:{}),address:allocated,config,ciphertext,publicKey:secrets.publicKey??"",username:secrets.username??"",createdOperation,state:"prepared",receipt:null,ticketHash:null,ticketExpires:0,ticketIdentity:null,ticketActor:null,ticketTrustDigest:null,updatedAt:freshTime()};
    const results=await env.DB.batch([
      env.DB.prepare(`INSERT INTO settings(key,value,updated_at) SELECT ?,?,datetime('now') WHERE ${own}
        AND ${poolGuard} AND (SELECT value FROM settings WHERE key=?) IS ?
        AND (SELECT value FROM settings WHERE key=?) IS ?
        ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE settings.value IS ?`)
        .bind(leaseKey,leaseValue,ctx.routerId,ctx.tenant,...poolArgs,ctx.key,raw,leaseKey,prior&&prior.state!=="retired"?previousLease?.value??null:null,prior&&prior.state!=="retired"?previousLease?.value??null:null),
      env.DB.prepare(`INSERT INTO settings(key,value,updated_at) SELECT ?,?,datetime('now') WHERE ${own}
        AND ${poolGuard} AND (SELECT value FROM settings WHERE key=?) IS ? AND (SELECT value FROM settings WHERE key=?) IS ?
        ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE settings.value IS ?`)
        .bind(ctx.key,JSON.stringify(next),ctx.routerId,ctx.tenant,...poolArgs,leaseKey,leaseValue,ctx.key,raw,raw),
      env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
        SELECT ?,'router.tunnel.config.saved','network','router',?,? WHERE changes()=1`).bind(ctx.actor.staffId,String(ctx.routerId),JSON.stringify({tenantId:ctx.tenant,address:allocated,protocol:config.protocol,revision:next.revision})),
    ]);
    if(results[1].meta.changes===1)return;
    if(prior&&prior.state!=="retired"||((await settingsRow(env.DB,ctx.key))?.value??null)!==raw)return fail(409,"Tunnel configuration changed. Refresh and try again.");
    leases.push(allocated);
  }
  return fail(409,"Tunnel addresses are being reserved concurrently. Retry after refreshing.");
}
function ownedLease(raw:string|null,p:Profile){
  if(!raw)return false;
  try{const lease=JSON.parse(raw);return lease.tenantId===p.tenantId&&lease.routerId===p.routerId&&lease.profileId===p.profileId&&lease.address===p.address&&lease.pool===p.pool.cidr&&
    (lease.nodeId??null)===(p.nodeId??null)&&(lease.nodeConfigurationSha256??null)===(p.nodeConfigurationSha256??null)&&
    (!Object.hasOwn(lease,"generation")||lease.generation===p.generation);}catch{return false;}
}
function retiredReceipt(value:unknown,p:Profile):value is RetirementReceipt{
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const r=value as RetirementReceipt,fields=["schemaVersion","tenantId","routerId","profileId","generation","address","protocol","state","checkedAt","code","transports"];
  if(r.alreadyRetired===true)fields.push("alreadyRetired");
  const age=typeof r.checkedAt==="string"?Date.now()-Date.parse(r.checkedAt):NaN;
  // The approved binding/bridge authenticates this response. Only its explicit
  // idempotent tombstone may carry an old absence observation in a fresh reply.
  return Object.keys(r).length===fields.length&&fields.every(key=>Object.hasOwn(r,key))&&r.schemaVersion===1&&r.tenantId===p.tenantId&&r.routerId===p.routerId&&
    r.profileId===p.profileId&&r.generation===p.generation&&r.address===p.address&&r.protocol===p.config.protocol&&r.state==="retired"&&r.code==="retired_verified"&&
    Array.isArray(r.transports)&&r.transports.length===0&&Number.isFinite(age)&&age>=-5000&&(r.alreadyRetired===true||age<=90000);
}
async function finishRetirement(env:TunnelEnv,ctx:Context,raw:string,p:Profile,receipt:RetirementReceipt){
  const leaseKey=profileLeasePrefix(ctx,p)+p.address,lease=await settingsRow(env.DB,leaseKey);
  if(!ownedLease(lease?.value??null,p))return fail(409,"The tunnel reservation changed. No address was released.");
  const next:Profile={...p,state:"retired",retirement:receipt,receipt:null,revision:p.revision+1,updatedAt:freshTime(),ciphertext:"",publicKey:"",username:"",
    ticketHash:null,ticketExpires:0,ticketIdentity:null,ticketActor:null,ticketTrustDigest:null};
  const nextRaw=JSON.stringify(next);
  const results=await env.DB.batch([
    env.DB.prepare(`UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=? AND ${own}
      AND (SELECT value FROM settings WHERE key=?) IS ?`).bind(nextRaw,ctx.key,raw,ctx.routerId,ctx.tenant,leaseKey,lease!.value),
    env.DB.prepare(`DELETE FROM settings WHERE key=? AND value=? AND ${own} AND (SELECT value FROM settings WHERE key=?) IS ?`)
      .bind(leaseKey,lease!.value,ctx.routerId,ctx.tenant,ctx.key,nextRaw),
    env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
      SELECT ?,'router.tunnel.retire.verified','network','router',?,? WHERE changes()=1`)
      .bind(ctx.actor.staffId,String(ctx.routerId),JSON.stringify({tenantId:ctx.tenant,profileId:p.profileId,generation:p.generation,address:p.address,state:"retired",checkedAt:receipt.checkedAt,alreadyRetired:receipt.alreadyRetired===true})),
  ]);
  if(results[0].meta.changes!==1||results[1].meta.changes!==1)return fail(409,"Tunnel configuration changed. No newer reservation was released.");
}
async function retireProvider(request:Request,env:TunnelEnv,ctx:Context,input:Record<string,unknown>){
  let {raw,profile:p}=await readProfile(env,ctx);if(!p||input.revision!==p.revision)return fail(409,"Refresh the current tunnel configuration.");
  if(input.confirmDisconnect!==true)return fail(400,"Confirm that retiring this server peer disconnects the tunnel and invalidates its installers.");
  if(p.state==="retired")return;
  if(!approvedTunnelProvisioner(env,profileBinding(p)))return fail(409,"No approved VPN server provisioner is installed. The address reservation remains protected.");
  if(await createdIdentity(env,ctx.tenant,ctx.routerId)!==p.createdOperation)return fail(409,"Router creation identity changed. Review the existing tunnel before retirement.");
  const leaseKey=profileLeasePrefix(ctx,p)+p.address,lease=await settingsRow(env.DB,leaseKey);
  if(!ownedLease(lease?.value??null,p))return fail(409,"The tunnel reservation changed. No server operation was dispatched.");
  const identity=p.serverRouterOsVersion===undefined?await readConfirmedRouterIdentity(env,ctx.tenant,ctx.routerId):null;
  const next:Profile={...p,state:"retiring",receipt:null,retirement:null,revision:p.revision+1,updatedAt:freshTime(),serverRouterOsVersion:p.serverRouterOsVersion===undefined?identity?.version??null:p.serverRouterOsVersion,
    ticketHash:null,ticketExpires:0,ticketIdentity:null,ticketActor:null,ticketTrustDigest:null};
  const nextRaw=JSON.stringify(next),leaseRaw=JSON.stringify({...JSON.parse(lease!.value),generation:p.generation});
  const writes=await env.DB.batch([
    env.DB.prepare(`UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=? AND ${own}
      AND (SELECT value FROM settings WHERE key=?) IS ?`).bind(nextRaw,ctx.key,raw,ctx.routerId,ctx.tenant,leaseKey,lease!.value),
    env.DB.prepare(`UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=? AND ${own}
      AND (SELECT value FROM settings WHERE key=?) IS ?`).bind(leaseRaw,leaseKey,lease!.value,ctx.routerId,ctx.tenant,ctx.key,nextRaw),
    env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
      SELECT ?,'router.tunnel.retire.started','network','router',?,? WHERE changes()=1`).bind(ctx.actor.staffId,String(ctx.routerId),JSON.stringify({tenantId:ctx.tenant,profileId:p.profileId,generation:p.generation,address:p.address,state:"retiring"})),
  ]);
  if(writes[0].meta.changes!==1||writes[1].meta.changes!==1)return fail(409,"Tunnel setup changed. No server operation was dispatched.");
  p=next;raw=nextRaw;
  try{
    const result=await providerJson(env,ctx,"retire",{generation:p.generation,profileId:p.profileId,pool:p.pool,address:p.address,config:p.config,routerOsVersion:p.serverRouterOsVersion??null},profileBinding(p));
    if(!retiredReceipt(result,p))return fail(502,"The VPN server did not verify this exact peer's retirement. Its address remains reserved; verify retirement before retrying.");
    const current=await access(request,env,ctx.routerId,true);
    if(current.tenant!==ctx.tenant)return fail(403,"Tunnel tenant changed.");
    await finishRetirement(env,current,raw,p,result);
  }catch(error){
    if((await readProfile(env,ctx)).raw===raw)await saveCas(env,ctx,raw,{...p,state:"retire_unconfirmed",revision:p.revision+1,updatedAt:freshTime()},"router.tunnel.retire.unconfirmed");
    throw error;
  }
}
async function updateProvider(env:TunnelEnv,ctx:Context,operation:"prepare"|"status",input:Record<string,unknown>,request:Request){
  let {raw,profile:p}=await readProfile(env,ctx);if(!p)return fail(409,"Save the tunnel configuration first.");
  if(input.revision!==p.revision)return fail(409,"Tunnel configuration changed. Refresh and try again.");
  if(p.state==="retired")return fail(409,"This server peer is retired. Save a new configuration before provisioning again.");
  let capabilities:ProviderStatus|null=null;
  if(operation==="prepare"){
    capabilities=await providerStatus(env,ctx,profileBinding(p));
    if(!capabilities.available||!capabilities.protocols.includes(p.config.protocol))return fail(409,capabilities.reason??"The installed provisioner does not support this protocol.");
  }
  if(operation==="prepare"&&p.state!=="prepared"&&p.state!=="failed")return fail(409,"This server operation already started. Refresh its verified status before continuing.");
  let privateInput:Record<string,unknown>={};
  const identity=await readConfirmedRouterIdentity(env,ctx.tenant,ctx.routerId);
  if(operation==="prepare"){
    tunnelCompatibilityMajor(p.config,p.serverRouterOsVersion===undefined?identity?.version??null:p.serverRouterOsVersion);
    approvedListener(capabilities!,p,identity?.version??null);
    const secrets=await openSecrets(env,p);
    if(p.config.protocol!=="wireguard")validateTunnelAccount(p.config.protocol,secrets.username);
    // The WireGuard private key stays encrypted in ERP and the router download.
    // The server receives only its client's public key.
    privateInput=p.config.protocol==="wireguard"?{clientPublicKey:secrets.publicKey}:{username:secrets.username,password:secrets.password,...(p.config.protocol==="l2tp"?{ipsecSecret:secrets.ipsecSecret}:{})};
    const next:Profile={...p,state:"dispatching",revision:p.revision+1,updatedAt:freshTime(),serverRouterOsVersion:p.serverRouterOsVersion===undefined?identity?.version??null:p.serverRouterOsVersion,ticketHash:null,ticketExpires:0,ticketIdentity:null,ticketActor:null,ticketTrustDigest:null};
    await saveCas(env,ctx,raw,next,"router.tunnel.prepare.started");p=next;raw=JSON.stringify(next);
  }
  try{
    const result=await providerJson(env,ctx,operation,{generation:p.generation,profileId:p.profileId,pool:p.pool,address:p.address,config:p.config,routerOsVersion:p.serverRouterOsVersion===undefined?identity?.version??null:p.serverRouterOsVersion,...privateInput},profileBinding(p));
    if(operation==="status"&&retiredReceipt(result,p)){
      const current=await access(request,env,ctx.routerId,true);if(current.tenant!==ctx.tenant)return fail(403,"Tunnel tenant changed.");
      return finishRetirement(env,current,raw!,p,result);
    }
    if(["retiring","retire_unconfirmed"].includes(p.state))return fail(409,"The server has not verified this peer's absence. Its address remains reserved; verify retirement before retrying.");
    if(!validTunnelReceipt(result,{tenantId:ctx.tenant,routerId:ctx.routerId,generation:p.generation,address:p.address,protocol:p.config.protocol}))return fail(502,"The VPN server receipt did not match the current router configuration.");
    const next:Profile={...p,state:result.state,receipt:result,revision:p.revision+1,updatedAt:freshTime(),
      ...(result.state==="failed"?{ticketHash:null,ticketExpires:0,ticketIdentity:null,ticketActor:null,ticketTrustDigest:null}:{})};
    await saveCas(env,ctx,raw,next,"router.tunnel."+operation+".verified");
  }catch(error){
    if(operation==="prepare"){
      const current=await readProfile(env,ctx);
      if(current.raw===raw)await saveCas(env,ctx,raw,{...p,state:"unconfirmed",revision:p.revision+1,updatedAt:freshTime()},"router.tunnel.prepare.unconfirmed");
    }
    throw error;
  }
}
async function issueTicket(env:TunnelEnv,ctx:Context,input:Record<string,unknown>,request:Request){
  if(!ctx.mayInstall)return fail(403,"Tunnel installer is unavailable for this router.");
  const {raw,profile:p}=await readProfile(env,ctx);if(!p||input.revision!==p.revision)return fail(409,"Refresh the current tunnel configuration.");
  if(!p.receipt||!validTunnelReceipt(p.receipt,{tenantId:ctx.tenant,routerId:ctx.routerId,generation:p.generation,address:p.address,protocol:p.config.protocol})||!["server_ready","connected"].includes(p.receipt.state))return fail(409,"Verify the matching server peer before generating its router installer.");
  const identity=await readConfirmedRouterIdentity(env,ctx.tenant,ctx.routerId);
  const secrets=await openSecrets(env,p);
  const trust=await installerTrust(ctx,p,await providerStatus(env,ctx,profileBinding(p)),identity?.version??null);
  const version=p.serverRouterOsVersion===undefined?identity?.version??null:p.serverRouterOsVersion;
  buildTunnelScript({routerId:p.routerId,profileId:p.profileId,pool:p.pool,address:p.address,config:p.config,secrets,identity,routerOsVersion:version,serverTrust:trust.server});
  const token=randomToken(),issuedAt=Date.now(),expires=issuedAt+600000,next:Profile={...p,revision:p.revision+1,ticketHash:await digestHex(token),ticketExpires:expires,
    ticketIdentity:identity?{kind:identity.kind,value:identity.value}:null,ticketActor:{staffId:ctx.actor.staffId,issuedAt},ticketTrustDigest:trust.digest,updatedAt:freshTime()};
  const currentAccess=await access(request,env,ctx.routerId,true);
  if(currentAccess.tenant!==ctx.tenant||!currentAccess.mayInstall)return fail(403,"Tunnel installer permission changed.");
  await saveCas(env,ctx,raw,next,"router.tunnel.ticket.created");
  return {line:tunnelInstallerLine(ctx.origin,ctx.routerId,token,p.profileId,{trust:trust.erp,identity,protocol:p.config.protocol,compatibility:tunnelCompatibilityMajor(p.config,version)}),expires};
}
export async function handleRouterTunnel(request:Request,env:TunnelEnv):Promise<Response>{
  try{
    const url=new URL(request.url),id=Number(url.searchParams.get("router_id"));
    if(request.method==="GET")return json(await view(env,await access(request,env,id,false),url.searchParams.has("node_id")?url.searchParams.get("node_id")||null:undefined,url.searchParams.get("nodes_cursor")));
    if(request.method!=="POST"||!isSameOrigin(request))return fail(403,"Same-origin POST required.");
    if(!request.headers.get("content-type")?.startsWith("application/json"))return fail(415,"JSON required.");
    const read=await readNmsIngestBody(request,8192);if(!read.ok||!read.body||typeof read.body!=="object"||Array.isArray(read.body))return fail(400,"Invalid tunnel request.");
    const input=read.body as Record<string,unknown>,ctx=await access(request,env,id,true);let ticket:Awaited<ReturnType<typeof issueTicket>>|undefined;
    try{
      if(input.operation==="save_pool")await savePool(env,ctx,input);
      else if(input.operation==="save")await saveProfile(env,ctx,input,request);
      else if(input.operation==="prepare"||input.operation==="status")await updateProvider(env,ctx,input.operation,input,request);
      else if(input.operation==="retire")await retireProvider(request,env,ctx,input);
      else if(input.operation==="installer")ticket=await issueTicket(env,ctx,input,request);
      else return fail(400,"Unknown tunnel operation.");
    }catch(error){
      if(input.operation==="retire"||input.operation==="status"){
        if(error instanceof Response&&[401,403,404].includes(error.status))throw error;
        const detail=error instanceof Response?await error.clone().json().catch(()=>null) as {error?:unknown;code?:unknown}|null:null;
        const current=await access(request,env,id,false);
        return json({...await view(env,current),success:false,error:typeof detail?.error==="string"?detail.error:"Tunnel retirement could not be confirmed. The address remains reserved; verify retirement before retrying.",
          ...(typeof detail?.code==="string"&&Object.hasOwn(providerErrors,detail.code)?{code:detail.code}:{})},error instanceof Response?error.status:503);
      }
      if(error instanceof Response)throw error;if(error instanceof Error&&/^(Enter |Use an aligned|Check |RouterOS (?:L2TP|version)|The management|WireGuard (?:server|requires)|Select (?:the existing|RouterOS)|The selected OpenVPN compatibility|Invalid tunnel credential|Tunnel account must|L2TP requires|The tunnel address pool)/.test(error.message))return fail(400,error.message);throw error;
    }
    return json({...await view(env,ctx,input.operation==="save_pool"?input.nodeId:undefined),...(ticket?{installer:ticket}:{})});
  }catch(error){if(error instanceof Response)return error;console.error("Router tunnel operation failed",error instanceof Error?error.name:"unknown");return json({success:false,error:"Tunnel setup could not be completed. No connection has been assumed."},503);}
}
export async function handleRouterTunnelInstaller(request:Request,env:TunnelEnv,routerId:number):Promise<Response>{
  try{
    if(request.method!=="GET")return fail(405,"Use GET to download the tunnel installer.");
    const url=new URL(request.url);checkedOrigin(request,env);
    if(url.search||!Number.isSafeInteger(routerId)||routerId<1)return fail(400,"Use the scoped installer URL; credentials belong in the Authorization header.");
    const token=request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];if(!token)return fail(401,"Tunnel installation ticket required.");
    if(!await featureEnabled(env,"mikrotik_workspace"))return fail(404,"Router workspace is unavailable.");
    const tenant=await installationTenant(env);await routerTransportTenant(env,routerId,tenant);
    const k=await keys(tenant,routerId),ctx={tenant,routerId,...k},read=await readProfile(env,ctx),p=read.profile;
    if(!p||!p.ticketHash||p.ticketExpires<=Date.now()||p.ticketHash!==await digestHex(token))return fail(401,"Invalid or expired tunnel installation ticket.");
    if(!["server_ready","connected"].includes(p.state))return fail(409,"The server peer is no longer ready for this installer.");
    // A bearer download is still subject to the issuing operator's current
    // account, router/location grant and visibility policy. No IP lock or
    // interactive browser session is required on the MikroTik itself.
    if(!p.ticketActor||!Number.isSafeInteger(p.ticketActor.staffId)||p.ticketActor.staffId<1||!Number.isSafeInteger(p.ticketActor.issuedAt)||
      p.ticketActor.issuedAt<=0||p.ticketActor.issuedAt>p.ticketExpires)return fail(403,"Regenerate this installer with current router permissions.");
    const staff=await env.DB.prepare(`SELECT s.id,s.name,s.email,s.role,s.is_active,COALESCE(a.login_enabled,1) AS login_enabled,
      COALESCE(a.revoked_after_ms,0) AS revoked_after_ms FROM staff s LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id WHERE s.id=?`)
      .bind(p.ticketActor.staffId).first<{id:number;name:string;email:string;role:string;is_active:number;login_enabled:number;revoked_after_ms:number}>();
    if(!staff||staff.is_active!==1||staff.login_enabled!==1||staff.revoked_after_ms>=p.ticketActor.issuedAt)return fail(403,"Tunnel installer permission is no longer available.");
    const actor:StaffSession={staffId:staff.id,name:staff.name,email:staff.email,role:staff.role,permissions:await currentStaffPermissions(env.DB,staff.id,staff.role)};
    const grant=await routerAccess(env,actor,routerId,true);if(grant.tenant!==tenant)return fail(403,"Tunnel installer tenant mismatch.");
    const {policy}=await workspacePolicy(env.DB,tenant,routerId),off=await deviceOverrides(env.DB,tenant,actor.role);
    if(off.includes("action.edit")||off.includes("action.installer"))return fail(403,"Tunnel installer is disabled for this router.");
    if(off.includes("family.mikrotik")||!effectiveRouterPolicy(policy,off).routes.some(r=>r.key==="tunnel_rest"&&r.enabled))return fail(403,"Tunnel mode is off.");
    const identity=await readConfirmedRouterIdentity(env,tenant,routerId);
    // Unknown hardware is a supported NAT bootstrap state, not an observed
    // identity. A known pin must never disappear, change, or be added behind an
    // outstanding ticket; the operator can regenerate against current state.
    if(!Object.hasOwn(p,"ticketIdentity")||(p.ticketIdentity===null)!==(identity===null)||
      p.ticketIdentity&&identity&&(p.ticketIdentity.kind!==identity.kind||p.ticketIdentity.value!==identity.value))return fail(409,"The confirmed router identity changed after this ticket was issued.");
    const trustContext={tenant,routerId,origin:url.origin},trust=await installerTrust(trustContext,p,await providerStatus(env,trustContext,profileBinding(p)),identity?.version??null);
    if(!p.ticketTrustDigest||p.ticketTrustDigest!==trust.digest)return fail(409,"Approved certificate trust changed after this ticket was issued. Generate a new connect command.");
    // Capability readback may take time. Repeat the issuing actor's current
    // permission, visibility and ownership checks before releasing credentials.
    const staffCurrent=await env.DB.prepare(`SELECT s.role,s.is_active,COALESCE(a.login_enabled,1) AS login_enabled,COALESCE(a.revoked_after_ms,0) AS revoked_after_ms
      FROM staff s LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id WHERE s.id=?`).bind(actor.staffId).first<{role:StaffSession["role"];is_active:number;login_enabled:number;revoked_after_ms:number}>();
    if(!staffCurrent||staffCurrent.is_active!==1||staffCurrent.login_enabled!==1||staffCurrent.revoked_after_ms>=p.ticketActor.issuedAt)return fail(403,"Tunnel installer permission changed.");
    const currentActor={...actor,role:staffCurrent.role,permissions:await currentStaffPermissions(env.DB,actor.staffId,staffCurrent.role)};
    const currentGrant=await routerAccess(env,currentActor,routerId,true);
    const currentOff=await deviceOverrides(env.DB,tenant,currentActor.role),currentPolicy=(await workspacePolicy(env.DB,tenant,routerId)).policy;
    if(currentGrant.tenant!==tenant||
      ["family.mikrotik","action.edit","action.installer"].some(key=>currentOff.includes(key))||!effectiveRouterPolicy(currentPolicy,currentOff).routes.some(r=>r.key==="tunnel_rest"&&r.enabled))return fail(403,"Tunnel installer permission changed.");
    const currentIdentity=await readConfirmedRouterIdentity(env,tenant,routerId);
    if(JSON.stringify(currentIdentity?{kind:currentIdentity.kind,value:currentIdentity.value}:null)!==JSON.stringify(p.ticketIdentity))return fail(409,"The confirmed router identity changed after this ticket was issued.");
    const source=buildTunnelScript({routerId,profileId:p.profileId,pool:p.pool,address:p.address,config:p.config,secrets:await openSecrets(env,p),identity:currentIdentity,
      routerOsVersion:p.serverRouterOsVersion===undefined?currentIdentity?.version??null:p.serverRouterOsVersion,serverTrust:trust.server});
    const next:Profile={...p,ticketHash:null,ticketExpires:0,ticketIdentity:null,ticketActor:null,ticketTrustDigest:null,updatedAt:freshTime()};
    const write=await env.DB.prepare(`UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=? AND ${own}`)
      .bind(JSON.stringify(next),k.key,read.raw,routerId,tenant).run();
    if(write.meta.changes!==1)return fail(409,"This ticket was already used or its configuration changed.");
    return new Response(source,{headers:{...headers,"Content-Type":"text/plain; charset=utf-8","Content-Disposition":'attachment; filename="router-tunnel-'+routerId+'.rsc"'}});
  }catch(error){if(error instanceof Response)return error;console.error("Router tunnel download failed",error instanceof Error?error.name:"unknown");return json({success:false,error:"Tunnel installer unavailable."},503);}
}

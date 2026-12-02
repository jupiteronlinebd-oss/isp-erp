import {digestHex,hasPermission,isSameOrigin,type StaffSession} from "./auth.server";
import {decryptNmsSnmpCredential,ipv4Mode,type OracleSyncEnv} from "./nms-snmp-secret.server";
import {decryptRouterPassword} from "./mikrotik-credentials.server";
import {installationTenant} from "./installation-identity.server";
import {routerAccess} from "./mikrotik-workspace.server";
import {featureEnabled} from "./enterprise-controls.server";
import {deviceOverrides} from "./device-visibility.server";
import {inventoryCollectionSql,parseCollection} from "./mikrotik-collection.server";

type Env=OracleSyncEnv;
type Linked={id:number;name:string;kind:string;branch_id:number|null;pop_id:number|null;host:string|null;version:string|null;mode:string|null;port:number|null;ciphertext:string|null;workspace_tenant:string|null;workspace_config:string|null};
type Router={id:number;name:string;branch_id:number|null;pop_id:number|null};
type Credential={name:string;security:"none"|"private";authProtocol?:string;authPassword?:string;privProtocol?:string;privPassword?:string};
type Profile={source:"router"|"nms";router:Router;device:Linked|null;host:string;port:number;version:"v2c"|"v3";access:"private"|"dst_nat";fingerprint:string;credential:Credential;fence:string;args:unknown[]};
type Saved={version:1;enabled:boolean;profile_revision:string;collector_sources:string[]};
type Found={profile:Profile|null;reason:string;linked_device_id:number|null};
export type RouterSnmpInstallPlan={configured:false;reason:string}|{configured:true;preflight:string;source:string};
export const routerSnmpInstallKey=(tenant:string,id:number)=>"nms.snmp.router-install."+tenant+"."+id;
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers});
const validId=(id:number)=>Number.isSafeInteger(id)&&id>0;
const parse=(raw:string|null):unknown=>{try{return raw?JSON.parse(raw):null}catch{return null}};
const text=(v:unknown,min:number,max:number):v is string=>typeof v==="string"&&v.length>=min&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
const read=(db:D1Database,key:string)=>db.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<string>("value");
const unconfigured=(reason:string,linked_device_id:number|null=null):Found=>({profile:null,reason,linked_device_id});
function saved(raw:string|null):Saved|null{
 const p=parse(raw) as Partial<Saved>|null;
 return p?.version===1&&typeof p.enabled==="boolean"&&typeof p.profile_revision==="string"&&/^[a-f0-9]{64}$/.test(p.profile_revision)&&Array.isArray(p.collector_sources)?p as Saved:null;
}
/** A source restriction is explicit network configuration, never inferred from
 * a router's target address, an exporter URL, or a bootstrap network. */
export function validateRouterSnmpSources(value:unknown,access:"private"|"dst_nat"):string[]{
 if(!Array.isArray(value)||value.length<1||value.length>16)throw Error("Enter between 1 and 16 collector source IPv4 CIDRs.");
 const out=value.map(raw=>{
  if(typeof raw!=="string"||raw.trim()!==raw)throw Error("Use canonical collector source IPv4 CIDRs.");
  const match=/^((?:\d{1,3}\.){3}\d{1,3})\/(\d{1,2})$/.exec(raw);
  if(!match)throw Error("Each collector source must include its IPv4 prefix length.");
  const mode=ipv4Mode(match[1]),bits=Number(match[2]);
  if(!mode||bits<1||bits>32)throw Error("Unrestricted, reserved and invalid collector sources are not allowed.");
  const n=match[1].split(".").reduce((v,o)=>v*256+Number(o),0),size=2**(32-bits);
  if(n%size!==0)throw Error("Use a canonical network CIDR or a single collector IPv4 /32.");
  if(access==="dst_nat"&&(mode!=="dst_nat"||bits!==32))throw Error("Public SNMPv3 requires each collector's public source IPv4 /32.");
  if(access==="private"){
   const end=n+size-1,privateRanges=[[10*2**24,2**24],[172*2**24+16*2**16,2**20],[192*2**24+168*2**16,2**16],[100*2**24+64*2**16,2**22]];
   if(mode!=="private"||!privateRanges.some(([start,length])=>n>=start&&end<start+length))throw Error("SNMPv2c sources must stay inside the saved private or VPN network path.");
  }
  return raw;
 });
 if(new Set(out).size!==out.length)throw Error("Remove duplicate collector source CIDRs.");
 return [...out].sort();
}

async function currentProfile(env:Env,tenant:string,id:number):Promise<Found>{
 const db=env.DB;
 const router=await db.prepare(`SELECT r.id,r.name,r.branch_id,r.pop_id FROM erp_mikrotik_routers r
  WHERE r.id=? AND r.is_active=1 AND EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)
  AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?)`).bind(id,tenant,tenant).first<Router>();
 if(!router)return unconfigured("The router is unavailable in this installation.");
 const links=(await db.prepare(`SELECT d.id,d.name,lower(coalesce(d.device_type,d.type,'')) AS kind,d.branch_id,d.pop_id,
  coalesce(d.management_host,d.ip_address) AS host,s.snmp_version AS version,s.connection_mode AS mode,s.snmp_port AS port,s.snmp_credential_ciphertext AS ciphertext,w.tenant_id AS workspace_tenant,w.config_json AS workspace_config
  FROM network_devices d LEFT JOIN nms_device_settings s ON s.device_id=d.id LEFT JOIN network_workspace_devices w ON w.device_id=d.id
  WHERE d.mikrotik_router_id=? AND lower(coalesce(d.status,''))<>'archived' ORDER BY d.id LIMIT 3`).bind(id).all<Linked>()).results;
 if(links.length>1)return unconfigured("More than one NMS device is linked to this router. Resolve the mapping before SNMP installation.");
 const device=links[0]??null;
 if(device&&(!["router","mikrotik"].includes(device.kind)||device.branch_id!==router.branch_id||device.pop_id!==router.pop_id))return unconfigured("The linked NMS device's category or Branch/POP does not match this router.");
 if(device?.workspace_tenant&&device.workspace_tenant!==tenant)return unconfigured("The linked NMS device belongs to another installation.");
 const linked=device?.id??null;
 const policy=await db.prepare("SELECT config_json FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?").bind(tenant,id).first<string>("config_json");
 const p=parse(policy) as {routes?:{key:string;enabled:boolean}[]}|null;
 if(policy&&(!Array.isArray(p?.routes)||!p.routes.some(r=>r.key==="snmp"&&r.enabled===true)))return unconfigured("Enable the router's saved SNMP connection mode first.",linked);
 const meta=await db.prepare("SELECT endpoints_json FROM mikrotik_managed_routers WHERE tenant_id=? AND router_id=?").bind(tenant,id).first<string>("endpoints_json");
 const endpoints=parse(meta) as {snmp?:{host?:unknown;port?:unknown;cipher?:unknown}}|null;
 const endpoint=endpoints?.snmp;
 let source:Profile["source"],host:string,port:number,version:Profile["version"],access:Profile["access"],credential:Credential,binding:unknown[];
 const common=`EXISTS(SELECT 1 FROM erp_mikrotik_routers r WHERE r.id=? AND r.is_active=1 AND r.branch_id IS ? AND r.pop_id IS ?)
  AND EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)
  AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers WHERE router_id=? AND tenant_id<>?)
  AND (SELECT count(*) FROM network_devices WHERE mikrotik_router_id=? AND lower(coalesce(status,''))<>'archived')=?
  AND (SELECT config_json FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?) IS ?`;
 const args:unknown[]=[id,router.branch_id,router.pop_id,tenant,id,tenant,id,links.length,tenant,id,policy];
 let fence=common;
 if(device){
  fence+=` AND EXISTS(SELECT 1 FROM network_devices WHERE id=? AND mikrotik_router_id=? AND branch_id IS ? AND pop_id IS ?
   AND lower(coalesce(device_type,type,'')) IN ('router','mikrotik') AND lower(coalesce(status,''))<>'archived')
   AND NOT EXISTS(SELECT 1 FROM network_workspace_devices WHERE device_id=? AND tenant_id<>?)`;
  args.push(device.id,id,router.branch_id,router.pop_id,device.id,tenant);
 }
 try{
  // An explicit linked device profile wins. An invalid public/v3 profile never
  // falls back to the older private community saved in the router editor.
  if(device&&(device.ciphertext||device.version==="v3"||["wireguard_snmp","direct_snmp"].includes(device.mode??""))){
   if(!device.ciphertext)return unconfigured("The linked device's selected SNMP profile has no saved credential. Enter it before installing; no fallback is applied.",linked);
   source="nms";host=device.host??"";port=Number(device.port);version=device.version as Profile["version"];
   const mode=ipv4Mode(host);
   if(!mode||!validId(port)||port>65535||!((mode==="private"&&device.mode==="wireguard_snmp")||(mode==="dst_nat"&&device.mode==="direct_snmp")))return unconfigured("Save an explicit private/VPN or public DST-NAT SNMP path for the linked device.",linked);
   access=mode;
   const c=await decryptNmsSnmpCredential(device.ciphertext,env.NID_ENCRYPTION_KEY);
   if(version==="v2c"){
    if(access!=="private"||!text(c?.community,1,128)||["public","private"].includes(c.community.toLowerCase()))return unconfigured("SNMPv2c requires private/VPN access and a dedicated saved read-only community.",linked);
    credential={name:c.community,security:"none"};
   }else if(version==="v3"){
    if(c?.security_level!=="authPriv"||!["SHA1","SHA256","SHA384","SHA512"].includes(c.auth_protocol)||c.privacy_protocol!=="AES"||!text(c.security_name,1,64)||!/^[-\w.@]+$/.test(c.security_name)||!text(c.auth_password,8,128)||!text(c.privacy_password,8,128))return unconfigured("Save SNMPv3 authPriv with a supported security name, SHA authentication, AES encryption and both passwords. No downgrade is applied.",linked);
    credential={name:c.security_name,security:"private",authProtocol:c.auth_protocol,authPassword:c.auth_password,privProtocol:c.privacy_protocol,privPassword:c.privacy_password};
   }else return unconfigured("The linked SNMP version is unsupported.",linked);
   binding=[source,device.id,host,port,version,device.mode,device.ciphertext];
   fence+=` AND EXISTS(SELECT 1 FROM network_devices d JOIN nms_device_settings s ON s.device_id=d.id
    WHERE d.id=? AND coalesce(d.management_host,d.ip_address)=? AND s.snmp_port=? AND s.snmp_version=? AND s.connection_mode=? AND s.snmp_credential_ciphertext=?)`;
   args.push(device.id,host,port,version,device.mode,device.ciphertext);
  }else if(endpoint&&typeof endpoint.host==="string"&&typeof endpoint.cipher==="string"){
   source="router";host=endpoint.host;port=Number(endpoint.port);version="v2c";access="private";
   if(ipv4Mode(host)!=="private"||!validId(port)||port>65535)return unconfigured("The Router Edit community supports only a saved private/VPN IPv4. Use the linked device's SNMPv3 profile for public DST-NAT.",linked);
   const community=await decryptRouterPassword(endpoint.cipher,env.NID_ENCRYPTION_KEY);
   if(!text(community,1,128)||["public","private"].includes(community.toLowerCase()))return unconfigured("Save a dedicated read-only SNMP community in Router Edit.",linked);
   credential={name:community,security:"none"};binding=[source,host,port,endpoint.cipher,linked,device?.version??null,device?.mode??null];
   fence+=" AND (SELECT endpoints_json FROM mikrotik_managed_routers WHERE tenant_id=? AND router_id=?)=?";
   args.push(tenant,id,meta);
   if(device){
    fence+=" AND NOT EXISTS(SELECT 1 FROM nms_device_settings WHERE device_id=? AND snmp_credential_ciphertext IS NOT NULL AND snmp_credential_ciphertext<>'') AND (SELECT snmp_version FROM nms_device_settings WHERE device_id=?) IS ? AND (SELECT connection_mode FROM nms_device_settings WHERE device_id=?) IS ?";
    args.push(device.id,device.id,device.version,device.id,device.mode);
   }
  }else return unconfigured("Save this router's read-only SNMP profile before adding collector sources.",linked);
 }catch{return unconfigured("The saved SNMP credential could not be opened. Check the encryption configuration; existing credentials were preserved.",linked);}
 const fingerprint=await digestHex(JSON.stringify([tenant,id,router.branch_id,router.pop_id,policy,binding]));
 return {profile:{source,router,device,host,port,version,access,credential,fingerprint,fence,args},reason:"",linked_device_id:linked};
}

const quote=(value:string)=>JSON.stringify(value).replace(/\$/g,()=>"\\$");
/** Inline RouterOS blocks. Preflight MUST be placed before other installer
 * mutations in the same outer scope; source is applied afterwards. Nothing is
 * installed as a third script or scheduler. */
async function blocks(tenant:string,id:number,p:Profile,sources:string[]):Promise<RouterSnmpInstallPlan>{
 const c=p.credential,marker="JOS ERP read-only SNMP "+(await digestHex(tenant+":"+id)).slice(0,24);
 const fields=["name","addresses","security","read-access","write-access","authentication-protocol","encryption-protocol","authentication-password","encryption-password","comment","disabled"];
 const preflight=[
  ':local josSnmpName '+quote(c.name),':local josSnmpMarker '+quote(marker),':local josSnmpSources '+quote(sources.join(",")),
  ':local josSnmpSecurity '+quote(c.security),':local josSnmpAuth '+quote(c.authProtocol??"SHA1"),':local josSnmpPriv '+quote(c.privProtocol??"AES"),
  ':local josSnmpAuthPassword '+quote(c.authPassword??""),':local josSnmpPrivPassword '+quote(c.privPassword??""),
  ':local josSnmpEnabled [/snmp get enabled]',
  ':if ([:typeof $josSnmpEnabled]!="bool") do={ :error "SNMP service state is unavailable; no changes made" }',
  ':local josSnmpRows [/snmp community find where name=$josSnmpName]',
  ':if ([:len $josSnmpRows]>1) do={ :error "SNMP community name is ambiguous; no changes made" }',
  ':local josSnmpId ""',':local josSnmpCreated false',':local josSnmpPrior [:toarray ""]',
  ':local josSnmpDefaultId ""',':local josSnmpDefaultChanged false',
  ':if ([:len $josSnmpRows]=1) do={',
  ' :set josSnmpId [:pick $josSnmpRows 0]',
  ' :if ([/snmp community get $josSnmpId comment]!=$josSnmpMarker) do={ :error "SNMP community belongs to another configuration; no changes made" }',
  ...fields.map(f=>' :set ($josSnmpPrior->'+quote(f)+') [/snmp community get $josSnmpId '+f+']'),
  ' :if ((($josSnmpPrior->"security")="private") && ($josSnmpSecurity!="private")) do={ :error "SNMPv3 security downgrade blocked; no changes made" }',
  '}',
  ':if ($josSnmpEnabled=false) do={',
  ' :foreach josSnmpOther in=[/snmp community find] do={',
  '  :if (($josSnmpOther!=$josSnmpId) && ([/snmp community get $josSnmpOther disabled]=false)) do={',
  '   :if (([/snmp community get $josSnmpOther read-access]=true) || ([/snmp community get $josSnmpOther write-access]=true)) do={',
  '    :local josSnmpFactory false',
  '    :foreach josSnmpRow in=[/snmp community print as-value] do={',
  '     :if ((($josSnmpRow->".id")=$josSnmpOther) && (($josSnmpRow->"default")=true) && (($josSnmpRow->"name")="public") && ([:len [:tostr ($josSnmpRow->"comment")]]=0) && (($josSnmpRow->"security")="none") && (($josSnmpRow->"read-access")=true) && (($josSnmpRow->"write-access")=false) && (($josSnmpRow->"authentication-protocol")="MD5") && (($josSnmpRow->"encryption-protocol")="DES") && ([:len [:tostr ($josSnmpRow->"authentication-password")]]=0) && ([:len [:tostr ($josSnmpRow->"encryption-password")]]=0) && ([:len [:tostr ($josSnmpRow->"denied-oids")]]=0)) do={',
  '      :local josSnmpDefaultAddresses [:tostr ($josSnmpRow->"addresses")]',
  '      :if (($josSnmpDefaultAddresses="::/0") || ($josSnmpDefaultAddresses="0.0.0.0/0")) do={ :set josSnmpFactory true }',
  '     }','    }',
  '    :if (($josSnmpFactory=false) || ([:len $josSnmpDefaultId]>0)) do={ :error "SNMP is off and an unreviewed community would become reachable. Review existing communities before installing; no changes made" }',
  '    :set josSnmpDefaultId $josSnmpOther',
  '   }',
  '  }',' }','}',
  ':local josSnmpBefore [:serialize to=json value=[/snmp community print as-value] options=json.no-string-conversion]',
 ].join("\n");
 const security=c.security==="private"?' authentication-protocol=$josSnmpAuth encryption-protocol=$josSnmpPriv authentication-password=$josSnmpAuthPassword encryption-password=$josSnmpPrivPassword':'';
 const settings='name=$josSnmpName addresses=$josSnmpSources security=$josSnmpSecurity read-access=yes write-access=no disabled=no comment=$josSnmpMarker'+security;
 const rollback=fields.map(f=>f+'=($josSnmpPrior->'+quote(f)+')').join(" ");
 const source=[
  ':if (([/snmp get enabled]!=$josSnmpEnabled) || ([:serialize to=json value=[/snmp community print as-value] options=json.no-string-conversion]!=$josSnmpBefore)) do={ :error "SNMP settings changed during installer preflight; reload before retrying" }',
  ':onerror josSnmpApplyError in={',
  ' :if ([:len $josSnmpDefaultId]>0) do={',
  '  :set josSnmpDefaultChanged true',
  '  /snmp community set $josSnmpDefaultId read-access=no',
  '  :if ([/snmp community get $josSnmpDefaultId read-access]!=false) do={ :error "Factory default SNMP restriction not confirmed" }',
  ' }',
  ' :if ([:len $josSnmpId]=0) do={',
  '  /snmp community add '+settings,
  '  :set josSnmpCreated true',
  '  :set josSnmpId [:pick [/snmp community find where name=$josSnmpName] 0]',
  ' } else={ /snmp community set $josSnmpId '+settings+' }',
  ' :if (([/snmp community get $josSnmpId name]!=$josSnmpName) || ([/snmp community get $josSnmpId comment]!=$josSnmpMarker) || ([/snmp community get $josSnmpId disabled]!=false) || ([/snmp community get $josSnmpId security]!=$josSnmpSecurity) || ([/snmp community get $josSnmpId read-access]!=true) || ([/snmp community get $josSnmpId write-access]!=false) || ([:tostr [/snmp community get $josSnmpId addresses]]!=[:tostr [:toarray $josSnmpSources]])) do={ :error "SNMP readback did not match" }',
  ...(c.security==="private"?[' :if (([/snmp community get $josSnmpId authentication-protocol]!=$josSnmpAuth) || ([/snmp community get $josSnmpId encryption-protocol]!=$josSnmpPriv) || ([/snmp community get $josSnmpId authentication-password]!=$josSnmpAuthPassword) || ([/snmp community get $josSnmpId encryption-password]!=$josSnmpPrivPassword)) do={ :error "SNMPv3 credential readback did not match" }']:[]),
  ' /snmp set enabled=yes',
  ' :if ([/snmp get enabled]!=true) do={ :error "SNMP service activation not confirmed" }',
  '} do={',
  ' :local josSnmpRollbackOk true',
  ' :onerror josSnmpRestoreError in={',
  '  :if ($josSnmpEnabled=false) do={ /snmp set enabled=no }',
  '  :if ($josSnmpCreated=true) do={',
  '   :local josSnmpCleanup [/snmp community find where name=$josSnmpName]',
  '   :if ([:len $josSnmpCleanup]!=1) do={ :error "SNMP cleanup ownership unavailable" }',
  '   :local josSnmpCleanupId [:pick $josSnmpCleanup 0]',
  '   :if ([/snmp community get $josSnmpCleanupId comment]!=$josSnmpMarker) do={ :error "SNMP cleanup ownership changed" }',
  '   /snmp community remove $josSnmpCleanupId',
  '  } else={ :if ([:len $josSnmpId]>0) do={ /snmp community set $josSnmpId '+rollback+' } }',
  '  :if ($josSnmpDefaultChanged=true) do={ /snmp community set $josSnmpDefaultId read-access=yes }',
  '  /snmp set enabled=$josSnmpEnabled',
  '  :if (([/snmp get enabled]!=$josSnmpEnabled) || ([:serialize to=json value=[/snmp community print as-value] options=json.no-string-conversion]!=$josSnmpBefore)) do={ :error "SNMP rollback readback failed" }',
  ' } do={ :set josSnmpRollbackOk false }',
  ' :if ($josSnmpRollbackOk=false) do={ :error "SNMP installation failed and rollback could not be verified; review router SNMP settings" }',
  ' :error "SNMP installation failed; previous SNMP settings restored"',
  '}',
  ':put "Read-only SNMP source restriction installed. Oracle connectivity still requires a verified read."',
 ].join("\n");
 return {configured:true,preflight,source};
}

export async function routerSnmpInstall(env:Env,routerId:number):Promise<RouterSnmpInstallPlan>{
 if(!validId(routerId))return {configured:false,reason:"Select a valid router."};
 if(!await featureEnabled(env,"mikrotik_workspace"))return {configured:false,reason:"The router workspace is unavailable."};
 const tenant=await installationTenant(env),found=await currentProfile(env,tenant,routerId);
 if(!found.profile)return {configured:false,reason:found.reason};
 const raw=await read(env.DB,routerSnmpInstallKey(tenant,routerId)),config=saved(raw);
 if(!config?.enabled)return {configured:false,reason:"Save the allowed collector source CIDRs for this router's SNMP installer."};
 if(config.profile_revision!==found.profile.fingerprint)return {configured:false,reason:"The saved SNMP profile changed. Review and save its collector source restriction again."};
 let sources:string[];
 try{sources=validateRouterSnmpSources(config.collector_sources,found.profile.access)}catch{return {configured:false,reason:"The saved collector source restriction is invalid. Review SNMP installer settings."};}
 const unchanged=await env.DB.prepare("SELECT 1 WHERE "+found.profile.fence+" AND (SELECT value FROM settings WHERE key=?)=?")
  .bind(...found.profile.args,routerSnmpInstallKey(tenant,routerId),raw).first();
 if(!unchanged)return {configured:false,reason:"The SNMP profile changed while preparing the installer. Reload and try again."};
 return blocks(tenant,routerId,found.profile,sources);
}

/** Server-only adapter for the existing authenticated Oracle scalar observer.
 * It exposes a credential only after the current explicit source configuration
 * and unique inventory mapping agree. No grant or collection is created here. */
export async function routerSnmpCollectorProfile(env:Env,tenant:string,id:number){
 if(!validId(id)||tenant!==await installationTenant(env)||!await featureEnabled(env,"mikrotik_workspace"))return null;
 const found=await currentProfile(env,tenant,id),p=found.profile;
 if(!p?.device)return null;
 const key=routerSnmpInstallKey(tenant,id),raw=await read(env.DB,key),config=saved(raw);
 if(!config?.enabled||config.profile_revision!==p.fingerprint)return null;
 try{validateRouterSnmpSources(config.collector_sources,p.access)}catch{return null;}
 const policy=await env.DB.prepare("SELECT config_json FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?").bind(tenant,id).first<string>("config_json");
 const interval=(parse(policy) as {interval?:unknown}|null)?.interval;
 const collectionSql="SELECT "+inventoryCollectionSql+" AS value FROM erp_mikrotik_routers r WHERE r.id=?";
 const collection=await env.DB.prepare(collectionSql).bind(id).first<string>("value");
 const workspace=parse(p.device.workspace_config) as {collection?:{monitoring?:boolean}}|null;
 const collectionEnabled=parseCollection(collection).monitoring&&(p.device.workspace_config===null||!!workspace&&workspace.collection?.monitoring!==false);
 return {...p,collectionEnabled,interval:typeof interval==="number"&&Number.isInteger(interval)?Math.max(30,Math.min(interval,86400)):60,revision:Number.parseInt(p.fingerprint.slice(0,12),16),
  fence:p.fence+" AND (SELECT value FROM settings WHERE key=?)=? AND ("+collectionSql+") IS ? AND (SELECT config_json FROM network_workspace_devices WHERE device_id=?) IS ?",
  args:[...p.args,key,raw,id,collection,p.device.id,p.device.workspace_config]};
}

async function publicState(env:Env,tenant:string,id:number){
 const found=await currentProfile(env,tenant,id),raw=await read(env.DB,routerSnmpInstallKey(tenant,id)),config=saved(raw),p=found.profile;
 let valid=false;
 try{valid=!!(p&&config?.enabled&&config.profile_revision===p.fingerprint&&validateRouterSnmpSources(config.collector_sources,p.access))}catch{/* Stored invalid values stay unavailable. */}
 return {success:true,configured:valid,reason:!p?found.reason:!config?.enabled?"Save the collector source restriction before using the full installer.":!valid?"SNMP profile changed; review and save the source restriction again.":"Saved for the next installer. Router and Oracle readback are still required.",
  expected_version:raw===null?null:await digestHex(raw),collector_sources:config?.collector_sources.filter(v=>typeof v==="string")??[],linked_device_id:found.linked_device_id,
  settings_href:found.linked_device_id?"/network/nms?device_id="+found.linked_device_id:"/network/nms",
  profile:p?{source:p.source,name:p.device?.name??p.router.name,device_id:p.device?.id??null,host:p.host,port:p.port,version:p.version,access:p.access,revision:p.fingerprint}:null};
}

/** The staff route supplies its authenticated session; scope and action policy
 * are checked again here. This saves configuration only, with no router calls. */
export async function handleRouterSnmpInstallSettings(request:Request,env:Env,staff:StaffSession,id:number):Promise<Response>{
 try{
  if(!validId(id))return json({error:"Select a valid router."},400);
  if(!["GET","POST"].includes(request.method))return json({error:"Method not allowed."},405);
  if(!hasPermission(staff,"network.mikrotik.manage")||!hasPermission(staff,"network.nms.snmp.manage"))return json({error:"Router management and SNMP management permissions are required."},403);
  const {tenant}=await routerAccess(env,staff,id,true);
  const off=await deviceOverrides(env.DB,tenant,staff.role);
  if(["family.mikrotik","tab.setup","mode.snmp","action.edit"].some(k=>off.includes(k)))return json({error:"SNMP configuration is disabled for this role."},403);
  if(request.method==="GET")return json(await publicState(env,tenant,id));
  if(!isSameOrigin(request))return json({error:"Same-origin request required."},403);
  if(!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))return json({error:"JSON request required."},415);
  const body=await (await import("./network-config-backup.server")).readBackupJson(request,4096);
  if(!body||typeof body!=="object"||Array.isArray(body))return json({error:"Invalid SNMP source configuration."},400);
  const b=body as Record<string,unknown>;
  if(Object.keys(b).some(k=>!["expected_version","profile_revision","collector_sources","enabled"].includes(k))||typeof b.enabled!=="boolean"||!(b.expected_version===null||typeof b.expected_version==="string"&&/^[a-f0-9]{64}$/.test(b.expected_version)))return json({error:"Invalid SNMP source configuration."},400);
  const key=routerSnmpInstallKey(tenant,id),previous=await read(env.DB,key);
  if((previous===null?null:await digestHex(previous))!==b.expected_version)return json({error:"SNMP source settings changed. Reload before saving."},409);
  const found=await currentProfile(env,tenant,id),p=found.profile;
  if(!p)return json({error:found.reason},409);
  if(b.profile_revision!==p.fingerprint)return json({error:"The SNMP profile changed. Reload before saving."},409);
  let sources:string[];
  try{sources=validateRouterSnmpSources(b.collector_sources,p.access)}catch(e){return json({error:e instanceof Error?e.message:"Invalid collector source CIDRs."},400)}
  const next:Saved={version:1,enabled:b.enabled,profile_revision:p.fingerprint,collector_sources:sources};
  const value=JSON.stringify(next);
  const write=previous===null?env.DB.prepare("INSERT OR IGNORE INTO settings(key,value,updated_at) SELECT ?,?,datetime('now') WHERE "+p.fence).bind(key,value,...p.args):
   env.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=? AND "+p.fence).bind(value,key,previous,...p.args);
  const audit=env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'router.snmp.install-settings','network','router',?,? WHERE changes()=1")
   .bind(staff.staffId,String(id),JSON.stringify({enabled:b.enabled,profile_revision:p.fingerprint,source_count:sources.length}));
  if(!(await env.DB.batch([write,audit]))[0].meta.changes)return json({error:"SNMP profile or source settings changed. Reload before saving."},409);
  return json({...await publicState(env,tenant,id),message:b.enabled?"SNMP installer source restriction saved. Run the generated installer, then verify an Oracle read.":"SNMP installation is excluded from future installers. Existing router configuration is preserved."});
 }catch(e){if(e instanceof Response)return e;return json({error:"SNMP installer settings are unavailable. Check the saved profile and installation schema."},503);}
}

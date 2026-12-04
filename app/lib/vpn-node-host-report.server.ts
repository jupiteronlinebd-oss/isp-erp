import {loadVpnNodePrivate,type VpnNodeEnv} from "./vpn-nodes.server";
import {canonicalTunnelJson} from "./router-tunnel-bridge.server";
import type {VpnNode} from "./vpn-nodes";

export type VpnNodeHostReport={
  kind:"vpn-node-host-preparation"|"vpn-node-host-installation";
  state:"prepared"|"incomplete"|"installed";
  code:string;directory:string;dependencyPlanSha256:string|null;
  packages:{name:string;version:string;architecture:string;sha256:string;url?:string;bytes?:number;
    maintainerScripts?:Record<string,string>;units?:string[];preservedDirectoryDifferenceCount?:number}[];
  applyCommand:string[]|null;stages:{name:string;ok:boolean;code:string}[];
  activated:boolean;productionTunnelsVerified:false;
};
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
const fields=(value:Record<string,unknown>,keys:string[])=>Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const identifier=(value:unknown):value is string=>typeof value==="string"&&/^[a-z][a-z0-9_.-]{0,95}$/.test(value);
const sha=(value:unknown):value is string=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
const fail=(status:number,error:string):never=>{throw Response.json({ok:false,error},{status,headers:{"Cache-Control":"private, no-store"}});};
function decode(value:unknown,length:number){
  if(typeof value!=="string"||!/^[A-Za-z0-9_-]+$/.test(value))return fail(400,"Invalid host report signature.");
  try{
    const bytes=Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-value.length%4)%4)),v=>v.charCodeAt(0));
    const again=btoa(Array.from(bytes,v=>String.fromCharCode(v)).join("")).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
    if(bytes.length!==length||again!==value)throw Error();return bytes;
  }catch{return fail(400,"Invalid host report signature.");}
}
export function validateVpnNodeHostReport(value:unknown):VpnNodeHostReport{
  if(!object(value)||!fields(value,["kind","state","code","directory","dependencyPlanSha256","packages","applyCommand","stages","activated","productionTunnelsVerified"])||
    !["vpn-node-host-preparation","vpn-node-host-installation"].includes(String(value.kind))||!["prepared","incomplete","installed"].includes(String(value.state))||!identifier(value.code)||
    typeof value.directory!=="string"||value.directory.length>512||!/^\/(?:var\/(?:lib|tmp)|etc)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(value.directory)||
    value.directory.split("/").some(part=>part==="."||part==="..")||!(value.dependencyPlanSha256===null||sha(value.dependencyPlanSha256))||
    !Array.isArray(value.packages)||value.packages.length>128||!Array.isArray(value.stages)||value.stages.length>20||typeof value.activated!=="boolean"||value.productionTunnelsVerified!==false)
    return fail(400,"Invalid public host preparation report.");
  for(const entry of value.packages){
    if(!object(entry)||["name","version","architecture","sha256"].some(key=>!Object.hasOwn(entry,key))||
      Object.keys(entry).some(key=>!["name","version","architecture","sha256","url","bytes","maintainerScripts","units","preservedDirectoryDifferenceCount"].includes(key))||typeof entry.name!=="string"||!/^[a-z0-9][a-z0-9+.-]{0,79}$/.test(entry.name)||
      typeof entry.version!=="string"||!/^[A-Za-z0-9][A-Za-z0-9.+:~_-]{0,95}$/.test(entry.version)||!identifier(entry.architecture)||!sha(entry.sha256))return fail(400,"Invalid public dependency review.");
    if(entry.url!==undefined){
      let url:URL;try{url=new URL(String(entry.url));}catch{return fail(400,"Invalid dependency source URL.");}
      if(typeof entry.url!=="string"||entry.url.length>2048||url.protocol!=="https:"||url.username||url.password||url.hash||/[\u0000-\u0020\u007f]/.test(entry.url))return fail(400,"Invalid dependency source URL.");
    }
    if(entry.bytes!==undefined&&(typeof entry.bytes!=="number"||!Number.isSafeInteger(entry.bytes)||entry.bytes<1||entry.bytes>2147483648))return fail(400,"Invalid dependency archive size.");
    if(entry.maintainerScripts!==undefined&&(!object(entry.maintainerScripts)||Object.entries(entry.maintainerScripts).some(([key,value])=>!["preinst","postinst","prerm","postrm","config","triggers","conffiles"].includes(key)||!sha(value))))return fail(400,"Invalid maintainer script review.");
    if(entry.units!==undefined&&(!Array.isArray(entry.units)||entry.units.length>128||entry.units.some(unit=>typeof unit!=="string"||unit.length>512||!/^[A-Za-z0-9_./@:-]+\.(?:service|socket|timer|target|path|mount)$/.test(unit)||unit.split("/").includes(".."))))return fail(400,"Invalid service unit review.");
    if(entry.preservedDirectoryDifferenceCount!==undefined&&(typeof entry.preservedDirectoryDifferenceCount!=="number"||!Number.isSafeInteger(entry.preservedDirectoryDifferenceCount)||entry.preservedDirectoryDifferenceCount<0||entry.preservedDirectoryDifferenceCount>65536))return fail(400,"Invalid preserved directory count.");
  }
  for(const entry of value.stages){if(!object(entry)||!fields(entry,["name","ok","code"])||!identifier(entry.name)||!identifier(entry.code)||typeof entry.ok!=="boolean")return fail(400,"Invalid host stage status.");}
  if(value.applyCommand!==null){
    const expected=["sudo","/usr/bin/python3","-I","-B",value.directory+"/source/onboard.py","apply","--directory",value.directory,"--approve-dependency-plan",value.dependencyPlanSha256];
    if(!sha(value.dependencyPlanSha256)||!Array.isArray(value.applyCommand)||value.applyCommand.length!==expected.length||value.applyCommand.some((part,index)=>part!==expected[index]))return fail(400,"Unrecognized host activation command.");
  }
  if(value.kind==="vpn-node-host-preparation"&&value.activated||value.state!=="installed"&&value.activated)return fail(400,"Inconsistent host installation state.");
  return value as unknown as VpnNodeHostReport;
}
export async function storeVpnNodeHostReport(env:VpnNodeEnv,input:unknown){
  if(!object(input)||!fields(input,["schemaVersion","nodeId","configurationSha256","timestamp","nonce","report","signature"])||input.schemaVersion!==1||
    typeof input.nodeId!=="string"||!sha(input.configurationSha256)||typeof input.timestamp!=="string"||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input.timestamp))return fail(400,"Invalid signed host report.");
  const time=Date.parse(input.timestamp),age=Date.now()-time;
  if(!Number.isFinite(time)||age< -5000||age>120000)return fail(409,"Host report is stale. Generate a fresh report from this enrolled host.");
  decode(input.nonce,32);
  const report=validateVpnNodeHostReport(input.report);
  const {installationTenant}=await import("./installation-identity.server");
  const tenant=await installationTenant(env),{node,secrets}=await loadVpnNodePrivate(env,tenant,input.nodeId);
  if(!node.enrollment||!secrets||node.lifecycle==="disabled"||node.configurationSha256!==input.configurationSha256||Date.parse(node.enrollment.certificateExpiresAt)<=Date.now())return fail(409,"Host enrollment is unavailable or changed.");
  const {signature,...unsigned}=input;
  const key=await crypto.subtle.importKey("raw",decode(node.enrollment.responsePublicKey,32),{name:"Ed25519"},false,["verify"]);
  if(!await crypto.subtle.verify("Ed25519",key,decode(signature,64),new TextEncoder().encode(canonicalTunnelJson(unsigned))))return fail(403,"Host report signature could not be verified.");
  const result=await env.DB.prepare(`INSERT INTO vpn_node_host_reports(tenant_id,node_id,configuration_sha256,response_key_id,reported_at_ms,nonce,report_json)
    SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM vpn_nodes n WHERE n.tenant_id=? AND n.id=? AND n.configuration_sha256=? AND n.lifecycle<>'disabled'
      AND json_extract(n.enrollment_json,'$.responseKeyId')=? AND json_extract(n.enrollment_json,'$.responsePublicKey')=?)
    ON CONFLICT(tenant_id,node_id) DO UPDATE SET configuration_sha256=excluded.configuration_sha256,response_key_id=excluded.response_key_id,
      reported_at_ms=excluded.reported_at_ms,nonce=excluded.nonce,report_json=excluded.report_json
    WHERE excluded.reported_at_ms>vpn_node_host_reports.reported_at_ms AND excluded.nonce<>vpn_node_host_reports.nonce`)
    .bind(tenant,node.id,node.configurationSha256,node.enrollment.responseKeyId,time,input.nonce,JSON.stringify(report),tenant,node.id,node.configurationSha256,node.enrollment.responseKeyId,node.enrollment.responsePublicKey).run();
  if(Number(result.meta.changes)!==1)return fail(409,"Host report was replayed or enrollment changed. Refresh its current state.");
  // This is authenticated preparation evidence, not external protocol
  // acceptance. Only the signed online controller check enables activation.
  return {ok:true,stored:true};
}
export async function readVpnNodeHostReport(env:VpnNodeEnv,node:VpnNode){
  if(!node.enrollment)return null;
  const row=await env.DB.prepare("SELECT reported_at_ms,report_json FROM vpn_node_host_reports WHERE tenant_id=? AND node_id=? AND configuration_sha256=? AND response_key_id=?")
    .bind(node.tenantId,node.id,node.configurationSha256,node.enrollment.responseKeyId).first<{reported_at_ms:number;report_json:string}>();
  return row?{checkedAt:new Date(row.reported_at_ms).toISOString(),report:validateVpnNodeHostReport(JSON.parse(row.report_json))}:null;
}

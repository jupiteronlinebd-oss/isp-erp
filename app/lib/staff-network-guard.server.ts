import {installationTenant} from "./installation-identity.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";
import type {AuthEnv,StaffSession} from "./auth.server";

export type GuardPolicy={enabled:boolean;mode:"flag"|"block";countries:string;proxy_asns:string;allowed_ips:string;allowed_staff:string;revision:number};
const initial:GuardPolicy={enabled:false,mode:"flag",countries:"",proxy_asns:"",allowed_ips:"",allowed_staff:"",revision:0};
type IntelEnv=AuthEnv&{IP_INTELLIGENCE?:Fetcher};
const tokens=(s:string)=>s.split(/[\s,]+/).filter(Boolean);
export async function canSetGuard(env:AuthEnv,staff:StaffSession){
 if(!["admin","super_admin"].includes(staff.role)||!paymentPortalTenant(env))return false;
 return !await env.DB.prepare("SELECT staff_id FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT staff_id FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(staff.staffId,staff.staffId).first();
}
export async function readGuard(env:AuthEnv){
 const tenant=paymentPortalTenant(env);
 if(!tenant)return initial;
 let row;
 try{row=await env.DB.prepare("SELECT enabled,mode,countries,proxy_asns,allowed_ips,allowed_staff,revision FROM staff_network_guard WHERE tenant_id=?").bind(tenant).first<Omit<GuardPolicy,"enabled">&{enabled:number}>();}
 catch(error){if(String(error).includes("no such table: staff_network_guard"))return initial;throw error;}
 if(!row)return initial;
 await installationTenant(env);
 return {...row,enabled:row.enabled===1};
}
function validIp(value:string){
 if(!/^[\da-f:.]+$/i.test(value))return false;
 if(value.includes(":")){try{return new URL("https://["+value+"]").hostname.length>2;}catch{return false;}}
 const octets=value.split(".");
 return octets.length===4&&octets.every(n=>/^(0|[1-9]\d{0,2})$/.test(n)&&Number(n)<=255);
}
function canonicalIp(value:string){return value.includes(":")?new URL("https://["+value+"]").hostname:value;}
export async function saveGuard(env:AuthEnv,actor:StaffSession,raw:GuardPolicy){
 if(!await canSetGuard(env,actor))throw new Response("Permission required",{status:403});
 const tenant=await installationTenant(env);
 if(typeof raw.enabled!=="boolean"||!["flag","block"].includes(raw.mode)||!Number.isSafeInteger(raw.revision)||raw.revision<0)
  throw new Response("Invalid policy",{status:400});
 const clean=(value:string,valid:(v:string)=>boolean)=>{
  if(typeof value!=="string"||value.length>2048||!tokens(value).every(valid))throw new Response("Invalid policy list",{status:400});
  return [...new Set(tokens(value))].join(",");
 };
 const countries=clean(typeof raw.countries==="string"?raw.countries.toUpperCase():raw.countries,v=>/^[A-Z]{2}$/.test(v));
 const asns=clean(raw.proxy_asns,v=>/^[1-9]\d{0,9}$/.test(v)&&Number(v)<=4294967295);
 const ips=clean(raw.allowed_ips,validIp),users=clean(raw.allowed_staff,v=>/^[1-9]\d{0,14}$/.test(v));
 await env.DB.prepare(`CREATE TABLE IF NOT EXISTS staff_network_guard (
 tenant_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),
 mode TEXT NOT NULL CHECK(mode IN('flag','block')), countries TEXT NOT NULL,
 proxy_asns TEXT NOT NULL, allowed_ips TEXT NOT NULL, allowed_staff TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0), updated_by INTEGER NOT NULL REFERENCES staff(id)
)`).run();
 const args=[Number(raw.enabled),raw.mode,countries,asns,ips,users,actor.staffId];
 const write=raw.revision===0?env.DB.prepare("INSERT INTO staff_network_guard(enabled,mode,countries,proxy_asns,allowed_ips,allowed_staff,updated_by,tenant_id,revision) VALUES(?,?,?,?,?,?,?,?,1) ON CONFLICT DO NOTHING").bind(...args,tenant):
  env.DB.prepare("UPDATE staff_network_guard SET enabled=?,mode=?,countries=?,proxy_asns=?,allowed_ips=?,allowed_staff=?,updated_by=?,revision=revision+1 WHERE tenant_id=? AND revision=?").bind(...args,tenant,raw.revision);
 const [result]=await env.DB.batch([write,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,'network_guard.update','security','tenant',? WHERE changes()=1").bind(actor.staffId,tenant)]);
 if(!result.meta.changes)throw new Response("Policy changed; reload",{status:409});
}
export async function checkNetworkGuard(env:IntelEnv,request:Request,staffId:number,_role:string,event:"login"|"attendance"){
 const policy=await readGuard(env);
 if(!policy.enabled||tokens(policy.allowed_staff).includes(String(staffId)))return;
 const edge=(request as Request & {cf?:{country?:string;asn?:number}}).cf;
 const ip=edge?request.headers.get("CF-Connecting-IP")||"":"";
 if(ip&&validIp(ip)&&tokens(policy.allowed_ips).some(allowed=>canonicalIp(allowed)===canonicalIp(ip)))return;
 const reasons:string[]=[];
 if(edge?.country&&policy.countries&&!tokens(policy.countries).includes(edge.country))reasons.push("country");
 if(edge?.asn&&tokens(policy.proxy_asns).includes(String(edge.asn)))reasons.push("proxy_asn");
 if(env.IP_INTELLIGENCE&&ip&&validIp(ip)){
  try{
   const lookup=await env.IP_INTELLIGENCE.fetch(new URL("/lookup",request.url),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ip}),signal:AbortSignal.timeout(2000)});
   if(!lookup.ok)throw Error("lookup");
   const data=await lookup.json<{vpn?:boolean;proxy?:boolean}>();
   if(data.vpn===true||data.proxy===true)reasons.push("verified_proxy");
  }catch{reasons.push("intel_unavailable");}
 }
 if(!reasons.length)return;
 const block=policy.mode==="block"&&reasons.some(r=>r!=="intel_unavailable");
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'network_guard.decision','security',?,?,?)")
  .bind(staffId,event,String(staffId),JSON.stringify({tenant:paymentPortalTenant(env),reasons,decision:block?"block":"flag",country:edge?.country,asn:edge?.asn})).run();
 if(block)return Response.json({success:false,error:"Access blocked by your ISP network policy."},{status:403,headers:{"Cache-Control":"no-store"}});
}

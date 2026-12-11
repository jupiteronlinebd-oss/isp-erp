import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin,type AuthEnv} from "../lib/auth.server";

// Global BTRC HA backup draft metadata only. Never store credentials in D1.
// Saving this draft cannot enable RouterOS syslog, install a server or trigger R2 uploads.
const KEY="btrc_ha_draft_v1";
const defaults={
  local_wireguard_ip:"", oracle_wireguard_ip:"",
  oracle_region:"", receiver_port:6514,
  r2_bucket:"", r2_endpoint:"", alert_email:""
};
type Draft=typeof defaults;
const fields=new Set(Object.keys(defaults));
const response=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
const admin=(s:Awaited<ReturnType<typeof getStaffSession>>)=>Boolean(s&&(s.role==="super_admin"||s.role==="admin"));
function ipv4(value:string):boolean {
  if(!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(value))return false;
  const bytes=value.split(".").map(Number);
  if(bytes.some(n=>n<0||n>255))return false;
  return bytes[0]===10||(bytes[0]===172&&bytes[1]>=16&&bytes[1]<=31)||
    (bytes[0]===192&&bytes[1]===168);
}
const str=(value:unknown,max=200)=>typeof value==="string"?value.trim().slice(0,max):null;
function validate(input:unknown):{draft:Draft|null;error:string|null}{
  if(!input||typeof input!=="object"||Array.isArray(input))return{draft:null,error:"JSON object required"};
  const obj=input as Record<string,unknown>;
  if(Object.keys(obj).some(k=>!fields.has(k)))return{draft:null,error:"Unsupported field. Never submit passwords, tokens or private keys."};
  const local=str(obj.local_wireguard_ip,45),oracle=str(obj.oracle_wireguard_ip,45),
    region=str(obj.oracle_region,50),bucket=str(obj.r2_bucket,70),
    endpoint=str(obj.r2_endpoint,180),email=str(obj.alert_email,254);
  if([local,oracle,region,bucket,endpoint,email].some(v=>v===null))
    return{draft:null,error:"All metadata fields must be supplied as strings"};
  const port=Number(obj.receiver_port);
  if(!Number.isSafeInteger(port)||port<1025||port>65535)
    return{draft:null,error:"Receiver TCP port must be 1025-65535"};
  if(local&&!ipv4(local))return{draft:null,error:"Local receiver WireGuard address must be private IPv4"};
  if(oracle&&!ipv4(oracle))return{draft:null,error:"Oracle receiver WireGuard address must be private IPv4"};
  if(local&&oracle&&local===oracle)return{draft:null,error:"Local and Oracle receivers require different WireGuard IPs"};
  if(region&&!/^[a-z0-9-]{3,50}$/.test(region))return{draft:null,error:"Invalid Oracle region label"};
  if(bucket&&!/^[a-z0-9][a-z0-9.-]{2,62}$/.test(bucket))
    return{draft:null,error:"R2 bucket must be a valid private bucket name"};
  if(endpoint&&!/^https:\/\/[a-z0-9-]+\.r2\.cloudflarestorage\.com\/?$/.test(endpoint))
    return{draft:null,error:"Only HTTPS Cloudflare R2 S3 endpoints are accepted"};
  if(email&&(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))
    return{draft:null,error:"Invalid alert email"};
  return{draft:{
    local_wireguard_ip:local!,oracle_wireguard_ip:oracle!,oracle_region:region!,
    receiver_port:port,r2_bucket:bucket!,r2_endpoint:endpoint!,alert_email:email!
  },error:null};
}
export function renderBtrcSyslogSender(config: Draft) {
  const address = (value: string) => {
    if (!ipv4(value)) throw Error("Private IPv4 receiver address required.");
    return value.split(".").map(Number).join(".");
  };
  const port = config.receiver_port;
  if (!Number.isSafeInteger(port) || port < 1025 || port > 65535) throw Error("Invalid syslog port.");
  const primary = address(config.local_wireguard_ip), standby = address(config.oracle_wireguard_ip);
  if (primary === standby) throw Error("Choose two distinct CEF receiver addresses.");
  const primaryTarget = `remote=${primary} remote-port=${port}`;
  const standbyTarget = `remote=${standby} remote-port=${port}`;
  const lines = ["# RouterOS v7.24.5+ CEF/TCP over WireGuard.", "# Both receivers receive account logs while reachable."];
  for (const [name, destination] of [["jupiter-btrc-primary", primaryTarget], ["jupiter-btrc-standby", standbyTarget]]) {
    lines.push(
      `:if ([:len [/system logging action find where name="${name}"]] = 0) do={`,
      `  /system logging action add name="${name}" target=remote ${destination} remote-protocol=tcp remote-log-format=cef`,
      "} else={",
      `  /system logging action set [find where name="${name}"] target=remote ${destination} remote-protocol=tcp remote-log-format=cef`,
      "}",
      `:if ([:len [/system logging find where action="${name}" and topics=account]] = 0) do={`,
      `  /system logging add action="${name}" topics=account`,
      "}",
    );
  }
  return lines.join("\n") + "\n";
}

export async function loader({context,request}:LoaderFunctionArgs){
  const env=context.cloudflare.env as AuthEnv;
  const staff=await getStaffSession(env,request);
  if(!staff)return response({success:false,error:"Staff authentication required"},401);
  if(!admin(staff))return response({success:false,error:"Administrator only"},403);
  const saved=await env.DB.prepare("SELECT value,updated_at FROM settings WHERE key=?").bind(KEY).first<{value:string;updated_at:string}>();
  let config:Draft=defaults;
  if(saved?.value){
    try{
      const v=validate(JSON.parse(saved.value));
      if(v.draft)config=v.draft;
    }catch{/* Corrupt optional metadata never breaks the live BTRC accounting menu. */}
  }
  if (new URL(request.url).searchParams.get("download") === "routeros") {
    try {
      return new Response(renderBtrcSyslogSender(config), {headers: {
        "Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff",
        "Content-Type":"text/plain; charset=utf-8",
        "Content-Disposition":'attachment; filename="jupiter-btrc-syslog.rsc"',
      }});
    } catch {
      return response({success:false,error:"Save two distinct private WireGuard receiver addresses before downloading."},400);
    }
  }
  return response({success:true,config,updated_at:saved?.updated_at||null,
    mode:"draft_only",receiver_verified:false,oracle_verified:false,r2_verified:false,
    message:"Saved configuration is not installed on hosts and has not been connectivity tested."});
}
export async function action({context,request}:ActionFunctionArgs){
  if(request.method!=="POST")return response({success:false,error:"Method not allowed"},405);
  if(!isSameOrigin(request))return response({success:false,error:"Cross-origin request denied"},403);
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))
    return response({success:false,error:"JSON body required"},415);
  const env=context.cloudflare.env as AuthEnv,staff=await getStaffSession(env,request);
  if(!staff)return response({success:false,error:"Staff authentication required"},401);
  if(!admin(staff))return response({success:false,error:"Administrator only"},403);
  const bodyText=await request.text();
  if(bodyText.length>3000)return response({success:false,error:"Draft is too large; credentials are not accepted"},413);
  let input:unknown;
  try{input=JSON.parse(bodyText)}catch{return response({success:false,error:"Invalid JSON"},400)}
  const {draft,error}=validate(input);
  if(!draft)return response({success:false,error},400);
  const existing=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(KEY).first<{value:string}>();
  const before=existing?.value||null;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')").bind(KEY,JSON.stringify(draft)),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'btrc.ha.draft.update','btrc','configuration',?,?,?)")
      .bind(staff.staffId,KEY,before,JSON.stringify(draft))
  ]);
  return response({success:true,config:draft,mode:"draft_only",activated:false,
    message:"Draft saved and audited. No router, Oracle, local host or R2 action was performed."});
}

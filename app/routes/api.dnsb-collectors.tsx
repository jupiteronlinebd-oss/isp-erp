import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {logControlLoader,logControlAction} from "../lib/tenant-log-control.server";

// Safe registration draft only: never accept or persist collector passwords or tokens.
const KEY="dnsb_collector_local_draft_v1";
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
const admin=(s:Awaited<ReturnType<typeof getStaffSession>>)=>!!s&&(s.role==="admin"||s.role==="super_admin");
const initial={name:"Local DNSB-LOG",host:"",port:443,auth_type:"password",username:"",tls:true,primary_requested:true};
function validate(value:unknown){
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(Object.keys(v).some(k=>!(k in initial)))return null;
 if(typeof v.name!=="string"||!v.name.trim()||v.name.length>80)return null;
 if(typeof v.host!=="string"||v.host.length>253||!(!v.host||/^(?:[a-zA-Z0-9.-]+|\\[[0-9a-fA-F:]+\\])$/.test(v.host)))return null;
 if(!Number.isSafeInteger(v.port)||Number(v.port)<1||Number(v.port)>65535)return null;
 if(v.auth_type!=="password"&&v.auth_type!=="token")return null;
 if(typeof v.username!=="string"||v.username.length>100)return null;
 if(v.tls!==true||typeof v.primary_requested!=="boolean")return null;
 return {name:v.name.trim(),host:v.host.trim(),port:Number(v.port),auth_type:v.auth_type,username:v.username.trim(),tls:true,primary_requested:v.primary_requested};
}
export async function loader(args:LoaderFunctionArgs){
 if(new URL(args.request.url).searchParams.get("suite")==="logs")return logControlLoader(args);
 const {context,request}=args;
 const env=context.cloudflare.env as AuthEnv,staff=await getStaffSession(env,request);
 if(!staff)return reply({success:false,error:"Authentication required"},401);
 if(!admin(staff))return reply({success:false,error:"Admin only"},403);
 const row=await env.DB.prepare("SELECT value,updated_at FROM settings WHERE key=?").bind(KEY).first<{value:string;updated_at:string}>();
 let config=initial;
 try{if(row?.value)config=validate(JSON.parse(row.value))||initial;}catch{}
 return reply({success:true,config,updated_at:row?.updated_at||null,connection_status:"not_configured",verified:false,primary_active:false,mode:"draft_only"});
}
export async function action(args:ActionFunctionArgs){
 if(new URL(args.request.url).searchParams.get("suite")==="logs")return logControlAction(args);
 const {context,request}=args;
 if(request.method!=="POST")return reply({success:false,error:"Method not allowed"},405);
 if(!isSameOrigin(request))return reply({success:false,error:"Cross-origin request denied"},403);
 if(!request.headers.get("content-type")?.includes("application/json"))return reply({success:false,error:"JSON required"},415);
 const env=context.cloudflare.env as AuthEnv,staff=await getStaffSession(env,request);
 if(!staff)return reply({success:false,error:"Authentication required"},401);
 if(!admin(staff))return reply({success:false,error:"Admin only"},403);
 const raw=await request.text();if(raw.length>1500)return reply({success:false,error:"Payload too large"},413);
 let value:unknown;try{value=JSON.parse(raw)}catch{return reply({success:false,error:"Invalid JSON"},400)}
 const config=validate(value);if(!config)return reply({success:false,error:"Invalid fields; passwords and tokens must not be submitted to this draft endpoint"},400);
 const existing=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(KEY).first<{value:string}>();
 await env.DB.batch([
  env.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')").bind(KEY,JSON.stringify(config)),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'dnsb.collector.draft.update','btrc','configuration',?,?,?)").bind(staff.staffId,KEY,existing?.value||null,JSON.stringify(config))
 ]);
 return reply({success:true,config,mode:"draft_only",verified:false,primary_active:false,message:"Collector draft saved. No connection, credentials, routing, or failover changed."});
}
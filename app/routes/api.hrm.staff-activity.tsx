import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";

const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers});
const isDay=(day:string)=>!day||(/^20\d{2}-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/.test(day)&&!Number.isNaN(Date.parse(day+"T00:00:00Z"))&&new Date(day+"T00:00:00Z").toISOString().slice(0,10)===day);
const positive=(x:string|null)=>{const n=Number(x);return Number.isSafeInteger(n)&&n>0?n:null};
const asCsv=(value:unknown)=>'"'+String(value??"").replace(/^[=+@\-\t\r]/,"'$&").replace(/"/g,'""').replace(/\r?\n/g," ")+'"';
const formatCsv=(rows:Array<Record<string,unknown>>)=>{
 const keys=["type","event","occurred_at_utc","employee_id","ip_address","browser","latitude","longitude","accuracy_m","reference"];
 return [keys.map(asCsv).join(","),...rows.map(r=>keys.map(k=>asCsv(r[k])).join(","))].join("\r\n")+"\r\n";
};
type Login={id:number;event_type:string;ip_address:string|null;user_agent:string|null;latitude:number|null;longitude:number|null;location_accuracy:number|null;created_at:string};
type Audit={id:number;action:string;module:string;entity_type:string;entity_id:string;created_at:string;actor_name:string|null};
type Geo={id:number;source:string;verdict:string;decision:string|null;latitude:number;longitude:number;accuracy_m:number;ip_address:string;created_at:string};
function validScope(s:any,target:{id:number;role:string},isAdmin:boolean){return isAdmin||!["admin","super_admin"].includes(target.role)}
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return reply({success:false,error:"Authentication required"},401);
 const admin=s.role==="admin"||s.role==="super_admin";
 if(!admin&&!hasPermission(s,"hrm.staff.activity.view"))
  return reply({success:false,error:"Staff activity permission required"},403);
 const params=new URL(request.url).searchParams,id=positive(params.get("staff_id"));
 if(!id)return reply({success:false,error:"Valid staff ID required"},400);
 const from=params.get("from")||"",to=params.get("to")||"";
 if(!isDay(from)||!isDay(to)||(from&&to&&from>to))return reply({success:false,error:"Invalid report date range"},400);
 const download=params.get("format")==="csv";
 if(download&&!admin&&!hasPermission(s,"hrm.staff.activity.export"))return reply({success:false,error:"Employee activity export permission required"},403);
 if(download&&(!from||!to))return reply({success:false,error:"Choose start and end dates for CSV export"},400);
 if(download&&(Date.parse(to+"T00:00:00Z")-Date.parse(from+"T00:00:00Z"))>31*86_400_000)
  return reply({success:false,error:"Export up to 31 calendar days at a time"},400);
 const target=await env.DB.prepare("SELECT id,name,role FROM staff WHERE id=?").bind(id).first<{id:number;name:string;role:string}>();
 if(!target)return reply({success:false,error:"Staff member not found"},404);
 if(!validScope(s,target,admin))return reply({success:false,error:"Administrator activity is restricted"},403);
 if(!admin){
  const allowed=await env.DB.prepare("SELECT 1 AS ok FROM staff_branch_scopes viewer JOIN staff_branch_scopes member ON viewer.branch_id=member.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE viewer.staff_id=? AND member.staff_id=? LIMIT 1").bind(s.staffId,id).first();
  if(!allowed)return reply({success:false,error:"Staff outside authorized Branch/POP"},403);
 }
 const limit=download?2001:150;
 const [login,audit,geologin,geoactive]=await Promise.all([
  env.DB.prepare(`SELECT id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy,created_at
   FROM staff_login_activity WHERE staff_id=?
   AND (?='' OR substr(created_at,1,10)>=?) AND (?='' OR substr(created_at,1,10)<=?)
   ORDER BY id DESC LIMIT ?`).bind(id,from,from,to,to,limit).all<Login>(),
  env.DB.prepare(`SELECT a.id,a.action,a.module,a.entity_type,a.entity_id,a.created_at,actor.name AS actor_name
   FROM erp_audit_logs a LEFT JOIN staff actor ON actor.id=a.actor_staff_id
   WHERE (a.actor_staff_id=? OR (a.entity_type='staff' AND a.entity_id=?)
   OR (a.entity_type='staff_document' AND EXISTS(SELECT 1 FROM hrm_staff_documents doc WHERE doc.id=CAST(a.entity_id AS INTEGER) AND doc.staff_id=?)))
   AND (?='' OR substr(a.created_at,1,10)>=?) AND (?='' OR substr(a.created_at,1,10)<=?)
   ORDER BY a.id DESC LIMIT ?`).bind(id,String(id),id,from,from,to,to,limit).all<Audit>(),
  env.DB.prepare(`SELECT id,'login' AS source,verdict,decision,latitude,longitude,accuracy_m,ip_address,created_at
   FROM staff_geo_login_events WHERE staff_id=?
   AND (?='' OR substr(created_at,1,10)>=?) AND (?='' OR substr(created_at,1,10)<=?)
   ORDER BY id DESC LIMIT ?`).bind(id,from,from,to,to,limit).all<Geo>(),
  env.DB.prepare(`SELECT id,'session' AS source,verdict,event_type AS decision,latitude,longitude,accuracy_m,ip_address,occurred_at AS created_at
   FROM staff_geo_session_checkpoints WHERE staff_id=?
   AND (?='' OR substr(occurred_at,1,10)>=?) AND (?='' OR substr(occurred_at,1,10)<=?)
   ORDER BY id DESC LIMIT ?`).bind(id,from,from,to,to,limit).all<Geo>()
 ]);
 const logs=login.results||[],audits=audit.results||[],geo=[...(geologin.results||[]),...(geoactive.results||[])].sort((a,b)=>b.created_at.localeCompare(a.created_at)||b.id-a.id);
 const truncated=[logs,audits,geologin.results||[],geoactive.results||[]].some(arr=>arr.length>=limit);
 // Staff activity reports are sensitive. Record who viewed/exported them without raw GPS or secret payloads.
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
  .bind(s.staffId,download?"hrm.staff.activity.export":"hrm.staff.activity.view","security","staff",String(id),JSON.stringify({from:from||null,to:to||null,truncated})).run();
 if(download){
  if(truncated)return reply({success:false,error:"Too many events in this range. Choose a shorter date interval."},413);
  const records:Array<Record<string,unknown>>=[
   ...logs.map(x=>({type:"login",event:x.event_type,occurred_at_utc:x.created_at,employee_id:id,ip_address:x.ip_address,browser:x.user_agent,latitude:x.latitude,longitude:x.longitude,accuracy_m:x.location_accuracy,reference:x.id})),
   ...audits.map(x=>({type:"erp",event:x.action,occurred_at_utc:x.created_at,employee_id:id,ip_address:"",browser:"",latitude:"",longitude:"",accuracy_m:"",reference:x.module+":"+x.entity_type+":"+x.entity_id})),
   ...geo.map(x=>({type:"gps_"+x.source,event:x.verdict+":"+x.decision,occurred_at_utc:x.created_at,employee_id:id,ip_address:x.ip_address,browser:"",latitude:x.latitude,longitude:x.longitude,accuracy_m:x.accuracy_m,reference:x.id}))
  ].sort((a,b)=>String(b.occurred_at_utc).localeCompare(String(a.occurred_at_utc)));
  return new Response(formatCsv(records),{headers:{...headers,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":"attachment; filename=\"jupiterbd-staff-"+id+"-activity-"+from+"-to-"+to+".csv\""}});
 }
 return reply({success:true,staff:{id:target.id,name:target.name},login_events:logs,activity:audits,geo_events:geo.slice(0,150),truncated,note:"Recorded ERP/server actions and permission-based GPS history, not personal browser browsing. Times in UTC; display in Asia/Dhaka. Exports are date limited for safety. Employee GPS may be approximate; missing samples are not proof of absence."});
}

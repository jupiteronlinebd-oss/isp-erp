import {Form,useLoaderData} from "react-router";
import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {installationTenant} from "../lib/installation-identity.server";
import {multiShiftEnabled,shiftKey} from "../lib/hrm-multi-shift.server";
async function authorize(env:AuthEnv,request:Request){
 const s=await getStaffSession(env,request,false,{throwOnError:true});
 if(!s||!["admin","super_admin"].includes(s.role)||!hasPermission(s,"hrm.devices.manage")||await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(s.staffId).first())throw new Response("Attendance administrator required",{status:s?403:401});
 await installationTenant(env);return s;
}
export async function loader({request,context}:LoaderFunctionArgs){const env=context.cloudflare.env;await authorize(env,request);return {enabled:await multiShiftEnabled(env)}}
export async function action({request,context}:ActionFunctionArgs){
 const env=context.cloudflare.env,actor=await authorize(env,request);if(request.method!=="POST"||!isSameOrigin(request))throw new Response("Invalid request",{status:403});
 const value=(await request.formData()).get("enabled");if(value!=="0"&&value!=="1")throw new Response("Invalid setting",{status:400});
 await env.DB.batch([env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(shiftKey(env),value),
 env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'attendance.multi_shift','hrm','setting',?,?)").bind(actor.staffId,shiftKey(env),JSON.stringify({enabled:value==="1"}))]);
 return {saved:true};
}
export default function Shifts(){const {enabled}=useLoaderData<typeof loader>();return <main className="support-workspace"><h1>Attendance modes</h1><Form method="post"><h2>Personal device multiple shifts</h2><p>Allow staff to check in again after a completed shift. Verified work intervals are added together and off-duty gaps are excluded.</p><button name="enabled" value={enabled?"0":"1"} role="switch" aria-checked={enabled}>{enabled?"ON":"OFF"}</button></Form></main>}

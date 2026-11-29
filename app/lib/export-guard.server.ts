import {hasPermission,type StaffSession,type AuthEnv} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";
import {canManageFeatures} from "./enterprise-controls.server";
export async function exportPolicy(env:AuthEnv){
 const id=paymentPortalTenant(env);
 if(!id)return {tenant:null,locked:false};
 const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind("export.lock."+id).first<{value:string}>();
 return {tenant:id,locked:row?.value==="on"};
}
export async function setExportPolicy(env:AuthEnv,staff:StaffSession,value:string){
 if(!await canManageFeatures(env,staff)||!["on","off"].includes(value))throw new Response("Permission required",{status:403});
 const id=await installationTenant(env);
 await env.DB.batch([env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind("export.lock."+id,value),
 env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'export.policy','security','tenant',?,?)").bind(staff.staffId,id,JSON.stringify({value}))]);
}
export async function authorizeExport(env:AuthEnv,staff:StaffSession,report:string){
 const {tenant,locked}=await exportPolicy(env);
 if(!tenant)return "";
 if(locked&&!hasPermission(staff,"reports.bulk_export")&&!await canManageFeatures(env,staff)){
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'export.owner_alert','security','tenant',?,?)")
   .bind(staff.staffId,tenant,JSON.stringify({report})).run();
  throw new Response("Mass export permission required",{status:403});
 }
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("ERP report fingerprint v1\n"+tenant));
 return Array.from(new Uint8Array(digest).slice(0,12),b=>b.toString(16).padStart(2,"0")).join("");
}
// Optional CSV quotes carry the fingerprint without changing the parsed field values.
export function markCsv(csv:string,fingerprint:string){
 if(!fingerprint)return csv;
 const bits=[...fingerprint].map(c=>parseInt(c,16).toString(2).padStart(4,"0")).join("");
 let i=0;
 return csv.replace(/"(?:[^"]|"")*"/g,cell=>{
  const value=cell.slice(1,-1);
  if(!value||/[,\r\n"\s]/.test(value)||i>=bits.length)return cell;
  return bits[i++]==="0"?value:cell;
 });
}

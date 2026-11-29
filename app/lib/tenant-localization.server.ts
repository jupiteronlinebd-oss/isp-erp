import {paymentPortalTenant,type PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {localizationKeys,validateTenantLocalization,type TenantLocalization} from "./tenant-localization";
import type {StaffSession} from "./auth.server";
export type LocalizationState={schemaReady:boolean;revision:number;profile:TenantLocalization|null};
const cols=localizationKeys.join(",");
function identity(env:PaymentPolicyEnv){
 const tenant=paymentPortalTenant(env);
 if(!tenant)throw new Response("Verified installation identity required",{status:403});
 return tenant;
}
export async function readTenantLocalization(env:PaymentPolicyEnv):Promise<LocalizationState>{
 const tenant=identity(env);
 try{
  const row=await env.DB.prepare("SELECT "+cols+",revision FROM tenant_localization_settings WHERE tenant_id=?").bind(tenant).first<Record<string,unknown>>();
  if(!row)return {schemaReady:true,revision:0,profile:null};
  if(typeof row.revision!=="number"||!Number.isSafeInteger(row.revision)||row.revision<1)throw Error("Invalid localization revision");
  return {schemaReady:true,revision:row.revision,profile:validateTenantLocalization(Object.fromEntries(localizationKeys.map(k=>[k,row[k]])))};
 }catch(e){
  if(/no such table: (?:main\.)?tenant_localization_settings\b/i.test(String(e)))return {schemaReady:false,revision:0,profile:null};
  throw e;
 }
}
// Only a route that has already authenticated a same-origin authorized admin
// may call this function. Tenant identity never comes from browser input.
export async function saveTenantLocalization(env:PaymentPolicyEnv,actor:StaffSession,revision:number,input:unknown){
 const tenant=identity(env),profile=validateTenantLocalization(input);
 if(!["admin","super_admin"].includes(actor.role)||!Number.isSafeInteger(revision)||revision<0||revision>=Number.MAX_SAFE_INTEGER)throw new Response("Invalid localization change",{status:403});
 const change=crypto.randomUUID(),now=Date.now(),values=localizationKeys.map(k=>profile[k]),next=revision+1;
 const insert="INSERT INTO tenant_localization_settings(tenant_id,"+cols+",revision,change_id,updated_by,updated_at_ms) VALUES("+Array(values.length+5).fill("?").join(",")+") ON CONFLICT(tenant_id) DO NOTHING";
 const update="UPDATE tenant_localization_settings SET "+localizationKeys.map(k=>k+"=?").join(",")+",revision=?,change_id=?,updated_by=?,updated_at_ms=? WHERE tenant_id=? AND revision=?";
 const mutation=revision===0?env.DB.prepare(insert).bind(tenant,...values,next,change,actor.staffId,now):env.DB.prepare(update).bind(...values,next,change,actor.staffId,now,tenant,revision);
 const results=await env.DB.batch([mutation,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,'localization.profile.save','settings','tenant_localization',? WHERE EXISTS(SELECT 1 FROM tenant_localization_settings WHERE tenant_id=? AND change_id=? AND updated_by=?)").bind(actor.staffId,tenant,tenant,change,actor.staffId)]);
 if(results.length!==2||!results.every(x=>x.success&&x.meta?.changes===1))throw new Response("Localization changed; reload and retry",{status:409});
 return {revision:next,profile};
}

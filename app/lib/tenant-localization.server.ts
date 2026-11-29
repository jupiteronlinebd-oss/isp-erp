import {paymentPortalTenant,type PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {localizationKeys,validateTenantLocalization,type TenantLocalization} from "./tenant-localization";
import type {StaffSession} from "./auth.server";
import {storedTaxDraft,validateTenantTaxChange,type TenantTaxDraft} from "./tenant-tax-draft";
export type LocalizationState={schemaReady:boolean;revision:number;profile:TenantLocalization|null;taxDraft?:TenantTaxDraft|null};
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
  // Keep old localization readers usable until the additive tax draft migration
  // is applied. Missing tax metadata never enables taxation.
  let taxDraft:TenantTaxDraft|null=null;
  try{
   const tax=await env.DB.prepare("SELECT tax_enabled,tax_label,tax_rate_bps,tax_registration_no,tax_inclusive FROM tenant_localization_settings WHERE tenant_id=? AND revision=?").bind(tenant,row.revision).first<Record<string,unknown>>();
   if(tax)taxDraft=storedTaxDraft(tax);
  }catch(e){if(!/no such column: (?:main\.)?tax_(?:enabled|label|rate_bps|registration_no|inclusive)\b/i.test(String(e)))throw e;}
  return {schemaReady:true,revision:row.revision,profile:validateTenantLocalization(Object.fromEntries(localizationKeys.map(k=>[k,row[k]]))),taxDraft};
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

export async function saveTenantTaxDraft(env:PaymentPolicyEnv,actor:StaffSession,revision:number,input:unknown){
 const tenant=identity(env),draft=validateTenantTaxChange(input);
 if(!["admin","super_admin"].includes(actor.role)||!Number.isSafeInteger(revision)||revision<1||revision>=Number.MAX_SAFE_INTEGER)throw new Response("Invalid tax change",{status:403});
 const change=crypto.randomUUID(),now=Date.now();
 // OFF changes only the switch: never discard saved rate/label/registration.
 const fields=draft.enabled?"tax_enabled=1,tax_label=?,tax_rate_bps=?,tax_registration_no=?,tax_inclusive=?":"tax_enabled=0";
 const values=draft.enabled?[draft.label,draft.rateBps,draft.registrationNo,draft.inclusive?1:0]:[];
 const result=await env.DB.batch([
  env.DB.prepare("UPDATE tenant_localization_settings SET "+fields+",revision=revision+1,change_id=?,updated_by=?,updated_at_ms=? WHERE tenant_id=? AND revision=?").bind(...values,change,actor.staffId,now,tenant,revision),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,'localization.tax_draft.save','settings','tenant_localization',? WHERE EXISTS(SELECT 1 FROM tenant_localization_settings WHERE tenant_id=? AND change_id=? AND updated_by=?)").bind(actor.staffId,tenant,tenant,change,actor.staffId)
 ]);
 if(result.length!==2||!result.every(r=>r.success&&Number(r.meta?.changes)===1))throw new Response("Profile changed; reload before saving.",{status:409});
 return {revision:revision+1};
}

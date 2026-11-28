import type {AuthEnv} from "./auth.server";

// Server-owned installation identity and read-only registry binding; never use
// tenant identity from a form, query parameter, cookie or tenant staff role.
export type PaymentPolicyEnv=AuthEnv & {PAYMENT_POLICY_MODE?:string;PAYMENT_POLICY_DB?:D1Database;PAYMENT_POLICY_TENANT_ID?:string};
export type PaymentFeature="configure_credentials"|"live_mode"|"auto_settlement_renewal"|"paybill_webhook"|"manual_approval";
const aliases:Readonly<Record<string,string>>={
 bkash:"bkash",bkash_tokenized_checkout:"bkash",bkash_paybill:"bkash_paybill",
 nagad:"nagad",nagad_checkout:"nagad",nagad_paybill:"nagad_paybill",
 upay_checkout:"upay",upay:"upay",sslcommerz:"sslcommerz",rocket:"rocket",rocket_checkout:"rocket",merchant_webhook:"merchant_webhook"
};
export async function readPaymentPolicy(env:PaymentPolicyEnv){
 const id=env.PAYMENT_POLICY_TENANT_ID,db=env.PAYMENT_POLICY_DB;
 const denied=new Set<string>();
 // Explicit infrastructure opt-in only. A failed/missing managed binding never grants access.
 if(env.PAYMENT_POLICY_MODE==="owner_standalone"&&!id&&!db)return new Set([...Object.values(aliases).map(k=>"gateway."+k),"feature.configure_credentials","feature.live_mode","feature.auto_settlement_renewal","feature.paybill_webhook","feature.manual_approval","gateway.cash","gateway.manual_send_money"]);
 if(env.PAYMENT_POLICY_MODE!=="central_managed")return denied;
 if(!id||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(id)||!db)return denied;
 try{
  const now=Date.now();
  const rows=await db.prepare("SELECT g.grant_key FROM saas_payment_grants g JOIN saas_tenants t ON t.tenant_id=g.tenant_id JOIN saas_licenses l ON l.tenant_id=t.tenant_id JOIN saas_module_grants m ON m.tenant_id=t.tenant_id AND m.module_key='payments' AND m.enabled=1 WHERE t.tenant_id=? AND t.state='active' AND l.starts_at_ms<=? AND (l.expires_at_ms IS NULL OR l.expires_at_ms>?) AND g.enabled=1").bind(id,now,now).all<{grant_key:string}>();
  return new Set(rows.results.map(r=>r.grant_key));
 }catch{return denied;}
}
export function permitsFeature(policy:ReadonlySet<string>,feature:PaymentFeature){return policy.has("feature."+feature);}
export function permitsGateway(policy:ReadonlySet<string>,provider:string){
 const key=aliases[provider.toLowerCase()]||(["cash","manual_send_money"].includes(provider.toLowerCase())?provider.toLowerCase():null);
 if(!key||!policy.has("gateway."+key))return false;
 return !key.endsWith("_paybill")&&key!=="merchant_webhook"||permitsFeature(policy,"paybill_webhook");
}

// UTC bounds; absent activation is not live eligibility. Expiry is exclusive.
export function merchantWithinValidity(row:{activation_at_ms:number|null;expiry_at_ms:number|null},now=Date.now()){
 return Number.isSafeInteger(row.activation_at_ms)&&Number(row.activation_at_ms)<=now&&(row.expiry_at_ms===null||(Number.isSafeInteger(row.expiry_at_ms)&&row.expiry_at_ms>now));
}


// Account-local scope overlay. Tenant identity originates only in trusted
// installation bindings. Standalone identity is reserved and cannot be a
// managed tenant slug.
export type PaymentPortalType="customer_portal"|"pop_portal"|"bw_reseller_portal"|"pop_client_portal";
export function paymentPortalTenant(env:PaymentPolicyEnv):string|null{
 const id=env.PAYMENT_POLICY_TENANT_ID;
 if(env.PAYMENT_POLICY_MODE==="owner_standalone"&&!id&&!env.PAYMENT_POLICY_DB)return "owner_standalone";
 if(env.PAYMENT_POLICY_MODE==="central_managed"&&env.PAYMENT_POLICY_DB&&typeof id==="string"&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(id))return id;
 return null;
}
// Alias m is the stored merchant row. No rows means legacy customer flow
// only. A disabled customer row is the explicit opt-in marker; disabling all
// grants never restores legacy. A mismatched tenant row denies the account.
export const merchantPortalScopeSql = `(
 ? IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM payment_gateway_extended_scopes es WHERE es.merchant_account_id=m.id AND es.tenant_id<>?)
 AND (
   (?='customer_portal' AND NOT EXISTS(SELECT 1 FROM payment_gateway_extended_scopes es WHERE es.merchant_account_id=m.id))
   OR EXISTS(SELECT 1 FROM payment_gateway_extended_scopes es
     WHERE es.merchant_account_id=m.id AND es.tenant_id=? AND es.portal_type=? AND es.pop_id IS ? AND es.reseller_id IS ? AND es.is_enabled=1
     AND (es.portal_type='customer_portal'
       OR (es.portal_type IN ('pop_portal','pop_client_portal') AND EXISTS(SELECT 1 FROM pops pp WHERE pp.id=es.pop_id AND pp.branch_id=m.branch_id AND pp.status='active' AND pp.archived_at IS NULL AND (m.pop_id IS NULL OR m.pop_id=pp.id)))
       OR (es.portal_type='bw_reseller_portal' AND m.pop_id IS NULL AND EXISTS(SELECT 1 FROM bw_resellers rr WHERE rr.id=es.reseller_id AND rr.status='active'))))
 )
)`;
export function merchantPortalScopeBindings(env:PaymentPolicyEnv,portal:PaymentPortalType,pop:number|null,reseller:number|null){
 const tenant=paymentPortalTenant(env);
 return [tenant,tenant,portal,tenant,portal,pop,reseller] as const;
}
// Only trusted server-resolved principal/merchant/branch/POP/reseller values.
// Never accept the portal or resource identity from caller JSON.
export async function permitsMerchantPortal(env:PaymentPolicyEnv,merchantId:number,portal:PaymentPortalType,branch:number,pop:number|null,reseller:number|null){
 const positive=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
 if(!paymentPortalTenant(env)||!positive(merchantId)||!positive(branch)||(pop!==null&&!positive(pop))||
    !(portal==="customer_portal"&&reseller===null||(portal==="pop_portal"||portal==="pop_client_portal")&&positive(pop)&&reseller===null||portal==="bw_reseller_portal"&&pop===null&&positive(reseller)))return false;
 const mapPop=portal==="pop_portal"||portal==="pop_client_portal"?pop:null;
 const mapReseller=portal==="bw_reseller_portal"?reseller:null;
 const allowed=await env.DB.prepare("SELECT 1 AS allowed FROM payment_merchant_accounts m WHERE m.id=? AND m.branch_id=? AND (m.pop_id IS NULL OR m.pop_id IS ?) AND "+merchantPortalScopeSql)
   .bind(merchantId,branch,pop,...merchantPortalScopeBindings(env,portal,mapPop,mapReseller)).first<{allowed:number}>();
 return allowed?.allowed===1;
}
export type MerchantPortalGrant={portal_type:PaymentPortalType;pop_id:number|null;reseller_id:number|null;is_enabled:0|1};
export function parseMerchantPortalGrants(value:FormDataEntryValue|null):MerchantPortalGrant[]|null{
 if(typeof value!=="string"||value.length>8192)return null;
 try{
  const input:unknown=JSON.parse(value);
  if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).sort().join(",")!=="customer,popClients,pops,resellers")return null;
  const x=input as Record<string,unknown>;
  const ids=(v:unknown):v is number[]=>Array.isArray(v)&&v.length<=100&&new Set(v).size===v.length&&v.every(n=>typeof n==="number"&&Number.isSafeInteger(n)&&n>0);
  if(typeof x.customer!=="boolean"||!ids(x.pops)||!ids(x.popClients)||!ids(x.resellers)||x.pops.length+x.popClients.length+x.resellers.length>100)return null;
  const grants:MerchantPortalGrant[]=[{portal_type:"customer_portal",pop_id:null,reseller_id:null,is_enabled:x.customer?1:0}];
  for(const id of x.pops)grants.push({portal_type:"pop_portal",pop_id:id,reseller_id:null,is_enabled:1});
  for(const id of x.popClients)grants.push({portal_type:"pop_client_portal",pop_id:id,reseller_id:null,is_enabled:1});
  for(const id of x.resellers)grants.push({portal_type:"bw_reseller_portal",pop_id:null,reseller_id:id,is_enabled:1});
  return grants;
 }catch{return null}
}

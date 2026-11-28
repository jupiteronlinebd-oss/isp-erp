import type {AuthEnv} from "./auth.server";

// Server-owned installation identity and read-only registry binding; never use
// tenant identity from a form, query parameter, cookie or tenant staff role.
export type PaymentPolicyEnv=AuthEnv & {PAYMENT_POLICY_DB?:D1Database;PAYMENT_POLICY_TENANT_ID?:string};
export type PaymentFeature="configure_credentials"|"live_mode"|"auto_settlement_renewal"|"paybill_webhook"|"manual_approval";
const aliases:Readonly<Record<string,string>>={
 bkash:"bkash",bkash_tokenized_checkout:"bkash",bkash_paybill:"bkash_paybill",
 nagad:"nagad",nagad_checkout:"nagad",nagad_paybill:"nagad_paybill",
 upay_checkout:"upay",upay:"upay",sslcommerz:"sslcommerz",rocket:"rocket",rocket_checkout:"rocket",merchant_webhook:"merchant_webhook"
};
export async function readPaymentPolicy(env:PaymentPolicyEnv){
 const id=env.PAYMENT_POLICY_TENANT_ID,db=env.PAYMENT_POLICY_DB;
 const denied=new Set<string>();
 if(!id||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(id)||!db)return denied;
 try{
  const now=Date.now();
  const rows=await db.prepare("SELECT g.grant_key FROM saas_payment_grants g JOIN saas_tenants t ON t.tenant_id=g.tenant_id JOIN saas_licenses l ON l.tenant_id=t.tenant_id JOIN saas_module_grants m ON m.tenant_id=t.tenant_id AND m.module_key='payments' AND m.enabled=1 WHERE t.tenant_id=? AND t.state='active' AND l.starts_at_ms<=? AND (l.expires_at_ms IS NULL OR l.expires_at_ms>?) AND g.enabled=1").bind(id,now,now).all<{grant_key:string}>();
  return new Set(rows.results.map(r=>r.grant_key));
 }catch{return denied;}
}
export function permitsFeature(policy:ReadonlySet<string>,feature:PaymentFeature){return policy.has("feature."+feature);}
export function permitsGateway(policy:ReadonlySet<string>,provider:string){
 const key=aliases[provider.toLowerCase()];
 if(!key||!policy.has("gateway."+key))return false;
 return !key.endsWith("_paybill")&&key!=="merchant_webhook"||permitsFeature(policy,"paybill_webhook");
}

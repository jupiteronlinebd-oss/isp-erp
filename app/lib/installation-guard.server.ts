import {paymentPortalTenant,type PaymentPolicyEnv} from "./payment-tenant-policy.server";

export async function installationGate(env:PaymentPolicyEnv,origin?:string){
 if(env.PAYMENT_POLICY_MODE!=="central_managed")return null;
 const tenant=paymentPortalTenant(env);
 const unavailable=()=>new Response("Installation verification unavailable",{status:503,headers:{"Cache-Control":"no-store"}});
 if(!tenant||!env.PAYMENT_POLICY_DB||env.DB===env.PAYMENT_POLICY_DB)return unavailable();
 try{
  const row=await env.PAYMENT_POLICY_DB.prepare("SELECT blocked,public_key,last_signed_ms FROM saas_installation_guard WHERE tenant_id=?").bind(tenant).first<{blocked:number;public_key:string|null;last_signed_ms:number}>();
  if(!row)return null;
  let allowed=!row.blocked;
  if(allowed&&row.public_key){
   allowed=row.last_signed_ms>=Date.now()-36*3600000;
   if(allowed&&origin){
    const url=new URL(origin);
    allowed=url.protocol==="https:"&&!url.port&&!!await env.PAYMENT_POLICY_DB.prepare("SELECT 1 FROM saas_domains WHERE tenant_id=? AND hostname=? AND verified_at_ms IS NOT NULL").bind(tenant,url.hostname).first();
   }
  }
  return allowed?null:new Response("Installation suspended",{status:403,headers:{"Cache-Control":"no-store"}});
 }catch{return unavailable();}
}

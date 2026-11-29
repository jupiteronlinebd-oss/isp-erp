import {paymentPortalTenant,type PaymentPolicyEnv} from "./payment-tenant-policy.server";
export async function installationTenant(env:PaymentPolicyEnv){
  const tenant=paymentPortalTenant(env);
  const fail=(status:number,message:string):never=>{throw Response.json({success:false,error:message},{status,headers:{"Cache-Control":"private, no-store"}})};
  if(!tenant||env.PAYMENT_POLICY_DB===env.DB)return fail(503,"Installation unavailable");
  if(env.PAYMENT_POLICY_MODE==="central_managed"){
    const installation=await env.DB.prepare("SELECT tenant_id FROM tenant_installation_state LIMIT 2").all<{tenant_id:string}>();
    if(installation.results.length!==1||installation.results[0].tenant_id!==tenant)return fail(403,"Installation identity mismatch");
  }
  return tenant;
}

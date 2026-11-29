import {digestHex,getStaffSession,hasPermission,isSameOrigin,type StaffSession} from "./auth.server";
import {paymentPortalTenant,type PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {verifyLicense,licenseAllowsModule} from "../server/license/verifier";
export type SupportConsentEnv=PaymentPolicyEnv & {ERP_SUPPORT_MODE?:string;ERP_INSTALL_ORIGIN?:string;ERP_LICENSE_PUBLIC_KEY?:string};
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const response=(body:object,status=200)=>Response.json(body,{status,headers});
const denied=()=>response({success:false,error:"Support authorization is unavailable."},403);
const scope="installation.readiness";
function configured(env:SupportConsentEnv,request:Request){
 if(env.ERP_SUPPORT_MODE!=="consent-diagnostics-v1"||!env.ERP_INSTALL_ORIGIN||!env.ERP_LICENSE_PUBLIC_KEY)return null;
 const tenantId=paymentPortalTenant(env);if(!tenantId)return null;
 try{
  const url=new URL(env.ERP_INSTALL_ORIGIN);
  if(url.protocol!=="https:"||url.origin!==env.ERP_INSTALL_ORIGIN||url.origin!==new URL(request.url).origin)return null;
  return {tenantId,origin:url.origin,hostname:url.hostname,publicKey:env.ERP_LICENSE_PUBLIC_KEY};
 }catch{return null;}
}
async function licensed(env:SupportConsentEnv,request:Request){
 const ctx=configured(env,request);if(!ctx)return null;
 try{
  const row=await env.DB.prepare("SELECT signed_license FROM tenant_installation_state WHERE tenant_id=?").bind(ctx.tenantId).first<{signed_license:string}>();
  if(!row)return null;
  const now=Date.now(),license=await verifyLicense(row.signed_license,ctx.publicKey,ctx,now);
  if(license.status!=="active"||!licenseAllowsModule(license,"support"))return null;
  let until=license.claims.expires_at==="lifetime"?Number.MAX_SAFE_INTEGER:Date.parse(license.claims.expires_at);
  // Central suspension, revoked module, expired registry license and unverified
  // domains cannot be bypassed by a previously issued local signed license.
  if(env.PAYMENT_POLICY_MODE==="central_managed"){
   if(!env.PAYMENT_POLICY_DB)return null;
   const grant=await env.PAYMENT_POLICY_DB.prepare("SELECT l.expires_at_ms FROM saas_tenants t JOIN saas_licenses l USING(tenant_id) JOIN saas_module_grants m USING(tenant_id) JOIN saas_domains d USING(tenant_id) WHERE t.tenant_id=? AND t.state='active' AND m.module_key='support' AND m.enabled=1 AND d.hostname=? AND d.verified_at_ms IS NOT NULL AND l.starts_at_ms<=? AND (l.expires_at_ms IS NULL OR l.expires_at_ms>?)").bind(ctx.tenantId,ctx.hostname,now,now).first<{expires_at_ms:number|null}>();
   if(!grant)return null;
   if(grant.expires_at_ms!==null)until=Math.min(until,grant.expires_at_ms);
  }
  return {...ctx,licenseDigest:await digestHex(row.signed_license),until};
 }catch{return null;}
}
function authorized(actor:StaffSession|null):actor is StaffSession{
 return !!actor&&["admin","super_admin"].includes(actor.role)&&hasPermission(actor,"settings.subscription.manage");
}
export async function supportConsentAvailable(env:SupportConsentEnv,request:Request,actor:StaffSession|null){
 if(!authorized(actor)||!await licensed(env,request))return false;
 try{await env.DB.prepare("SELECT grant_id FROM tenant_support_grants LIMIT 0").all();return true;}catch{return false;}
}
type Grant={grant_id:string;expires_at_ms:number;issued_by:number};
export async function handleSupportConsent(env:SupportConsentEnv,request:Request){
 if(!configured(env,request))return response({success:false},404);
 let actor:StaffSession|null;
 try{actor=await getStaffSession(env,request,false,{throwOnError:true});}catch{return response({success:false,error:"Session unavailable."},503);}
 if(!authorized(actor))return denied();
 const ctx=await licensed(env,request);if(!ctx)return denied();
 const now=Date.now(),tenant=ctx.tenantId;
 try{
  if(request.method==="GET"){
   const grant=await env.DB.prepare("SELECT grant_id,expires_at_ms FROM tenant_support_grants WHERE tenant_id=? AND license_digest=? AND revoked_at_ms IS NULL AND expires_at_ms>? ORDER BY issued_at_ms DESC LIMIT 1").bind(tenant,ctx.licenseDigest,now).first<Pick<Grant,"grant_id"|"expires_at_ms">>();
   return response({success:true,grant:grant??null});
  }
  if(request.method!=="POST"||!isSameOrigin(request))return denied();
  if(!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))return response({success:false,error:"JSON required."},400);
  const raw=await request.text();if(raw.length>1024)return response({success:false,error:"Invalid request."},400);
  let input:unknown;try{input=JSON.parse(raw);}catch{return response({success:false,error:"Invalid request."},400);}
  if(!input||typeof input!=="object"||Array.isArray(input))return response({success:false,error:"Invalid request."},400);
  const body=input as Record<string,unknown>;
  const nonce=crypto.randomUUID();
  if(body.action==="issue"&&body.consent===true&&Object.keys(body).length===2){
   const token=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
   const tokenDigest=await digestHex(token),grantId=crypto.randomUUID(),expires=Math.min(now+7200000,ctx.until);
   if(expires<=now)return denied();
   const result=await env.DB.batch([
    env.DB.prepare("INSERT INTO tenant_support_grants(tenant_id,grant_id,token_digest,license_digest,scope,issued_by,issued_at_ms,expires_at_ms,change_id) SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM tenant_support_grants WHERE tenant_id=? AND license_digest=? AND revoked_at_ms IS NULL AND expires_at_ms>?)").bind(tenant,grantId,tokenDigest,ctx.licenseDigest,scope,actor.staffId,now,expires,nonce,tenant,ctx.licenseDigest,now),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'support.consent.issue','settings','support_grant',?,? WHERE EXISTS(SELECT 1 FROM tenant_support_grants WHERE tenant_id=? AND grant_id=? AND change_id=?)").bind(actor.staffId,grantId,JSON.stringify({scope,expires_at_ms:expires}),tenant,grantId,nonce)
   ]);
   if(result.length!==2||!result.every(r=>r.success&&Number(r.meta?.changes)===1))return response({success:false,error:"An active grant already exists."},409);
   // Show once. Never persist plaintext in a DB, URL, audit or browser storage.
   return response({success:true,grant:{grant_id:grantId,expires_at_ms:expires},token},201);
  }
  if(body.action==="revoke"&&Object.keys(body).length===2&&typeof body.grant_id==="string"&&/^[a-f0-9-]{36}$/.test(body.grant_id)){
   const id=body.grant_id;
   const result=await env.DB.batch([
    env.DB.prepare("UPDATE tenant_support_grants SET revoked_at_ms=?,change_id=? WHERE tenant_id=? AND grant_id=? AND revoked_at_ms IS NULL").bind(now,nonce,tenant,id),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,'support.consent.revoke','settings','support_grant',? WHERE EXISTS(SELECT 1 FROM tenant_support_grants WHERE tenant_id=? AND grant_id=? AND change_id=?)").bind(actor.staffId,id,tenant,id,nonce)
   ]);
   return result.length===2&&result.every(r=>r.success&&Number(r.meta?.changes)===1)?response({success:true}):response({success:false,error:"Grant unavailable."},409);
  }
  return response({success:false,error:"Explicit consent or revocation is required."},400);
 }catch{return response({success:false,error:"Support consent unavailable."},503);}
}
export async function handleSupportDiagnostics(env:SupportConsentEnv,request:Request){
 if(!configured(env,request))return response({success:false},404);
 const url=new URL(request.url),match=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("Authorization")??"");
 if(request.method!=="GET"||url.search||!match)return denied();
 const ctx=await licensed(env,request);if(!ctx)return denied();
 const now=Date.now(),digest=await digestHex(match[1]),nonce=crypto.randomUUID();
 try{
  const row=await env.DB.prepare("SELECT grant_id,issued_by,expires_at_ms FROM tenant_support_grants WHERE tenant_id=? AND token_digest=? AND license_digest=? AND scope=? AND revoked_at_ms IS NULL AND expires_at_ms>?").bind(ctx.tenantId,digest,ctx.licenseDigest,scope,now).first<Grant>();
  if(!row)return denied();
  // Bound the audit write rate, recheck expiry/revocation in the transaction.
  const result=await env.DB.batch([
   env.DB.prepare("UPDATE tenant_support_grants SET last_read_at_ms=?,change_id=? WHERE tenant_id=? AND grant_id=? AND token_digest=? AND license_digest=? AND revoked_at_ms IS NULL AND expires_at_ms>? AND (last_read_at_ms IS NULL OR last_read_at_ms<=?)").bind(now,nonce,ctx.tenantId,row.grant_id,digest,ctx.licenseDigest,now,now-60000),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,'support.diagnostics.read','settings','support_grant',? WHERE EXISTS(SELECT 1 FROM tenant_support_grants WHERE tenant_id=? AND grant_id=? AND change_id=?)").bind(row.issued_by,row.grant_id,ctx.tenantId,row.grant_id,nonce)
  ]);
  if(result.length!==2||!result.every(r=>r.success&&Number(r.meta?.changes)===1))return response({success:false,error:"Grant unavailable or rate limited."},429);
  // Do not return staff, customer, network, credentials, logs, SQL or host data.
  return response({success:true,scope,installation:"verified",database:"reachable",license:"active",checked_at:new Date(now).toISOString(),expires_at_ms:Math.min(row.expires_at_ms,ctx.until)});
 }catch{return response({success:false,error:"Diagnostics unavailable."},503);}
}

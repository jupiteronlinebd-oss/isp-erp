import {readPaymentPolicy,permitsGateway,permitsFeature} from "../lib/payment-tenant-policy.server";
import {encryptMerchant,decryptMerchant,type MerchantEnvelope} from "../lib/payment-merchant-vault.server";
import { useUiLanguage } from "../lib/use-ui-language";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {Form,Link,useActionData,useLoaderData} from "react-router";
import {useState} from "react";
import {getStaffSession,hasPermission,isSameOrigin,verifyPassword,type AuthEnv} from "../lib/auth.server";
import {SETTLEMENT_GATEWAYS,SETTLEMENT_GATEWAY_LABELS,type SettlementGateway,type SettlementMode} from "../lib/payment-settlement.constants";

const labels=SETTLEMENT_GATEWAY_LABELS;
const PAYBILL_PROVIDERS=["BKASH_PAYBILL","SSL_COMMERZ_PAYBILL","NAGAD_PAYBILL","ROCKET_PAYBILL","FOSTER_PAYMENT_PAYBILL","WALLETMIX_PAYBILL","BKASH_VFCP","SHURJOPAY_WEBHOOK","OTT_HUB"] as const;
// Configuration catalog only: a saved merchant is always an inactive draft until
// its provider-specific verification adapter passes the activation gate.
const CHECKOUT_PROVIDERS=["BKASH_TOKENIZED_CHECKOUT","NAGAD_CHECKOUT","ROCKET_CHECKOUT","UPAY_CHECKOUT","SHURJOPAY_CHECKOUT","AAMARPAY_CHECKOUT","BANGLA_QR"] as const;
const PROVIDERS:readonly string[]=[...SETTLEMENT_GATEWAYS,...PAYBILL_PROVIDERS,...CHECKOUT_PROVIDERS];
const LEGACY_PAYBILL_PATHS:Readonly<Record<string,readonly string[]>>={
 BKASH_PAYBILL:["/api/bkash-billquery","/api/bkash-billpayment"],
 NAGAD_PAYBILL:["/api/nagad-billquery","/api/nagad-billpayment"],
};
const response=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return response({success:false,error:"Staff login required"},401);
 if(!hasPermission(s,"payment.view")||(!hasPermission(s,"payments.settlement.view")&&!hasPermission(s,"payments.settlement.settings")))
  return response({success:false,error:"Settlement settings permission required"},403);
 const policy=await readPaymentPolicy(env);
 const allowedProviders=PROVIDERS.filter(p=>permitsGateway(policy,p));
 const modes=(await env.DB.prepare(
  "SELECT gateway,settlement_mode,updated_at FROM payment_gateway_settlement_modes ORDER BY gateway"
 ).all<{gateway:string;settlement_mode:string;updated_at:string}>()).results||[];
 const [branches,pops,scopes,merchants]=await Promise.all([env.DB.prepare("SELECT id,name,branch_code FROM branches WHERE status='active' ORDER BY name").all<{id:number;name:string;branch_code:string}>(),env.DB.prepare("SELECT id,name,branch_id FROM pops WHERE status='active' AND branch_id IS NOT NULL ORDER BY name").all<{id:number;name:string;branch_id:number}>(),env.DB.prepare("SELECT provider,branch_id,pop_id,portal,enabled FROM payment_gateway_scopes ORDER BY branch_id,pop_id").all<{provider:string;branch_id:number;pop_id:number|null;portal:string;enabled:number}>(),env.DB.prepare("SELECT id,provider,account_name,branch_id,pop_id,environment,status,created_at,activation_at_ms,expiry_at_ms FROM payment_merchant_accounts ORDER BY id DESC LIMIT 100").all<{id:number;provider:string;account_name:string;branch_id:number;pop_id:number|null;environment:string;status:string;created_at:string;activation_at_ms:number|null;expiry_at_ms:number|null}>()]);
 // Never expose unassigned branch/POP merchant metadata to a tenant-local admin.
 const assigned=s.role==="super_admin"?null:(await env.DB.prepare("SELECT branch_id,pop_id FROM staff_branch_scopes WHERE staff_id=?").bind(s.staffId).all<{branch_id:number;pop_id:number|null}>()).results||[];
 const allowed=(branch:number,pop:number|null)=>assigned===null||assigned.some(a=>a.branch_id===branch&&(a.pop_id===null||a.pop_id===pop));
 const visibleMerchants=(merchants.results||[]).filter(m=>allowed(m.branch_id,m.pop_id)&&permitsGateway(policy,m.provider));
 const evidence=visibleMerchants.length?(await env.DB.prepare("SELECT entity_id,MAX(created_at) AS verified_at FROM erp_audit_logs WHERE action='payments.merchant.connection_test' AND entity_type='merchant_account' AND json_valid(after_json) AND json_extract(after_json,'$.result')='grant_token_verified' GROUP BY entity_id").all<{entity_id:string;verified_at:string}>()).results||[]:[];
 const evidenceById=new Map(evidence.map(r=>[String(r.entity_id),r.verified_at]));
 // Receipt evidence is distinct from successful provider verification.
 const callbacks=visibleMerchants.length?(await env.DB.prepare("SELECT a.merchant_account_id,MAX(e.created_at) AS callback_at FROM payment_checkout_events e JOIN payment_checkout_attempts a ON a.id=e.attempt_id WHERE e.event_type IN ('callback_received','webhook_received','ipn_received') GROUP BY a.merchant_account_id").all<{merchant_account_id:number;callback_at:string}>()).results||[]:[];
 const callbackById=new Map(callbacks.map(r=>[r.merchant_account_id,r.callback_at]));

 return response({success:true,allowedProviders,modes:modes.filter(m=>permitsGateway(policy,m.gateway)),branches:(branches.results||[]).filter(b=>assigned===null||assigned.some(a=>a.branch_id===b.id)),pops:(pops.results||[]).filter(p=>allowed(p.branch_id,p.id)),scopes:(scopes.results||[]).filter(x=>allowed(x.branch_id,x.pop_id)&&permitsGateway(policy,x.provider)),merchants:visibleMerchants.map(m=>({...m,last_verification_at:evidenceById.get(String(m.id))||null,last_callback_at:callbackById.get(m.id)||null})),
  callbackOrigin:new URL(request.url).origin,
  credentialStorageReady:/^[0-9a-f]{64}$/i.test((env as AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string}).PAYMENT_CREDENTIAL_ENCRYPTION_KEY||""),
  canEdit:permitsFeature(policy,"configure_credentials")&&hasPermission(s,"payment.configure")&&hasPermission(s,"payments.settlement.settings")&&(s.role==="admin"||s.role==="super_admin"),
  note:"Auto applies only after server-to-server merchant verification; it never trusts a redirect or customer-entered TrxID."});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return response({success:false,error:"POST required"},405);
 if(!isSameOrigin(request))return response({success:false,error:"Same origin required"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return response({success:false,error:"Login required"},401);
 if(!hasPermission(s,"payment.configure")||!hasPermission(s,"payments.settlement.settings")||!["admin","super_admin"].includes(s.role))
  return response({success:false,error:"Admin settlement settings permission required"},403);
 const form=await request.formData();
 const intent=String(form.get("intent")||"settlement");
 const policy=await readPaymentPolicy(env);
 if(!permitsFeature(policy,"configure_credentials"))return response({success:false,error:"Central payment configuration permission required"},403);
 if(intent==="merchant"||intent==="scope"||intent==="settlement"){
  const provider=String(form.get(intent==="settlement"?"gateway":"provider")||"");
  if(!permitsGateway(policy,provider))return response({success:false,error:"Gateway denied by central policy"},403);
  if(form.get("environment")==="live"&&!permitsFeature(policy,"live_mode"))return response({success:false,error:"Live mode denied by central policy"},403);
  if(form.get("settlement_mode")==="auto"&&!permitsFeature(policy,"auto_settlement_renewal"))return response({success:false,error:"Auto settlement denied by central policy"},403);
 }

 if(intent==="merchant_reveal"){
  if(!hasPermission(s,"payment.reveal_secret"))return response({success:false,error:"Reveal permission required"},403);
  const id=Number(form.get("merchant_account_id")),password=String(form.get("admin_password")||"");
  if(!Number.isSafeInteger(id)||id<1||!password||password.length>256)return response({success:false,error:"Invalid reveal request"},400);
  const throttle="payments:reveal:"+s.staffId;
  try{
   const row=await env.DB.prepare("SELECT id,provider,account_name,branch_id,pop_id,environment,encrypted_credentials,encryption_iv FROM payment_merchant_accounts WHERE id=?").bind(id).first<MerchantEnvelope & {id:number}>();
   if(!row)return response({success:false,error:"Merchant account unavailable"},404);
  if(!permitsGateway(policy,row.provider)||(row.environment==="live"&&!permitsFeature(policy,"live_mode")))return response({success:false,error:"Merchant denied by central policy"},403);
   if(s.role!=="super_admin"&&!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id=?) LIMIT 1").bind(s.staffId,row.branch_id,row.pop_id).first())return response({success:false,error:"Branch/POP permission required"},403);
   const attempts=Number(await env.CACHE.get(throttle)||0);
   if(!Number.isFinite(attempts)||attempts>=6)return response({success:false,error:"Too many attempts"},429);
   const auth=await env.DB.prepare("SELECT a.password_hash,a.password_salt,a.iterations FROM staff_auth a JOIN staff s ON s.id=a.staff_id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE a.staff_id=? AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1").bind(s.staffId).first<{password_hash:string;password_salt:string;iterations:number}>();
   if(!auth||!await verifyPassword(password,auth.password_hash,auth.password_salt,auth.iterations)){
    await env.CACHE.put(throttle,String(attempts+1),{expirationTtl:900});
    await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.merchant.reveal_denied','payments','merchant_account',?,?)").bind(s.staffId,String(id),JSON.stringify({reason:"reauth_failed"})).run();
    return response({success:false,error:"Password verification failed"},401);
   }
   const key=(env as AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string}).PAYMENT_CREDENTIAL_ENCRYPTION_KEY;
   if(!key)return response({success:false,error:"Credential vault unavailable"},503);
   const values=await decryptMerchant(row,key);
   // Existing vault contract forbids returning plaintext.
   const masked=Object.fromEntries(Object.entries(values).filter(([k])=>k!=="verificationMode").map(([k,v])=>[k,v?"****"+(v.length>8?v.slice(-4):""):"Not configured"]));
   await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.merchant.masked_reveal','payments','merchant_account',?,?)").bind(s.staffId,String(id),JSON.stringify({provider:row.provider,environment:row.environment})).run();
   await env.CACHE.delete(throttle);
   return response({success:true,message:"Credential review authenticated. Full secrets remain server-only.",masked});
  }catch{return response({success:false,error:"Credential review unavailable"},503);}
 }
 if(intent==="merchant_check"){
  const id=Number(form.get("merchant_account_id"));
  if(!Number.isSafeInteger(id)||id<1)return response({success:false,error:"Invalid merchant account"},400);
  const row=await env.DB.prepare("SELECT id,provider,account_name,branch_id,pop_id,environment,status,api_base_url,encrypted_credentials,encryption_iv FROM payment_merchant_accounts WHERE id=?").bind(id).first<MerchantEnvelope & {id:number;status:string;api_base_url:string|null}>();
  if(!row)return response({success:false,error:"Merchant account unavailable"},404);
  if(!permitsGateway(policy,row.provider)||(row.environment==="live"&&!permitsFeature(policy,"live_mode")))return response({success:false,error:"Merchant denied by central policy"},403);
  if(s.role!=="super_admin"&&!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id=?) LIMIT 1").bind(s.staffId,row.branch_id,row.pop_id).first())return response({success:false,error:"Branch/POP permission required"},403);
  const runtime=context.cloudflare.env as AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string;BKASH_CHECKOUT_SANDBOX_GRANT_URL?:string;BKASH_CHECKOUT_LIVE_GRANT_URL?:string};
  try{
   if(!runtime.PAYMENT_CREDENTIAL_ENCRYPTION_KEY)return response({success:false,error:"Encryption secret unavailable"},503);
   const credentials=await decryptMerchant(row,runtime.PAYMENT_CREDENTIAL_ENCRYPTION_KEY);
   if(row.status==="disabled")return response({success:false,error:"Merchant account disabled"},409);
   if(!["bkash","BKASH_TOKENIZED_CHECKOUT"].includes(row.provider)){
    const paybill=["BKASH_PAYBILL","NAGAD_PAYBILL"].includes(row.provider);
    const nagad=["nagad","NAGAD_CHECKOUT"].includes(row.provider);
    const upay=row.provider==="UPAY_CHECKOUT";
    const ssl=row.provider==="sslcommerz";
    if(!paybill&&!nagad&&!upay&&!ssl)return response({success:false,error:"Provider connection adapter unavailable"},503);
    const required=paybill?["apiKey","authorizationToken","creditShortCode"]:nagad?["merchantId","merchantPrivateKey","gatewayPublicKey"]:ssl?["merchantId","storePassword"]:["merchantId","apiKey","apiSecret"];
    const auditReadiness=async(result:string)=>env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.merchant.connection_test','payments','merchant_account',?,?)").bind(s.staffId,String(id),JSON.stringify({provider:row.provider,environment:row.environment,result,activation:false})).run();
    if(required.some(k=>!credentials[k]?.trim())){await auditReadiness("missing_credentials");return response({success:false,error:"Required merchant credential fields are missing"},400);}
    if(nagad){
     // Validate standard PKCS#8 / SPKI key containers locally. This is not proof
     // of merchant ownership, the provider signing contract or connectivity.
     const pem=(value:string,label:string)=>{
      const begin="-----BEGIN "+label+"-----",end="-----END "+label+"-----";
      const clean=value.trim();
      if(!clean.startsWith(begin)||!clean.endsWith(end))throw Error("Unsupported RSA key container");
      return Uint8Array.from(atob(clean.slice(begin.length,-end.length).replace(/\s/g,"")),c=>c.charCodeAt(0));
     };
     try{
      const privateKey=await crypto.subtle.importKey("pkcs8",pem(credentials.merchantPrivateKey,"PRIVATE KEY"),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
      const publicKey=await crypto.subtle.importKey("spki",pem(credentials.gatewayPublicKey,"PUBLIC KEY"),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
      if((privateKey.algorithm as RsaKeyAlgorithm).modulusLength<2048||(publicKey.algorithm as RsaKeyAlgorithm).modulusLength<2048)throw Error("RSA key too short");
     }catch{await auditReadiness("invalid_rsa_key");return response({success:false,error:"RSA key format or size invalid; expected PKCS#8 private and SPKI public key, minimum 2048 bits"},400);}
    }
    await auditReadiness(paybill?"paybill_credentials_present":nagad?"rsa_key_format_valid":"credential_fields_present");
    return response({success:false,error:"Local credential readiness passed; remote provider verification is not configured. Live activation remains locked."},503);
   }
   const approved=row.environment==="sandbox"?runtime.BKASH_CHECKOUT_SANDBOX_GRANT_URL:row.environment==="live"?runtime.BKASH_CHECKOUT_LIVE_GRANT_URL:undefined;
   if(!approved||!row.api_base_url)return response({success:false,error:"Approved environment-specific bKash grant endpoint is not configured"},503);
   const endpoint=new URL(approved),base=new URL(row.api_base_url);
   if(endpoint.protocol!=="https:"||base.protocol!=="https:"||endpoint.origin!==base.origin||endpoint.username||endpoint.password||endpoint.port||endpoint.search||endpoint.hash||base.username||base.password||base.port||base.search||base.hash)return response({success:false,error:"Merchant API URL does not match the approved endpoint"},400);
   if(["apiKey","apiSecret","apiUsername","apiPassword"].some(k=>!credentials[k]?.trim()))return response({success:false,error:"Required bKash credentials are missing"},400);
   const result=await fetch(endpoint.toString(),{method:"POST",redirect:"error",signal:AbortSignal.timeout(30000),headers:{"Content-Type":"application/json",Accept:"application/json",username:credentials.apiUsername,password:credentials.apiPassword},body:JSON.stringify({app_key:credentials.apiKey,app_secret:credentials.apiSecret})});
   const body=await result.json() as {statusCode?:unknown;id_token?:unknown;expires_in?:unknown};
   if(!result.ok||body.statusCode!=="0000"||typeof body.id_token!=="string"||!body.id_token||!Number.isFinite(Number(body.expires_in))||Number(body.expires_in)<=0)return response({success:false,error:"bKash credential verification failed"},502);
   await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.merchant.connection_test','payments','merchant_account',?,?)").bind(s.staffId,String(id),JSON.stringify({provider:row.provider,environment:row.environment,result:"grant_token_verified",activation:false})).run();
   return response({success:true,message:"bKash grant token verified. No payment initiated. Live activation remains locked until checkout and settlement verification pass."});
  }catch{return response({success:false,error:"Merchant connection test unavailable; no payment or activation performed"},503);}
 }
 if(intent==="merchant_activate")return response({success:false,error:"Live activation requires verified provider checkout and settlement adapters"},409);
 if(intent==="merchant") {
  const provider=String(form.get("provider")||"");const accountName=String(form.get("account_name")||"").trim();const merchantId=String(form.get("merchant_id")||"").trim();
  const branch=Number(form.get("branch_id"));const rawPop=String(form.get("pop_id")||"");const pop=rawPop?Number(rawPop):null;
  const activationRaw=String(form.get("activation_date")||""),expiryRaw=String(form.get("expiry_date")||"");
  const parseDate=(v:string)=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(v))return NaN;const n=Date.parse(v+"T00:00:00Z");return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===v?n:NaN;};
  const activation=activationRaw?parseDate(activationRaw):null,expiry=expiryRaw?parseDate(expiryRaw):null;
  if((activation!==null&&!Number.isSafeInteger(activation))||(expiry!==null&&(!Number.isSafeInteger(expiry)||activation===null||expiry<=activation)))return response({success:false,error:"Invalid merchant validity dates"},400);
  const environment=String(form.get("environment")||"");const apiBase=String(form.get("api_base_url")||"").trim();
  const verificationMode=String(form.get("verification_mode")||"inquiry");
  if(!["callback","inquiry"].includes(verificationMode))return response({success:false,error:"Invalid verification preference"},400);
  const authorizationToken=String(form.get("authorization_token")||"");const creditShortCode=String(form.get("credit_short_code")||"");const apiKey=String(form.get("api_key")||"");const apiSecret=String(form.get("api_secret")||"");const apiUsername=String(form.get("api_username")||"");const apiPassword=String(form.get("api_password")||"");const merchantPrivateKey=String(form.get("merchant_private_key")||"");const gatewayPublicKey=String(form.get("gateway_public_key")||"");const storePassword=String(form.get("store_password")||"");
  if(!PROVIDERS.includes(provider)||!accountName||accountName.length>100||!merchantId||merchantId.length>150||!Number.isSafeInteger(branch)||branch<1||(pop!==null&&(!Number.isSafeInteger(pop)||pop<1))||!["sandbox","live"].includes(environment)||[authorizationToken,creditShortCode,apiKey,apiSecret,apiUsername,apiPassword,merchantPrivateKey,gatewayPublicKey,storePassword].some(v=>v.length>8192))return response({success:false,error:"Invalid merchant account fields"},400);
  if(apiBase.length>2048)return response({success:false,error:"API base URL is too long"},400);
  if(apiBase){try{const u=new URL(apiBase);if(u.protocol!=="https:"||u.username||u.password||u.hash||u.search||u.port||u.hostname==="localhost"||u.hostname.endsWith(".local")||u.hostname.endsWith(".internal")||/^(?:127|10|192\.168|169\.254)\./.test(u.hostname))return response({success:false,error:"Use a public HTTPS API base URL without credentials, query, or custom port"},400);}catch{return response({success:false,error:"Invalid HTTPS API base URL"},400);}}
  if(s.role!=="super_admin"&&!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id=?) LIMIT 1").bind(s.staffId,branch,pop).first())return response({success:false,error:"Branch/POP permission required"},403);
  if(!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return response({success:false,error:"Select an active Branch"},400);
  if(pop!==null&&!await env.DB.prepare("SELECT id FROM pops WHERE id=? AND branch_id=? AND status='active'").bind(pop,branch).first())return response({success:false,error:"POP must belong to selected Branch"},400);
  // Never permit account creation to enable live payments; provider adapters must be verified separately.
  const encryptionKey=(context.cloudflare.env as AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string}).PAYMENT_CREDENTIAL_ENCRYPTION_KEY;
  if(!encryptionKey||!/^[0-9a-f]{64}$/i.test(encryptionKey))return response({success:false,error:"Server encryption secret is not configured. No credentials saved."},503);
  try{
   const encrypted=await encryptMerchant({merchantId,apiKey,apiSecret,apiUsername,apiPassword,merchantPrivateKey,gatewayPublicKey,storePassword,authorizationToken,creditShortCode,verificationMode},encryptionKey,[provider,branch,pop,environment,accountName]);
   const result=await env.DB.prepare("INSERT INTO payment_merchant_accounts(provider,account_name,branch_id,pop_id,environment,merchant_id,api_base_url,encrypted_credentials,encryption_iv,updated_by,activation_at_ms,expiry_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(provider,accountName,branch,pop,environment,"[encrypted]",apiBase||null,encrypted.encrypted_credentials,encrypted.encryption_iv,s.staffId,activation,expiry).run();
   await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.merchant.created','payments','merchant_account',?,?)").bind(s.staffId,String(result.meta?.last_row_id||""),JSON.stringify({provider,account_name:accountName,branch_id:branch,pop_id:pop,environment,status:"draft"})).run();
   return response({success:true,message:"Encrypted merchant account saved as inactive draft. Existing live payment flows unchanged."});
  }catch{return response({success:false,error:"Merchant account could not be saved"},500);}
 }
 if(intent==="scope"){
  const provider=String(form.get("provider")||"");const branch=Number(form.get("branch_id"));const rawPop=String(form.get("pop_id")||"");const pop=rawPop?Number(rawPop):null;
  const portal=String(form.get("portal")||"");const enabled=String(form.get("enabled"))==="1"?1:0;
  if(!PROVIDERS.includes(provider)||!Number.isSafeInteger(branch)||branch<=0||(pop!==null&&(!Number.isSafeInteger(pop)||pop<=0))||!["customer","pop","reseller","admin"].includes(portal))return response({success:false,error:"Invalid provider or Branch/POP selection"},400);
  if(s.role!=="super_admin"&&!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id=?) LIMIT 1").bind(s.staffId,branch,pop).first())return response({success:false,error:"Branch/POP permission required"},403);
  if(!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return response({success:false,error:"Active Branch required"},400);
  if(pop!==null&&!await env.DB.prepare("SELECT id FROM pops WHERE id=? AND branch_id=? AND status='active'").bind(pop,branch).first())return response({success:false,error:"POP does not belong to selected Branch"},400);
  const existing=await env.DB.prepare("SELECT id,enabled FROM payment_gateway_scopes WHERE provider=? AND branch_id=? AND pop_id IS ? AND portal=?").bind(provider,branch,pop,portal).first<{id:number;enabled:number}>();
  if(existing?.enabled===enabled)return response({success:true,message:"No change"});
  const statement=existing?env.DB.prepare("UPDATE payment_gateway_scopes SET enabled=?,updated_by=?,updated_at=datetime('now') WHERE id=?").bind(enabled,s.staffId,existing.id):env.DB.prepare("INSERT INTO payment_gateway_scopes(provider,branch_id,pop_id,portal,enabled,updated_by) VALUES(?,?,?,?,?,?)").bind(provider,branch,pop,portal,enabled,s.staffId);
  await env.DB.batch([statement,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(? ,'payments.gateway.scope_changed','payments','gateway_scope',?,?,?)").bind(s.staffId,provider,JSON.stringify(existing||{}),JSON.stringify({provider,branch_id:branch,pop_id:pop,portal,enabled}))]);
  return response({success:true,message:"Branch/POP gateway visibility preference saved (not live payment activation)"});
 }
 const gateway=String(form.get("gateway")||"") as SettlementGateway;
 const mode=String(form.get("settlement_mode")||"") as SettlementMode;
 if(!SETTLEMENT_GATEWAYS.includes(gateway)||!["auto","manual"].includes(mode))
  return response({success:false,error:"Invalid gateway/mode"},400);
 const old=await env.DB.prepare("SELECT settlement_mode FROM payment_gateway_settlement_modes WHERE gateway=?")
  .bind(gateway).first<{settlement_mode:string}>();
 if(old?.settlement_mode===mode)return response({success:true,message:"No change"});
 await env.DB.batch([
  env.DB.prepare("INSERT INTO payment_gateway_settlement_modes(gateway,settlement_mode,updated_by) VALUES(?,?,?) "+
    "ON CONFLICT(gateway) DO UPDATE SET settlement_mode=excluded.settlement_mode,updated_by=excluded.updated_by,updated_at=datetime('now')")
   .bind(gateway,mode,s.staffId),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'payments.settlement.mode_changed','payments','gateway',?,?,?)")
   .bind(s.staffId,gateway,JSON.stringify({mode:old?.settlement_mode||"manual"}),JSON.stringify({mode}))
 ]);
 return response({success:true,message:labels[gateway]+" set to "+(mode==="auto"?"Auto Settlement":"Manual Settlement")});
}
export default function PaymentSettings(){
  const { t } = useUiLanguage();
 const [activeTab,setActiveTab]=useState<"gateways"|"paybill"|"webhooks">("gateways");
 const [selectedPaybill,setSelectedPaybill]=useState("NAGAD_PAYBILL");
 const paybillProviders=PAYBILL_PROVIDERS;
 const [scopeBranch,setScopeBranch]=useState("");
 const [merchantBranch,setMerchantBranch]=useState("");
 const [merchantProvider,setMerchantProvider]=useState<string>("bkash");
 const [scopeProvider,setScopeProvider]=useState<string>("bkash");
 const [copyNotice,setCopyNotice]=useState("");
 const [category,setCategory]=useState("All");
 const [filterBranch,setFilterBranch]=useState("");
 const [filterPop,setFilterPop]=useState("");
 const [drawer,setDrawer]=useState(false);
 const cards=[
 {id:"bkash",name:"bKash",category:"Mobile Banking"},
 {id:"BKASH_PAYBILL",name:"bKash PayBill",category:"PayBill"},
 {id:"nagad",name:"Nagad",category:"Mobile Banking"},
 {id:"NAGAD_PAYBILL",name:"Nagad PayBill",category:"PayBill"},
 {id:"UPAY_CHECKOUT",name:"upay",category:"Mobile Banking"},
 {id:"sslcommerz",name:"SSLCommerz",category:"Cards & International"},
 {id:"rocket",name:"Rocket",category:"Mobile Banking"},
 {id:"SHURJOPAY_WEBHOOK",name:"shurjoPay Webhook",category:"Webhook"}
 ];

 const data=useLoaderData<typeof loader>() as {success:boolean;allowedProviders:string[];branches:Array<{id:number;name:string;branch_code:string}>;pops:Array<{id:number;name:string;branch_id:number}>;scopes:Array<{provider:string;branch_id:number;pop_id:number|null;portal:string;enabled:number}>;merchants:Array<{id:number;provider:string;account_name:string;branch_id:number;pop_id:number|null;environment:string;status:string;created_at:string;activation_at_ms:number|null;expiry_at_ms:number|null;last_verification_at?:string|null;last_callback_at?:string|null}>;modes:Array<{gateway:string;settlement_mode:string;updated_at:string}>;canEdit:boolean;credentialStorageReady:boolean;callbackOrigin:string;error?:string;note:string};
 const actionData=useActionData<typeof action>() as {success?:boolean;message?:string;error?:string;masked?:Record<string,string>}|undefined;
 if(!data.success)return <p role="alert">{data.error}</p>;
 return <main style={{maxWidth:1050,margin:"0 auto",color:"#192a3d"}}>
  <header style={{marginBottom:18}}>
   <p style={{fontSize:12,color:"#64748b"}}>{t("Settings / Payment Gateways")}</p>
   <h1 style={{fontSize:25,margin:"6px 0"}}>{t("Payment Gateways")}</h1>
   <p style={{fontSize:13,color:"#64748b"}}>{data.note}</p>
   <Link to="/billing/payment-settlements" style={{color:"#0c7666",fontWeight:700}}>{t("View Payment Settlements")}</Link>
  </header>
  <section aria-label="Provider cards" style={{marginBottom:20}}>
   <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"end",marginBottom:14}}>
    <label>Branch<select value={filterBranch} onChange={e=>{setFilterBranch(e.target.value);setFilterPop("");}} style={{display:"block",padding:10}}><option value="">All branches</option>{data.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
    <label>POP<select value={filterPop} onChange={e=>setFilterPop(e.target.value)} style={{display:"block",padding:10}}><option value="">All POPs</option>{data.pops.filter(p=>!filterBranch||String(p.branch_id)===filterBranch).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   </div>
   <div style={{display:"flex",flexWrap:"wrap",gap:8,marginBottom:12}}>{["All","Mobile Banking","PayBill","Cards & International","Webhook"].map(c=><button key={c} type="button" aria-pressed={category===c} onClick={()=>setCategory(c)} style={{padding:"8px 12px",borderRadius:20,border:"1px solid #cbd5e1",background:category===c?"#0088CC":"#fff",color:category===c?"#fff":"#1E293B"}}>{c}</button>)}</div>
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:12}}>{cards.filter(c=>data.allowedProviders.includes(c.id)&&(category==="All"||c.category===category)).map(c=>{
    const rows=data.merchants.filter(m=>m.provider===c.id&&(!filterBranch||String(m.branch_id)===filterBranch)&&(!filterPop||String(m.pop_id)===filterPop));
    const scopes=data.scopes.filter(x=>x.provider===c.id&&(!filterBranch||String(x.branch_id)===filterBranch)&&(!filterPop||String(x.pop_id)===filterPop));
    return <article key={c.id} style={{border:"1px solid #cbd5e1",borderRadius:12,padding:16,background:"#fff"}}>
     <h3 style={{margin:"0 0 8px",color:"#0088CC"}}>{c.name}</h3><small>{c.category}</small>
     <p>{rows.length?rows.map(m=>m.environment.toUpperCase()+" · "+m.status).join(", "):"SANDBOX · Not configured"}</p>
     {rows.map(m=><p key={m.id} style={{fontSize:12}}>{m.account_name}: {m.activation_at_ms===null?"Activation not set":m.activation_at_ms>Date.now()?"Scheduled":"Started"} · {m.expiry_at_ms!==null&&m.expiry_at_ms<=Date.now()?"Expired":m.expiry_at_ms===null?"No expiry":"Expires "+new Date(m.expiry_at_ms).toISOString().slice(0,10)}<br/>Activation: {m.activation_at_ms===null?"Not set":new Date(m.activation_at_ms).toISOString().slice(0,10)} (UTC)</p>)}<p>Portal visibility: {scopes.some(x=>x.enabled===1)?"Enabled":"Disabled"}</p>
     <p style={{fontSize:12}}>Last callback: {rows.some(m=>m.last_callback_at)?"Received · "+rows.map(m=>m.last_callback_at).filter(Boolean).sort().at(-1):"Not Verified"}<br/>Last verification: {rows.some(m=>m.last_verification_at)?rows.map(m=>m.last_verification_at).filter(Boolean).sort().at(-1):"Not Verified"}</p>
     <button type="button" onClick={()=>{setMerchantProvider(c.id);setScopeProvider(c.id);setMerchantBranch(filterBranch);setScopeBranch(filterBranch);setDrawer(true);}} style={{background:"#0088CC",color:"#fff",padding:"9px 14px",border:0,borderRadius:8}}>Configure →</button>
    </article>
   })}</div>
  </section>
  <section aria-label="Merchant integration readiness" style={{background:"#f8fafc",border:"1px solid #cbd5e1",borderRadius:10,padding:12,marginBottom:14}}>
   <strong>Merchant API setup readiness</strong>
   <p style={{fontSize:12,margin:"7px 0"}}>Encrypted credential storage: {data.credentialStorageReady?"Configured":"Cloudflare secret PAYMENT_CREDENTIAL_ENCRYPTION_KEY is missing or invalid"}. Saved merchant accounts: {data.merchants.length}. All newly saved accounts remain inactive drafts.</p>
   <p style={{fontSize:12,margin:0,color:"#92400e"}}>Connection testing is available for saved bKash checkout credentials with an approved server endpoint. PayBill and Nagad credential checks do not prove provider connectivity. Live activation remains locked until provider checkout and settlement verification pass.</p>
  </section>
  {actionData?.message&&<p role="status" style={{color:"#166534"}}>{actionData.message}</p>}
  {actionData?.masked&&<section aria-label="Masked credentials">{Object.entries(actionData.masked).map(([k,v])=><p key={k}>{k}: {v}</p>)}</section>}
  {actionData?.error&&<p role="alert" style={{color:"#b42318"}}>{actionData.error}</p>}
  <nav aria-label="Payment gateway settings" style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:16}}>{([{id:"gateways",label:"Gateway Settings"},{id:"paybill",label:"PayBill"},{id:"webhooks",label:"Webhook & API"}] as const).map(tab=><button key={tab.id} type="button" onClick={()=>setActiveTab(tab.id)} aria-pressed={activeTab===tab.id} style={{border:"1px solid #cbd5e1",borderRadius:8,padding:"10px 14px",background:activeTab===tab.id?"#1e3a5f":"#fff",color:activeTab===tab.id?"#fff":"#1e293b",fontWeight:700}}>{tab.label}</button>)}</nav>
  {activeTab==="paybill"&&<section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><h2 style={{marginTop:0}}>PayBill Provider Settings</h2><label htmlFor="paybill-provider" style={{display:"block",fontWeight:700,marginBottom:8}}>Select PayBill Provider</label><select id="paybill-provider" value={selectedPaybill} onChange={e=>{setSelectedPaybill(e.target.value);setMerchantProvider(e.target.value);setScopeProvider(e.target.value);}} style={{width:"100%",maxWidth:480,padding:12,border:"1px solid #cbd5e1",borderRadius:8}}>{paybillProviders.filter(p=>data.allowedProviders.includes(p)).map(provider=><option key={provider} value={provider}>{provider}</option>)}</select><h3>{selectedPaybill}</h3>{LEGACY_PAYBILL_PATHS[selectedPaybill]?.map(path=><div key={path} style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",marginBottom:8}}><code style={{overflowWrap:"anywhere"}}>{data.callbackOrigin+path}</code><button type="button" onClick={()=>{void navigator.clipboard.writeText(data.callbackOrigin+path).then(()=>setCopyNotice("URL copied")).catch(()=>setCopyNotice("Copy failed; select the URL manually"));}}>Copy URL</button></div>)}<p style={{fontSize:12}}>These are owner-confirmed legacy path references, not active callback registrations. Full callback URLs must use the verified tenant payment domain.</p><p role="status">{copyNotice}</p><button type="button" onClick={()=>{setMerchantProvider(selectedPaybill);setScopeProvider(selectedPaybill);setDrawer(true);}}>Configure encrypted credentials</button><p role="status" style={{color:"#92400e"}}>Draft setup only. The URL uses the current ERP origin; confirm the tenant payment domain before registration. Callback authentication alone does not authorize settlement.</p></section>}
  {activeTab==="webhooks"&&<section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><h2 style={{marginTop:0}}>Webhook & REST API</h2><p>Existing webhook URLs and secrets are preserved. New provider endpoints, signatures, callback verification and sandbox/live credentials must be verified with official merchant documentation before activation.</p><p style={{color:"#92400e"}}>Live gateway configuration is locked until provider verification is complete.</p></section>}
  {activeTab==="gateways"&&<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(280px,1fr))",gap:12}}>
   {SETTLEMENT_GATEWAYS.filter(g=>data.allowedProviders.includes(g)).map(gateway=>{
    const row=data.modes.find(x=>x.gateway===gateway);
    return <section key={gateway} style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:17}}>
     <h2 style={{fontSize:17,margin:"0 0 12px"}}>{labels[gateway]}</h2>
     <Form method="post" style={{display:"grid",gap:9}}>
      <input type="hidden" name="gateway" value={gateway}/>
      <label style={{fontSize:12,fontWeight:700}}>{t("Settlement Mode")}
       <select name="settlement_mode" key={row?.settlement_mode||"manual"} defaultValue={row?.settlement_mode==="auto"?"auto":"manual"}
        disabled={!data.canEdit} style={{display:"block",width:"100%",padding:10,marginTop:5,border:"1px solid #cbd5e1",borderRadius:8}}>
        <option value="manual">{t("Manual Settlement")}</option><option value="auto">{t("Auto Settlement")}</option>
       </select>
      </label>
      <button type="submit" disabled={!data.canEdit} style={{background:"#1e3a5f",color:"#fff",padding:10,border:0,borderRadius:8,opacity:data.canEdit?1:.4}}>{t("Save Mode")}</button>
     </Form>
     <small style={{color:"#64748b"}}>{t("Default: Manual. No existing webhook URL or merchant secret is modified.")}</small>
    </section>;
   })}
  </div>}
  {drawer&&<div role="presentation" style={{position:"fixed",inset:0,zIndex:1000,background:"rgba(15,23,42,.45)"}} onClick={()=>setDrawer(false)}><aside role="dialog" aria-modal="true" aria-label="Merchant configuration" style={{position:"absolute",right:0,top:0,bottom:0,width:"min(100%,600px)",overflowY:"auto",background:"#F4F7FA",padding:16,boxSizing:"border-box"}} onClick={e=>e.stopPropagation()}><button type="button" onClick={()=>setDrawer(false)} style={{padding:10}}>Close configuration ×</button>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,marginTop:16}}><h2 id="merchant-accounts">Merchant API Accounts</h2><p>Save encrypted merchant credentials as inactive drafts. Existing live webhooks are never changed. Server requires PAYMENT_CREDENTIAL_ENCRYPTION_KEY (64 hex characters).</p><Form method="post" style={{display:"grid",gap:10,maxWidth:560}}><input type="hidden" name="intent" value="merchant"/><label>Gateway / PayBill Provider<select name="provider" required value={merchantProvider} onChange={e=>setMerchantProvider(e.target.value)} style={{display:"block",width:"100%",padding:10}}>{data.allowedProviders.map(p=><option key={p} value={p}>{p}</option>)}</select></label><label>Account Name<input name="account_name" required maxLength={100} autoComplete="off" style={{display:"block",width:"100%",padding:10}}/></label><label>Branch<select name="branch_id" required value={merchantBranch} onChange={e=>setMerchantBranch(e.target.value)} style={{display:"block",width:"100%",padding:10}}><option value="">Select Branch</option>{data.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label><label>POP<select name="pop_id" key={merchantBranch} style={{display:"block",width:"100%",padding:10}}><option value="">Whole Branch</option>{data.pops.filter(p=>String(p.branch_id)===merchantBranch).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>Activation date (UTC)<input type="date" name="activation_date"/></label><label>Expiry date (exclusive UTC)<input type="date" name="expiry_date"/></label><label>Environment<select name="environment" style={{display:"block",width:"100%",padding:10}}><option value="sandbox">Sandbox</option><option value="live">Live (draft only)</option></select></label>{["BKASH_PAYBILL","NAGAD_PAYBILL"].includes(merchantProvider)&&<label>Verification Mode (draft preference)<select name="verification_mode" defaultValue="inquiry" style={{display:"block",width:"100%",padding:10}}><option value="callback">Mode A: Callback Token + ShortCode (authentication only)</option><option value="inquiry">Mode B: Provider Inquiry API</option></select><small>Live settlement requires independent verification regardless of this preference.</small></label>}{([{name:"merchant_id",label:"Merchant ID",required:true},{name:"api_base_url",label:"HTTPS API Base URL"},{name:"api_username",label:"API Username"},{name:"api_password",label:"API Password",secret:true},{name:"api_key",label:"API Key",secret:true},{name:"api_secret",label:"API Secret",secret:true},{name:"authorization_token",label:"Authorization Token",secret:true},{name:"credit_short_code",label:"Credit Short Code",secret:true}] as const).map(field=><label key={field.name}>{field.label}<input name={field.name} type={"secret" in field&&field.secret?"password":"text"} required={"required" in field&&field.required} maxLength={field.name==="api_base_url"?1000:field.name==="merchant_id"?150:4096} autoComplete="off" style={{display:"block",width:"100%",padding:10}}/></label>)}{merchantProvider==="nagad"||merchantProvider==="NAGAD_PAYBILL"||merchantProvider==="NAGAD_CHECKOUT"?<><label>Merchant Private Key (PEM)<input name="merchant_private_key" type="password" autoComplete="new-password" placeholder="Paste private key (hidden)" style={{display:"block",width:"100%",padding:10}}/></label><label>Nagad Gateway Public Key (PEM)<input name="gateway_public_key" type="password" autoComplete="new-password" placeholder="Paste public key (hidden)" style={{display:"block",width:"100%",padding:10}}/></label><p>Confirm Nagad merchant signing algorithm, callbacks and IP whitelist with official onboarding documents before activation.</p></>:null}{merchantProvider==="sslcommerz"||merchantProvider==="SSL_COMMERZ_PAYBILL"?<label>Store Password<input name="store_password" type="password" autoComplete="off" style={{display:"block",width:"100%",padding:10}}/></label>:null}{merchantProvider==="bkash"||merchantProvider==="BKASH_PAYBILL"||merchantProvider==="BKASH_TOKENIZED_CHECKOUT"?<p>bKash tokenized checkout requires the approved merchant App Key, App Secret, Username and Password. Verification is required before activation.</p>:null}<button type="submit" disabled={!data.canEdit||!merchantBranch} style={{padding:12,background:"#1e3a5f",color:"white",border:0,borderRadius:8}}>Save Encrypted Draft</button></Form><h3>Saved Merchant Accounts</h3>{data.merchants.map(m=><div key={m.id} style={{fontSize:13,borderBottom:"1px solid #e2e8f0",padding:8}}><p>{m.account_name} — {m.provider} — {m.environment} — {m.status} (Branch {m.branch_id}{m.pop_id?", POP "+m.pop_id:""})</p><Form method="post"><input type="hidden" name="intent" value="merchant_check"/><input type="hidden" name="merchant_account_id" value={m.id}/><button type="submit" disabled={!data.canEdit||m.status==="disabled"}>{["bkash","BKASH_TOKENIZED_CHECKOUT"].includes(m.provider)?"Test Connection":"Test Connection / Readiness"}</button> <button type="button" disabled title="Provider checkout and settlement verification required">Activate Live</button></Form><Form method="post"><input type="hidden" name="intent" value="merchant_reveal"/><input type="hidden" name="merchant_account_id" value={m.id}/><label>Admin password<input name="admin_password" type="password" required maxLength={256} autoComplete="current-password"/></label><button type="submit" disabled={!data.canEdit}>Review masked credentials</button></Form></div>)}</section>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,marginTop:16}}><h2>Branch / POP Gateway Selection</h2><p style={{fontSize:13,color:"#64748b"}}>Configure provider visibility by Branch, POP and portal. This does not enable payment processing or change merchant credentials.</p><Form method="post" style={{display:"grid",gap:10,maxWidth:560}}><input type="hidden" name="intent" value="scope"/><label>Provider<select name="provider" required value={scopeProvider} onChange={e=>setScopeProvider(e.target.value)} style={{display:"block",width:"100%",padding:10}}>{data.allowedProviders.map(p=><option key={p} value={p}>{p}</option>)}</select></label><label>Branch<select name="branch_id" required value={scopeBranch} onChange={e=>setScopeBranch(e.target.value)} style={{display:"block",width:"100%",padding:10}}><option value="">Select Branch</option>{data.branches.map(b=><option key={b.id} value={b.id}>{b.branch_code} — {b.name}</option>)}</select></label><label>POP<select name="pop_id" style={{display:"block",width:"100%",padding:10}} key={scopeBranch}><option value="">Whole Branch (all POPs)</option>{data.pops.filter(p=>String(p.branch_id)===scopeBranch).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>Portal<select name="portal" style={{display:"block",width:"100%",padding:10}}><option value="customer">Customer Portal</option><option value="pop">POP Portal</option><option value="reseller">Reseller Portal</option><option value="admin">Admin Portal</option></select></label><label><input type="checkbox" name="enabled" value="1" disabled={!data.canEdit}/> Enable selected portal (POP / Reseller / Customer visibility only)</label><button type="submit" disabled={!data.canEdit||!scopeBranch} style={{padding:12,background:"#1e3a5f",color:"#fff",border:0,borderRadius:8,opacity:data.canEdit?1:.5}}>Save Branch / POP Selection</button></Form><h3>Saved Selections</h3><div style={{overflowX:"auto"}}><table style={{width:"100%",fontSize:12}}><thead><tr>{["Provider","Branch","POP","Portal","Visibility"].map(x=><th key={x} style={{textAlign:"left",padding:7}}>{x}</th>)}</tr></thead><tbody>{data.scopes.map((x,i)=><tr key={i}><td>{x.provider}</td><td>{data.branches.find(b=>b.id===x.branch_id)?.name||x.branch_id}</td><td>{data.pops.find(p=>p.id===x.pop_id)?.name||"Whole Branch"}</td><td>{x.portal}</td><td>{x.enabled?"Enabled":"Disabled"}</td></tr>)}</tbody></table></div></section>
  </aside></div>}
  <p style={{fontSize:12,color:"#854d0e",marginTop:15}}>Security: Setting Auto does not enable a gateway. bKash/Nagad/Rocket/SSLCommerz need a verified merchant callback adapter before a payment may be auto-settled. Manual cash receipts still require independent approval; no automatic PPPoE ON command is issued.</p>
 </main>;
}

import {readPublicBillSettings,savePublicBillSettings,type PublicBillEnv} from "../lib/public-bill-lookup.server";
import { noPopLabels, readPopDisplayLabels, validPopDisplayLabel } from "../lib/pop-display-labels.server";
import {readPopRules,type PopRules} from "../lib/pop-finance.server";
import { useUiLanguage } from "../lib/use-ui-language";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {Form,Link,useActionData,useLoaderData} from "react-router";
import {useState} from "react";
import {getStaffSession,hasPermission,isSameOrigin,verifyPassword,type AuthEnv} from "../lib/auth.server";
import {SETTLEMENT_GATEWAYS,SETTLEMENT_GATEWAY_LABELS,type SettlementGateway,type SettlementMode} from "../lib/payment-settlement.constants";

import {sealGatewayCredentials,readGatewayTenant,reserveGatewayStepUp,type GatewayCredentialScope} from "../../workers/lib/gateway-credential-vault";
import {BILLER_PROVIDERS,BANGLA_QR_PROVIDERS,buildBanglaQr,validateBillerMapping} from "../../workers/lib/universal-biller.mjs";

const labels=SETTLEMENT_GATEWAY_LABELS;
const PAYBILL_PROVIDERS=[...new Set([...BILLER_PROVIDERS,"FOSTER_PAYMENT_PAYBILL","WALLETMIX_PAYBILL","BKASH_VFCP","SHURJOPAY_WEBHOOK","OTT_HUB",...BANGLA_QR_PROVIDERS])];
const PROVIDERS=[...SETTLEMENT_GATEWAYS,...PAYBILL_PROVIDERS];
const MERCHANT_PROVIDERS=[...PROVIDERS,"shurjopay","stripe","paypal","razorpay","mfs_sms_bkash","mfs_sms_nagad","mfs_sms_rocket","mfs_sms_upay"] as const;
const response=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return response({success:false,error:"Staff login required"},401);
 if(!hasPermission(s,"payments.settlement.view")&&!hasPermission(s,"payments.settlement.settings"))
  return response({success:false,error:"Settlement settings permission required"},403);
 const modes=(await env.DB.prepare(
  "SELECT gateway,settlement_mode,updated_at FROM payment_gateway_settlement_modes ORDER BY gateway"
 ).all<{gateway:string;settlement_mode:string;updated_at:string}>()).results||[];
 const [branches,pops,scopes,merchants]=await Promise.all([env.DB.prepare("SELECT id,name,branch_code FROM branches WHERE status='active' ORDER BY name").all<{id:number;name:string;branch_code:string}>(),env.DB.prepare("SELECT id,name,branch_id FROM pops WHERE status='active' AND branch_id IS NOT NULL ORDER BY name").all<{id:number;name:string;branch_id:number}>(),env.DB.prepare("SELECT provider,branch_id,pop_id,portal,enabled FROM payment_gateway_scopes ORDER BY branch_id,pop_id").all<{provider:string;branch_id:number;pop_id:number|null;portal:string;enabled:number}>(),env.DB.prepare("SELECT id,provider,account_name,branch_id,pop_id,environment,status,created_at FROM payment_merchant_accounts a WHERE EXISTS(SELECT 1 FROM staff st WHERE st.is_active=1 AND COALESCE((SELECT c.login_enabled FROM hrm_staff_account_controls c WHERE c.staff_id=st.id),1)=1 AND ((?=1 AND st.role='super_admin') OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=st.id AND sc.branch_id=a.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=a.pop_id))) AND st.id=?) ORDER BY id DESC LIMIT 100").bind(s.role==="super_admin"?1:0,s.staffId).all<{id:number;provider:string;account_name:string;branch_id:number;pop_id:number|null;environment:string;status:string;created_at:string}>()]);
 const [popRules,popLabels]=await Promise.all([readPopRules(env.DB).catch(()=>null),readPopDisplayLabels(env.DB).catch(()=>noPopLabels)]);
 const billPortal=await readPublicBillSettings(env as PublicBillEnv,request);
 return response({success:true,billPortal,popRules,popLabels:{pop_label:popLabels.pop,master_pop_label:popLabels.master,sub_pop_label:popLabels.sub},modes,branches:branches.results||[],pops:pops.results||[],scopes:scopes.results||[],merchants:merchants.results||[],
  credentialStorageReady:/^[0-9a-f]{64}$/i.test((env as AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string}).PAYMENT_CREDENTIAL_ENCRYPTION_KEY||""),
  canEdit:hasPermission(s,"payments.settlement.settings")&&(s.role==="admin"||s.role==="super_admin"),
  note:"Auto applies only after server-to-server merchant verification; it never trusts a redirect or customer-entered TrxID."});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return response({success:false,error:"POST required"},405);
 if(!isSameOrigin(request))return response({success:false,error:"Same origin required"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return response({success:false,error:"Login required"},401);
 if(!hasPermission(s,"payments.settlement.settings")||!["admin","super_admin"].includes(s.role))
  return response({success:false,error:"Admin settlement settings permission required"},403);
 const form=await request.formData();
 const intent=String(form.get("intent")||"settlement");
 if(intent==="public_bill_portal"){
  try{
   const result=await savePublicBillSettings(env as PublicBillEnv,request,form,s.staffId);
   return result.ok?response({success:true,message:"Bill lookup settings saved. Online checkout and router changes are not activated by this form."}):
    response({success:false,error:result.error},result.status);
  }catch{return response({success:false,error:"Portal configuration unavailable. Existing settings were not changed."},503);}
 }
 if(intent==="pop_rules"){
  const mode=String(form.get("pop_mode")||""),cadence=String(form.get("pop_cadence")||"");
  const hold=String(form.get("pop_hold_percent")||"");const holdBps=Math.round(Number(hold)*100);
  const names=["pop_label","master_pop_label","sub_pop_label"] as const;
  const values=names.map(key=>String(form.get(key)||"").trim());
  if(!["disabled","instant","scheduled","manual"].includes(mode)||!["daily","weekly","monthly"].includes(cadence)||
   !/^\d{1,3}(?:\.\d{1,2})?$/.test(hold)||holdBps>10000||values.some(v=>v!==""&&!validPopDisplayLabel(v)))
   return response({success:false,error:"Enter valid mode, cadence, hold percent (0–100) and labels (up to 40 characters)."},400);
  const previous=await readPopRules(env.DB).catch(()=>null);
  if(!previous)return response({success:false,error:"POP finance migration not available."},503);
  await env.DB.batch([
   env.DB.prepare(`UPDATE pop_settlement_rules SET enabled_at=CASE WHEN ?='disabled' THEN NULL WHEN mode='disabled' THEN datetime('now') ELSE enabled_at END,
    mode=?,cadence=?,hold_bps=?,updated_by=?,updated_at=datetime('now') WHERE id=1`).bind(mode,mode,cadence,holdBps,s.staffId),
   ...names.map((key,i)=>env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(key,values[i])),
   env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
    VALUES(?,'pop.settlement.rules','pop','settings','1',?,?)`).bind(s.staffId,JSON.stringify(previous),JSON.stringify({mode,cadence,holdBps,labels:values})),
  ]);
  return response({success:true,message:"POP settlement rules saved. No payment was moved or sent."});
 }
 if(intent==="merchant") {
  const provider=String(form.get("provider")||"");const accountName=String(form.get("account_name")||"").trim();const merchantId=String(form.get("merchant_id")||"").trim();
  const branch=Number(form.get("branch_id"));const rawPop=String(form.get("pop_id")||"");const pop=rawPop?Number(rawPop):null;
  const environment=String(form.get("environment")||"");const apiBase=String(form.get("api_base_url")||"").trim();
  const apiKey=String(form.get("api_key")||"");const apiSecret=String(form.get("api_secret")||"");const apiUsername=String(form.get("api_username")||"");const apiPassword=String(form.get("api_password")||"");const merchantPrivateKey=String(form.get("merchant_private_key")||"");const gatewayPublicKey=String(form.get("gateway_public_key")||"");const storePassword=String(form.get("store_password")||"");const ipnSecret=String(form.get("ipn_secret")||"");
  if(!(MERCHANT_PROVIDERS as readonly string[]).includes(provider)||!accountName||accountName.length>100||!merchantId||merchantId.length>150||!Number.isSafeInteger(branch)||branch<1||(pop!==null&&(!Number.isSafeInteger(pop)||pop<1))||!["sandbox","live"].includes(environment)||[apiKey,apiSecret,apiUsername,apiPassword,merchantPrivateKey,gatewayPublicKey,storePassword,ipnSecret].some(v=>v.length>8192))return response({success:false,error:"Invalid merchant account fields"},400);
  if(provider.startsWith("mfs_sms_")&&(!/^[0-9a-f]{64}$/.test(ipnSecret)||apiBase))return response({success:false,error:"MFS receiver draft requires its own 64-hex signing secret and no API URL."},400);
  // Provider-specific draft inputs use the existing tenant-bound vault.
  // A structurally valid QR template is not evidence of merchant enrollment.
  const billerExtras:Record<string,string>={};
  if(BANGLA_QR_PROVIDERS.includes(provider)){
   const qrTemplate=String(form.get("qr_template")||"").trim(),terminalId=String(form.get("terminal_id")||"").trim(),acquirerBin=String(form.get("acquirer_bin")||"").trim();
   if(!/^[A-Za-z0-9._/-]{1,64}$/.test(terminalId)||!/^\d{6,12}$/.test(acquirerBin))return response({success:false,error:"Enter the acquirer-assigned Terminal ID and BIN."},400);
   try{buildBanglaQr(qrTemplate);}catch{return response({success:false,error:"Valid acquirer-issued static Bangla QR template required (TLV/CRC)."},400);}
   Object.assign(billerExtras,{qrTemplate,terminalId,acquirerBin});
  }
  if(provider==="CUSTOM_BILLER"){
   const mapping=String(form.get("biller_mapping")||"").trim();
   if(mapping.length>8192)return response({success:false,error:"Biller mapping too large"},400);
   try{billerExtras.billerMapping=JSON.stringify(validateBillerMapping(JSON.parse(mapping)));}catch{return response({success:false,error:"Invalid JSON/XML scalar field mapping."},400);}
  }
  if(apiBase.length>2048)return response({success:false,error:"API base URL is too long"},400);
  if(apiBase){try{const u=new URL(apiBase);if(u.protocol!=="https:"||u.username||u.password||u.hash||u.search||u.port||u.hostname==="localhost"||u.hostname.endsWith(".local")||u.hostname.endsWith(".internal")||/^(?:127|10|192\.168|169\.254)\./.test(u.hostname))return response({success:false,error:"Use a public HTTPS API base URL without credentials, query, or custom port"},400);}catch{return response({success:false,error:"Invalid HTTPS API base URL"},400);}}
  if(!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return response({success:false,error:"Select an active Branch"},400);
  if(pop!==null&&!await env.DB.prepare("SELECT id FROM pops WHERE id=? AND branch_id=? AND status='active'").bind(pop,branch).first())return response({success:false,error:"POP must belong to selected Branch"},400);
  // Never permit account creation to enable live payments; provider adapters must be verified separately.
  const encryptionKey=(context.cloudflare.env as AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string}).PAYMENT_CREDENTIAL_ENCRYPTION_KEY;
  if(!encryptionKey||!/^[0-9a-f]{64}$/i.test(encryptionKey))return response({success:false,error:"Server encryption secret is not configured. No credentials saved."},503);
  const tenantId=await readGatewayTenant(env.DB);
  if(!tenantId)return response({success:false,error:"Registered installation identity required; no credentials saved."},503);
  const password=form.get("current_password");
  if(typeof password!=="string"||!password||password.length>256)return response({success:false,error:"Re-enter your current password."},403);
  try{
   if(!await reserveGatewayStepUp(env.DB,tenantId,s.staffId))return response({success:false,error:"Too many credential verification attempts. Try again later."},429);
   const auth=await env.DB.prepare("SELECT a.password_hash,a.password_salt,a.iterations FROM staff_auth a JOIN staff st ON st.id=a.staff_id WHERE a.staff_id=? AND st.is_active=1 AND COALESCE((SELECT c.login_enabled FROM hrm_staff_account_controls c WHERE c.staff_id=st.id),1)=1 AND st.role IN ('admin','super_admin')").bind(s.staffId).first<{password_hash:string;password_salt:string;iterations:number}>();
   if(!auth||!await verifyPassword(password,auth.password_hash,auth.password_salt,auth.iterations))return response({success:false,error:"Current password verification failed."},403);
   const accountRef="vault:"+crypto.randomUUID();
   const scope:GatewayCredentialScope={tenantId,purpose:provider.startsWith("mfs_sms_")?"ipn":"merchant",provider,environment:environment as "sandbox"|"live",accountRef,branchId:branch,popId:pop,apiBaseUrl:apiBase||null};
   const encrypted=await sealGatewayCredentials(encryptionKey,scope,{merchantId,apiKey,apiSecret,apiUsername,apiPassword,merchantPrivateKey,gatewayPublicKey,storePassword,ipnSecret,...billerExtras});
   // The existing table stores a non-secret account reference instead of the
   // actual merchant ID. No legacy ciphertext is changed or reinterpreted.
   const result=await env.DB.batch([
    env.DB.prepare("INSERT INTO payment_merchant_accounts(provider,account_name,branch_id,pop_id,environment,merchant_id,api_base_url,encrypted_credentials,encryption_iv,updated_by) SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM staff_auth a JOIN staff st ON st.id=a.staff_id WHERE a.staff_id=? AND a.password_hash=? AND st.is_active=1 AND COALESCE((SELECT c.login_enabled FROM hrm_staff_account_controls c WHERE c.staff_id=st.id),1)=1 AND st.role IN ('admin','super_admin') AND (st.role='super_admin' OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=st.id AND sc.branch_id=? AND (sc.pop_id IS NULL OR sc.pop_id=?)))) AND EXISTS(SELECT 1 FROM nms_connection_tenant WHERE singleton=1 AND tenant_id=?) AND EXISTS(SELECT 1 FROM branches b WHERE b.id=? AND b.status='active' AND (? IS NULL OR EXISTS(SELECT 1 FROM pops p WHERE p.id=? AND p.branch_id=b.id AND p.status='active')))").bind(provider,accountName,branch,pop,environment,accountRef,apiBase||null,encrypted.encrypted_credentials,encrypted.encryption_iv,s.staffId,s.staffId,auth.password_hash,branch,pop,tenantId,branch,pop,pop),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'payments.merchant.created','payments','merchant_account',CAST(id AS TEXT),? FROM payment_merchant_accounts WHERE merchant_id=?").bind(s.staffId,JSON.stringify({provider,account_name:accountName,branch_id:branch,pop_id:pop,environment,status:"draft"}),accountRef)
   ]);
   if(result[0]?.meta?.changes!==1)return response({success:false,error:"Account, authorization, scope or installation changed. No credentials saved."},409);
   return response({success:true,message:"Encrypted merchant account saved as inactive draft. Existing live payment flows unchanged."});
  }catch{return response({success:false,error:"Merchant credential storage or verification unavailable. No live changes made."},503);}
 }
 if(intent==="scope"){
  const provider=String(form.get("provider")||"");const branch=Number(form.get("branch_id"));const rawPop=String(form.get("pop_id")||"");const pop=rawPop?Number(rawPop):null;
  const portal=String(form.get("portal")||"");const enabled=String(form.get("enabled"))==="1"?1:0;
  if(!PROVIDERS.includes(provider as SettlementGateway)||!Number.isSafeInteger(branch)||branch<=0||(pop!==null&&(!Number.isSafeInteger(pop)||pop<=0))||!["customer","pop","reseller","admin"].includes(portal))return response({success:false,error:"Invalid provider or Branch/POP selection"},400);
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
 const data=useLoaderData<typeof loader>() as {success:boolean;popRules:PopRules|null;popLabels:Record<string,string>;branches:Array<{id:number;name:string;branch_code:string}>;pops:Array<{id:number;name:string;branch_id:number}>;scopes:Array<{provider:string;branch_id:number;pop_id:number|null;portal:string;enabled:number}>;merchants:Array<{id:number;provider:string;account_name:string;branch_id:number;pop_id:number|null;environment:string;status:string;created_at:string}>;modes:Array<{gateway:string;settlement_mode:string;updated_at:string}>;canEdit:boolean;billPortal:Awaited<ReturnType<typeof readPublicBillSettings>>;credentialStorageReady:boolean;error?:string;note:string};
 const actionData=useActionData<typeof action>() as {success?:boolean;message?:string;error?:string}|undefined;
 if(!data.success)return <p role="alert">{data.error}</p>;
 return <main style={{maxWidth:1050,margin:"0 auto",color:"#192a3d"}}>
  <header style={{marginBottom:18}}>
   <p style={{fontSize:12,color:"#64748b"}}>{t("Settings / Payment Gateways")}</p>
   <h1 style={{fontSize:25,margin:"6px 0"}}>{t("Payment Gateways")}</h1>
   <p style={{fontSize:13,color:"#64748b"}}>{data.note}</p>
   <Link to="/billing/payment-settlements" style={{color:"#0c7666",fontWeight:700}}>{t("View Payment Settlements")}</Link>
  </header>
  <section aria-label="Merchant integration readiness" style={{background:"#f8fafc",border:"1px solid #cbd5e1",borderRadius:10,padding:12,marginBottom:14}}>
   <strong>Merchant API setup readiness</strong>
   <p style={{fontSize:12,margin:"7px 0"}}>Encrypted credential storage: {data.credentialStorageReady?"Configured":"Cloudflare secret PAYMENT_CREDENTIAL_ENCRYPTION_KEY is missing or invalid"}. Saved merchant accounts: {data.merchants.length}. All newly saved accounts remain inactive drafts.</p>
   <p style={{fontSize:12,margin:0,color:"#92400e"}}>Live checkout and Test Connection are unavailable until provider-specific server-side verification is implemented and tested. Selecting Live environment does not activate payments.</p>
  </section>
  {actionData?.message&&<p role="status" style={{color:"#166534"}}>{actionData.message}</p>}
  {actionData?.error&&<p role="alert" style={{color:"#b42318"}}>{actionData.error}</p>}
  <section id="public-bill-portal" style={{border:"1px solid #cbd5e1",padding:16,borderRadius:12,marginBottom:16}}>
   <h2>Secure public bill lookup</h2>
   <p>Enable the lookup page for this ISP only. Customers sign in to see their own bill. The page uses the existing published ERP branding. This setting does not enable a payment gateway or captive redirect.</p>
   {!data.billPortal?.ready&&<p role="status">The approved hostname, isolated tenant bindings and rate limiting must be configured before launch.</p>}
   {data.canEdit&&data.billPortal?.ready&&<Form method="post" key={data.billPortal.settings?.revision??0} style={{display:"grid",gap:10}}>
    <input type="hidden" name="intent" value="public_bill_portal"/>
    <input type="hidden" name="bill_portal_rev" value={data.billPortal.settings?.revision??0}/>
    <label>Tenant slug <input name="bill_portal_slug" required maxLength={63} defaultValue={data.billPortal.settings?.tenant_slug}/></label>
    <label><input type="checkbox" name="bill_portal_enabled" defaultChecked={data.billPortal.settings?.enabled===1}/> Enable bill lookup</label>
    <button type="submit">Save portal settings</button>
   </Form>}
   {data.billPortal?.settings?.enabled===1&&<Link to={"/pay/"+encodeURIComponent(data.billPortal.settings.tenant_slug)}>Open lookup page</Link>}
  </section>
  <section id="pop-settlement-rules" style={{border:"1px solid #cbd5e1",padding:16,borderRadius:12,marginBottom:16}}>
   <h2>{data.popLabels?.pop_label||"POP"} Settlement Rules</h2>
   <p>Internal company/commission allocation only, after independently verified payment posting. No bank transfer or new gateway activation.</p>
   {data.popRules?<Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}>
    <input type="hidden" name="intent" value="pop_rules"/>
    <label>Mode <select name="pop_mode" defaultValue={data.popRules.mode} disabled={!data.canEdit}><option value="disabled">Disabled</option><option value="instant">Instant</option><option value="scheduled">Scheduled</option><option value="manual">Manual Approval Required</option></select></label>
    <label>Scheduled cadence <select name="pop_cadence" defaultValue={data.popRules.cadence} disabled={!data.canEdit}><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>
    <label>Commission hold % <input type="number" name="pop_hold_percent" min="0" max="100" step=".01" defaultValue={data.popRules.hold_bps/100} required disabled={!data.canEdit}/></label>
    {(["pop_label","master_pop_label","sub_pop_label"] as const).map((key,i)=><label key={key}>{["POP label","Master POP label","Sub-POP label"][i]} <input name={key} maxLength={40} defaultValue={data.popLabels?.[key]} placeholder={["POP","Master POP","Sub-POP"][i]} disabled={!data.canEdit}/></label>)}
    {data.canEdit&&<button>Save POP Settlement Rules</button>}
   </Form>:<p role="status">POP settlement configuration is not enabled in this installation.</p>}
   {data.popRules&&<p>Disabled pauses new allocations, approvals, scheduled processing and reserve releases. Re-enabling resumes accepted allocations under their original terms. Payments posted while disabled are not backfilled.</p>}
   {data.canEdit&&<Link to="/pop/settlement">Review allocations, manual approvals and reserves</Link>}
  </section>
  <nav aria-label="Payment gateway settings" style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:16}}>{([{id:"gateways",label:"Gateway Settings"},{id:"paybill",label:"PayBill & Bangla QR"},{id:"webhooks",label:"Webhook & API"}] as const).map(tab=><button key={tab.id} type="button" onClick={()=>setActiveTab(tab.id)} aria-pressed={activeTab===tab.id} style={{border:"1px solid #cbd5e1",borderRadius:8,padding:"10px 14px",background:activeTab===tab.id?"#1e3a5f":"#fff",color:activeTab===tab.id?"#fff":"#1e293b",fontWeight:700}}>{tab.label}</button>)}</nav>
  {activeTab==="paybill"&&<section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><h2 style={{marginTop:0}}>Universal PayBill &amp; Bangla QR Hub</h2><p>Provider drafts, synthetic tests and existing Branch/POP visibility settings share this Payment Hub. No live API keys are required to develop or test.</p><label htmlFor="paybill-provider" style={{display:"block",fontWeight:700,marginBottom:8}}>Select PayBill Provider</label><select id="paybill-provider" value={selectedPaybill} onChange={e=>setSelectedPaybill(e.target.value)} style={{width:"100%",maxWidth:480,padding:12,border:"1px solid #cbd5e1",borderRadius:8}}>{paybillProviders.map(provider=><option key={provider} value={provider}>{provider}</option>)}</select><h3>{selectedPaybill}</h3><p>Use the encrypted Merchant API Accounts form below to save an inactive Sandbox or Live draft. Customer-code inquiry, settlement and QR display remain disabled until the provider contract and independently verified callback/settlement adapter are approved.</p><button type="button" onClick={()=>setMerchantProvider(selectedPaybill)}>Select this provider in credential form</button><p role="status" style={{color:"#92400e"}}>Inquiry URL / Payment Webhook URL: not activated. Existing PayBill/webhook flows remain unchanged.</p></section>}
  {activeTab==="webhooks"&&<section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><h2 style={{marginTop:0}}>Webhook & REST API</h2><p>Existing webhook URLs and secrets are preserved. New provider endpoints, signatures, callback verification and sandbox/live credentials must be verified with official merchant documentation before activation.</p><p style={{color:"#92400e"}}>Live gateway configuration is locked until provider verification is complete.</p></section>}
  {activeTab==="gateways"&&<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(280px,1fr))",gap:12}}>
   {SETTLEMENT_GATEWAYS.map(gateway=>{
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
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,marginTop:16}}><h2>Merchant API Accounts</h2><p>Save encrypted merchant credentials as inactive drafts. Existing live webhooks are never changed. Server requires PAYMENT_CREDENTIAL_ENCRYPTION_KEY (64 hex characters).</p><Form method="post" style={{display:"grid",gap:10,maxWidth:560}}><input type="hidden" name="intent" value="merchant"/><label>Gateway / PayBill Provider<select name="provider" required value={merchantProvider} onChange={e=>setMerchantProvider(e.target.value)} style={{display:"block",width:"100%",padding:10}}>{MERCHANT_PROVIDERS.map(p=><option key={p} value={p}>{p}</option>)}</select></label><label>Account Name<input name="account_name" required maxLength={100} autoComplete="off" style={{display:"block",width:"100%",padding:10}}/></label><label>Branch<select name="branch_id" required value={merchantBranch} onChange={e=>setMerchantBranch(e.target.value)} style={{display:"block",width:"100%",padding:10}}><option value="">Select Branch</option>{data.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label><label>POP<select name="pop_id" key={merchantBranch} style={{display:"block",width:"100%",padding:10}}><option value="">Whole Branch</option>{data.pops.filter(p=>String(p.branch_id)===merchantBranch).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>Environment<select name="environment" style={{display:"block",width:"100%",padding:10}}><option value="sandbox">Sandbox</option><option value="live">Live (draft only)</option></select></label>{([{name:"merchant_id",label:"Merchant ID",required:true},{name:"api_base_url",label:"HTTPS API Base URL"},{name:"api_username",label:"API Username"},{name:"api_password",label:"API Password",secret:true},{name:"api_key",label:"API Key",secret:true},{name:"api_secret",label:"API Secret",secret:true}] as const).map(field=><label key={field.name}>{field.label}<input name={field.name} type={"secret" in field&&field.secret?"password":"text"} required={"required" in field&&field.required} maxLength={field.name==="api_base_url"?1000:field.name==="merchant_id"?150:4096} autoComplete="off" style={{display:"block",width:"100%",padding:10}}/></label>)}{merchantProvider==="nagad"||merchantProvider==="NAGAD_PAYBILL"?<><label>Merchant Private Key (PEM)<input name="merchant_private_key" type="password" autoComplete="new-password" placeholder="Paste private key (hidden)" style={{display:"block",width:"100%",padding:10}}/></label><label>Nagad Gateway Public Key (PEM)<input name="gateway_public_key" type="password" autoComplete="new-password" placeholder="Paste public key (hidden)" style={{display:"block",width:"100%",padding:10}}/></label><p>Confirm Nagad merchant signing algorithm, callbacks and IP whitelist with official onboarding documents before activation.</p></>:null}{merchantProvider==="sslcommerz"||merchantProvider==="SSL_COMMERZ_PAYBILL"?<label>Store Password<input name="store_password" type="password" autoComplete="off" style={{display:"block",width:"100%",padding:10}}/></label>:null}{merchantProvider==="bkash"||merchantProvider==="BKASH_PAYBILL"?<p>bKash tokenized checkout requires the approved merchant App Key, App Secret, Username and Password. Verification is required before activation.</p>:null}{BANGLA_QR_PROVIDERS.includes(merchantProvider)&&<><label>Acquirer BIN<input name="acquirer_bin" required inputMode="numeric" maxLength={12} autoComplete="off"/></label><label>Terminal ID<input name="terminal_id" required maxLength={64} autoComplete="off"/></label><label>Acquirer-issued static Bangla QR payload<input name="qr_template" required type="password" maxLength={512} autoComplete="off"/></label><p>Merchant routing tags are retained from the acquirer template. Dynamic invoice QR is not enabled by saving a draft.</p></>}{merchantProvider==="CUSTOM_BILLER"&&<label>Custom JSON/XML scalar mapping<textarea name="biller_mapping" required maxLength={8192} placeholder={'{"format":"json","fields":{"customerCode":"customerCode","invoiceId":"invoiceId","orderId":"orderId","merchantId":"merchantId","trxId":"trxId","amountMinor":"amountMinor","currency":"currency","status":"status"}}'}/></label>}<label>IPN secret (optional)<input name="ipn_secret" type="password" autoComplete="new-password" maxLength={8192} style={{display:"block",width:"100%",padding:10}}/></label><label>Confirm current staff password<input name="current_password" type="password" autoComplete="current-password" required maxLength={256} style={{display:"block",width:"100%",padding:10}}/></label><button type="submit" disabled={!data.canEdit||!merchantBranch} style={{padding:12,background:"#1e3a5f",color:"white",border:0,borderRadius:8}}>Save Encrypted Draft</button></Form><h3>Saved Merchant Accounts</h3>{data.merchants.map(m=><p key={m.id} style={{fontSize:13,borderBottom:"1px solid #e2e8f0",padding:8}}>{m.account_name} — {m.provider} — {m.environment} — {m.status} (Branch {m.branch_id}{m.pop_id?", POP "+m.pop_id:""})</p>)}</section>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,marginTop:16}}><h2>Branch / POP Gateway Selection</h2><p style={{fontSize:13,color:"#64748b"}}>Configure provider visibility by Branch, POP and portal. This does not enable payment processing or change merchant credentials.</p><Form method="post" style={{display:"grid",gap:10,maxWidth:560}}><input type="hidden" name="intent" value="scope"/><label>Provider<select name="provider" required style={{display:"block",width:"100%",padding:10}}>{PROVIDERS.map(p=><option key={p} value={p}>{p}</option>)}</select></label><label>Branch<select name="branch_id" required value={scopeBranch} onChange={e=>setScopeBranch(e.target.value)} style={{display:"block",width:"100%",padding:10}}><option value="">Select Branch</option>{data.branches.map(b=><option key={b.id} value={b.id}>{b.branch_code} — {b.name}</option>)}</select></label><label>POP<select name="pop_id" style={{display:"block",width:"100%",padding:10}} key={scopeBranch}><option value="">Whole Branch (all POPs)</option>{data.pops.filter(p=>String(p.branch_id)===scopeBranch).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>Portal<select name="portal" style={{display:"block",width:"100%",padding:10}}><option value="customer">Customer Portal</option><option value="pop">POP Portal</option><option value="reseller">Reseller Portal</option><option value="admin">Admin Portal</option></select></label><label>Visibility<select name="enabled" style={{display:"block",width:"100%",padding:10}}><option value="0">Disabled</option><option value="1">Enabled (visibility preference only)</option></select></label><button type="submit" disabled={!data.canEdit||!scopeBranch} style={{padding:12,background:"#1e3a5f",color:"#fff",border:0,borderRadius:8,opacity:data.canEdit?1:.5}}>Save Branch / POP Selection</button></Form><h3>Saved Selections</h3><div style={{overflowX:"auto"}}><table style={{width:"100%",fontSize:12}}><thead><tr>{["Provider","Branch","POP","Portal","Visibility"].map(x=><th key={x} style={{textAlign:"left",padding:7}}>{x}</th>)}</tr></thead><tbody>{data.scopes.map((x,i)=><tr key={i}><td>{x.provider}</td><td>{data.branches.find(b=>b.id===x.branch_id)?.name||x.branch_id}</td><td>{data.pops.find(p=>p.id===x.pop_id)?.name||"Whole Branch"}</td><td>{x.portal}</td><td>{x.enabled?"Enabled":"Disabled"}</td></tr>)}</tbody></table></div></section>
  <p style={{fontSize:12,color:"#854d0e",marginTop:15}}>Security: Setting Auto does not enable a gateway. bKash/Nagad/Rocket/SSLCommerz need a verified merchant callback adapter before a payment may be auto-settled. Manual cash receipts still require independent approval; no automatic PPPoE ON command is issued.</p>
 </main>;
}

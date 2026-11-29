import {digestHex,safeSecretEqual,getStaffSession,hasPermission,isSameOrigin,type StaffSession} from "./auth.server";
import {paymentPortalTenant,readPaymentPolicy,permitsFeature,permitsGateway,type PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {resolvePaybillCustomerCode} from "./payment-settlement.server";
import {MFS_PROVIDERS,normalizeMfsMobile,normalizeMfsSender,normalizeMfsSenderList,matchesMfsSender,defaultMfsSenders,parseNativeMfsReceipt,parseMfsReceipt,type MfsProvider,type MfsReceipt} from "./mfs-personal-parser.mjs";

export type MfsEnv=PaymentPolicyEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string; MFS_SMS_INGEST_MODE?:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hex64=/^[0-9a-f]{64}$/;
const positive=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>0;
const secret=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
const json=(status:number,body:object)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}});
const deny=()=>json(403,{success:false,status:"UNAUTHORIZED_DEVICE",error:"Listener not authorized"});
// Match the existing intake account-control fence. The tenant-scoped device alias is d.
const enrollmentEligible="EXISTS(SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id WHERE s.id=d.logged_in_user_id AND s.is_active=1 AND COALESCE(a.login_enabled,1)=1 AND COALESCE(a.revoked_after_ms,0)<d.enrolled_at_ms AND (s.role='super_admin' OR (s.role='admin' AND d.tenant_id='owner_standalone' AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes x WHERE x.staff_id=s.id))))";
const providerOk=(p:unknown):p is MfsProvider=>typeof p==="string"&&MFS_PROVIDERS.includes(p as MfsProvider);
const gateway=(p:MfsProvider)=>p.split("_")[0];
function storedSenders(raw:string){
 try{return normalizeMfsSenderList(JSON.parse(raw));}catch{return null;}
}
type Config={id:number;tenant_id:string;provider:MfsProvider;receiver_number:string;webhook_secret_hash:string;allowed_senders:string;environment:string;is_enabled:number;auto_renew_enabled:number};
type Device={device_uuid:string;device_token_hash:string;assigned_providers:string;logged_in_user_id:number;is_active:number;revoked_at:string|null};
type MatchStatus="UNMATCHED_REVIEW"|"INVALID_REF_REVIEW"|"AMBIGUOUS_MULTIPLE_MATCH"|"AMOUNT_MISMATCH"|"DUPLICATE_TRX"|"REJECTED_SPOOF";
const providersFrom=(v:unknown):MfsProvider[]|null=>Array.isArray(v)&&v.length>=1&&v.length<=MFS_PROVIDERS.length&&v.every(providerOk)&&new Set(v).size===v.length?v:null;
async function body(request:Request,max=8192):Promise<Record<string,unknown>|null>{
 if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json"||!request.body)return null;
 const reader=request.body.getReader();let n=0;const raw=new Uint8Array(max);
 try{while(true){const x=await reader.read();if(x.done)break;if(n+x.value.length>max){void reader.cancel().catch(()=>{});return null;}raw.set(x.value,n);n+=x.value.length;}const value:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw.subarray(0,n)));return value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;}catch{return null;}finally{reader.releaseLock();}
}
// Same installation-wide administrative boundary as existing payment settings.
// A scoped administrator cannot manage this unscoped receiver registry.
async function unrestricted(env:MfsEnv,s:StaffSession){
 if(!hasPermission(s,"payment.configure")||!hasPermission(s,"payments.settlement.settings"))return false;
 if(s.role==="super_admin")return true;
 return s.role==="admin"&&paymentPortalTenant(env)==="owner_standalone"&&!(await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(s.staffId).first());
}
async function admin(env:MfsEnv,request:Request){
 const tenant=paymentPortalTenant(env),s=await getStaffSession(env,request),policy=await readPaymentPolicy(env);
 if(!tenant||!s||!permitsFeature(policy,"configure_credentials")||!await unrestricted(env,s))return null;
 return {tenant,s,policy};
}
function audit(db:D1Database,staffId:number,action:string,id:string,after:object){
 return db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'payments','mfs_listener',?,?)").bind(staffId,action,id,JSON.stringify(after));
}
export async function loadMfsManagement(env:MfsEnv,request:Request){
 try{
  const auth=await admin(env,request);if(!auth)return deny();
  const {tenant,policy,s}=auth,db=env.DB;
  if(new URL(request.url).searchParams.get("purpose")==="enrollment")return json(200,{success:true,mode:env.MFS_SMS_INGEST_MODE==="review-only"?"review-only":"disabled",providers:MFS_PROVIDERS.filter(p=>permitsGateway(policy,gateway(p)))});
  const [configs,devices,logs]=await Promise.all([
   db.prepare("SELECT id,provider,receiver_number,allowed_senders,environment,auto_renew_enabled,is_enabled,created_at,updated_at FROM mfs_personal_webhook_configs WHERE tenant_id=? ORDER BY id DESC LIMIT 100").bind(tenant).all<Omit<Config,"tenant_id"|"webhook_secret_hash">>(),
   db.prepare("SELECT d.id,d.device_uuid,d.device_name,d.logged_in_user_id,d.assigned_providers,CASE WHEN "+enrollmentEligible+" AND d.revoked_at IS NULL THEN d.is_active ELSE 0 END AS is_active,d.revoked_at,d.last_seen_at,d.created_at,CASE WHEN "+enrollmentEligible+" THEN 1 ELSE 0 END AS account_eligible FROM mfs_authorized_listener_devices d WHERE d.tenant_id=? ORDER BY d.id DESC LIMIT 100").bind(tenant).all(),
   db.prepare("SELECT id,provider,sender_id,parsed_amount,CASE WHEN parsed_sender_mobile IS NULL THEN NULL ELSE '*******'||substr(parsed_sender_mobile,-4) END AS payer_mask,parsed_trx_id,parsed_reference,matched_customer_id,match_method,audit_note,status,created_at FROM mfs_personal_sms_logs WHERE tenant_id=? ORDER BY id DESC LIMIT 100").bind(tenant).all<{provider:string}>()
  ]);
  return json(200,{success:true,mode:env.MFS_SMS_INGEST_MODE==="review-only"?"review-only":"disabled",providers:MFS_PROVIDERS.filter(p=>permitsGateway(policy,gateway(p))),canManageSenders:s.role==="super_admin",configs:(configs.results||[]).filter(c=>providerOk(c.provider)&&permitsGateway(policy,gateway(c.provider))),devices:devices.results,logs:(logs.results||[]).filter(l=>providerOk(l.provider)&&permitsGateway(policy,gateway(l.provider)))});
 }catch{return json(503,{success:false,error:"MFS evidence schema or policy unavailable"});}
}
export async function manageMfs(env:MfsEnv,request:Request){
 if(request.method!=="POST"||new URL(request.url).protocol!=="https:"||!isSameOrigin(request))return deny();
 try{
  const auth=await admin(env,request);if(!auth)return deny();
  const {tenant,s,policy}=auth,db=env.DB;
  const b=await body(request);if(!b)return json(400,{success:false,error:"Invalid request"});
  const action=b.intent;
  if(action==="create_config"){
   const p=b.provider,phone=normalizeMfsMobile(b.receiver_number);
   if(!providerOk(p)||!phone||!permitsGateway(policy,gateway(p)))return json(400,{success:false,error:"Invalid provider or receiver"});
   const token=secret(),hash=await digestHex(token);
   await db.batch([db.prepare("INSERT INTO mfs_personal_webhook_configs(tenant_id,provider,receiver_number,webhook_secret_hash,allowed_senders,environment) VALUES(?,?,?,?,?,'sandbox')").bind(tenant,p,phone,hash,JSON.stringify(defaultMfsSenders(p))),audit(db,s.staffId,"payments.mfs.config_created",p,{provider:p,environment:"sandbox"})]);
   return json(201,{success:true,webhookSecret:token,message:"Sandbox receiver saved OFF; copy its secret once."});
  }
  if(action==="save_senders"){
   // Branch/POP operators cannot modify an installation-wide sender registry.
   // Missing assignments are not proof of ownership.
   if(s.role!=="super_admin")return deny();
   const id=b.id,senders=normalizeMfsSenderList(b.allowed_senders),expected=b.expected_allowed_senders;
   if(!positive(id)||senders===null||typeof expected!=="string"||expected.length>8192)return json(400,{success:false,error:"Invalid Sender IDs"});
   const config=await db.prepare("SELECT provider,allowed_senders FROM mfs_personal_webhook_configs WHERE tenant_id=? AND id=? AND environment='sandbox'").bind(tenant,id).first<{provider:MfsProvider;allowed_senders:string}>();
   if(!config||!providerOk(config.provider)||!permitsGateway(policy,gateway(config.provider)))return deny();
   if(config.allowed_senders!==expected)return json(409,{success:false,error:"Sender IDs changed; refresh before saving."});
   const result=await db.batch([
    db.prepare("UPDATE mfs_personal_webhook_configs SET allowed_senders=?,updated_at=datetime('now') WHERE tenant_id=? AND id=? AND provider=? AND environment='sandbox' AND allowed_senders=? AND EXISTS(SELECT 1 FROM staff a LEFT JOIN hrm_staff_account_controls c ON c.staff_id=a.id WHERE a.id=? AND a.role='super_admin' AND a.is_active=1 AND COALESCE(c.login_enabled,1)=1)").bind(JSON.stringify(senders),tenant,id,config.provider,expected,s.staffId),
    db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,'payments.mfs.sender_allowlist_updated','payments','mfs_listener',?,?,? WHERE changes()=1")
     .bind(s.staffId,String(id),JSON.stringify(storedSenders(expected)),JSON.stringify(senders))
   ]);
   if(Number(result[0].meta.changes)!==1)return json(409,{success:false,error:"Sender IDs changed; refresh before saving."});
   return json(200,{success:true,message:"Sender IDs saved. Messages remain unverified evidence."});
  }
  if(action==="configure"){
   const id=b.id;if(!positive(id)||typeof b.enabled!=="boolean"||typeof b.autoRenew!=="boolean")return json(400,{success:false,error:"Invalid settings"});
   const config=await db.prepare("SELECT provider FROM mfs_personal_webhook_configs WHERE tenant_id=? AND id=? AND environment='sandbox'").bind(tenant,id).first<{provider:MfsProvider}>();
   if(!config||!providerOk(config.provider)||!permitsGateway(policy,gateway(config.provider)))return deny();
   if(b.autoRenew&&!permitsFeature(policy,"auto_settlement_renewal"))return deny();
   if(b.enabled&&env.MFS_SMS_INGEST_MODE!=="review-only")return json(409,{success:false,error:"Review-only intake is not enabled on this installation"});
   await db.batch([db.prepare("UPDATE mfs_personal_webhook_configs SET is_enabled=?,auto_renew_enabled=?,updated_at=datetime('now') WHERE tenant_id=? AND id=? AND environment='sandbox'").bind(b.enabled?1:0,b.autoRenew?1:0,tenant,id),audit(db,s.staffId,"payments.mfs.config_updated",String(id),{enabled:b.enabled,autoRenewPreference:b.autoRenew})]);
   return json(200,{success:true,message:"Saved. Auto-renew remains subject to independent financial verification."});
  }
  if(action==="enroll"){
   const ps=providersFrom(b.providers),name=typeof b.device_name==="string"?b.device_name.trim():"";
   // A native client must explicitly disclose and confirm its capture scope.
   if(b.consent!==true||!name||name.length>100||!ps||!ps.every(p=>permitsGateway(policy,gateway(p))))return json(400,{success:false,error:"Valid device, consent and providers required"});
   const deviceUuid=crypto.randomUUID(),token=secret(),hash=await digestHex(token);
   await db.batch([db.prepare("INSERT INTO mfs_authorized_listener_devices(tenant_id,device_uuid,device_name,logged_in_user_id,enrolled_at_ms,device_token_hash,assigned_providers,is_active) VALUES(?,?,?,?,?,?,?,0)").bind(tenant,deviceUuid,name,s.staffId,Date.now(),hash,JSON.stringify(ps)),audit(db,s.staffId,"payments.mfs.device_enrolled",deviceUuid,{providers:ps,active:false})]);
   return json(201,{success:true,deviceUuid,deviceToken:token,message:"Pending explicit administrator approval. Listener is OFF."});
  }
  if(action==="device_status"){
   const id=b.device_uuid,token=b.device_token;
   if(typeof id!=="string"||!uuid.test(id)||typeof token!=="string"||!hex64.test(token))return deny();
   const row=await db.prepare("SELECT d.device_token_hash,d.is_active,d.revoked_at,d.assigned_providers,CASE WHEN "+enrollmentEligible+" THEN 1 ELSE 0 END AS account_eligible FROM mfs_authorized_listener_devices d WHERE d.tenant_id=? AND d.device_uuid=? AND d.logged_in_user_id=?").bind(tenant,id,s.staffId).first<{device_token_hash:string;is_active:number;revoked_at:string|null;assigned_providers:string;account_eligible:number}>();
   if(!row||!safeSecretEqual(await digestHex(token),row.device_token_hash))return deny();
   const ps=providersFrom(JSON.parse(row.assigned_providers));
   const active=row.is_active===1&&row.revoked_at===null&&row.account_eligible===1&&Boolean(ps?.every(p=>permitsGateway(policy,gateway(p))));
   const review=env.MFS_SMS_INGEST_MODE==="review-only";
   const {results:configs}=active&&review
    ?await db.prepare("SELECT id,provider,allowed_senders FROM mfs_personal_webhook_configs WHERE tenant_id=? AND environment='sandbox' AND is_enabled=1 ORDER BY id LIMIT 100").bind(tenant).all<Pick<Config,"id"|"provider"|"allowed_senders">>()
    :{results:[]};
   const receivers=(configs||[]).flatMap(config=>{
    const senders=storedSenders(config.allowed_senders);
    return ps?.includes(config.provider)&&senders?.length?[{id:config.id,provider:config.provider,allowed_senders:senders}]:[];
   });
   return json(200,{success:true,active,revoked:row.revoked_at!==null||row.account_eligible!==1,mode:review?"review-only":"disabled",receivers});
  }
  if(action==="approve"||action==="revoke"){
   const id=b.device_uuid;if(typeof id!=="string"||!uuid.test(id))return json(400,{success:false,error:"Invalid device"});
   const row=await db.prepare("SELECT assigned_providers,revoked_at FROM mfs_authorized_listener_devices WHERE tenant_id=? AND device_uuid=?").bind(tenant,id).first<{assigned_providers:string;revoked_at:string|null}>();
   if(!row||row.revoked_at!==null)return deny();
   const ps=providersFrom(JSON.parse(row.assigned_providers));
   if(action==="approve"&&(!ps||!ps.every(p=>permitsGateway(policy,gateway(p)))))return deny();
   if(action==="approve"){
    const sql="UPDATE mfs_authorized_listener_devices AS d SET is_active=1 WHERE d.tenant_id=? AND d.device_uuid=? AND d.revoked_at IS NULL AND d.assigned_providers=? AND "+enrollmentEligible;
    const [updated]=await db.batch([db.prepare(sql).bind(tenant,id,row.assigned_providers),db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'payments.mfs.device_approve','payments','mfs_listener',?,? WHERE changes()=1").bind(s.staffId,id,JSON.stringify({active:true}))]);
    if(Number(updated.meta.changes)!==1)return deny();
   }else{
    await db.batch([db.prepare("UPDATE mfs_authorized_listener_devices SET is_active=0,revoked_at=datetime('now') WHERE tenant_id=? AND device_uuid=? AND revoked_at IS NULL").bind(tenant,id),audit(db,s.staffId,"payments.mfs.device_revoke",id,{active:false})]);
   }
   return json(200,{success:true,message:action==="approve"?"Approved for evidence intake only.":"Revoked. Re-enrollment required."});
  }
  return json(400,{success:false,error:"Unknown action"});
 }catch{return json(409,{success:false,error:"MFS setting could not be saved; review existing configuration"});}
}
async function alreadyPosted(db:D1Database,trx:string){
 // The live schema uses the canonical registry and payments, not a second
 // payment_transactions ledger. The registry is the cross-channel write lock.
 const key=trx.trim().toLowerCase();
 return Boolean(await db.prepare("SELECT 1 FROM payment_reference_registry WHERE normalized_reference=? UNION ALL SELECT 1 FROM payments WHERE lower(trim(transaction_id))=? OR lower(trim(reference))=? UNION ALL SELECT 1 FROM payment_checkout_attempts WHERE lower(trim(provider_transaction_id))=? AND environment='live' AND status IN ('verified','settled') LIMIT 1").bind(key,key,key,key).first());
}
export async function classifyMfsEvidence(db:D1Database,p:MfsReceipt):Promise<{status:MatchStatus;customerId:number|null;method:"REFERENCE"|"SENDER_MOBILE"|"NONE";note:string}>{
 const none=(status:MatchStatus,note:string)=>({status,customerId:null,method:"NONE" as const,note});
 if(await alreadyPosted(db,p.trxId))return none("DUPLICATE_TRX","Existing payment or verified order; do not post again.");
 if(p.invalidReference)return none("INVALID_REF_REVIEW","Invalid explicit reference; mobile fallback forbidden.");
 const byRef=p.reference!=="",key=byRef?p.reference:p.senderMobile;
 if(!key)return none("UNMATCHED_REVIEW","Missing usable reference or sender mobile.");
 const match=await resolvePaybillCustomerCode(db,key,byRef?"reference":"phone");
 if(!match.matched)return none(match.reason==="ambiguous_code"?"AMBIGUOUS_MULTIPLE_MATCH":byRef?"INVALID_REF_REVIEW":"UNMATCHED_REVIEW","Customer requires manual review; no fallback.");
 const method=byRef?"REFERENCE" as const:"SENDER_MOBILE" as const;
 const candidates=(await db.prepare("SELECT i.id FROM invoices i WHERE i.customer_id=? AND i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') AND ROUND((i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND p.customer_id=i.customer_id AND p.payment_status IN ('pending','completed')),0))*100)=? LIMIT 2").bind(match.customerId,p.amountMinor).all<{id:number}>()).results||[];
 if(candidates.length!==1)return {status:candidates.length===0?"AMOUNT_MISMATCH":"AMBIGUOUS_MULTIPLE_MATCH",customerId:match.customerId,method,note:"Exact unique payable invoice required."};
 return {status:"UNMATCHED_REVIEW",customerId:match.customerId,method,note:"Candidate matched; independent provider evidence or existing audited manual approval required."};
}
// Token and shared webhook secret are independent; UUID is not a credential.
// Listener-origin evidence cannot write payments, invoices or router state.
export async function ingestMfsPersonal(request:Request,env:MfsEnv,now=Date.now()):Promise<Response>{
 if(request.method!=="POST")return json(405,{success:false,error:"POST required"});
 if(env.MFS_SMS_INGEST_MODE!=="review-only")return json(503,{success:false,error:"MFS review intake disabled"});
 const url=new URL(request.url);if(url.protocol!=="https:"||url.pathname!=="/api/mfs-personal-webhook"||url.search)return deny();
 const tenant=paymentPortalTenant(env),key=env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY;
 const webhook=request.headers.get("X-Webhook-Secret")||"",token=request.headers.get("X-Device-Token")||"",deviceUuid=request.headers.get("X-Device-UUID")||"",configRaw=request.headers.get("X-MFS-Config-ID")||"";
 const configId=Number(configRaw);
 if(!tenant||!key||!hex64.test(key)||!hex64.test(webhook)||!hex64.test(token)||!uuid.test(deviceUuid)||!positive(configId)||String(configId)!==configRaw)return deny();
 const db=env.DB;
 try{
  const [wh,dh]=await Promise.all([digestHex(webhook),digestHex(token)]);
  const config=await db.prepare("SELECT * FROM mfs_personal_webhook_configs WHERE tenant_id=? AND id=? AND is_enabled=1 AND environment='sandbox'").bind(tenant,configId).first<Config>();
  const device=await db.prepare("SELECT d.device_uuid,d.device_token_hash,d.assigned_providers,d.logged_in_user_id,d.is_active,d.revoked_at FROM mfs_authorized_listener_devices d JOIN staff s ON s.id=d.logged_in_user_id AND s.is_active=1 LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id WHERE d.tenant_id=? AND d.device_uuid=? AND d.is_active=1 AND d.revoked_at IS NULL AND COALESCE(a.login_enabled,1)=1 AND COALESCE(a.revoked_after_ms,0)<d.enrolled_at_ms AND (s.role='super_admin' OR (s.role='admin' AND ?='owner_standalone' AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes x WHERE x.staff_id=s.id)))").bind(tenant,deviceUuid,tenant).first<Device>();
  if(!config||!device||!providerOk(config.provider)||!safeSecretEqual(wh,config.webhook_secret_hash)||!safeSecretEqual(dh,device.device_token_hash)||!providersFrom(JSON.parse(device.assigned_providers))?.includes(config.provider))return deny();
  const policy=await readPaymentPolicy(env);if(!permitsFeature(policy,"configure_credentials")||!permitsGateway(policy,gateway(config.provider)))return deny();
  const data=await body(request);
  const fields=data?Object.keys(data).sort().join(","):"";
  const structured=fields==="captured_at,event_id,receipt,sender_id";
  if(!data||(!structured&&fields!=="captured_at,event_id,raw_message,sender_id")||
   typeof data.sender_id!=="string"||data.sender_id.length>32||
   (!structured&&(typeof data.raw_message!=="string"||data.raw_message.length>2048))||
   typeof data.event_id!=="string"||!uuid.test(data.event_id)||typeof data.captured_at!=="number"||!Number.isSafeInteger(data.captured_at)||Math.abs(now-data.captured_at)>300000)return json(400,{success:false,error:"Invalid or stale evidence"});
  const event=data.event_id.toLowerCase();
  const digest=await digestHex(JSON.stringify([tenant,deviceUuid,configId,config.provider,data.sender_id,structured?data.receipt:data.raw_message,data.captured_at,event]));
  const guard="EXISTS(SELECT 1 FROM mfs_personal_webhook_configs c JOIN mfs_authorized_listener_devices d ON d.tenant_id=c.tenant_id JOIN staff s ON s.id=d.logged_in_user_id AND s.is_active=1 LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id WHERE c.tenant_id=? AND c.id=? AND c.webhook_secret_hash=? AND c.provider=? AND c.is_enabled=1 AND c.environment='sandbox' AND d.device_uuid=? AND d.device_token_hash=? AND d.is_active=1 AND d.revoked_at IS NULL AND d.assigned_providers=? AND c.allowed_senders=? AND COALESCE(a.login_enabled,1)=1 AND COALESCE(a.revoked_after_ms,0)<d.enrolled_at_ms AND (s.role='super_admin' OR (s.role='admin' AND ?='owner_standalone' AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes x WHERE x.staff_id=s.id))))";
  const guardArgs=[tenant,configId,wh,config.provider,deviceUuid,dh,device.assigned_providers,config.allowed_senders,tenant];
  const exact=await db.prepare("SELECT status FROM mfs_personal_sms_logs WHERE tenant_id=? AND event_id=? AND device_uuid=? AND config_id=? AND body_sha256=? AND "+guard).bind(tenant,event,deviceUuid,configId,digest,...guardArgs).first<{status:string}>();
  if(exact)return exact.status==="REJECTED_SPOOF"?json(403,{success:false,status:"REJECTED_SPOOF"}):json(200,{success:true,status:exact.status,duplicate:true,ack:event});
  const sameEvent=await db.prepare("SELECT 1 FROM mfs_personal_sms_logs WHERE tenant_id=? AND event_id=?").bind(tenant,event).first();
  if(sameEvent)return json(409,{success:false,error:"Conflicting event"});
  const senderAllowed=matchesMfsSender(storedSenders(config.allowed_senders),data.sender_id);
  const sender=senderAllowed?normalizeMfsSender(data.sender_id)??"[rejected]":"[rejected]";
  const parsed=senderAllowed?(structured?parseNativeMfsReceipt(data.receipt):parseMfsReceipt(data.raw_message)):null;
  if(!senderAllowed||!parsed){
   // No raw messages, phone numbers, OTPs, or supplied transaction IDs retained
   // for spoofed/unrecognized messages. Authenticated rejected event only.
   await db.prepare("INSERT OR IGNORE INTO mfs_personal_sms_logs(tenant_id,provider,config_id,device_uuid,event_id,body_sha256,sender_id,audit_note,status) SELECT ?,?,?,?,?,?,?,'Unrecognized receipt or sender','REJECTED_SPOOF' WHERE "+guard).bind(tenant,config.provider,configId,deviceUuid,event,digest,sender,...guardArgs).run();
   return json(403,{success:false,status:"REJECTED_SPOOF"});
  }
  const existing=await db.prepare("SELECT 1 FROM mfs_personal_sms_logs WHERE tenant_id=? AND parsed_trx_id=? COLLATE NOCASE").bind(tenant,parsed.trxId).first();
  if(existing)return json(409,{success:false,status:"DUPLICATE_TRX"});
  const classification=await classifyMfsEvidence(db,parsed);
  // Neither incoming transport persists message bodies or full payer numbers.
  const payerMask=parsed.senderMobile?"*******"+parsed.senderMobile.slice(-4):null;
  const referenceMobile=normalizeMfsMobile(parsed.reference);
  const reference=parsed.invalidReference?"":referenceMobile?"*******"+referenceMobile.slice(-4):parsed.reference;
  const inserted=await db.prepare("INSERT OR IGNORE INTO mfs_personal_sms_logs(tenant_id,provider,config_id,device_uuid,event_id,body_sha256,sender_id,parsed_amount,parsed_sender_mobile,parsed_trx_id,parsed_reference,matched_customer_id,match_method,audit_note,status) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE "+guard).bind(tenant,config.provider,configId,deviceUuid,event,digest,sender,parsed.amountMinor,payerMask,parsed.trxId,reference,classification.customerId,classification.method,classification.note,classification.status,...guardArgs).run();
  if(Number(inserted.meta.changes)!==1){
   const retry=await db.prepare("SELECT status FROM mfs_personal_sms_logs WHERE tenant_id=? AND event_id=? AND device_uuid=? AND config_id=? AND body_sha256=? AND "+guard).bind(tenant,event,deviceUuid,configId,digest,...guardArgs).first<{status:string}>();
   if(retry)return retry.status==="REJECTED_SPOOF"?json(403,{success:false,status:"REJECTED_SPOOF"}):json(200,{success:true,status:retry.status,duplicate:true,ack:event});
   if(await db.prepare("SELECT 1 FROM mfs_personal_sms_logs WHERE tenant_id=? AND parsed_trx_id=? COLLATE NOCASE").bind(tenant,parsed.trxId).first())return json(409,{success:false,status:"DUPLICATE_TRX"});
   return deny();
  }
  // Last seen is advisory, not authorization. Do not retry uncertain writes.
  await db.prepare("UPDATE mfs_authorized_listener_devices SET last_seen_at=datetime('now') WHERE tenant_id=? AND device_uuid=? AND is_active=1 AND revoked_at IS NULL").bind(tenant,deviceUuid).run().catch(()=>{});
  return json(201,{success:true,status:classification.status,ack:event,verification:"UNVERIFIED_EVIDENCE"});
 }catch{return json(503,{success:false,error:"MFS review intake temporarily unavailable"});}
}

import {packageWrite} from "./tenant-package-sync.server";
import {hashPassword,isSameOrigin,safeSecretEqual} from "./auth.server";
import {paymentPortalTenant,type PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {defaultUi} from "./ui-catalog";
import {validateUi} from "./ui-contract";
import {localizationKeys,validateTenantLocalization} from "./tenant-localization";
import {verifyLicense} from "../server/license/verifier";
import {collectorControlDefaults,collectorControlKey} from "./collector-policy.server";

export type InstallationEnv=PaymentPolicyEnv & {ERP_INSTALL_MODE?:string;ERP_INSTALL_ORIGIN?:string;ERP_LICENSE_PUBLIC_KEY?:string};
const noStore={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const reply=(success:boolean,message:string,status:number)=>Response.json({success,message},{status,headers:noStore});

// Only fresh, dedicated, already-migrated DBs qualify. Never infer tenant or
// installer origin from the request body or a forwarded Host header.
function contextFor(env:InstallationEnv,request:Request){
 if(env.ERP_INSTALL_MODE!=="isolated-d1-v1"||typeof env.ADMIN_SETUP_TOKEN!=="string"||env.ADMIN_SETUP_TOKEN.length<32||
    typeof env.ERP_LICENSE_PUBLIC_KEY!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(env.ERP_LICENSE_PUBLIC_KEY)||
    typeof env.ERP_INSTALL_ORIGIN!=="string")return null;
 const tenantId=paymentPortalTenant(env);
 if(!tenantId)return null;
 try{
  const origin=new URL(env.ERP_INSTALL_ORIGIN);
  if(origin.protocol!=="https:"||origin.origin!==env.ERP_INSTALL_ORIGIN||origin.origin!==new URL(request.url).origin||origin.port)return null;
  return {tenantId,origin:origin.origin,publicKey:env.ERP_LICENSE_PUBLIC_KEY,setupToken:env.ADMIN_SETUP_TOKEN};
 }catch{return null;}
}
// Static table names only. Installation is not allowed to overwrite seeded
// users, existing customers, invoices, merchant configuration or router data.
const emptyGuard=[
 "staff","staff_auth","customers","invoices","payments","payment_merchant_accounts",
 "network_ingest_routers","erp_mikrotik_routers","auth_bootstrap","tenant_installation_state",
 "tenant_localization_settings","erp_ui_revisions","erp_ui_drafts"
].map(table=>"NOT EXISTS(SELECT 1 FROM "+table+")").join(" AND ")+
 " AND EXISTS(SELECT 1 FROM erp_ui_publication WHERE singleton=1 AND revision_id IS NULL)";
export async function installationReady(env:InstallationEnv,request:Request):Promise<boolean>{
 if(!contextFor(env,request))return false;
 try{
  const row=await env.DB.prepare("SELECT CASE WHEN "+emptyGuard+" THEN 1 ELSE 0 END AS ready").first<{ready:number}>();
  return row?.ready===1;
 }catch{return false;}
}
async function boundedJson(request:Request):Promise<unknown>{
 if(!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))throw Error("JSON required");
 const reader=request.body?.getReader();
 if(!reader)throw Error("Missing body");
 const decoder=new TextDecoder("utf-8",{fatal:true});
 let size=0,raw="";
 try{
  while(true){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;
   if(size>48000)throw Error("Too large");raw+=decoder.decode(next.value,{stream:true});}
  raw+=decoder.decode();return JSON.parse(raw);
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
function clean(value:unknown,max:number){
 if(typeof value!=="string"||!value.trim()||value.length>max||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value))throw Error("Invalid text");
 return value.trim();
}
export async function completeTenantInstallation(env:InstallationEnv,request:Request):Promise<Response>{
 const ctx=contextFor(env,request);
 if(!ctx)return reply(false,"Installation is unavailable.",404);
 if(request.method!=="POST"||!isSameOrigin(request))return reply(false,"Invalid request.",403);
 let body:Record<string,unknown>;
 try{
  const input=await boundedJson(request);
  const keys=["setupToken","license","organization_name","name","email","phone","password","localization"];
  if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).length!==keys.length||keys.some(k=>!Object.hasOwn(input,k)))throw Error("Invalid fields");
  body=input as Record<string,unknown>;
 }catch{return reply(false,"Invalid setup request.",400);}
 if(typeof body.setupToken!=="string"||body.setupToken.length>1024||!safeSecretEqual(body.setupToken,ctx.setupToken))return reply(false,"Invalid setup authorization.",403);
 if(typeof body.license!=="string"||body.license.length>24000)return reply(false,"A valid installation license is required.",403);
 const license=await verifyLicense(body.license,ctx.publicKey,{tenantId:ctx.tenantId,origin:ctx.origin});
 if(license.status!=="active")return reply(false,"A valid installation license is required.",403);
 const licenseToken=body.license;
 let name:string,email:string,phone:string,org:string,password:string,profile:ReturnType<typeof validateTenantLocalization>,brandJson:string;
 try{
  name=clean(body.name,150);email=clean(body.email,254).toLowerCase();org=clean(body.organization_name,80);
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw Error("Invalid email");
  phone=body.phone===""?"":clean(body.phone,30);
  if(phone&&!/^\+[1-9]\d{6,14}$/.test(phone))throw Error("Use E.164 phone");
  if(typeof body.password!=="string"||body.password.length<12||body.password.length>256)throw Error("Invalid password");
  password=body.password;
  profile=validateTenantLocalization(body.localization);
  // Publish through the existing immutable UI revision/catalog contract, not
  // another branding table. New installations never inherit an ISP's logo.
  const ui=defaultUi();
  ui.branding={...ui.branding,companyName:org,logoMode:"hidden",logoAsset:null,
    faviconMode:"hidden",faviconAsset:null,bannerMode:"hidden",bannerAsset:null,
    loginTitleDisplay:"company",loginTitle:{en:org,bn:org},loginLogoMode:"hidden",loginLogoAsset:null,
    address:"",helpline:""};
  ui.documents=ui.documents.map(d=>({...d,showLogo:false}));
  validateUi(ui);brandJson=JSON.stringify(ui);
 }catch{return reply(false,"Verify organization, administrator and localization fields.",400);}
 if(!await installationReady(env,request))return reply(false,"Installation is locked or the isolated schema is not ready.",409);
 try{
  const hashed=await hashPassword(password),claim=crypto.randomUUID(),now=Date.now();
  const owns="EXISTS(SELECT 1 FROM tenant_installation_state WHERE tenant_id=? AND claim_id=?)";
  const staffId="(SELECT id FROM staff WHERE email=? AND role='super_admin')";
  const cols=localizationKeys.join(","),values=localizationKeys.map(k=>profile[k]);
  const auditJson=JSON.stringify({license_id:license.claims.license_id,setup_mode:"isolated-d1-v1"});
  // D1 batch is transactional. The first statement rechecks the empty DB
  // within that transaction. Every dependent insert is fenced by the claim.
  // No existing row is updated, no credentials or license are logged.
  const quota=packageWrite(env.DB,ctx.tenantId,license.claims,licenseToken);
  // Store the shared safe defaults only for the winning installation claim.
  // A preseeded policy (including explicit OFF) is kept byte-for-byte. This
  // preference does not create a host, enrollment, POP or cloud resource.
  const collectorDefaults=env.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE "+owns+" ON CONFLICT(key) DO NOTHING")
   .bind(collectorControlKey,JSON.stringify(collectorControlDefaults()),ctx.tenantId,claim);
  const statements=[
   env.DB.prepare("INSERT INTO tenant_installation_state(tenant_id,claim_id,signed_license,completed_at_ms) SELECT ?,?,?,? WHERE "+emptyGuard+" ON CONFLICT(tenant_id) DO NOTHING").bind(ctx.tenantId,claim,licenseToken,now),
   env.DB.prepare("INSERT INTO auth_bootstrap(id,completed_at) SELECT 1,datetime('now') WHERE "+owns).bind(ctx.tenantId,claim),
   // A new automatic staff ID is a single VALUES insert. Keep its claim guard
   // inside the transaction; a lost claim aborts before creating another user.
   env.DB.prepare("INSERT INTO staff(name,email,phone,role,is_active) VALUES(CASE WHEN "+owns+" THEN ? ELSE json('') END,?,?,'super_admin',1)").bind(ctx.tenantId,claim,name,email,phone||null),
   env.DB.prepare("INSERT INTO staff_auth(staff_id,password_hash,password_salt,iterations) SELECT "+staffId+",?,?,? WHERE "+owns).bind(email,hashed.passwordHash,hashed.passwordSalt,hashed.iterations,ctx.tenantId,claim),
   env.DB.prepare("INSERT INTO tenant_localization_settings(tenant_id,"+cols+",revision,change_id,updated_by,updated_at_ms) SELECT "+Array(values.length+1).fill("?").join(",")+",1,?,"+staffId+",? WHERE "+owns).bind(ctx.tenantId,...values,claim,email,now,ctx.tenantId,claim),
   collectorDefaults,
   env.DB.prepare("INSERT INTO erp_ui_revisions(parent_id,request_id,operation,actor_id,config_json) SELECT NULL,?,'publish',"+staffId+",? WHERE "+owns).bind(claim,email,brandJson,ctx.tenantId,claim),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT "+staffId+",'installation.complete','settings','tenant_installation',?,? WHERE "+owns).bind(email,ctx.tenantId,auditJson,ctx.tenantId,claim)
   ,...(quota?[quota]:[])
  ];
  // Verify required rows and the publication/audit trigger effects before the
  // batch commits. A silent ignored write must roll the whole installation
  // back. D1's change counts can include trigger writes, so they are not a
  // substitute for this completion receipt.
  statements.push(env.DB.prepare(`WITH completed AS (
   SELECT s.id FROM tenant_installation_state i
   JOIN staff s ON s.email=? AND s.name=? AND s.phone IS ? AND s.role='super_admin' AND s.is_active=1
   JOIN staff_auth a ON a.staff_id=s.id AND a.password_hash=? AND a.password_salt=? AND a.iterations=?
   JOIN auth_bootstrap b ON b.id=1 AND b.completed_at IS NOT NULL
   JOIN tenant_localization_settings l ON l.tenant_id=i.tenant_id AND l.change_id=i.claim_id
     AND l.revision=1 AND l.updated_by=s.id AND l.updated_at_ms=i.completed_at_ms
   JOIN settings c ON c.key=?
   JOIN erp_ui_revisions r ON r.request_id=i.claim_id AND r.actor_id=s.id AND r.operation='publish'
     AND r.parent_id IS NULL AND r.config_json=?
   JOIN erp_ui_publication p ON p.singleton=1 AND p.revision_id=r.id
   JOIN erp_audit_logs u ON u.actor_staff_id=s.id AND u.action='publish' AND u.module='white_label'
     AND u.entity_type='ui_revision' AND u.entity_id=CAST(r.id AS TEXT) AND json_extract(u.after_json,'$.request')=i.claim_id
   JOIN erp_audit_logs e ON e.actor_staff_id=s.id AND e.action='installation.complete' AND e.module='settings'
     AND e.entity_type='tenant_installation' AND e.entity_id=i.tenant_id AND e.after_json=?
   WHERE i.tenant_id=? AND i.claim_id=? AND i.signed_license=? AND i.completed_at_ms=?
     ${localizationKeys.map(k=>"AND l."+k+" IS ?").join(" ")}
     ${quota?"AND EXISTS(SELECT 1 FROM tenant_signed_package_limits q WHERE q.tenant_id=i.tenant_id AND q.issued_ms IS ? AND q.clients IS ? AND q.routers IS ? AND q.pops IS ? AND q.expires_ms IS ?)":""}
  ) SELECT CASE WHEN count(*)=1 THEN 1 ELSE json('') END AS complete FROM completed`)
   .bind(email,name,phone||null,hashed.passwordHash,hashed.passwordSalt,hashed.iterations,collectorControlKey,brandJson,auditJson,
    ctx.tenantId,claim,licenseToken,now,...values,
    ...(quota?[license.claims.issued_at_ms!,license.claims.limits!.clients,license.claims.limits!.routers,license.claims.limits!.pops,
      license.claims.expires_at==="lifetime"?null:Date.parse(license.claims.expires_at)]:[])));
  const result=await env.DB.batch<Record<string,unknown>>(statements);
  const receipt=result.at(-1)?.results;
  if(result.length!==statements.length||!result.every(r=>r.success)||receipt?.length!==1||receipt[0]?.complete!==1)return reply(false,"Installation is locked or needs recovery review.",409);
  // No automatic login/session bypass; use the existing verified login flow.
  return reply(true,"Administrator and installation profile created. Sign in using the normal login page.",201);
 }catch{
  // A concurrent winning claim or a lost committed acknowledgement is never
  // retried as another administrator creation. An unavailable DB stays 503.
  try{if(await env.DB.prepare("SELECT 1 FROM tenant_installation_state WHERE tenant_id=?").bind(ctx.tenantId).first())
   return reply(false,"Installation is locked or needs recovery review.",409);
  }catch{}
  return reply(false,"Installation could not be completed. Verify the isolated database and migration history.",503);
 }
}

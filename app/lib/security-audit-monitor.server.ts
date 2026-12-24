import {platformSettingsOwner} from "./master-settings-access.server";
import {getStaffSession,isSameOrigin,verifyPassword,type StaffSession} from "./auth.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";
import {seal,open,fingerprint,type SecurityAuditEnv,type Provider} from "./security-audit-vault.server";
import {collectSecurityMetadata,officialGet,targetValid,type Snapshot} from "./security-audit-providers.server";
const cadence=6*3600000, leaseMs=5*60000, cooldown=24*3600000;
const providers=["github","cloudflare"] as const;
type Row={tenant_id:string;provider:Provider;enabled:number;revision:number;config_cipher:string;config_iv:string;snapshot_cipher:string|null;snapshot_iv:string|null;baseline_cipher:string|null;baseline_iv:string|null;last_checked_ms:number;lease_until_ms:number;last_alert_ms:number;last_alert_fingerprint:string|null;last_alert_kind:string|null};
const reply=(body:object,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store","Vary":"Cookie"}});
const deny=(status:number):never=>{throw reply({ok:false},status);};
function tenant(env:SecurityAuditEnv){return paymentPortalTenant(env)==="owner_standalone"?"owner_standalone":null;}
async function owner(env:SecurityAuditEnv,request:Request){
 const s=await getStaffSession(env,request,false,{throwOnError:true});
 if(!s||!tenant(env)||!await platformSettingsOwner(env,s))return deny(s?403:401);
 return s;
}
const rowFor=(env:SecurityAuditEnv,t:string,p:Provider)=>env.DB.prepare("SELECT * FROM platform_security_audit WHERE tenant_id=? AND provider=?").bind(t,p).first<Row>();
async function readData(env:SecurityAuditEnv,row:Row,kind:"snapshot"|"baseline"){
 const cipher=row[kind+"_cipher" as "snapshot_cipher"|"baseline_cipher"],iv=row[kind+"_iv" as "snapshot_iv"|"baseline_iv"];
 if(!cipher||!iv)return null;
 return JSON.parse((await open(env,row.tenant_id,row.provider,kind,{encrypted_credentials:cipher,encryption_iv:iv})).data) as Snapshot;
}
function publicSnapshot(snapshot:Snapshot|null){
 return snapshot&&Object.fromEntries(Object.entries(snapshot).map(([name,v])=>[name,{status:v.status,count:v.count,unique:v.unique,daily:v.daily,details:v.details}]));
}
export function changedBaseline(base:Snapshot|null,snapshot:Snapshot){
 if(!base)return [];
 return ["forks","collaborators"].filter(name=>{
  const a=base[name],b=snapshot[name];return a?.status==="ok"&&b?.status==="ok"&&JSON.stringify(a.ids)!==JSON.stringify(b.ids);
 });
}
export async function securityAuditView(env:SecurityAuditEnv,request:Request){
 await owner(env,request);const t=tenant(env)!;
 return Promise.all(providers.map(async provider=>{
  const row=await rowFor(env,t,provider);
  if(!row)return {provider,enabled:false,revision:0,configured:false,lastChecked:0,baseline:false,alert:0,alertKind:null,threshold:0,target:"",snapshot:null};
  const config=await open(env,t,provider,"config",{encrypted_credentials:row.config_cipher,encryption_iv:row.config_iv});
  const snapshot=row.enabled&&Date.now()-row.last_checked_ms<=24*3600000?await readData(env,row,"snapshot"):null;
  return {provider,enabled:row.enabled===1,revision:row.revision,configured:true,lastChecked:row.last_checked_ms,baseline:row.baseline_cipher!==null,alert:row.enabled?row.last_alert_ms:0,alertKind:row.enabled?row.last_alert_kind:null,threshold:Number(config.threshold??0),target:config.target,snapshot:publicSnapshot(snapshot)};
 }));
}
async function reauthenticate(env:SecurityAuditEnv,request:Request,s:StaffSession,password:unknown){
 if(typeof password!=="string"||password.length>256||!password.length)return deny(400);
 const t=tenant(env)!,bucket="security-monitor-reauth:"+s.staffId,now=Date.now();
 const quota=await env.DB.prepare("INSERT INTO staff_auth_login_limits(tenant_id,bucket_key,attempts,expires_at_ms) VALUES(?,?,1,?) ON CONFLICT(tenant_id,bucket_key) DO UPDATE SET attempts=CASE WHEN expires_at_ms<=? THEN 1 ELSE min(attempts+1,6) END,expires_at_ms=CASE WHEN expires_at_ms<=? THEN excluded.expires_at_ms ELSE expires_at_ms END RETURNING attempts").bind(t,bucket,now+900000,now,now).first<{attempts:number}>();
 if(!quota||quota.attempts>5)return deny(429);
 const auth=await env.DB.prepare("SELECT password_hash,password_salt,iterations FROM staff_auth WHERE staff_id=?").bind(s.staffId).first<{password_hash:string;password_salt:string;iterations:number}>();
 if(!auth||!await verifyPassword(password,auth.password_hash,auth.password_salt,auth.iterations)|| (await owner(env,request)).staffId!==s.staffId)return deny(403);
 await env.DB.prepare("DELETE FROM staff_auth_login_limits WHERE tenant_id=? AND bucket_key=?").bind(t,bucket).run();
 return auth.password_hash;
}
const ownerCondition="EXISTS(SELECT 1 FROM staff s JOIN staff_auth a ON a.staff_id=s.id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE s.id=? AND s.role='super_admin' AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1 AND a.password_hash=? AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=s.id))";
export async function securityAuditAction(env:SecurityAuditEnv,request:Request){
 if(request.method!=="POST")return deny(405);
 if(!isSameOrigin(request))return deny(403);
 if(request.headers.get("Content-Type")?.split(";")[0]!=="application/json")return deny(415);
 const s=await owner(env,request),t=tenant(env)!;
 // Independently bound body size, including chunked requests.
 if(!request.body)return deny(400);
 const reader=request.body.getReader(),decoder=new TextDecoder();let body="",bytes=0;
 while(true){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>8192){await reader.cancel();return deny(413);}body+=decoder.decode(part.value,{stream:true});}
 let v:Record<string,unknown>;try{v=JSON.parse(body+decoder.decode());}catch{return deny(400);}
 if(!v||!providers.includes(v.provider as Provider)||!Number.isSafeInteger(v.revision)||!["save","baseline","check"].includes(String(v.op)))return deny(400);
 const p=v.provider as Provider,rev=Number(v.revision),auth=await reauthenticate(env,request,s,v.password);
 const row=await rowFor(env,t,p),now=Date.now();
 const disabling=v.op==="save"&&v.enabled===false;
 if((row?.revision??0)!==rev||(!disabling&&(row?.lease_until_ms??0)>now))return deny(409);
 let write:D1PreparedStatement;
 if(v.op==="save"){
  if(typeof v.enabled!=="boolean")return deny(400);
  const old=row?await open(env,t,p,"config",{encrypted_credentials:row.config_cipher,encryption_iv:row.config_iv}):null;
  const target=String(v.target??"").trim(),token=typeof v.token==="string"&&v.token?v.token:old?.target===target?old.token:"";
  if(!targetValid(p,target)||!token||token.length>2048||!/^[!-~]+$/.test(token))return deny(400);
  const threshold=p==="github"?Number(v.threshold):0;
  if(!Number.isSafeInteger(threshold)||threshold<0||threshold>1000000)return deny(400);
  const config=await seal(env,t,p,"config",{target,token,threshold:String(threshold)});
  const change=!old||old.target!==target||old.token!==token;
  if(!row)write=env.DB.prepare("INSERT OR IGNORE INTO platform_security_audit(tenant_id,provider,enabled,config_cipher,config_iv) SELECT ?,?,?,?,? WHERE "+ownerCondition).bind(t,p,Number(v.enabled),config.encrypted_credentials,config.encryption_iv,s.staffId,auth);
  else write=env.DB.prepare("UPDATE platform_security_audit SET revision=revision+1,enabled=?,lease_until_ms=CASE WHEN ? THEN 0 ELSE lease_until_ms END,config_cipher=?,config_iv=?,snapshot_cipher=CASE WHEN ? THEN NULL ELSE snapshot_cipher END,snapshot_iv=CASE WHEN ? THEN NULL ELSE snapshot_iv END,baseline_cipher=CASE WHEN ? THEN NULL ELSE baseline_cipher END,baseline_iv=CASE WHEN ? THEN NULL ELSE baseline_iv END,last_checked_ms=CASE WHEN ? THEN 0 ELSE last_checked_ms END,last_alert_ms=CASE WHEN ? THEN 0 ELSE last_alert_ms END,last_alert_fingerprint=CASE WHEN ? THEN NULL ELSE last_alert_fingerprint END,last_alert_kind=CASE WHEN ? THEN NULL ELSE last_alert_kind END WHERE tenant_id=? AND provider=? AND revision=? AND (lease_until_ms<=? OR ?=1) AND "+ownerCondition).bind(Number(v.enabled),Number(disabling),config.encrypted_credentials,config.encryption_iv,Number(change||!v.enabled),Number(change||!v.enabled),Number(change),Number(change),Number(change||!v.enabled),Number(change),Number(change),Number(change),t,p,rev,now,Number(disabling),s.staffId,auth);
 }else if(v.op==="baseline"){
  if(!row?.enabled||p!=="github"||v.confirm!==true||now-row.last_checked_ms>cadence)return deny(409);
  const snapshot=await readData(env,row,"snapshot");
  if(snapshot?.forks?.status!=="ok"||snapshot.collaborators?.status!=="ok")return deny(409);
  const baseline=await seal(env,t,p,"baseline",{data:JSON.stringify({forks:{status:"ok",ids:snapshot.forks.ids},collaborators:{status:"ok",ids:snapshot.collaborators.ids}})});
  write=env.DB.prepare("UPDATE platform_security_audit SET revision=revision+1,baseline_cipher=?,baseline_iv=?,last_alert_ms=0,last_alert_fingerprint=NULL,last_alert_kind=NULL WHERE tenant_id=? AND provider=? AND revision=? AND enabled=1 AND lease_until_ms<=? AND "+ownerCondition).bind(baseline.encrypted_credentials,baseline.encryption_iv,t,p,rev,now,s.staffId,auth);
 }else{
  if(!row?.enabled||now-row.last_checked_ms<15*60000)return deny(409);
  // Schedule only after a successful owner-confirmed CAS; no external call here.
  write=env.DB.prepare("UPDATE platform_security_audit SET revision=revision+1,last_checked_ms=0 WHERE tenant_id=? AND provider=? AND revision=? AND enabled=1 AND lease_until_ms<=? AND "+ownerCondition).bind(t,p,rev,now,s.staffId,auth);
 }
 const [result]=await env.DB.batch([write,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'security.monitor.'||?,'security','platform_monitor',?,? WHERE changes()=1").bind(s.staffId,String(v.op),p,JSON.stringify({tenant_id:t}))]);
 if(result.meta.changes!==1)return deny(409);
 return reply({ok:true});
}
export async function runSecurityAudit(env:SecurityAuditEnv,now=Date.now(),transport=officialGet){
 const t=tenant(env);if(!t||!env.SECURITY_AUDIT_ROOT_KEY)return;
 for(const provider of providers){
  const row=await rowFor(env,t,provider);
  if(!row?.enabled||now-row.last_checked_ms<cadence||row.lease_until_ms>now)continue;
  const lease=now+leaseMs;
  const lock=await env.DB.prepare("UPDATE platform_security_audit SET lease_until_ms=? WHERE tenant_id=? AND provider=? AND revision=? AND enabled=1 AND lease_until_ms<=? AND last_checked_ms<=?").bind(lease,t,provider,row.revision,now,now-cadence).run();
  if(lock.meta.changes!==1)continue;
  try{
   const config=await open(env,t,provider,"config",{encrypted_credentials:row.config_cipher,encryption_iv:row.config_iv});
   const snapshot=await collectSecurityMetadata(provider,config.target,config.token,(kind,id)=>fingerprint(env,t,provider,kind,id),async (url,token)=>{
    const active=await rowFor(env,t,provider);
    return active?.enabled&&active.revision===row.revision&&active.lease_until_ms===lease&&Date.now()<lease?transport(url,token):{state:"unavailable"};
   },now);
   const baseline=await readData(env,row,"baseline"),changes=changedBaseline(baseline,snapshot);
   const spike=provider==="github"&&Number(config.threshold)>0&&snapshot.clones?.status==="ok"&&snapshot.clones.daily?.some(day=>day.count>=Number(config.threshold));
   const alertKinds=[...changes,...(spike?["clone_spike"]:[])];
   const signature=alertKinds.length?await fingerprint(env,t,provider,"alert",JSON.stringify([changes.map(k=>[k,snapshot[k]?.ids]),spike?snapshot.clones.daily?.filter(d=>d.count>=Number(config.threshold)).map(d=>d.day):[]])):null;
   const alert=signature!==null&&signature!==row.last_alert_fingerprint&&now-row.last_alert_ms>=cooldown;
   const encoded=await seal(env,t,provider,"snapshot",{data:JSON.stringify(snapshot)});
   const update=env.DB.prepare("UPDATE platform_security_audit SET revision=revision+1,snapshot_cipher=?,snapshot_iv=?,last_checked_ms=?,lease_until_ms=0,last_alert_ms=CASE WHEN ? THEN ? ELSE last_alert_ms END,last_alert_fingerprint=CASE WHEN ? THEN ? ELSE last_alert_fingerprint END,last_alert_kind=CASE WHEN ? THEN ? ELSE last_alert_kind END WHERE tenant_id=? AND provider=? AND revision=? AND enabled=1 AND lease_until_ms=?").bind(encoded.encrypted_credentials,encoded.encryption_iv,now,Number(alert),now,Number(alert),signature,Number(alert),alertKinds.join(","),t,provider,row.revision,lease);
   await env.DB.batch([update,...(alert?[env.DB.prepare("INSERT INTO erp_audit_logs(action,module,entity_type,entity_id,after_json) SELECT 'security.monitor.owner_alert','security','platform_monitor',?,? WHERE changes()=1").bind(provider,JSON.stringify({tenant_id:t,changes:alertKinds}))]:[])]);
  }catch{
   await env.DB.prepare("UPDATE platform_security_audit SET last_checked_ms=?,snapshot_cipher=NULL,snapshot_iv=NULL,lease_until_ms=0 WHERE tenant_id=? AND provider=? AND revision=? AND lease_until_ms=?").bind(now,t,provider,row.revision,lease).run();
  }
 }
}

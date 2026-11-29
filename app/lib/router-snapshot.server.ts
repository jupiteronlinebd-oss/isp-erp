import {verifyPassword,type AuthEnv,type StaffSession} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {canManageFeatures} from "./enterprise-controls.server";
import {writeVerifiedBackupChunk,decryptVerifiedBackupChunk,type BackupObjectReceipt} from "../../workers/lib/backup-crypto";

type Env=AuthEnv&{BACKUPS?:R2Bucket;BACKUP_ENCRYPTION_KEY?:string};
const fail=(text:string,status:number)=>new Response(text,{status,headers:{"Cache-Control":"no-store"}});
export async function snapshotOwner(env:Env,actor:StaffSession){
 return Boolean(env.BACKUPS&&/^[0-9a-f]{64}$/i.test(env.BACKUP_ENCRYPTION_KEY||"")&&await canManageFeatures(env,actor));
}
export async function routerSnapshot(env:Env,actor:StaffSession,router:number,form:FormData){
 if(!await snapshotOwner(env,actor)||!env.BACKUPS||!env.BACKUP_ENCRYPTION_KEY)return fail("Snapshot access unavailable",403);
 const tenant=await installationTenant(env),password=form.get("current_password");
 if(typeof password!=="string"||password.length<1||password.length>1024)return fail("Enter your current password",400);
 const claim=await env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','router-snapshot-reauth','Snapshot authorization',? WHERE (SELECT count(*) FROM system_logs WHERE category='router-snapshot-reauth' AND staff_id=? AND created_at>=datetime('now','-10 minutes'))<5").bind(actor.staffId,actor.staffId).run();
 if(!claim.meta.changes)return fail("Too many attempts",429);
 const a=await env.DB.prepare("SELECT a.* FROM staff_auth a JOIN staff s ON s.id=a.staff_id AND s.is_active=1 WHERE s.id=?").bind(actor.staffId).first<Record<string,unknown>>();
 const rounds=a?.password_iterations??a?.iterations;
 if(!a||typeof a.password_hash!=="string"||typeof a.password_salt!=="string"||typeof rounds!=="number"||!await verifyPassword(password,a.password_hash,a.password_salt,rounds))return fail("Authorization rejected",403);
 const kind=form.get("kind");
 if(kind==="archive"){
  const file=form.get("backup");
  if(!(file instanceof File)||file.size<1||file.size>8*1024*1024||!file.name.toLowerCase().endsWith(".backup"))return fail("Choose a native .backup file up to 8 MiB",400);
  const id=crypto.randomUUID(),key="backups/"+id+"/routers/"+tenant+"/"+router+"/native.backup.enc";
  const receipt=await writeVerifiedBackupChunk(env.BACKUPS,env.BACKUP_ENCRYPTION_KEY,id,key,new Uint8Array(await file.arrayBuffer()));
  await env.DB.batch([env.DB.prepare("INSERT INTO reseller_wallet_installation(singleton,tenant_id) VALUES(1,?) ON CONFLICT DO NOTHING").bind(tenant),env.DB.prepare("INSERT INTO router_native_snapshots(tenant_id,router_id,request_id,receipt_json,created_by) VALUES(?,?,?,?,?)").bind(tenant,router,id,JSON.stringify(receipt),actor.staffId),env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'router.snapshot.archive','network','router',?,?)").bind(actor.staffId,String(router),JSON.stringify({id}))]);
  return new Response("Encrypted snapshot stored",{status:201,headers:{"Cache-Control":"no-store"}});
 }
 if(kind!=="rsc"&&kind!=="backup")return fail("Unknown snapshot format",400);
 const native=kind==="backup";
 const query=native?"SELECT request_id,receipt_json FROM router_native_snapshots WHERE tenant_id=? AND router_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1":
 "SELECT request_id,receipt_json FROM mikrotik_v7_export_requests WHERE tenant_id=? AND router_id=? AND status='stored' ORDER BY completed_at_ms DESC LIMIT 1";
 const row=await env.DB.prepare(query).bind(tenant,router).first<{request_id:string;receipt_json:string}>();
 if(!row)return fail("No stored snapshot in this format",404);
 const receipt=JSON.parse(row.receipt_json) as BackupObjectReceipt;
 if(receipt.key!=="backups/"+row.request_id+"/routers/"+tenant+"/"+router+"/"+(native?"native.backup.enc":"export.rsc.enc"))return fail("Snapshot identity mismatch",409);
 const bytes=await decryptVerifiedBackupChunk(env.BACKUPS,env.BACKUP_ENCRYPTION_KEY,row.request_id,receipt);
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'router.snapshot.download','network','router',?,?)").bind(actor.staffId,String(router),JSON.stringify({id:row.request_id,kind})).run();
 return new Response(new Uint8Array(bytes),{headers:{"Content-Type":"application/octet-stream","Content-Disposition":'attachment; filename="router-'+router+'-'+row.request_id+'.'+kind+'"',"Cache-Control":"private,no-store","X-Content-Type-Options":"nosniff"}});
}

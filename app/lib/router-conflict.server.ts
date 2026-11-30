import {encryptPppoeSecret,decryptPppoeSecret} from "./pppoe-secret.server";
export type ConflictMode="erp"|"hybrid"|"router"|"quarantine";
export async function readConflictPolicy(db:D1Database,router:number,ingest=false){
 const routerExpr=ingest?"(SELECT mikrotik_router_id FROM network_ingest_routers WHERE id=?)":"?";
 try{return await db.prepare("SELECT p.mode,p.revision FROM router_conflict_policies p JOIN reseller_wallet_installation i ON i.tenant_id=p.tenant_id WHERE router_id="+routerExpr).bind(router).first<{mode:ConflictMode;revision:number}>();}
 catch(e){if(String(e).includes("no such table: router_conflict_policies"))return null;throw e;}
}
export class RouterConflict extends Error{}
export async function quarantine(db:D1Database,router:number,customer:number,reason:string):Promise<never>{
 await db.prepare("INSERT INTO router_sync_conflicts(router_id,customer_id,reason) VALUES(?,?,?) ON CONFLICT(router_id,customer_id) DO UPDATE SET reason=excluded.reason,last_seen=CURRENT_TIMESTAMP").bind(router,customer,reason).run();
 throw new RouterConflict(reason);
}
type Desired={customerId:number;username:string;enabled:boolean;profile?:string;ciphertext?:string|null};
type Secret={".id":string;name:string;disabled:string|boolean;profile:string;comment?:string;"caller-id"?:string;password?:string};
export async function reconcileSecret(env:{DB:D1Database;PPPOE_ENCRYPTION_KEY?:string},router:number,mode:ConflictMode,subject:Desired,seen:Secret){
 const db=env.DB,customer=subject.customerId,key=seen[".id"].toUpperCase();
 const captured=await db.prepare("SELECT internal_id,username,caller_id FROM router_secret_bindings WHERE router_id=? AND customer_id=?").bind(router,customer).first<{internal_id:string;username:string;caller_id:string|null}>();
 if(!captured&&seen.comment!=="JupiterBD ERP customer "+customer)return quarantine(db,router,customer,"Unverified ownership of existing secret");
 if(captured&&(captured.internal_id!==key||captured.username!==seen.name))return quarantine(db,router,customer,"RouterOS identity changed");
 const current=await db.prepare(`SELECT c.pppoe_secret_ciphertext cipher,coalesce(nullif(c.mikrotik_profile,''),CASE WHEN p.mikrotik_router_id=? THEN p.mikrotik_profile_name END) profile
 FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=? AND c.username=? AND c.archived_at IS NULL AND coalesce(nullif(c.mikrotik_router_id,0),p.mikrotik_router_id)=?`).bind(router,customer,subject.username,router).first<{cipher:string|null;profile:string|null}>();
 if(!current)return quarantine(db,router,customer,"Customer assignment changed");
 const disabled=String(seen.disabled)==="true",mac=seen["caller-id"]||"",profile=subject.profile||current.profile;
 if(!["true","false"].includes(String(seen.disabled))||mac.length>64||typeof seen.profile!=="string"||seen.profile.length>128)return quarantine(db,router,customer,"Invalid router observation");
 const claimed=await db.prepare("INSERT INTO router_secret_bindings(router_id,customer_id,internal_id,username,caller_id,observed_disabled,observed_profile) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING").bind(router,customer,key,seen.name,mac,Number(disabled),seen.profile).run();
 if(!captured&&!claimed.meta.changes)return quarantine(db,router,customer,"RouterOS identity already claimed");
 const patch:Record<string,string>={};
 if(disabled===subject.enabled)patch.disabled=subject.enabled?"false":"true";
 if(profile&&profile!==seen.profile)patch.profile=profile;
 if(typeof seen.password!=="string"||!seen.password||/^\*+$/.test(seen.password)||seen.password.length>1024)return quarantine(db,router,customer,"Router password observation unavailable");
 const saved=current.cipher?await decryptPppoeSecret(current.cipher,env.PPPOE_ENCRYPTION_KEY):null;
 if(mode==="quarantine"&&(Object.keys(patch).length||saved!==seen.password||(captured&&captured.caller_id!==mac)))return quarantine(db,router,customer,"ERP and router observations differ");
 if(mode==="erp"){
  if(saved&&saved!==seen.password)patch.password=saved;
  if(captured?.caller_id!=null&&captured.caller_id!==mac)patch["caller-id"]=captured.caller_id;
 }else if(mode==="router"||mode==="hybrid"){
  const cipher=saved===seen.password?current.cipher:await encryptPppoeSecret(seen.password,env.PPPOE_ENCRYPTION_KEY);
  const result=await db.prepare("UPDATE customers SET pppoe_secret_ciphertext=?,mikrotik_profile=CASE WHEN ?='router' THEN ? ELSE mikrotik_profile END WHERE id=? AND username=? AND pppoe_secret_ciphertext IS ? AND archived_at IS NULL AND coalesce(nullif(mikrotik_router_id,0),(SELECT mikrotik_router_id FROM packages WHERE id=customers.package_id))=?").bind(cipher,mode,seen.profile,customer,subject.username,current.cipher,router).run();
  if(!result.meta.changes)return quarantine(db,router,customer,"Customer changed during reconciliation");
  await db.prepare("UPDATE router_secret_bindings SET caller_id=?,observed_disabled=?,observed_profile=? WHERE router_id=? AND customer_id=? AND internal_id=?").bind(mac,Number(disabled),seen.profile,router,customer,key).run();
  if(mode==="router"&&disabled===subject.enabled)return quarantine(db,router,customer,"Router owns service state; ERP request differs");
  if(mode==="router")return {};
 }
 return patch;
}

import {hardwareAccess} from "../lib/hardware-permissions.server";
import {hardwareAllowed,deviceRight} from "../lib/hardware-permissions";
import {advertisedVendor} from "../lib/network-vendor";
import type {ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
const res=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const admin=(role:string)=>role==="admin"||role==="super_admin";
const authorize=(session:any,type:string)=>admin(session.role)||hasPermission(session,type==="olt"?"network.olt.manage":"network.switch.manage");
async function ownScope(db:D1Database,session:any,branch:number|null,pop:number|null):Promise<boolean>{
 if(admin(session.role))return true;
 if(branch==null)return false;
 const row=await db.prepare(
   "SELECT 1 AS ok FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR (? IS NOT NULL AND pop_id=?)) LIMIT 1"
 ).bind(session.staffId,branch,pop,pop).first();
 return !!row;
}
function ip(v:unknown):string|null{
 const s=String(v||"").trim();
 const p=s.split(".");
 return p.length===4&&p.every(x=>/^\d{1,3}$/.test(x)&&Number(x)<=255)?p.map(Number).join("."):null;
}
async function encryptCommunity(secret:string,key:string,deviceId:number){
 if(!/^[0-9a-f]{64}$/i.test(key))throw new Error("Server encryption key is not configured; community not saved");
 const bytes=new Uint8Array(key.match(/.{2}/g)!.map(x=>parseInt(x,16)));
 const hkdf=await crypto.subtle.importKey("raw",bytes,"HKDF",false,["deriveKey"]);
 const encoder=new TextEncoder();
 const cryptoKey=await crypto.subtle.deriveKey({
   name:"HKDF",hash:"SHA-256",salt:encoder.encode("jupiterbd-network-snmp-v1"),
   info:encoder.encode("device:"+deviceId)
 },hkdf,{name:"AES-GCM",length:256},false,["encrypt"]);
 const nonce=crypto.getRandomValues(new Uint8Array(12));
 const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce},cryptoKey,encoder.encode(secret)));
 const hex=(v:Uint8Array)=>Array.from(v,x=>x.toString(16).padStart(2,"0")).join("");
 return {ciphertext:hex(encrypted),nonce:hex(nonce)};
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return res({success:false,error:"POST required"},405);
 if(!isSameOrigin(request))return res({success:false,error:"Cross-origin request blocked"},403);
 const env=context.cloudflare.env as AuthEnv & {NID_ENCRYPTION_KEY?:string};
 const session=await getStaffSession(env,request);
 if(!session)return res({success:false,error:"Sign in required"},401);
 let form:FormData;
 try{form=await request.formData();}catch{return res({success:false,error:"Form data required"},400);}
 const op=String(form.get("op")||"");
 const id=Number(form.get("id")||0);
 const db=env.DB;
 const candidateId=Number(form.get("candidate_id")||0);
 if(op==="ignore"||op==="approve"){
   if(!Number.isSafeInteger(candidateId)||candidateId<1)return res({success:false,error:"Invalid candidate"},400);
   const candidate=await db.prepare(
     "SELECT c.*,r.branch_id,r.pop_id FROM network_discovery_candidates c JOIN erp_mikrotik_routers r ON r.id=c.router_id WHERE c.id=?"
   ).bind(candidateId).first<any>();
   if(!candidate)return res({success:false,error:"Candidate not found"},404);
   if(!await ownScope(db,session,candidate.branch_id,candidate.pop_id))return res({success:false,error:"Router outside Branch/POP scope"},403);
   if(candidate.device_id)return res({success:false,error:"Already registered; refresh the page"},409);
   const type=String(form.get("device_type")||candidate.device_type_hint||"").toLowerCase();
   if(op==="ignore"&&!((authorize(session,"olt")||authorize(session,"switch"))))
     return res({success:false,error:"Network device manage permission required"},403);
   const right=deviceRight(type,"add");
   if(op==="approve"&&(!right||!hardwareAllowed(await hardwareAccess(db,session),right,candidate.branch_id,candidate.pop_id)||!authorize(session,type)))
     return res({success:false,error:"Confirm type and device manage permission"},403);
   if(op==="ignore"){
     await db.batch([
       db.prepare("UPDATE network_discovery_candidates SET ignored_at=datetime('now'),ignored_by=? WHERE id=? AND device_id IS NULL").bind(session.staffId,candidateId),
       db.prepare("INSERT INTO network_device_activity_audit(router_id,candidate_id,actor_staff_id,action) VALUES(?,?,?,'candidate_ignored')").bind(candidate.router_id,candidateId,session.staffId)
     ]);
     return res({success:true,message:"Candidate ignored (inventory unchanged)"});
   }
   const name=String(form.get("name")||candidate.identity||"").trim().slice(0,100);
   const address=ip(form.get("management_ip")||candidate.management_ip);
   const portRaw=String(form.get("management_port")||"").trim();
   const port=portRaw?(/^\d{1,5}$/.test(portRaw)?Number(portRaw):NaN):161;
   if(!name||!address||!Number.isSafeInteger(port)||port<1||port>65535)
     return res({success:false,error:"Device name, IPv4 management address and valid port required"},400);
   const community=String(form.get("snmp_community")||"");
   if(community&&(!/^[\x21-\x7e]{1,120}$/.test(community)||community.toLowerCase()==="public"))
     return res({success:false,error:"Use a non-default, read-only SNMP community (1–120 printable characters)"},400);
   if(community&&!/^[0-9a-f]{64}$/i.test(env.NID_ENCRYPTION_KEY||""))
     return res({success:false,error:"Private encryption key missing; cannot save SNMP community"},503);
   // Encryption binds the credential to the final inventory ID. If another
   // device claims that ID first, the guarded batch asks the operator to retry.
   const reserved=community?await db.prepare("SELECT max(coalesce((SELECT max(id) FROM network_devices),0),coalesce((SELECT seq FROM sqlite_sequence WHERE name='network_devices'),0))+1 AS id").first<{id:number}>():null;
   const secret=community&&reserved?await encryptCommunity(community,env.NID_ENCRYPTION_KEY!,reserved.id):null;
   if(community&&!secret)return res({success:false,error:"Could not reserve the device ID. Retry."},409);
   const writes=[
     db.prepare(`INSERT INTO network_devices(id,type,device_type,name,ip_address,management_host,management_port,branch_id,pop_id,mac_address,vendor,status,notes,created_by)
       VALUES(CASE WHEN NOT EXISTS(SELECT 1 FROM network_devices d WHERE d.branch_id IS ? AND d.pop_id IS ? AND lower(coalesce(d.device_type,d.type))=?
         AND (d.ip_address=? OR d.management_host=?) AND COALESCE(d.management_port,161)=? AND lower(coalesce(d.status,''))!='archived')
       AND NOT EXISTS(SELECT 1 FROM network_devices WHERE id=?)
       AND EXISTS(SELECT 1 FROM network_discovery_candidates c JOIN erp_mikrotik_routers r ON r.id=c.router_id WHERE c.id=?
         AND c.device_id IS NULL AND c.ignored_at IS NULL AND r.branch_id IS ? AND r.pop_id IS ? AND r.is_active=1)
         THEN ? ELSE json('') END,?,?,?,?,?,?,?,?,?,?,'unknown',?,?)`)
       .bind(candidate.branch_id,candidate.pop_id,type,address,address,port,reserved?.id??null,candidateId,candidate.branch_id,candidate.pop_id,
         reserved?.id??null,type,type,name,address,address,port,candidate.branch_id,candidate.pop_id,candidate.mac_address||null,
         advertisedVendor(candidate.identity,candidate.platform),"Approved discovery candidate #"+candidate.id+" ("+candidate.source+")",session.staffId),
     db.prepare("SELECT changes() AS created_device_rows,last_insert_rowid() AS created_device_id"),
     db.prepare("UPDATE network_discovery_candidates SET device_id=last_insert_rowid() WHERE id=? AND device_id IS NULL AND changes()=1").bind(candidateId),
     db.prepare("INSERT INTO network_device_router_links(device_id,router_id,linked_by) SELECT device_id,router_id,? FROM network_discovery_candidates WHERE id=? AND changes()=1").bind(session.staffId,candidateId),
     db.prepare("INSERT INTO network_device_activity_audit(device_id,router_id,candidate_id,actor_staff_id,action,detail) SELECT device_id,router_id,id,?,'approved',? FROM network_discovery_candidates WHERE id=? AND changes()=1").bind(session.staffId,type,candidateId)
   ];
   if(secret)writes.push(db.prepare("INSERT INTO network_device_snmp_credentials(device_id,ciphertext,nonce,updated_by) SELECT device_id,?,?,? FROM network_discovery_candidates WHERE id=? AND changes()=1").bind(secret.ciphertext,secret.nonce,session.staffId,candidateId));
   // A failed eligibility check aborts the VALUES statement within the batch.
   // Keep its original conflict response; other database errors still surface.
   const committed=await db.batch<{created_device_id:number;created_device_rows:number}>(writes).catch((error:unknown)=>{
     if(/malformed JSON/i.test(error instanceof Error?error.message:String(error)))return null;
     throw error;
   }),created=committed?.[0],receipt=committed?.[1];
   const deviceId=receipt?.results?.[0]?.created_device_id;
   // A key-retention trigger adds a metadata change without adding a second
   // inventory row. The immediate SELECT records direct changes and the ID
   // without disturbing the remaining changes()/last_insert_rowid() chain.
   if(!Array.isArray(committed)||committed.length!==writes.length||!committed.every(r=>r.success)||
      !created||!receipt||
      !Number.isSafeInteger(created?.meta?.changes)||created.meta.changes<1||receipt.results?.length!==1||
      receipt.results[0].created_device_rows!==1||
      typeof deviceId!=="number"||!Number.isSafeInteger(deviceId)||deviceId<=0)
     return res({success:false,error:"This management IP/port already exists for this device type in this Branch/POP, or the observation changed. Refresh discovery."},409);
   return res({success:true,message:"Device registered and linked.",device_id:deviceId});
 }
 if(!Number.isSafeInteger(id)||id<1)return res({success:false,error:"Valid device ID required"},400);
 const device=await db.prepare(
   "SELECT id,lower(coalesce(device_type,type)) AS device_type,branch_id,pop_id,status FROM network_devices WHERE id=?"
 ).bind(id).first<any>();
 if(!device)return res({success:false,error:"Device not found"},404);
 if(!["olt","switch"].includes(device.device_type)||!authorize(session,device.device_type))
   return res({success:false,error:"Device manage permission required"},403);
 if(!hardwareAllowed(await hardwareAccess(db,session),deviceRight(device.device_type,"edit")!,device.branch_id,device.pop_id)||!await ownScope(db,session,device.branch_id,device.pop_id))
   return res({success:false,error:"Device outside your Branch/POP scope"},403);
 if(op==="edit"){
   const name=String(form.get("name")||"").trim().slice(0,100);
   const managementIp=ip(form.get("management_host"));
   const portRaw=String(form.get("management_port")||"").trim();
   const port=portRaw?(/^\d{1,5}$/.test(portRaw)?Number(portRaw):NaN):161;
   if(!name||!managementIp||!Number.isSafeInteger(port)||port<1||port>65535)
     return res({success:false,error:"Name, IPv4 management address and valid port required"},400);
   const existing=await db.prepare(
     "SELECT id FROM network_devices WHERE id!=? AND lower(coalesce(device_type,type))=? AND branch_id IS ? AND pop_id IS ? AND "+
     "(ip_address=? OR management_host=?) AND COALESCE(management_port,161)=? AND lower(coalesce(status,''))!='archived' LIMIT 1"
   ).bind(id,device.device_type,device.branch_id,device.pop_id,managementIp,managementIp,port).first();
   if(existing)return res({success:false,error:"Another registered device of this type uses this management IP/port in this Branch/POP"},409);
   const community=String(form.get("snmp_community")||"");
   if(community&&(!/^[\x21-\x7e]{1,120}$/.test(community)||community.toLowerCase()==="public"))
     return res({success:false,error:"Use a non-default, read-only SNMP community"},400);
   let encrypted:{ciphertext:string;nonce:string}|null=null;
   if(community){
     try{encrypted=await encryptCommunity(community,env.NID_ENCRYPTION_KEY||"",id);}
     catch{return res({success:false,error:"SNMP secret encryption unavailable; no changes saved"},503);}
   }
   const writes=[
     db.prepare(
       "UPDATE network_devices SET name=?,management_host=?,management_port=?,updated_at=datetime('now') WHERE id=? AND branch_id IS ? AND pop_id IS ? AND lower(coalesce(device_type,type))=? AND NOT EXISTS(SELECT 1 FROM network_devices d WHERE d.id!=? AND d.branch_id IS ? AND d.pop_id IS ? AND lower(coalesce(d.device_type,d.type))=? AND (d.ip_address=? OR d.management_host=?) AND COALESCE(d.management_port,161)=? AND lower(coalesce(d.status,''))!='archived')"
     ).bind(name,managementIp,port,id,device.branch_id,device.pop_id,device.device_type,id,device.branch_id,device.pop_id,device.device_type,managementIp,managementIp,port),
     db.prepare(
       "INSERT INTO network_device_activity_audit(device_id,actor_staff_id,action,detail) SELECT ?,?,'edited',? WHERE changes()=1"
     ).bind(id,session.staffId,JSON.stringify({name,management_host:managementIp,management_port:port}))
   ];
   if(encrypted){
     writes.push(db.prepare(
       "INSERT INTO network_device_snmp_credentials(device_id,ciphertext,nonce,updated_by) SELECT ?,?,?,? WHERE changes()=1 "+
       "ON CONFLICT(device_id) DO UPDATE SET ciphertext=excluded.ciphertext,nonce=excluded.nonce,updated_at=datetime('now'),updated_by=excluded.updated_by"
     ).bind(id,encrypted.ciphertext,encrypted.nonce,session.staffId));
     writes.push(db.prepare(
       "INSERT INTO network_device_activity_audit(device_id,actor_staff_id,action) SELECT ?,?,'community_updated' WHERE changes()=1"
     ).bind(id,session.staffId));
   }
   const [edited]=await db.batch(writes);
   if(edited.meta.changes!==1)return res({success:false,error:"Device scope or management endpoint changed. Refresh before editing."},409);
   return res({success:true,message:"Device settings saved; branch/POP, serial and history preserved"});
 }
 if(op==="archive"){
   if(device.status==="archived")return res({success:true,message:"Already archived"});
   await db.batch([
     db.prepare("UPDATE network_devices SET status='archived',updated_at=datetime('now') WHERE id=?").bind(id),
     db.prepare("INSERT INTO network_device_activity_audit(device_id,actor_staff_id,action) VALUES(?,?,'archived')").bind(id,session.staffId)
   ]);
   return res({success:true,message:"Archived without deleting OLT/Switch data or linked customer records"});
 }
 if(op==="unmap"){
   const routerId=Number(form.get("router_id")||0);
   if(!Number.isSafeInteger(routerId)||routerId<1)return res({success:false,error:"Router ID required"},400);
   const router=await db.prepare("SELECT id,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=?").bind(routerId).first<any>();
   if(!router||!await ownScope(db,session,router.branch_id,router.pop_id))
     return res({success:false,error:"Router outside assigned scope"},403);
   await db.batch([
     db.prepare("UPDATE network_device_router_links SET removed_at=datetime('now'),removed_by=? WHERE device_id=? AND router_id=?").bind(session.staffId,id,routerId),
     db.prepare("DELETE FROM network_ingest_device_map WHERE device_id=? AND router_id IN (SELECT id FROM network_ingest_routers WHERE mikrotik_router_id=?)").bind(id,routerId),
     db.prepare("INSERT INTO network_device_activity_audit(device_id,router_id,actor_staff_id,action) VALUES(?,?,?,'router_unmapped')").bind(id,routerId,session.staffId)
   ]);
   return res({success:true,message:"Removed device assignment from router; device remains registered"});
 }
 if(op==="community"){
   const community=String(form.get("snmp_community")||"");
   if(!/^[\x21-\x7e]{1,120}$/.test(community)||community.toLowerCase()==="public")
     return res({success:false,error:"A non-default read-only community (1–120 printable characters) is required"},400);
   try{
     const {ciphertext,nonce}=await encryptCommunity(community,env.NID_ENCRYPTION_KEY||"",id);
     await db.batch([
      db.prepare("INSERT INTO network_device_snmp_credentials(device_id,ciphertext,nonce,updated_by) VALUES(?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET ciphertext=excluded.ciphertext,nonce=excluded.nonce,updated_at=datetime('now'),updated_by=excluded.updated_by").bind(id,ciphertext,nonce,session.staffId),
      db.prepare("INSERT INTO network_device_activity_audit(device_id,actor_staff_id,action) VALUES(?,?,'community_updated')").bind(id,session.staffId)
     ]);
     return res({success:true,message:"Encrypted SNMP community saved. Read-only LAN collector configuration is separate."});
   }catch(e){return res({success:false,error:e instanceof Error?e.message:"Encryption unavailable"},503);}
 }
 return res({success:false,error:"Unsupported operation"},400);
}

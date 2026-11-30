import {digestHex,safeSecretEqual,type AuthEnv} from "./auth.server";
import {getOracleHostBundle} from "./oracle-host-bundle.server";
const encoder=new TextEncoder();
function decodeKey(secret?:string):Uint8Array<ArrayBuffer>{
 if(!secret||!/^[0-9a-f]{64}$/i.test(secret))throw new Error("NID_ENCRYPTION_KEY must be configured before storing SNMP credentials.");
 return Uint8Array.from({length:32},(_,i)=>parseInt(secret.slice(i*2,i*2+2),16));
}
function hex(bytes:Uint8Array){return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
function fromHex(value:string){if(!/^(?:[0-9a-f]{2})+$/i.test(value))throw new Error("Invalid encrypted SNMP credential.");return Uint8Array.from({length:value.length/2},(_,i)=>parseInt(value.slice(i*2,i*2+2),16));}
async function getKey(secret:string|undefined,usage:KeyUsage[]){const root=await crypto.subtle.importKey("raw",decodeKey(secret),"HKDF",false,["deriveKey"]);return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:encoder.encode("jos-erp:nms:credential-salt:v1"),info:encoder.encode("jos-erp:nms:snmp-credential:v1")},root,{name:"AES-GCM",length:256},false,usage);}
export async function encryptNmsSnmpCredential(value:unknown,secret?:string):Promise<string>{const iv=crypto.getRandomValues(new Uint8Array(12)),key=await getKey(secret,["encrypt"]),plain=encoder.encode(JSON.stringify(value)),cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:encoder.encode("jos-erp:nms:snmp-credential:v1")},key,plain);return `nms1.${hex(iv)}.${hex(new Uint8Array(cipher))}`;}
export async function decryptNmsSnmpCredential(value:string,secret?:string):Promise<any>{const parts=value.split(".");if(parts.length!==3||parts[0]!=="nms1")throw new Error("Unsupported encrypted SNMP credential format.");const iv=fromHex(parts[1]);if(iv.length!==12)throw new Error("Invalid encrypted SNMP credential IV.");const key=await getKey(secret,["decrypt"]),plain=await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:encoder.encode("jos-erp:nms:snmp-credential:v1")},key,fromHex(parts[2]));return JSON.parse(new TextDecoder().decode(plain));}


// Oracle config delivery is separate from the existing RouterOS agent token.
const oracleKey="nms.oracle.sync.registration.v1";
const oracleHostKey="nms.oracle.sync.host.v1";
const grantKey=(id:number)=>"nms.oracle.sync.device.v1."+id;
const hashPattern=/^[a-f0-9]{64}$/;
const hexToken=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
type Registration={token_hash:string;generation:string;token_ciphertext?:string};
type Grant={generation:string;authorization_nonce:string;revision:string;expected_sys_name:string;expected_sys_object_id:string;last_result:"pending"|"passed"|"failed";verified_at:string|null;approved:boolean};
type DeviceRow={id:number;kind:string;host:string|null;port:number|null;version:string|null;mode:string|null;ciphertext:string|null;branch_id:number|null;pop_id:number|null;status:string|null;polling_enabled:number|null};
export type OracleSyncEnv=AuthEnv&{NID_ENCRYPTION_KEY?:string};
async function setting(db:D1Database,key:string){
 const row=await db.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<{value:string}>();
 return row?.value??null;
}
function parse<T>(value:string|null):T|null{try{return value?JSON.parse(value) as T:null}catch{return null}}
function registration(raw:string|null){
 const r=parse<Registration>(raw);return r&&hashPattern.test(r.token_hash)&&hashPattern.test(r.generation)?r:null;
}
async function newRegistration(env:OracleSyncEnv,token:string,requireRecovery=false):Promise<Registration>{
 const next:Registration={token_hash:await digestHex(token),generation:hexToken()};
 try{next.token_ciphertext=await encryptNmsSnmpCredential({oracle_config_token:token},env.NID_ENCRYPTION_KEY)}catch(error){if(requireRecovery)throw error}
 return next;
}
function grant(raw:string|null){
 const g=parse<Grant>(raw);
 return g&&hashPattern.test(g.generation)&&hashPattern.test(g.authorization_nonce)&&hashPattern.test(g.revision)&&validIdentity(g.expected_sys_name,g.expected_sys_object_id)&&["pending","passed","failed"].includes(g.last_result)&&typeof g.approved==="boolean"?g:null;
}
function validIdentity(name:unknown,oid:unknown){
 return typeof name==="string"&&name.length>0&&name.length<=255&&name.trim()===name&&!/[\u0000-\u001f\u007f]/.test(name)&&typeof oid==="string"&&oid.length<=128&&/^1(?:\.\d+){3,}$/.test(oid);
}
function ipv4Mode(host:string){
 const p=host.split(".");if(p.length!==4||p.some(v=>!/^(0|[1-9]\d{0,2})$/.test(v)||Number(v)>255))return null;
 const [a,b,c]=p.map(Number);
 if(a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127))return "private";
 if(a===0||a===127||a>=224||(a===169&&b===254)||(a===192&&((b===0&&(c===0||c===2))||(b===88&&c===99)))||(a===198&&(b===18||b===19||(b===51&&c===100)))||(a===203&&b===0&&c===113))return null;
 return "dst_nat";
}
async function rowFor(db:D1Database,id:number,scopeStaffId?:number){
 const scope=scopeStaffId===undefined?"":" AND EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=d.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=d.pop_id))";
 return db.prepare("SELECT d.id,lower(coalesce(d.device_type,d.type,'')) AS kind,coalesce(d.management_host,d.ip_address) AS host,s.snmp_port AS port,s.snmp_version AS version,s.connection_mode AS mode,s.snmp_credential_ciphertext AS ciphertext,d.branch_id,d.pop_id,d.status,s.polling_enabled FROM network_devices d LEFT JOIN nms_device_settings s ON s.device_id=d.id WHERE d.id=?"+scope).bind(id,...(scopeStaffId===undefined?[]:[scopeStaffId])).first<DeviceRow>();
}
async function candidate(env:Pick<OracleSyncEnv,"NID_ENCRYPTION_KEY">,r:DeviceRow|null,name:string,oid:string,authorizationNonce:string){
 if(!r||!["olt","switch"].includes(r.kind)||String(r.status||"").toLowerCase()==="archived"||!r.ciphertext||!r.host||
    !Number.isSafeInteger(r.port)||Number(r.port)<1||Number(r.port)>65535||r.polling_enabled!==0||!validIdentity(name,oid))return null;
 const path=ipv4Mode(r.host);
 if((r.mode==="wireguard_snmp"?path!=="private":r.mode==="direct_snmp"?path!=="dst_nat":true)||
    !["v2c","v3"].includes(String(r.version))||
    (path==="dst_nat"&&r.version!=="v3"))return null;
 const c=await decryptNmsSnmpCredential(r.ciphertext,env.NID_ENCRYPTION_KEY);
 const valid=(v:unknown,min:number,max:number)=>typeof v==="string"&&v.length>=min&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
 // Existing read-only net-snmp collectors support SHA1/AES authPriv.
 let credential:Record<string,string>;
 if(r.version==="v2c"){
   if(!valid(c?.community,1,128)||["public","private"].includes(c.community.toLowerCase()))return null;
   credential={community:c.community};
 }else{
   if(c?.security_level!=="authPriv"||c.auth_protocol!=="SHA1"||c.privacy_protocol!=="AES"||!valid(c.security_name,1,64)||!valid(c.auth_password,8,128)||!valid(c.privacy_password,8,128))return null;
   credential={security_name:c.security_name,auth_password:c.auth_password,privacy_password:c.privacy_password};
 }
 const revision=await digestHex(JSON.stringify([r.id,r.kind,r.host,r.port,r.version,r.mode,r.branch_id,r.pop_id,r.ciphertext,name,oid,authorizationNonce]));
 return {device_id:r.id,kind:r.kind,host:r.host,port:r.port,version:r.version,path_mode:path,expected_sys_name:name,expected_sys_object_id:oid,revision,credential};
}
async function candidateOrNull(env:Pick<OracleSyncEnv,"NID_ENCRYPTION_KEY">,row:DeviceRow|null,name:string,oid:string,authorizationNonce:string){
 try{return await candidate(env,row,name,oid,authorizationNonce)}catch{return null}
}
const noStore=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
const fresh=(stamp:string|null)=>!!stamp&&Date.now()-Date.parse(stamp)>=0&&Date.now()-Date.parse(stamp)<=10*60_000;
// The existing settings store holds hashes, encrypted secrets and bounded grants.
// A conditional UPDATE/INSERT and audit occur in one D1 batch.
// Use one device and registration snapshot for grant authorization, approval and ACK.
const deviceSnapshotSQL="EXISTS(SELECT 1 FROM network_devices d LEFT JOIN nms_device_settings s ON s.device_id=d.id WHERE d.id=? AND lower(coalesce(d.device_type,d.type,''))=? AND coalesce(d.management_host,d.ip_address) IS ? AND s.snmp_port IS ? AND s.snmp_version IS ? AND s.connection_mode IS ? AND s.snmp_credential_ciphertext IS ? AND d.branch_id IS ? AND d.pop_id IS ? AND d.status IS ? AND s.polling_enabled IS ?)";
const registrationSnapshotSQL="EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)";
// One database read snapshot at the last credential/receipt delivery boundary.
// This does not revoke data already delivered to a host; receiver mutations
// must independently recheck the exact grant in their own transaction.
async function oracleSnapshotMatches(db:D1Database,guards:string[],args:(string|number|null)[]){
 const result=await db.prepare("SELECT 1 AS current_snapshot WHERE "+guards.join(" AND ")).bind(...args).first<{current_snapshot:number}>();
 return result?.current_snapshot===1;
}
const deviceSnapshotArgs=(r:DeviceRow)=>[r.id,r.kind,r.host,r.port,r.version,r.mode,r.ciphertext,r.branch_id,r.pop_id,r.status,r.polling_enabled];
// A managed collector receives a device/revision-bound bearer, not the global
// host key or legacy collector bearer. No new persisted secret is necessary.
async function oracleSnmpIngestToken(secret:string|undefined,g:Grant,id:number,kind:"olt"|"switch"){
 const root=await crypto.subtle.importKey("raw",decodeKey(secret),"HKDF",false,["deriveKey"]);
 const key=await crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:encoder.encode("jos-erp:nms:credential-salt:v1"),info:encoder.encode("jos-erp:nms:oracle-snmp-ingest:v1")},root,{name:"HMAC",hash:"SHA-256",length:256},false,["sign"]);
 return hex(new Uint8Array(await crypto.subtle.sign("HMAC",key,encoder.encode(JSON.stringify([g.generation,id,kind,g.revision])))));
}
export type OracleSnmpWriteGuard={sql:string;args:(string|number|null)[];revision:string};
export async function authorizeOracleSnmpWrite(env:Pick<OracleSyncEnv,"DB"|"NID_ENCRYPTION_KEY">,token:string,id:unknown,kind:"olt"|"switch",revision:string,version:unknown):Promise<{guard:OracleSnmpWriteGuard}|{status:401|403|409}>{
 if(!hashPattern.test(token))return {status:401};
 if(typeof id!=="number"||!Number.isSafeInteger(id)||id<1||!hashPattern.test(revision))return {status:409};
 const regRaw=await setting(env.DB,oracleKey),reg=registration(regRaw),key=grantKey(id),raw=await setting(env.DB,key),g=grant(raw);
 if(!reg||regRaw===null||!g||raw===null||g.generation!==reg.generation)return {status:403};
 if(g.revision!==revision||!g.approved||g.last_result!=="passed")return {status:409};
 if(!safeSecretEqual(token,await oracleSnmpIngestToken(env.NID_ENCRYPTION_KEY,g,id,kind)))return {status:401};
 const row=await rowFor(env.DB,id),current=await candidateOrNull(env,row,g.expected_sys_name,g.expected_sys_object_id,g.authorization_nonce);
 if(!row||!current||current.kind!==kind||current.version!==version||current.revision!==revision)return {status:409};
 // These same snapshots are bound inside EVERY mutation of the receiver's
 // transaction. A concurrent revoke, scope/setting edit or key rotation wins.
 return {guard:{sql:"("+registrationSnapshotSQL+" AND "+registrationSnapshotSQL+" AND "+deviceSnapshotSQL+")",args:[oracleKey,regRaw,key,raw,...deviceSnapshotArgs(row)],revision}};
}
async function saveControl(db:D1Database,key:string,previous:string|null,next:unknown,staffId:number,action:string,id:number|null,scopedDevice?:DeviceRow,revisionGuard?:{row:DeviceRow;registration:string},routerGuard?:{row:RouterLink;registration:string;testRaw:string;collectionDeviceId?:number}){
 const value=JSON.stringify(next);
 // Recheck the same Branch/POP and device kind inside the conditional write,
 // rather than relying on an earlier browser or authorization snapshot.
 const scope="EXISTS(SELECT 1 FROM network_devices d JOIN staff_branch_scopes sc ON sc.staff_id=? AND sc.branch_id=d.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=d.pop_id) WHERE d.id=? AND d.branch_id IS ? AND d.pop_id IS ? AND lower(coalesce(d.device_type,d.type,''))=?)";
 const scopeArgs=scopedDevice?[staffId,scopedDevice.id,scopedDevice.branch_id,scopedDevice.pop_id,scopedDevice.kind]:[];
 const checks=[...(scopedDevice?[scope]:[]),...(revisionGuard?[registrationSnapshotSQL,deviceSnapshotSQL]:[]),...(routerGuard?[registrationSnapshotSQL,registrationSnapshotSQL,routerSnapshotSQL]:[]),...(routerGuard?.collectionDeviceId!==undefined?[routerCollectionDeviceSQL]:[])];
 const guardArgs=[...scopeArgs,...(revisionGuard?[oracleKey,revisionGuard.registration,...deviceSnapshotArgs(revisionGuard.row)]:[]),...(routerGuard?[oracleKey,routerGuard.registration,routerGrantKey(routerGuard.row.id),routerGuard.testRaw,...routerSnapshotArgs(routerGuard.row)]:[]),...(routerGuard?.collectionDeviceId!==undefined?routerCollectionDeviceArgs(routerGuard.row,routerGuard.collectionDeviceId):[])];
 const write=previous===null?(checks.length?db.prepare("INSERT OR IGNORE INTO settings(key,value,updated_at) SELECT ?,?,datetime('now') WHERE "+checks.join(" AND ")).bind(key,value,...guardArgs):
 db.prepare("INSERT OR IGNORE INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))").bind(key,value)):
 db.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=?"+(checks.length?" AND "+checks.join(" AND "):"")).bind(value,key,previous,...guardArgs);
 const result=await db.batch([write,db.prepare("INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json) SELECT ?,?,'oracle_config_sync',?,? WHERE changes()=1").bind(staffId,action,id===null?null:String(id),JSON.stringify({device_id:id,changed:true}))]);
 return Number(result[0]?.meta?.changes)===1;
}
async function setupRegistration(env:OracleSyncEnv,staffId:number,raw:string|null,reg:Registration|null):Promise<{raw:string;reg:Registration}|Response>{
 if(reg&&raw!==null)return {raw,reg};
 if(raw!==null)return noStore({success:false,error:"Existing Oracle registration is unavailable; it was not replaced."},409);
 let next:Registration;
 try{next=await newRegistration(env,hexToken(),true)}catch{return noStore({success:false,error:"Protected Oracle installer key storage unavailable."},503)}
 if(await saveControl(env.DB,oracleKey,null,next,staffId,"oracle_sync_create_key",null))return {raw:JSON.stringify(next),reg:next};
 // Another authorized setup won the insert. Reuse its key, never replace it.
 const winnerRaw=await setting(env.DB,oracleKey),winner=registration(winnerRaw);
 return winner&&winnerRaw!==null?{raw:winnerRaw,reg:winner}:noStore({success:false,error:"Oracle registration changed; retry setup."},409);
}
async function installerKey(env:OracleSyncEnv,reg:Registration):Promise<string|null>{
 if(reg.token_ciphertext===undefined)return null;
 const stored=await decryptNmsSnmpCredential(reg.token_ciphertext,env.NID_ENCRYPTION_KEY),value=stored?.oracle_config_token;
 if(typeof value!=="string"||!hashPattern.test(value)||!safeSecretEqual(await digestHex(value),reg.token_hash))throw Error("Invalid stored key");
 return value;
}
async function oracleHostStatus(env:OracleSyncEnv,reg:Registration|null){
 const host=parse<{generation:string;last_seen_at:string;version:string|null}>(await setting(env.DB,oracleHostKey));
 const current=!!reg&&host?.generation===reg.generation&&typeof host.last_seen_at==="string"&&Number.isFinite(Date.parse(host.last_seen_at));
 return {connected:current&&fresh(host.last_seen_at),last_seen_at:current?host.last_seen_at:null,version:current&&typeof host.version==="string"&&hashPattern.test(host.version)?host.version:null};
}
// Called only after staff authentication, same-origin and operation-specific
// permission checks. Delegated callers can never read or replace the host key.
export async function oracleSyncAdmin(env:OracleSyncEnv,staffId:number,body:any,delegated=false){
 const op=body.operation;
 if(delegated&&(!Number.isSafeInteger(staffId)||staffId<1||!Number.isSafeInteger(body.device_id)||body.device_id<1||
    !["oracle_sync_status","oracle_sync_authorize","oracle_sync_approve","oracle_sync_revoke"].includes(op)))
   return noStore({success:false,error:"Scoped Oracle device permission required"},403);
 const raw=await setting(env.DB,oracleKey),reg=registration(raw);
 if(op==="oracle_sync_status"&&body.device_id===undefined)return noStore({success:true,registered:!!reg,host:await oracleHostStatus(env,reg)});
 if(op==="oracle_sync_installer"){
   const current=await setupRegistration(env,staffId,raw,reg);
   if(current instanceof Response)return current;
   let token:string|null;
   try{token=await installerKey(env,current.reg)}catch{return noStore({success:false,error:"Protected Oracle installer key unavailable. Existing keys were not changed."},503)}
   const bundle=await getOracleHostBundle();
   if(await setting(env.DB,oracleKey)!==current.raw)return noStore({success:false,error:"Oracle registration changed; download the installer again."},409);
   return noStore({success:true,installer:{oracle_key:token,key_from_existing_host_required:token===null,version:bundle.version,capabilities:bundle.capabilities}});
 }
 if(op==="oracle_sync_create_key"||op==="oracle_sync_replace_key"){
   if(op==="oracle_sync_create_key"&&raw!==null)return noStore({success:false,error:"Oracle key already exists; use explicit replacement."},409);
   if(op==="oracle_sync_replace_key"&&(!reg||body.confirm_replace!==true))return noStore({success:false,error:"Explicit replacement confirmation required."},400);
   const token=hexToken(),next=await newRegistration(env,token);
   if(!await saveControl(env.DB,oracleKey,raw,next,staffId,op,null))return noStore({success:false,error:"Registration changed; refresh."},409);
   return noStore({success:true,oracle_config_token:token,message:"Copy the Oracle configuration key once. Replacement invalidates previous Oracle grants, not MikroTik tokens."});
 }
 const id=body.device_id;
 if(!Number.isSafeInteger(id)||id<1)return noStore({success:false,error:"Select a valid device."},400);
 const r=await rowFor(env.DB,id,delegated?staffId:undefined);
 if(!r||!["olt","switch"].includes(r.kind))return noStore({success:false,error:"Select an OLT or Switch."},404);
 const scopedDevice=delegated?r:undefined;
 const key=grantKey(id),old=await setting(env.DB,key),g=grant(old);
 const current=g&&reg&&g.generation===reg.generation?await candidateOrNull(env,r,g.expected_sys_name,g.expected_sys_object_id,g.authorization_nonce):null;
 const matches=!!current&&current.revision===g?.revision;
 if(op==="oracle_sync_status")return noStore({success:true,registered:!!reg,authorized:matches,configured:!!g,expected_sys_name:g?.expected_sys_name||"",expected_sys_object_id:g?.expected_sys_object_id||"",last_result:matches?g?.last_result:"pending",verified_at:matches?g?.verified_at:null,approved:matches&&g?.approved===true,needs_reauthorize:!!g&&!matches});
 if(op==="oracle_sync_revoke"){
   if(old===null)return noStore({success:true,message:"No grant exists."});
   if(!await saveControl(env.DB,key,old,{revoked:true},staffId,op,id,scopedDevice))return noStore({success:false,error:"Grant changed; refresh."},409);
   return noStore({success:true,message:"Oracle device permission revoked."});
 }
 if(!reg||raw===null)return noStore({success:false,error:"Generate the Oracle configuration key first."},409);
 const revisionGuard={row:r,registration:raw};
 if(op==="oracle_sync_authorize"){
   if(!validIdentity(body.expected_sys_name,body.expected_sys_object_id))return noStore({success:false,error:"Enter independently verified sysName and sysObjectID."},400);
   // A new authorization must never accept an ACK from an earlier grant, even for identical settings.
   const authorizationNonce=hexToken();
   const c=await candidateOrNull(env,r,body.expected_sys_name,body.expected_sys_object_id,authorizationNonce);
   if(!c)return noStore({success:false,error:"Save a paused Oracle connection with supported read-only credentials and valid IPv4 path first. Public OLT/Switch requires SHA1/AES SNMPv3 authPriv; Switch also requires a locally verified source restriction."},409);
   const next:Grant={generation:reg.generation,authorization_nonce:authorizationNonce,revision:c.revision,expected_sys_name:c.expected_sys_name,expected_sys_object_id:c.expected_sys_object_id,last_result:"pending",verified_at:null,approved:false};
   if(!await saveControl(env.DB,key,old,next,staffId,op,id,scopedDevice,revisionGuard))return noStore({success:false,error:"Grant changed; refresh."},409);
   return noStore({success:true,message:"Current saved revision authorized for Oracle read-only test; collection not approved."});
 }
 if(op==="oracle_sync_approve"){
   if(!matches||!g||g.last_result!=="passed"||!fresh(g.verified_at))return noStore({success:false,error:"A fresh matching Oracle test ACK is required."},409);
   if(!await saveControl(env.DB,key,old,{...g,approved:true},staffId,op,id,scopedDevice,revisionGuard))return noStore({success:false,error:"Grant changed; refresh."},409);
   return noStore({success:true,message:"Verified revision approved for collection on an explicitly enabled Oracle collector."});
 }
 return noStore({success:false,error:"Unknown Oracle sync operation."},400);
}
export async function oracleSyncMachine(request:Request,env:OracleSyncEnv){
 const token=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("Authorization")||"")?.[1];
 const regRaw=await setting(env.DB,oracleKey),reg=registration(regRaw);
 if(!token||!reg||!safeSecretEqual(await digestHex(token),reg.token_hash))return noStore({success:false,error:"Invalid Oracle configuration key"},401);
 const url=new URL(request.url),id=Number(url.searchParams.get("device_id"));
 if(!Number.isSafeInteger(id)||id<1)return noStore({success:false,error:"Device ID required"},400);
 const key=grantKey(id),raw=await setting(env.DB,key),g=grant(raw);
 if(!g||raw===null||regRaw===null||g.generation!==reg.generation)return noStore({success:false,error:"Device not authorized"},403);
 const r=await rowFor(env.DB,id),c=await candidateOrNull(env,r,g.expected_sys_name,g.expected_sys_object_id,g.authorization_nonce);
 if(!r||!c||c.revision!==g.revision)return noStore({success:false,error:"Saved settings changed or unsupported; reauthorize in ERP"},409);
 if(request.method==="GET"){
   // No list/export: this token is limited to explicitly granted device revisions.
   // Check registration, exact grant and full device configuration together
   // after decrypting and (for collection) deriving the scoped ingest token.
   const current=()=>oracleSnapshotMatches(env.DB,[registrationSnapshotSQL,registrationSnapshotSQL,deviceSnapshotSQL],
    [oracleKey,regRaw,key,raw,...deviceSnapshotArgs(r)]);
   if(url.searchParams.get("receipt_only")==="1"){
     // A delivery recheck needs no device credentials, host or SNMP community.
     // It is a snapshot, not a receiver-side transactional authorization lock.
     const revision=url.searchParams.get("revision");
     if(!revision||!hashPattern.test(revision)||revision!==g.revision||!g.approved||g.last_result!=="passed")
       return noStore({success:false,error:"Current approved collection revision required"},409);
     if(!await current())return noStore({success:false,error:"Permission changed; retry configuration"},409);
     return noStore({success:true,device_id:id,kind:c.kind,revision:g.revision,approved:true});
   }
   const collect=url.searchParams.get("collection")==="1"&&g.approved===true&&g.last_result==="passed";
   const ingestToken=collect?await oracleSnmpIngestToken(env.NID_ENCRYPTION_KEY,g,id,c.kind as "olt"|"switch"):undefined;
   // Receipt-only and test-only requests never expose an ingest bearer.
   if(!await current())return noStore({success:false,error:"Permission changed; retry configuration"},409);
   return noStore({success:true,...c,approved:g.approved===true,...(ingestToken?{ingest_token:ingestToken}:{})});
 }
 if(request.method!=="POST")return noStore({success:false,error:"Method not allowed"},405);
 if(!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))return noStore({success:false,error:"JSON required"},415);
 let body:any;
 try{
   if(!request.body)return noStore({success:false,error:"ACK required"},400);
   const reader=request.body.getReader();let size=0;const chunks:Uint8Array[]=[];
   while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>1024){await reader.cancel();return noStore({success:false,error:"ACK too large"},413)}chunks.push(value)}
   const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}body=JSON.parse(new TextDecoder().decode(bytes));
 }catch{return noStore({success:false,error:"Invalid ACK"},400)}
 if(!body||Object.keys(body).some(k=>!["revision","result"].includes(k))||body.revision!==g.revision||!["passed","failed"].includes(body.result))return noStore({success:false,error:"ACK revision or result mismatch"},409);
 // A failed test revokes approval. A later pass needs explicit approval again.
 const next:Grant={...g,last_result:body.result,verified_at:new Date().toISOString(),approved:body.result==="passed"&&g.approved};
 // A test may finish after the configured device moved, was archived or its
 // credentials/path changed. Bind the very same snapshot in the atomic ACK
 // write; comparing the grant alone cannot detect a concurrent device edit.
 // Use the exact stored registration bytes (not a re-serialized object).
 if(!r)return noStore({success:false,error:"Device changed during test"},409);
 const updated=await env.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=? AND "+registrationSnapshotSQL+" AND "+deviceSnapshotSQL).bind(JSON.stringify(next),key,raw,oracleKey,regRaw,...deviceSnapshotArgs(r)).run();
 if(Number(updated.meta?.changes)!==1)return noStore({success:false,error:"Permission changed during test"},409);
 return noStore({success:true,device_id:id,revision:g.revision,result:next.last_result,approved:next.approved});
}


// Oracle router readiness uses the SAME installation configuration registration,
// audit store and machine route. Separate grants cannot replace the live router
// inventory, API credentials, agent token, PPPoE controls or telemetry.
const routerGrantKey=(id:number)=>"nms.oracle.sync.router.v1."+id;
type RouterLink={id:number;telemetry_router_id:number;branch_id:number|null;pop_id:number|null};
const routerReasons=["verified","tcp_unreachable","tls_verification_failed","local_policy_rejected","api_identity_or_resource_failed","api_login_failed","api_identity_failed","api_resource_failed"] as const;
type RouterTestReason=typeof routerReasons[number];
type RouterGrant={generation:string;revision:string;binding:string;host:string;port:number;transport:"api"|"api-ssl";access_mode:"private"|"dst_nat";expected_routerboard_serial:string|null;tls_server_name:string|null;public_plain_api_confirmed?:true;source_restriction_confirmed?:true;private_route_confirmed?:true;ciphertext:string;last_result:"pending"|"passed"|"failed";reason:RouterTestReason|null;verified_at:string|null};
const routerSerial=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9-]{3,64}$/.test(v);
const optionalRouterSerial=(v:unknown):string|null|undefined=>v==null||(typeof v==="string"&&!v.trim())?null:routerSerial(v)?v:undefined;
const optionalTlsServerName=(v:unknown):string|null|undefined=>v==null||(typeof v==="string"&&!v.trim())?null:
 typeof v==="string"&&v.length<=253&&v.includes(".")&&v.split(".").every(label=>/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label))?v:undefined;
const routerCredential=(v:unknown,max:number)=>typeof v==="string"&&v.length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
async function linkedOracleRouter(db:D1Database,id:number){
 return db.prepare("SELECT r.id,t.id AS telemetry_router_id,r.branch_id,r.pop_id FROM erp_mikrotik_routers r JOIN network_ingest_routers t ON t.mikrotik_router_id=r.id AND t.is_active=1 WHERE r.id=? AND r.is_active=1 ORDER BY t.id LIMIT 1").bind(id).first<RouterLink>();
}
const routerBinding=(r:RouterLink)=>JSON.stringify([r.id,r.telemetry_router_id,r.branch_id,r.pop_id]);
// Retain only explicit path evidence; old test grants have no invented attestation.
function routerPathAttestations(g:RouterGrant){
 return {
  ...(g.access_mode==="private"&&g.private_route_confirmed===true?{private_route_confirmed:true as const}:{}),
  ...(g.access_mode==="dst_nat"&&g.source_restriction_confirmed===true?{source_restriction_confirmed:true as const}:{}),
  ...(g.access_mode==="dst_nat"&&g.transport==="api"&&g.public_plain_api_confirmed===true?{public_plain_api_confirmed:true as const}:{})
 };
}
function routerGrant(raw:string|null):RouterGrant|null{
 const g=parse<RouterGrant>(raw);
 const serial=g?optionalRouterSerial(g.expected_routerboard_serial):undefined;
 const tlsName=g?optionalTlsServerName(g.tls_server_name):undefined;
 return g&&hashPattern.test(g.generation)&&hashPattern.test(g.revision)&&typeof g.binding==="string"&&
  typeof g.host==="string"&&ipv4Mode(g.host)===g.access_mode&&Number.isSafeInteger(g.port)&&g.port>=1&&g.port<=65535&&
  ["api","api-ssl"].includes(g.transport)&&(g.transport==="api-ssl"||g.access_mode==="private"||(g.access_mode==="dst_nat"&&g.public_plain_api_confirmed===true&&g.source_restriction_confirmed===true))&&serial!==undefined&&tlsName!==undefined&&(g.transport==="api-ssl"||tlsName===null)&&
  (g.private_route_confirmed===undefined||(g.private_route_confirmed===true&&g.access_mode==="private"))&&
  (g.source_restriction_confirmed===undefined||(g.source_restriction_confirmed===true&&g.access_mode==="dst_nat"))&&
  (g.public_plain_api_confirmed===undefined||(g.public_plain_api_confirmed===true&&g.access_mode==="dst_nat"&&g.transport==="api"))&&
  typeof g.ciphertext==="string"&&g.ciphertext.startsWith("nms1.")&&["pending","passed","failed"].includes(g.last_result)&&
  (g.reason===null||routerReasons.includes(g.reason))?{...g,expected_routerboard_serial:serial,tls_server_name:tlsName}:null;
}
function routerTestStatus(g:RouterGrant|null,reg:Registration|null,row:RouterLink,raw:string|null){
 const current=g&&reg&&g.generation===reg.generation&&g.binding===routerBinding(row);
 return {success:true,registered:!!reg,router_id:row.id,telemetry_router_id:row.telemetry_router_id,credentials_saved:!!current,
   state:current?g.last_result:raw===null?"not_configured":"stale_or_revoked",
   serial_verification:current&&g.last_result==="passed"?(g.expected_routerboard_serial===null?"not_checked":"matched"):"not_tested",
   ...(current?{revision:g.revision,host:g.host,port:g.port,transport:g.transport,reason:g.reason,verified_at:g.verified_at}:{}),
   collection_active:false,erp_ingest_verified:false};
}

export type OracleInventoryTestStatus={
 state:"restricted"|"unavailable"|"not_linked"|"not_configured"|"stale_or_revoked"|"pending"|"passed"|"failed";
 transport?:"api"|"api-ssl";host?:string;port?:number;reason?:RouterTestReason|null;verified_at?:string|null;
 serial_verification?:"matched"|"not_checked"|"not_tested";
};
// Called only with the rows already returned by the authorized router inventory.
// Reuse the current registration/binding validator; never return grant JSON,
// credentials, tokens, generation or revision to the browser. One bounded
// settings read per chunk, not a separate poll or login per router.
export async function withOracleRouterTestStatuses<T extends {id:number;is_active:number;telemetry_router_id:number|null;branch_id:number|null;pop_id:number|null}>(
 db:D1Database,rows:T[],allowed:boolean):Promise<Array<T&{oracle_test:OracleInventoryTestStatus}>>{
 const out=rows.map(row=>({...row,oracle_test:{state:allowed?"not_linked":"restricted"} as OracleInventoryTestStatus}));
 if(!allowed)return out;
 const eligible=out.filter(row=>row.is_active===1&&Number.isSafeInteger(row.id)&&row.id>0&&Number.isSafeInteger(row.telemetry_router_id)&&Number(row.telemetry_router_id)>0);
 const ids=[...new Set(eligible.map(row=>row.id))];
 for(let offset=0;offset<ids.length;offset+=49){
  const chunk=ids.slice(offset,offset+49),selected=new Set(chunk),keys=[oracleKey,...chunk.map(routerGrantKey)];
  try{
   const result=await db.prepare("SELECT key,value FROM settings WHERE key IN ("+keys.map(()=>"?").join(",")+")").bind(...keys).all<{key:string;value:string}>();
   const settings=new Map((result.results||[]).map(row=>[row.key,row.value]));
   const reg=registration(settings.get(oracleKey)??null);
   for(const row of eligible){
    if(!selected.has(row.id))continue;
    const raw=settings.get(routerGrantKey(row.id))??null,g=routerGrant(raw);
    const status=routerTestStatus(g,reg,{id:row.id,telemetry_router_id:row.telemetry_router_id!,branch_id:row.branch_id,pop_id:row.pop_id},raw);
    if(!g||!reg||status.state==="stale_or_revoked"||status.state==="not_configured"){
     row.oracle_test={state:raw===null?"not_configured":"stale_or_revoked"};continue;
    }
    // Malformed terminal evidence must not turn a row green.
    if(g.last_result!=="pending"&&(typeof g.verified_at!=="string"||!Number.isFinite(Date.parse(g.verified_at))||
      (g.last_result==="passed"?g.reason!=="verified":!g.reason||g.reason==="verified"))){
     row.oracle_test={state:"unavailable"};continue;
    }
    row.oracle_test={state:g.last_result,transport:g.transport,host:g.host,port:g.port,reason:g.reason,verified_at:g.verified_at,
      serial_verification:g.last_result==="passed"?(g.expected_routerboard_serial?"matched":"not_checked"):"not_tested"};
   }
  }catch{
   for(const row of eligible)if(selected.has(row.id))row.oracle_test={state:"unavailable"};
  }
 }
 return out;
}


const routerManagementKey=(id:number)=>"nms.oracle.sync.router.management.v1."+id;
const routerSnapshotSQL="EXISTS(SELECT 1 FROM erp_mikrotik_routers r JOIN network_ingest_routers t ON t.id=(SELECT min(t2.id) FROM network_ingest_routers t2 WHERE t2.mikrotik_router_id=r.id AND t2.is_active=1) WHERE r.id=? AND t.id=? AND r.is_active=1 AND r.branch_id IS ? AND r.pop_id IS ?)";
const routerSnapshotArgs=(row:RouterLink)=>[row.id,row.telemetry_router_id,row.branch_id,row.pop_id];
type RouterManagementGrant={generation:string;binding:string;test_revision:string;revision:string;ciphertext:string;staged_at:string};
function routerManagementGrant(raw:string|null):RouterManagementGrant|null{
 const g=parse<RouterManagementGrant>(raw);
 return g&&hashPattern.test(g.generation)&&hashPattern.test(g.test_revision)&&hashPattern.test(g.revision)&&typeof g.binding==="string"&&typeof g.ciphertext==="string"&&g.ciphertext.startsWith("nms1.")&&typeof g.staged_at==="string"&&Number.isFinite(Date.parse(g.staged_at))?g:null;
}
function protectedRouterTest(g:RouterGrant|null,reg:Registration|null,row:RouterLink){
 return !!g&&!!reg&&g.generation===reg.generation&&g.binding===routerBinding(row)&&g.last_result==="passed"&&g.reason==="verified"&&routerSerial(g.expected_routerboard_serial)&&
  (g.access_mode==="private"?g.private_route_confirmed===true:g.transport==="api-ssl"&&g.source_restriction_confirmed===true);
}
function managementStatus(row:RouterLink,reg:Registration|null,g:RouterGrant|null,raw:string|null){
 const m=routerManagementGrant(raw);
 const matches=!!m&&!!reg&&!!g&&m.generation===reg.generation&&m.binding===routerBinding(row)&&m.test_revision===g.revision&&protectedRouterTest(g,reg,row);
 const eligible=protectedRouterTest(g,reg,row)&&fresh(g?.verified_at??null);
 return {success:true,router_id:row.id,state:matches?"credential_staged":raw===null?"not_configured":"stale_or_revoked",
  can_stage:eligible,requires_protected_identity_test:!eligible,...(eligible?{test_revision:g!.revision}:{}),...(matches?{revision:m!.revision,staged_at:m!.staged_at,transport:g!.transport,host:g!.host,port:g!.port}:{}),
  credential_verified:false,management_enabled:false,queue_connected:false};
}
// This is intentionally only protected, exact-router credential enrollment.
// Do not release this credential via the read-only manifest, grant GET or
// ACK. Command claim/attempt ownership and the verified write path are separate
// release gates. A passed read-only test is never proof of write permission.
async function oracleRouterManagementAdmin(env:OracleSyncEnv,staffId:number,body:any,row:RouterLink,regRaw:string|null,reg:Registration|null,testRaw:string|null){
 const op=body.operation,key=routerManagementKey(row.id),raw=await setting(env.DB,key),g=routerGrant(testRaw);
 if(op==="oracle_router_management_status")return noStore(managementStatus(row,reg,g,raw));
 if(op==="oracle_router_management_revoke"){
  if(raw!==null&&!await saveControl(env.DB,key,raw,{revoked:true},staffId,op,row.id))return noStore({success:false,error:"Management authorization changed; refresh."},409);
  return noStore({...managementStatus(row,reg,g,null),message:"Oracle management credential revoked; existing read-only test and active router unchanged."});
 }
 if(op!=="oracle_router_management_stage")return noStore({success:false,error:"Unknown Oracle management operation."},400);
 if(!reg||regRaw===null||!g||testRaw===null||!protectedRouterTest(g,reg,row)||!fresh(g.verified_at))return noStore({success:false,error:"Run a fresh protected API/API-SSL test with the exact RouterBOARD serial before staging management credentials."},409);
 if(body.test_revision!==g.revision)return noStore({success:false,error:"The connection test changed; refresh and verify the exact endpoint."},409);
 if(body.management_confirmed!==true||!routerCredential(body.username,128)||!routerCredential(body.password,256))return noStore({success:false,error:"Explicit dedicated read/write API credentials and management confirmation required."},400);
 let ciphertext:string;
 try{ciphertext=await encryptNmsSnmpCredential({username:body.username,password:body.password},env.NID_ENCRYPTION_KEY)}catch{return noStore({success:false,error:"Encrypted Oracle management storage unavailable."},503)}
 const next:RouterManagementGrant={generation:reg.generation,binding:routerBinding(row),test_revision:g.revision,
  revision:await digestHex(JSON.stringify([reg.generation,routerBinding(row),g.revision,hexToken(),ciphertext])),ciphertext,staged_at:new Date().toISOString()};
 if(!await saveControl(env.DB,key,raw,next,staffId,op,row.id,undefined,undefined,{row,registration:regRaw,testRaw}))return noStore({success:false,error:"Oracle registration, test or router mapping changed; refresh."},409);
 return noStore({...managementStatus(row,reg,g,JSON.stringify(next)),message:"Management credentials staged encrypted. Write execution is not enabled."});
}


/** Draft server-side admission primitive, deliberately NOT exposed by any
 * route. The operator/host credential, permission and exact ACK integration
 * and legacy path exclusion are mandatory before this can be enabled.
 * Unlike the legacy agent poll this never adopts an existing queue row.
 */
const routerManagementApprovalKey=(id:number)=>"nms.oracle.sync.router.management.approval.v1."+id;
// Match the existing interactive ON/OFF permissions and current Branch/POP
// scope in the same SQL statement as reservation, not an earlier session
// snapshot. Revocation at or after the recorded request second fails closed.
// The future prewrite authorization must reuse this guard as well.
const oracleCurrentActorSQL=`EXISTS(SELECT 1 FROM staff actor LEFT JOIN hrm_staff_account_controls ac ON ac.staff_id=actor.id
 WHERE actor.id=ctrl.requested_by_staff_id AND actor.is_active=1 AND COALESCE(ac.login_enabled,1)=1
 AND COALESCE(ac.revoked_after_ms,0)<1000*CAST(strftime('%s',ctrl.requested_at) AS INTEGER)
 AND (actor.role IN ('admin','super_admin') OR (
 EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=actor.id AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))
 AND NOT EXISTS(SELECT 1 FROM (SELECT 'customers.update' AS permission_key UNION ALL SELECT 'network.mikrotik.manage') required
 WHERE NOT EXISTS(SELECT 1 FROM permissions perm WHERE perm.permission_key IN (required.permission_key,'*') AND (
 EXISTS(SELECT 1 FROM hrm_staff_permission_overrides o WHERE o.staff_id=actor.id AND o.permission_id=perm.id AND o.allowed=1)
 OR (NOT EXISTS(SELECT 1 FROM hrm_staff_permission_overrides o WHERE o.staff_id=actor.id AND o.permission_id=perm.id)
 AND EXISTS(SELECT 1 FROM staff_role_assignments sa JOIN roles rr ON rr.id=sa.role_id JOIN role_permissions rp ON rp.role_id=rr.id WHERE sa.staff_id=actor.id AND rp.permission_id=perm.id AND rp.allowed=1))))))))`;
// Hash exact stored settings rather than just the revision identifiers. A
// restage/reapproval with the same visible IDs must not authorize an old intent.
// Never persist raw settings, encrypted credentials or installation keys in
// the attempt journal. All four raw values are separately compared in SQL
// to close the read/hash/write race.
async function oracleManagementSnapshotHash(regRaw:string,testRaw:string,managementRaw:string,approvalRaw:string){
 return digestHex(JSON.stringify(["oracle-management-v1",regRaw,testRaw,managementRaw,approvalRaw]));
}
// The canonical main maintenance policy must be present in the integrated schema.
// Missing schema or a foreign/invalid policy fails closed for new Oracle writes.
// Apply within every reservation/issue/check/consume statement, never to ACK recovery.
const oracleMaintenanceClearSQL=`NOT EXISTS(SELECT 1 FROM router_maintenance_policies mp WHERE mp.router_id=r.id AND (mp.paused IS NOT 0 OR NOT EXISTS(SELECT 1 FROM reseller_wallet_installation mi WHERE mi.singleton=1 AND mi.tenant_id=mp.tenant_id)))`;
const reserveOracleAttemptSQL=`INSERT INTO mikrotik_oracle_command_attempts
 (attempt,customer_id,router_id,telemetry_router_id,control_version,actor_staff_id,branch_id,pop_id,desired_state,pppoe_username,generation,revision,test_revision,grant_snapshot_hash)
 SELECT ?,ctrl.customer_id,?,?,ctrl.version,ctrl.requested_by_staff_id,r.branch_id,r.pop_id,ctrl.desired_state,trim(c.username),?,?,?,?
 FROM customer_connection_control ctrl JOIN customers c ON c.id=ctrl.customer_id
 LEFT JOIN packages p ON p.id=c.package_id
 JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
 WHERE ctrl.customer_id=? AND ctrl.version=? AND ctrl.requested_by_staff_id=? AND ctrl.desired_state=?
 AND ctrl.sync_state='pending' AND ctrl.retry_count=0 AND ctrl.next_retry_at IS NULL
 AND c.archived_at IS NULL AND lower(trim(c.protocol_type))='pppoe'
 AND length(trim(c.username)) BETWEEN 1 AND 128 AND ctrl.requested_pppoe_username=trim(c.username)
 AND COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)=?
 AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired' AND d.router_id<>?)
 AND NOT EXISTS(SELECT 1 FROM customers other WHERE other.id<>c.id AND lower(trim(other.username))=lower(trim(c.username)))
 AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands q WHERE q.customer_id=c.id AND q.status IN ('pending','claimed'))
 AND NOT EXISTS(SELECT 1 FROM mikrotik_oracle_command_attempts a WHERE a.customer_id=c.id AND (a.control_version=ctrl.version OR a.outcome IS NULL OR a.outcome='write_outcome_unconfirmed'))
 AND EXISTS(SELECT 1 FROM mikrotik_dispatch_locks l WHERE l.customer_id=c.id AND l.token=? AND l.expires_at>datetime('now'))
 AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)
 AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)
 AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)
 AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)
 AND ${routerSnapshotSQL}
 AND ${oracleMaintenanceClearSQL}
 AND ${oracleCurrentActorSQL}`;
export async function reserveOraclePppoeAttempt(env:OracleSyncEnv,routerId:number,customerId:number,actor:number,version:number,desired:"on"|"off",dispatchLockToken:string){
 // The eventual caller MUST first enforce current tenant/device/actor RBAC
 // and hold the existing customer dispatch lock. Enrollment alone cannot
 // grant this capability. There is intentionally no approval writer yet.
 if(![routerId,customerId,actor,version].every(n=>Number.isSafeInteger(n)&&n>0)||!["on","off"].includes(desired)||
    typeof dispatchLockToken!=="string"||dispatchLockToken.length<1||dispatchLockToken.length>128)return null;
 const row=await linkedOracleRouter(env.DB,routerId);
 const approvalKey=routerManagementApprovalKey(routerId);
 const [regRaw,testRaw,managementRaw,approvalRaw]=await Promise.all([
  setting(env.DB,oracleKey),setting(env.DB,routerGrantKey(routerId)),
  setting(env.DB,routerManagementKey(routerId)),setting(env.DB,approvalKey)]);
 const reg=registration(regRaw),g=routerGrant(testRaw),m=routerManagementGrant(managementRaw),a=parse<any>(approvalRaw);
 if(!row||!reg||!g||!m||!regRaw||!testRaw||!managementRaw||!approvalRaw||!protectedRouterTest(g,reg,row)||
    m.generation!==reg.generation||m.binding!==routerBinding(row)||m.test_revision!==g.revision||
    !a||a.approved!==true||a.capability!=="pppoe_state"||a.generation!==reg.generation||a.binding!==m.binding||
    a.test_revision!==g.revision||a.management_revision!==m.revision||!Number.isSafeInteger(a.approved_by_staff_id)||a.approved_by_staff_id<1)return null;
 const attempt=hexToken(),snapshotHash=await oracleManagementSnapshotHash(regRaw,testRaw,managementRaw,approvalRaw);
 const result=await env.DB.prepare(reserveOracleAttemptSQL).bind(attempt,row.id,row.telemetry_router_id,reg.generation,m.revision,g.revision,snapshotHash,
  customerId,version,actor,desired,row.id,row.id,dispatchLockToken,oracleKey,regRaw,routerGrantKey(row.id),testRaw,
  routerManagementKey(row.id),managementRaw,approvalKey,approvalRaw,...routerSnapshotArgs(row)).run();
 if(Number(result.meta?.changes)!==1)return null;
 // Return no credential or executable command; exact authorization/ACK must
 // be wired to the existing protected host before any delivery is allowed.
 return env.DB.prepare("SELECT attempt,command_id,router_id,telemetry_router_id,customer_id,control_version,revision FROM mikrotik_oracle_command_attempts WHERE attempt=? AND command_id IS NOT NULL")
  .bind(attempt).first();
}

// Oracle measured monitoring is a separate, explicit read-only authorization.
// It never changes the working RouterOS agent, customer sessions or control queue.
// Source-specific keys in existing NMS samples cannot replace live agent readings.
const routerCollectionKey=(id:number)=>"nms.oracle.sync.router.collection.v1."+id;
const routerCollectionScopeSQL="d.mikrotik_router_id=? AND lower(coalesce(d.device_type,d.type,'')) IN ('mikrotik','router') AND d.branch_id IS ? AND d.pop_id IS ? AND lower(coalesce(d.status,''))<>'archived'";
const routerCollectionDeviceSQL="EXISTS(SELECT 1 FROM network_devices d WHERE d.id=? AND "+routerCollectionScopeSQL+")";
const routerCollectionDeviceArgs=(row:RouterLink,deviceId:number)=>[deviceId,row.id,row.branch_id,row.pop_id];
const validRouterInterface=(v:unknown):v is string=>typeof v==="string"&&v.length>=1&&v.length<=128&&v.trim()===v&&!/[\u0000-\u001f\u007f]/.test(v);
// Only exact canonical unicast IPv4 literals are allowed in this read-only
// RouterOS ping operation. Legacy grants retain their existing target; new
// grants must explicitly authorize their own target.
const validOraclePingTarget=(v:unknown):v is string=>typeof v==="string"&&/^(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}$/.test(v)&&v.split(".").every(x=>Number(x)<=255)&&Number(v.split(".")[0])>0&&Number(v.split(".")[0])<224&&Number(v.split(".")[0])!==127;
type RouterCollectionGrant={generation:string;binding:string;test_revision:string;revision:string;device_id:number;bandwidth_interface:string;ping_enabled:boolean;ping_target?:string};
const oraclePingTarget=(c:RouterCollectionGrant)=>c.ping_target??"1.1.1.1";
const oraclePingFields=(c:RouterCollectionGrant)=>c.ping_target===undefined?{}:{ping_target:c.ping_target};
function routerCollectionGrant(raw:string|null):RouterCollectionGrant|null{
 const g=parse<RouterCollectionGrant>(raw);
 return g&&hashPattern.test(g.generation)&&hashPattern.test(g.test_revision)&&hashPattern.test(g.revision)&&typeof g.binding==="string"&&Number.isSafeInteger(g.device_id)&&g.device_id>0&&validRouterInterface(g.bandwidth_interface)&&typeof g.ping_enabled==="boolean"&&(g.ping_target===undefined||g.ping_enabled&&validOraclePingTarget(g.ping_target))?g:null;
}
async function collectionDeviceMatches(db:D1Database,row:RouterLink,deviceId:number){
 const found=await db.prepare("SELECT "+routerCollectionDeviceSQL+" AS allowed").bind(...routerCollectionDeviceArgs(row,deviceId)).first<{allowed:number}>();
 return found?.allowed===1;
}
async function currentRouterCollection(env:OracleSyncEnv,row:RouterLink,reg:Registration|null,g:RouterGrant|null,raw:string|null){
 const c=routerCollectionGrant(raw);
 return c&&reg&&g&&c.generation===reg.generation&&c.binding===routerBinding(row)&&c.test_revision===g.revision&&protectedRouterTest(g,reg,row)&&await collectionDeviceMatches(env.DB,row,c.device_id)?c:null;
}
function oracleRouterMetricKeys(c:RouterCollectionGrant){
 return ["cpu_load_percent","memory_total_bytes","memory_free_bytes","active_pppoe_sessions","rx_bps","tx_bps","sample_seconds",
  ...(c.ping_enabled?["sent","received","packet_loss_percent","min_rtt_us","avg_rtt_us","max_rtt_us"].map(field=>"ping_"+oraclePingTarget(c)+"_"+field):[])];
}
// Read back only the latest complete, exact event of the current grant. A
// recent receipt is evidence of ERP ingest, not proof that the host is still
// running. Do not mix with agent telemetry or another revision's history.
async function readOracleRouterMeasurement(env:OracleSyncEnv,row:RouterLink,c:RouterCollectionGrant,regRaw:string,testRaw:string,raw:string){
 const key=routerCollectionKey(row.id),entity="oracle-router:"+row.id,prefix="oracle:v1:"+c.revision+":";
 const guard="("+[registrationSnapshotSQL,registrationSnapshotSQL,registrationSnapshotSQL,routerSnapshotSQL,routerCollectionDeviceSQL].join(" AND ")+")";
 const args=[oracleKey,regRaw,routerGrantKey(row.id),testRaw,key,raw,...routerSnapshotArgs(row),...routerCollectionDeviceArgs(row,c.device_id)];
 const result=await env.DB.batch([
  env.DB.prepare("SELECT "+guard+" AS authorized").bind(...args),
  env.DB.prepare("SELECT metric_key,metric_value,metric_text,source_timestamp FROM nms_metric_samples WHERE device_id=? AND entity_kind='device' AND entity_key=? AND agent_id IS NULL AND substr(metric_text,1,?)=? AND "+guard+" ORDER BY source_timestamp DESC,metric_key LIMIT 14").bind(c.device_id,entity,prefix.length,prefix,...args)
 ]);
 if((result[0]?.results?.[0] as {authorized?:number}|undefined)?.authorized!==1)return null;
 const rows=(result[1]?.results||[]) as {metric_key:string;metric_value:number|null;metric_text:string;source_timestamp:string}[];
 if(!rows.length)return {measurement_state:"no_sample",erp_ingest_verified:false};
 const invalid={measurement_state:"invalid",erp_ingest_verified:false};
 const {source_timestamp:stamp,metric_text:meta}=rows[0],time=Date.parse(stamp);
 if(!Number.isFinite(time)||new Date(time).toISOString()!==stamp||time>Date.now()+60000||typeof meta!=="string"||!meta.startsWith(prefix))return invalid;
 const parts=meta.slice(prefix.length).split(":");
 if(parts.length!==2||!parts.every(part=>hashPattern.test(part)))return invalid;
 const keys=oracleRouterMetricKeys(c);
 const latest=rows.filter(r=>r.source_timestamp===stamp);
 if(latest.length!==keys.length||latest.some(r=>r.metric_text!==meta||!keys.includes(r.metric_key)))return invalid;
 const values=new Map(latest.map(r=>[r.metric_key,r.metric_value]));
 if(values.size!==keys.length||keys.some(k=>!values.has(k)))return invalid;
 const metrics=keys.map(k=>({key:k,value:values.get(k)!}));
 if(await digestHex(JSON.stringify([c.revision,row.id,c.device_id,parts[0],stamp,metrics]))!==parts[1])return invalid;
 const recent=fresh(stamp);
 return {measurement_state:recent?"fresh":"stale",erp_ingest_verified:recent,last_measurement:{source_timestamp:stamp,source:"oracle-router",metrics}};
}
async function oracleRouterCollectionAdmin(env:OracleSyncEnv,staffId:number,body:any,row:RouterLink,regRaw:string|null,reg:Registration|null,testRaw:string|null){
 const op=body.operation,key=routerCollectionKey(row.id),raw=await setting(env.DB,key),g=routerGrant(testRaw);
 if(op==="oracle_router_collection_options"){
  const unavailable={success:true,router_id:row.id,can_authorize:false,devices:[]};
  if(!reg||regRaw===null||!g||testRaw===null||!protectedRouterTest(g,reg,row)||!fresh(g.verified_at))return noStore(unavailable);
  // Picker and grant use the same router/device scope. Never return credentials.
  const guard="("+[registrationSnapshotSQL,registrationSnapshotSQL,routerSnapshotSQL].join(" AND ")+")";
  const args=[oracleKey,regRaw,routerGrantKey(row.id),testRaw,...routerSnapshotArgs(row)];
  try{
   const result=await env.DB.batch([
    env.DB.prepare("SELECT "+guard+" AS authorized").bind(...args),
    env.DB.prepare("SELECT d.id,d.name FROM network_devices d WHERE "+routerCollectionScopeSQL+" AND "+guard+" ORDER BY d.id LIMIT 100").bind(row.id,row.branch_id,row.pop_id,...args)
   ]);
   if((result[0]?.results?.[0] as {authorized?:number}|undefined)?.authorized!==1)return noStore({success:false,error:"Router or test changed; refresh."},409);
   return noStore({success:true,router_id:row.id,can_authorize:true,test_revision:g.revision,devices:result[1]?.results||[]});
  }catch{return noStore({success:false,error:"Collection options unavailable"},503)}
 }
 if(op==="oracle_router_collection_revoke"){
  if(raw!==null&&!await saveControl(env.DB,key,raw,{revoked:true},staffId,op,row.id))return noStore({success:false,error:"Collection authorization changed; refresh."},409);
  return noStore({success:true,state:"revoked",collection_active:false,erp_ingest_verified:false});
 }
 if(op==="oracle_router_collection_status"){
  const c=await currentRouterCollection(env,row,reg,g,raw);
  if(!c||regRaw===null||testRaw===null||raw===null)return noStore({success:true,state:raw===null?"not_configured":"stale_or_revoked",collection_active:false,erp_ingest_verified:false,measurement_state:"unavailable"});
  try{
   const readback=await readOracleRouterMeasurement(env,row,c,regRaw,testRaw,raw);
   if(!readback)return noStore({success:false,error:"Collection authorization changed; refresh."},409);
   return noStore({success:true,state:"authorized",revision:c.revision,device_id:c.device_id,bandwidth_interface:c.bandwidth_interface,ping_enabled:c.ping_enabled,...oraclePingFields(c),collection_active:false,...readback});
  }catch{return noStore({success:false,error:"Measurement readback unavailable"},503)}
 }
 if(op!=="oracle_router_collection_authorize")return noStore({success:false,error:"Unknown Oracle collection operation."},400);
 if(!reg||regRaw===null||!g||testRaw===null||!protectedRouterTest(g,reg,row)||!fresh(g.verified_at)||body.test_revision!==g.revision)
  return noStore({success:false,error:"Fresh exact protected API test and independently verified RouterBOARD serial required."},409);
 if(body.collection_confirmed!==true||!Number.isSafeInteger(body.device_id)||body.device_id<1||!validRouterInterface(body.bandwidth_interface)||typeof body.ping_enabled!=="boolean"||(body.ping_enabled?!validOraclePingTarget(body.ping_target):body.ping_target!==undefined))
  return noStore({success:false,error:"Explicit read-only collection confirmation, linked NMS device, verified interface and a valid IPv4 ping target when enabled required."},400);
 if(!await collectionDeviceMatches(env.DB,row,body.device_id))return noStore({success:false,error:"NMS device must belong to this router and Branch/POP."},409);
 const c:RouterCollectionGrant={generation:reg.generation,binding:routerBinding(row),test_revision:g.revision,device_id:body.device_id,bandwidth_interface:body.bandwidth_interface,ping_enabled:body.ping_enabled,...(body.ping_enabled?{ping_target:body.ping_target}:{}),
  revision:await digestHex(JSON.stringify([reg.generation,routerBinding(row),g.revision,body.device_id,body.bandwidth_interface,body.ping_enabled,body.ping_target??null,hexToken()]))};
 if(!await saveControl(env.DB,key,raw,c,staffId,op,row.id,undefined,undefined,{row,registration:regRaw,testRaw,collectionDeviceId:c.device_id}))
  return noStore({success:false,error:"Router, device or test changed during authorization."},409);
 return noStore({success:true,state:"authorized",revision:c.revision,device_id:c.device_id,collection_active:false,erp_ingest_verified:false});
}
async function oracleRouterMeasurementToken(secret:string|undefined,c:RouterCollectionGrant,row:RouterLink){
 const root=await crypto.subtle.importKey("raw",decodeKey(secret),"HKDF",false,["deriveKey"]);
 const key=await crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:encoder.encode("jos-erp:nms:credential-salt:v1"),info:encoder.encode("jos-erp:nms:oracle-router-measurement:v1")},root,{name:"HMAC",hash:"SHA-256",length:256},false,["sign"]);
 return hex(new Uint8Array(await crypto.subtle.sign("HMAC",key,encoder.encode(JSON.stringify([c.generation,row.id,c.device_id,c.test_revision,c.revision])))));
}
async function oracleRouterCollectionConfig(env:OracleSyncEnv,row:RouterLink,regRaw:string|null,reg:Registration|null,testRaw:string|null,g:RouterGrant,request:Request){
 const key=routerCollectionKey(row.id),raw=await setting(env.DB,key),c=await currentRouterCollection(env,row,reg,g,raw);
 if(!c||regRaw===null||testRaw===null||raw===null||new URL(request.url).searchParams.get("revision")!==c.revision)return noStore({success:false,error:"Current exact collection authorization required."},409);
 let credential:any,ingest_token:string;
 try{credential=await decryptNmsSnmpCredential(g.ciphertext,env.NID_ENCRYPTION_KEY);ingest_token=await oracleRouterMeasurementToken(env.NID_ENCRYPTION_KEY,c,row)}catch{return noStore({success:false,error:"Oracle credential unavailable"},503)}
 if(!routerCredential(credential?.username,128)||!routerCredential(credential?.password,256))return noStore({success:false,error:"Oracle credential unavailable"},503);
 if(!await oracleSnapshotMatches(env.DB,[registrationSnapshotSQL,registrationSnapshotSQL,registrationSnapshotSQL,routerSnapshotSQL,routerCollectionDeviceSQL],
  [oracleKey,regRaw,routerGrantKey(row.id),testRaw,key,raw,...routerSnapshotArgs(row),...routerCollectionDeviceArgs(row,c.device_id)]))
  return noStore({success:false,error:"Collection authorization changed."},409);
 return noStore({success:true,router_id:row.id,telemetry_router_id:row.telemetry_router_id,device_id:c.device_id,revision:c.revision,test_revision:c.test_revision,bandwidth_interface:c.bandwidth_interface,ping_enabled:c.ping_enabled,...oraclePingFields(c),
  host:g.host,port:g.port,transport:g.transport,access_mode:g.access_mode,expected_routerboard_serial:g.expected_routerboard_serial,tls_server_name:g.tls_server_name,...routerPathAttestations(g),
  credential:{username:credential.username,password:credential.password},ingest_token,collection_active:false,erp_ingest_verified:false});
}
async function readOracleRouterJson(request:Request,maxBytes=1024):Promise<{ok:true;body:any}|{ok:false;large:boolean}>{
 const reader=request.body?.getReader();
 if(!reader)return {ok:false,large:false};
 try{
  let size=0;const chunks:Uint8Array[]=[];
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>maxBytes){await reader.cancel().catch(()=>{});return {ok:false,large:true}}chunks.push(value)}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}
  return {ok:true,body:JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes))};
 }catch{return {ok:false,large:false}}
 finally{reader.releaseLock()}
}
function exactObjectKeys(v:any,keys:string[]){
 return !!v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===keys.slice().sort().join(",");
}
function boundedNumber(v:unknown,min:number,max:number,integer=false):v is number{
 return typeof v==="number"&&Number.isFinite(v)&&v>=min&&v<=max&&(!integer||Number.isSafeInteger(v));
}

// Exact host result contract for the existing durable execute_claim_once
// journal. A global installation bearer alone is never sufficient for an ACK.
function normalizeOracleManagementAck(b:any){
 if(!exactObjectKeys(b,["binding","result"]))return null;
 const v=b.binding,p=v?.path,q=b.result;
 if(!exactObjectKeys(v,["endpoint","router_id","telemetry_router_id","command_id","customer_id","control_version","attempt","revision","desired_state","username_hash","path"])||
 !exactObjectKeys(p,["ip","port","transport","access_mode","tls_server_name","serial"])||
 !exactObjectKeys(q,["id","control_version","success","outcome"]))return null;
 if(typeof v.endpoint!=="string"||v.endpoint.length>2048||!v.endpoint.startsWith("https://")||
 ![v.router_id,v.telemetry_router_id,v.command_id,v.customer_id,v.control_version].every(n=>boundedNumber(n,1,Number.MAX_SAFE_INTEGER,true))||
 typeof v.attempt!=="string"||!hashPattern.test(v.attempt)||typeof v.revision!=="string"||!hashPattern.test(v.revision)||
 !["on","off"].includes(v.desired_state)||typeof v.username_hash!=="string"||!hashPattern.test(v.username_hash)||
 typeof p.ip!=="string"||!ipv4Mode(p.ip)||!boundedNumber(p.port,1,65535,true)||!["api","api-ssl"].includes(p.transport)||
 !["private","dst_nat"].includes(p.access_mode)||ipv4Mode(p.ip)!==p.access_mode||
 (p.access_mode==="dst_nat"&&p.transport!=="api-ssl")||
 !(p.tls_server_name===null||(p.transport==="api-ssl"&&typeof p.tls_server_name==="string"&&optionalTlsServerName(p.tls_server_name)===p.tls_server_name))||
 !routerSerial(p.serial)||q.id!==v.command_id||q.control_version!==v.control_version||
 !["verified","rejected_before_write","write_outcome_unconfirmed"].includes(q.outcome)||q.success!==(q.outcome==="verified"))return null;
 try{const endpoint=new URL(v.endpoint);if(/\s/.test(v.endpoint)||endpoint.protocol!=="https:"||!endpoint.hostname||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||endpoint.pathname!=="/api/nms/agent-config")return null;}catch{return null}
 // Fixed order, typed primitive fields only. The issuance handler must store
 // this same serialization from the server-verified immutable claim.
 const binding={endpoint:v.endpoint,router_id:v.router_id,telemetry_router_id:v.telemetry_router_id,command_id:v.command_id,customer_id:v.customer_id,control_version:v.control_version,attempt:v.attempt,revision:v.revision,desired_state:v.desired_state,username_hash:v.username_hash,path:{ip:p.ip,port:p.port,transport:p.transport,access_mode:p.access_mode,tls_server_name:p.tls_server_name,serial:p.serial}};
 return {binding,result:{id:q.id,control_version:q.control_version,success:q.success,outcome:q.outcome}};
}
// Final pre-write gate for the existing immutable delivery proof.
// Delivery issuance remains disabled until credential verification and exclusive
// legacy drain are wired. Lost response must never authorize replay.
const oracleManagementCurrentIntentSQL=`a.generation=? AND a.revision=? AND a.test_revision=? AND a.grant_snapshot_hash=? AND a.outcome IS NULL
 AND datetime(a.reserved_at)>datetime('now','-5 minutes') AND datetime(a.reserved_at)<=datetime('now')

 AND q.customer_id=a.customer_id AND q.router_id=a.router_id AND q.status='claimed'
 AND q.operation='sync' AND q.force_password=0 AND q.attempt_count=1
 AND ctrl.version=a.control_version AND ctrl.requested_by_staff_id=a.actor_staff_id
 AND ctrl.desired_state=a.desired_state AND ctrl.requested_pppoe_username=a.pppoe_username
 AND ctrl.sync_state='pending' AND ctrl.retry_count=0 AND ctrl.next_retry_at IS NULL
 AND c.archived_at IS NULL AND lower(trim(c.protocol_type))='pppoe' AND trim(c.username)=a.pppoe_username
 AND COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)=a.router_id
 AND r.is_active=1 AND r.branch_id IS a.branch_id AND r.pop_id IS a.pop_id
 AND a.telemetry_router_id=(SELECT min(t.id) FROM network_ingest_routers t WHERE t.mikrotik_router_id=r.id AND t.is_active=1)
 AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired' AND d.router_id<>a.router_id)
 AND NOT EXISTS(SELECT 1 FROM customers other WHERE other.id<>c.id AND lower(trim(other.username))=lower(trim(c.username)))
 AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands other WHERE other.customer_id=c.id AND other.id<>q.id AND other.status IN ('pending','claimed'))
 AND NOT EXISTS(SELECT 1 FROM mikrotik_dispatch_locks l WHERE l.customer_id=c.id AND l.expires_at>datetime('now'))
 AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)
 AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)
 AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)
 AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)
 AND ${oracleMaintenanceClearSQL}
 AND ${oracleCurrentActorSQL}`;
const oracleManagementAuthorizationGuard=`attempt=? AND token_hash=? AND binding_json=?
 AND EXISTS(SELECT 1 FROM mikrotik_oracle_command_attempts a
 JOIN mikrotik_agent_commands q ON q.id=a.command_id
 JOIN customer_connection_control ctrl ON ctrl.customer_id=a.customer_id
 JOIN customers c ON c.id=a.customer_id LEFT JOIN packages p ON p.id=c.package_id
 JOIN erp_mikrotik_routers r ON r.id=a.router_id
 WHERE a.attempt=mikrotik_oracle_command_delivery.attempt

 AND a.desired_state=json_extract(mikrotik_oracle_command_delivery.binding_json,'$.desired_state')
 AND datetime(mikrotik_oracle_command_delivery.issued_at)>datetime('now','-2 minutes') AND datetime(mikrotik_oracle_command_delivery.issued_at)<=datetime('now')
 AND datetime(mikrotik_oracle_command_delivery.issued_at)>=datetime(a.reserved_at)
 AND ${oracleManagementCurrentIntentSQL})`;
// Issue a single immutable delivery proof only for a still-current owned intent.
// The same actor, settings, queue, freshness and mapping predicate is reused by CHECK/CONSUME.
const oracleManagementIssueSQL=`INSERT INTO mikrotik_oracle_command_delivery(attempt,token_hash,binding_json)
 SELECT a.attempt,?,? FROM mikrotik_oracle_command_attempts a
 JOIN mikrotik_agent_commands q ON q.id=a.command_id
 JOIN customer_connection_control ctrl ON ctrl.customer_id=a.customer_id
 JOIN customers c ON c.id=a.customer_id LEFT JOIN packages p ON p.id=c.package_id
 JOIN erp_mikrotik_routers r ON r.id=a.router_id
 WHERE a.attempt=? AND a.router_id=? AND a.telemetry_router_id=? AND a.pppoe_username=? AND a.desired_state=?
 AND NOT EXISTS(SELECT 1 FROM mikrotik_oracle_command_delivery d WHERE d.attempt=a.attempt)
 AND ${oracleManagementCurrentIntentSQL}`;
const oracleManagementAuthorizeSQL=`UPDATE mikrotik_oracle_command_delivery SET authorized_at=datetime('now') WHERE ${oracleManagementAuthorizationGuard} AND authorized_at IS NULL`;
const oracleManagementCheckSQL=`SELECT 1 AS allowed FROM mikrotik_oracle_command_delivery WHERE ${oracleManagementAuthorizationGuard}
 AND (authorized_at IS NULL OR (datetime(authorized_at)>datetime('now','-45 seconds')
 AND datetime(authorized_at)<=datetime('now') AND datetime(authorized_at)>=datetime(issued_at)))`;
// Internal issuer: no route invokes this until separate management-credential
// verification, exclusive legacy drain and locally authorized delivery are wired.
// No arbitrary endpoint/path/username supplied by a host. A lost response
// leaves the existing reservation fenced; never mint a second attempt token.
async function issueOraclePppoeDelivery(env:OracleSyncEnv,endpoint:string,routerId:number,attempt:string,regRaw:string,reg:Registration){
 if(!Number.isSafeInteger(routerId)||routerId<1||!hashPattern.test(attempt))return null;
 const row=await linkedOracleRouter(env.DB,routerId);
 if(!row)return null;
 const testKey=routerGrantKey(row.id),managementKey=routerManagementKey(row.id),approvalKey=routerManagementApprovalKey(row.id);
 const [testRaw,managementRaw,approvalRaw]=await Promise.all([setting(env.DB,testKey),setting(env.DB,managementKey),setting(env.DB,approvalKey)]);
 const g=routerGrant(testRaw),m=routerManagementGrant(managementRaw),a=parse<any>(approvalRaw);
 if(!g||!m||!testRaw||!managementRaw||!approvalRaw||!protectedRouterTest(g,reg,row)||
    m.generation!==reg.generation||m.binding!==routerBinding(row)||m.test_revision!==g.revision||
    !a||a.approved!==true||a.capability!=="pppoe_state"||a.generation!==reg.generation||a.binding!==m.binding||
    a.test_revision!==g.revision||a.management_revision!==m.revision||!Number.isSafeInteger(a.approved_by_staff_id)||a.approved_by_staff_id<1)return null;
 const intent=await env.DB.prepare("SELECT command_id,customer_id,control_version,pppoe_username,desired_state FROM mikrotik_oracle_command_attempts WHERE attempt=? AND router_id=? AND telemetry_router_id=? AND outcome IS NULL")
  .bind(attempt,row.id,row.telemetry_router_id).first<{command_id:number;customer_id:number;control_version:number;pppoe_username:string;desired_state:string}>();
 if(!intent||typeof intent.pppoe_username!=="string"||intent.pppoe_username.length<1||intent.pppoe_username.length>128||
    intent.pppoe_username.trim()!==intent.pppoe_username||/[\u0000-\u001f\u007f]/.test(intent.pppoe_username))return null;
 const candidate={endpoint,router_id:row.id,telemetry_router_id:row.telemetry_router_id,command_id:intent.command_id,customer_id:intent.customer_id,control_version:intent.control_version,
  attempt,revision:m.revision,desired_state:intent.desired_state,username_hash:await digestHex("oracle-pppoe-state-v1\n"+attempt+"\n"+intent.pppoe_username),
  path:{ip:g.host,port:g.port,transport:g.transport,access_mode:g.access_mode,tls_server_name:g.tls_server_name??null,serial:g.expected_routerboard_serial}};
 const validated=normalizeOracleManagementAck({binding:candidate,result:{id:intent.command_id,control_version:intent.control_version,success:false,outcome:"rejected_before_write"}});
 if(!validated)return null;
 const attemptToken=hexToken(),snapshotHash=await oracleManagementSnapshotHash(regRaw,testRaw,managementRaw,approvalRaw);
 const result=await env.DB.prepare(oracleManagementIssueSQL).bind(await digestHex(attemptToken),JSON.stringify(validated.binding),attempt,row.id,row.telemetry_router_id,intent.pppoe_username,intent.desired_state,
  reg.generation,m.revision,g.revision,snapshotHash,oracleKey,regRaw,testKey,testRaw,managementKey,managementRaw,approvalKey,approvalRaw).run();
 if(Number(result.meta?.changes)!==1)return null;
 return {binding:validated.binding,username:intent.pppoe_username,attempt_token:attemptToken};
}

// Server-side current claim check and one-shot prewrite authorization.
// The check shares every live scope/grant/queue predicate with the consume
// and never extends, creates or reissues a permit. The 45-second ceiling
// mirrors the existing bounded host RouterOS I/O budget; the host also uses
// a monotonic deadline beginning before the consume request. No issuer route
// until exclusive legacy drain and verified credential proof.
async function authorizeOraclePppoeDelivery(env:OracleSyncEnv,binding:NonNullable<ReturnType<typeof normalizeOracleManagementAck>>["binding"],attemptToken:string,regRaw:string,reg:Registration,mode:"check"|"consume"){
 if(mode!=="check"&&mode!=="consume")return false;
 if(!hashPattern.test(attemptToken))return false;
 const row=await linkedOracleRouter(env.DB,binding.router_id);
 if(!row||row.telemetry_router_id!==binding.telemetry_router_id)return false;
 const testKey=routerGrantKey(row.id),managementKey=routerManagementKey(row.id),approvalKey=routerManagementApprovalKey(row.id);
 const [testRaw,managementRaw,approvalRaw]=await Promise.all([setting(env.DB,testKey),setting(env.DB,managementKey),setting(env.DB,approvalKey)]);
 const g=routerGrant(testRaw),m=routerManagementGrant(managementRaw),a=parse<any>(approvalRaw);
 if(!g||!m||!testRaw||!managementRaw||!approvalRaw||!protectedRouterTest(g,reg,row)||
    m.generation!==reg.generation||m.binding!==routerBinding(row)||m.test_revision!==g.revision||binding.revision!==m.revision||
    !a||a.approved!==true||a.capability!=="pppoe_state"||a.generation!==reg.generation||a.binding!==m.binding||
    a.test_revision!==g.revision||a.management_revision!==m.revision||!Number.isSafeInteger(a.approved_by_staff_id)||a.approved_by_staff_id<1)return false;
 const p=binding.path;
 if(p.ip!==g.host||p.port!==g.port||p.transport!==g.transport||p.access_mode!==g.access_mode||
    p.tls_server_name!==(g.tls_server_name??null)||p.serial!==g.expected_routerboard_serial)return false;
 // Bind the immutable reserved subscriber and intended state, not merely
 // the queue ID. Attempt-salted hash keeps the raw username out of the
 // host journal and ACK (it is a pseudonym, not a credential).
 const intent=await env.DB.prepare("SELECT pppoe_username,desired_state FROM mikrotik_oracle_command_attempts WHERE attempt=? AND command_id=? AND router_id=? AND customer_id=? AND control_version=?")
  .bind(binding.attempt,binding.command_id,binding.router_id,binding.customer_id,binding.control_version).first<{pppoe_username:string;desired_state:string}>();
 if(!intent||intent.desired_state!==binding.desired_state||
    await digestHex("oracle-pppoe-state-v1\n"+binding.attempt+"\n"+intent.pppoe_username)!==binding.username_hash)return false;
 const snapshotHash=await oracleManagementSnapshotHash(regRaw,testRaw,managementRaw,approvalRaw);
 const statement=env.DB.prepare(mode==="check"?oracleManagementCheckSQL:oracleManagementAuthorizeSQL).bind(binding.attempt,await digestHex(attemptToken),JSON.stringify(binding),
  reg.generation,m.revision,g.revision,snapshotHash,oracleKey,regRaw,testKey,testRaw,managementKey,managementRaw,approvalKey,approvalRaw);
 if(mode==="check")return (await statement.first<{allowed:number}>())?.allowed===1;
 const result=await statement.run();
 return Number(result.meta?.changes)===1;
}
// Exact transport contract for already issued attempts only. The issuer remains
// unreachable until verified credential proof and exclusive legacy drain are wired.
// Both modes require the already authenticated installation plus the exact
// per-attempt token. A lost consume response must never be retried as a write.
async function oracleManagementAuthorize(request:Request,env:OracleSyncEnv,url:URL,regRaw:string,reg:Registration){
 const query=url.searchParams,keys=["collector","router_id","management_authorize"];
 const mode=query.get("management_authorize");
 if([...query.keys()].length!==keys.length||keys.some(k=>query.getAll(k).length!==1)||query.get("collector")!=="oracle-router"||(mode!=="check"&&mode!=="consume"))return noStore({success:false,error:"Exact management authorization selector required"},400);
 if(request.method!=="POST")return noStore({success:false,error:"POST required"},405);
 if((request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase()!=="application/json")return noStore({success:false,error:"JSON required"},415);
 const token=request.headers.get("X-Oracle-Attempt-Token");
 if(!token||!hashPattern.test(token))return noStore({success:false,error:"Attempt authorization required"},403);
 const parsed=await readOracleRouterJson(request,4096);
 if(!parsed.ok)return noStore({success:false,error:"Invalid management authorization"},parsed.large?413:400);
 const b=parsed.body;
 // The result wrapper exists only to reuse the canonical binding validator.
 // No synthetic result is stored, projected or returned.
 const validated=normalizeOracleManagementAck({binding:b,result:{id:b?.command_id,control_version:b?.control_version,success:false,outcome:"rejected_before_write"}});
 if(!validated||String(validated.binding.router_id)!==query.get("router_id"))return noStore({success:false,error:"Invalid management authorization binding"},400);
 try{
  if(!await authorizeOraclePppoeDelivery(env,validated.binding,token,regRaw,reg,mode))return noStore({success:false,error:"Exact management authorization unavailable"},403);
  return noStore(validated.binding);
 }catch{return noStore({success:false,error:"Management authorization unavailable"},503)}
}

// Reconcile only an expired reservation that never issued a delivery or whose
// exact delivery is durably unconsumed after BOTH authorization windows elapsed.
// A consumed, malformed or uncertain permit remains fenced, even after expiry.
// This predicate and terminal receipt commit atomically with permit consumption.
// Internal only: do not schedule or expose until exclusive legacy drain,
// credential verification and terminal host receipt conflict handling are wired.
// Never automatically requeue or resolve a consumed/uncertain attempt.
const oracleManagementExpireUnusedSQL=`INSERT INTO mikrotik_oracle_command_receipts(attempt,command_id,customer_id,router_id,telemetry_router_id,control_version,generation,revision,test_revision,outcome)
 SELECT a.attempt,a.command_id,a.customer_id,a.router_id,a.telemetry_router_id,a.control_version,a.generation,a.revision,a.test_revision,'rejected_before_write'
 FROM mikrotik_oracle_command_attempts a JOIN mikrotik_agent_commands q ON q.id=a.command_id
 WHERE a.attempt=? AND a.router_id=? AND a.generation=? AND a.outcome IS NULL
 AND datetime(a.reserved_at)<=datetime('now','-5 minutes')
 AND q.status='claimed' AND q.router_id=a.router_id AND q.customer_id=a.customer_id
 AND NOT EXISTS(SELECT 1 FROM mikrotik_oracle_command_delivery d WHERE d.attempt=a.attempt AND (
 d.authorized_at IS NOT NULL OR datetime(d.issued_at) IS NULL
 OR datetime(d.issued_at)<datetime(a.reserved_at)
 OR datetime(d.issued_at)>=datetime(a.reserved_at,'+5 minutes')
 OR datetime(d.issued_at)>datetime('now','-2 minutes')))
 AND NOT EXISTS(SELECT 1 FROM mikrotik_oracle_command_receipts r WHERE r.attempt=a.attempt)
 AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)`;
async function expireUnusedOraclePppoeAttempt(env:OracleSyncEnv,routerId:number,attempt:string,regRaw:string,reg:Registration){
 if(!Number.isSafeInteger(routerId)||routerId<1||!hashPattern.test(attempt))return false;
 const result=await env.DB.prepare(oracleManagementExpireUnusedSQL)
  .bind(attempt,routerId,reg.generation,oracleKey,regRaw).run();
 return Number(result.meta?.changes)===1;
}

const oracleManagementReceiptGuard=`a.attempt=? AND a.router_id=? AND a.generation=? AND d.token_hash=? AND d.binding_json=?
 AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)`;
const oracleManagementReceiptInsert=`INSERT INTO mikrotik_oracle_command_receipts(attempt,command_id,customer_id,router_id,telemetry_router_id,control_version,generation,revision,test_revision,outcome)
 SELECT a.attempt,a.command_id,a.customer_id,a.router_id,a.telemetry_router_id,a.control_version,a.generation,a.revision,a.test_revision,?
 FROM mikrotik_oracle_command_attempts a JOIN mikrotik_oracle_command_delivery d ON d.attempt=a.attempt
 WHERE ${oracleManagementReceiptGuard} AND a.outcome IS NULL
  AND (? IN ('rejected_before_write','write_outcome_unconfirmed') OR d.authorized_at IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM mikrotik_oracle_command_receipts r WHERE r.attempt=a.attempt)`;
const oracleManagementReceiptRead=`SELECT r.outcome FROM mikrotik_oracle_command_attempts a
 JOIN mikrotik_oracle_command_delivery d ON d.attempt=a.attempt
 JOIN mikrotik_oracle_command_receipts r ON r.attempt=a.attempt
 WHERE ${oracleManagementReceiptGuard} AND r.outcome=a.outcome
 AND (r.outcome<>'verified' OR d.authorized_at IS NOT NULL)`;
async function oracleManagementAck(request:Request,env:OracleSyncEnv,url:URL,regRaw:string,reg:Registration){
 const query=url.searchParams,keys=["collector","router_id","management_ack"];
 if([...query.keys()].length!==keys.length||keys.some(k=>query.getAll(k).length!==1)||query.get("collector")!=="oracle-router"||query.get("management_ack")!=="1")return noStore({success:false,error:"Exact management ACK selector required"},400);
 if(request.method!=="POST")return noStore({success:false,error:"POST required"},405);
 if((request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase()!=="application/json")return noStore({success:false,error:"JSON required"},415);
 const token=request.headers.get("X-Oracle-Attempt-Token");
 if(!token||!hashPattern.test(token))return noStore({success:false,error:"Attempt authorization required"},403);
 const parsed=await readOracleRouterJson(request,4096);
 if(!parsed.ok)return noStore({success:false,error:"Invalid management ACK"},parsed.large?413:400);
 const ack=normalizeOracleManagementAck(parsed.body);
 if(!ack||String(ack.binding.router_id)!==query.get("router_id"))return noStore({success:false,error:"Invalid management ACK binding"},400);
 const args=[ack.binding.attempt,ack.binding.router_id,reg.generation,await digestHex(token),JSON.stringify(ack.binding),oracleKey,regRaw];
 try{
  // The receipt insert and projection are one SQLite transaction. Exact
  // duplicates read the existing result; mismatched outcomes never replace it.
  // Revoking the device grant after execution does not erase historical
  // evidence, but a revoked installation key cannot publish or read a receipt.
  // A failed/uncertain pre-consume attempt may terminate without a permit.
  // Only verified success needs a consumed permit; uncertainty remains fenced.
  await env.DB.prepare(oracleManagementReceiptInsert).bind(ack.result.outcome,...args,ack.result.outcome).run();
  const receipt=await env.DB.prepare(oracleManagementReceiptRead).bind(...args).first<{outcome:string}>();
  if(!receipt)return noStore({success:false,error:"Exact authorized receipt unavailable"},403);
  if(receipt.outcome!==ack.result.outcome){
   // Only an exact, immutable, unconsumed rejection can resolve a host's
   // conservative uncertainty. Never resolve a claimed success or consumed
   // permit by substituting a different outcome. Preserve the original receipt.
   if(ack.result.outcome==="write_outcome_unconfirmed"&&receipt.outcome==="rejected_before_write"){
    const terminal=await env.DB.prepare(oracleManagementReceiptRead+" AND d.authorized_at IS NULL AND r.outcome='rejected_before_write'").bind(...args).first<{outcome:string}>();
    if(terminal?.outcome==="rejected_before_write")return noStore({resolution:"unconsumed_permit",terminal:{binding:ack.binding,result:{id:ack.result.id,control_version:ack.result.control_version,success:false,outcome:terminal.outcome}}},409);
   }
   return noStore({success:false,error:"Terminal management receipt differs"},409);
  }
  // Existing host callback expects its exact credential-free record.
  return noStore(ack);
 }catch{return noStore({success:false,error:"Management receipt unavailable; retain journal"},503)}
}

function normalizeOracleRouterMeasurement(b:any,c:RouterCollectionGrant){
 const expected=["revision","event_id","source_timestamp","measured",...(c.ping_enabled?["ping"]:[])];
 if(!exactObjectKeys(b,expected)||b.revision!==c.revision||typeof b.event_id!=="string"||!hashPattern.test(b.event_id)||typeof b.source_timestamp!=="string")return null;
 const ms=Date.parse(b.source_timestamp),now=Date.now();
 if(!Number.isFinite(ms)||new Date(ms).toISOString()!==b.source_timestamp||ms<now-10*60_000||ms>now+60_000)return null;
 const m=b.measured,fields=["cpu_load_percent","memory_total_bytes","memory_free_bytes","active_pppoe_sessions","rx_bps","tx_bps","sample_seconds"];
 if(!exactObjectKeys(m,fields)||!boundedNumber(m.cpu_load_percent,0,100,true)||!boundedNumber(m.memory_total_bytes,1,Number.MAX_SAFE_INTEGER,true)||!boundedNumber(m.memory_free_bytes,0,m.memory_total_bytes,true)||!boundedNumber(m.active_pppoe_sessions,0,25000,true)||!boundedNumber(m.rx_bps,0,Number.MAX_SAFE_INTEGER,true)||!boundedNumber(m.tx_bps,0,Number.MAX_SAFE_INTEGER,true)||!boundedNumber(m.sample_seconds,2,8))return null;
 const metrics:{key:string;value:number|null}[]=fields.map(key=>({key,value:m[key]}));
 if(c.ping_enabled){
  const p=b.ping;
  if(!exactObjectKeys(p,["target","sent","received","packet_loss_percent","min_rtt_us","avg_rtt_us","max_rtt_us"])||p.target!==oraclePingTarget(c)||p.sent!==3||!boundedNumber(p.received,0,3,true)||!boundedNumber(p.packet_loss_percent,0,100)||p.packet_loss_percent!==Math.round((3-p.received)*10000/3)/100)return null;
  if(p.received===0){if(p.min_rtt_us!==null||p.avg_rtt_us!==null||p.max_rtt_us!==null)return null}
  else if(!boundedNumber(p.min_rtt_us,0,10000000,true)||!boundedNumber(p.max_rtt_us,p.min_rtt_us,10000000,true)||!boundedNumber(p.avg_rtt_us,p.min_rtt_us,p.max_rtt_us))return null;
  for(const field of ["sent","received","packet_loss_percent","min_rtt_us","avg_rtt_us","max_rtt_us"])metrics.push({key:"ping_"+oraclePingTarget(c)+"_"+field,value:p[field]});
 }
 return {event_id:b.event_id,source_timestamp:b.source_timestamp,metrics};
}
// Existing NMS table, separate reserved source, atomic revision/device guard.
// The batch receipt identifies exact retained metric rows, never live customer
// sessions, alerts, another collector or an Oracle host service activation.
// A lost acknowledgement may outlive the ingest freshness window. This GET
// verifies an already-retained exact event without inserting, updating, or
// making the old observation fresh. A superseded/revoked grant cannot read it.
async function readOracleRouterExactReceipt(env:OracleSyncEnv,url:URL,row:RouterLink,c:RouterCollectionGrant,regRaw:string,testRaw:string,raw:string){
 const q=url.searchParams,allowed=["collector","router_id","measurements","receipt_only","revision","event_id","source_timestamp","payload_hash"];
 if([...q.keys()].length!==allowed.length||allowed.some(k=>q.getAll(k).length!==1)||q.get("revision")!==c.revision)return noStore({success:false,error:"Exact receipt required"},400);
 const event=q.get("event_id")||"",stamp=q.get("source_timestamp")||"",hash=q.get("payload_hash")||"",ms=Date.parse(stamp);
 if(!hashPattern.test(event)||!hashPattern.test(hash)||!Number.isFinite(ms)||new Date(ms).toISOString()!==stamp||ms>Date.now()+60_000)return noStore({success:false,error:"Invalid receipt identity"},400);
 const guard="("+[registrationSnapshotSQL,registrationSnapshotSQL,registrationSnapshotSQL,routerSnapshotSQL,routerCollectionDeviceSQL].join(" AND ")+")";
 const args=[oracleKey,regRaw,routerGrantKey(row.id),testRaw,routerCollectionKey(row.id),raw,...routerSnapshotArgs(row),...routerCollectionDeviceArgs(row,c.device_id)];
 const result=await env.DB.batch([
  env.DB.prepare("SELECT "+guard+" AS authorized").bind(...args),
  env.DB.prepare("SELECT metric_key,metric_value,metric_text,agent_id FROM nms_metric_samples WHERE device_id=? AND entity_kind='device' AND entity_key=? AND source_timestamp=? AND "+guard+" ORDER BY metric_key LIMIT 14").bind(c.device_id,"oracle-router:"+row.id,stamp,...args)
 ]);
 // A failed or incomplete D1 batch is not proof of receipt absence. Only
 // successful SELECTs with actual result arrays may authorize archival.
 if(result.length!==2||result.some(r=>r?.success!==true||!Array.isArray(r.results))||result[0].results.length!==1)throw Error("Incomplete exact receipt query");
 const authorized=(result[0]?.results?.[0] as {authorized?:number}|undefined)?.authorized;
 if(authorized===0)return noStore({success:false,error:"Measurement authorization changed"},409);
 if(authorized!==1)throw Error("Missing receipt authorization result");
 const rows=result[1].results as {metric_key:string;metric_value:number|null;metric_text:string;agent_id:number|null}[];
 if(!rows.length)return noStore({success:false,receipt_state:"not_retained",error:"Exact receipt not retained",router_id:row.id,device_id:c.device_id,revision:c.revision,event_id:event,source_timestamp:stamp,payload_hash:hash},404);
 const keys=oracleRouterMetricKeys(c),meta="oracle:v1:"+c.revision+":"+event+":"+hash;
 const values=new Map(rows.map(v=>[v.metric_key,v.metric_value]));
 if(rows.length!==keys.length||values.size!==keys.length||rows.some(v=>v.agent_id!==null||v.metric_text!==meta||!keys.includes(v.metric_key))||keys.some(k=>!values.has(k)))return noStore({success:false,error:"Conflicting retained receipt"},409);
 const metrics=keys.map(k=>({key:k,value:values.get(k)!}));
 if(await digestHex(JSON.stringify([c.revision,row.id,c.device_id,event,stamp,metrics]))!==hash)return noStore({success:false,error:"Conflicting retained receipt"},409);
 return noStore({success:true,router_id:row.id,device_id:c.device_id,revision:c.revision,event_id:event,source_timestamp:stamp,accepted_metrics:metrics.length,payload_hash:hash});
}
async function ingestOracleRouterMeasurement(request:Request,env:OracleSyncEnv,url:URL){
 const receiptOnly=url.searchParams.get("receipt_only")==="1";
 if(url.searchParams.has("receipt_only")&&!receiptOnly)return noStore({success:false,error:"Invalid receipt selector"},400);
 if(request.method!==(receiptOnly?"GET":"POST"))return noStore({success:false,error:receiptOnly?"GET required":"POST required"},405);
 const token=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("Authorization")||"")?.[1];
 if(!token)return noStore({success:false,error:"Invalid measurement credential"},401);
 const id=Number(url.searchParams.get("router_id"));
 if(!Number.isSafeInteger(id)||id<1||url.searchParams.has("host_manifest")||url.searchParams.has("host_bundle")||url.searchParams.has("collection"))return noStore({success:false,error:"Exact router required"},400);
 try{
  const regRaw=await setting(env.DB,oracleKey),reg=registration(regRaw),row=await linkedOracleRouter(env.DB,id),testKey=routerGrantKey(id),testRaw=await setting(env.DB,testKey),g=routerGrant(testRaw),key=routerCollectionKey(id),raw=await setting(env.DB,key);
  const c=row?await currentRouterCollection(env,row,reg,g,raw):null;
  if(!c||!row||regRaw===null||testRaw===null||raw===null)return noStore({success:false,error:"Measurement authorization unavailable"},403);
  if(!safeSecretEqual(token,await oracleRouterMeasurementToken(env.NID_ENCRYPTION_KEY,c,row)))return noStore({success:false,error:"Invalid measurement credential"},401);
  if(receiptOnly)return await readOracleRouterExactReceipt(env,url,row,c,regRaw,testRaw,raw);
  if(!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))return noStore({success:false,error:"JSON required"},415);
  const parsed=await readOracleRouterJson(request,4096);
  if(!parsed.ok)return noStore({success:false,error:parsed.large?"Measurement too large":"Invalid measurement JSON"},parsed.large?413:400);
  const sample=normalizeOracleRouterMeasurement(parsed.body,c);
  if(!sample)return noStore({success:false,error:"Invalid or stale measurement"},422);
  const entity="oracle-router:"+id,stamp=sample.source_timestamp,metrics=JSON.stringify(sample.metrics);
  const payloadHash=await digestHex(JSON.stringify([c.revision,row.id,c.device_id,sample.event_id,stamp,sample.metrics]));
  const meta="oracle:v1:"+c.revision+":"+sample.event_id+":"+payloadHash;
  const guard="("+[registrationSnapshotSQL,registrationSnapshotSQL,registrationSnapshotSQL,routerSnapshotSQL,routerCollectionDeviceSQL].join(" AND ")+")";
  const args=[oracleKey,regRaw,testKey,testRaw,key,raw,...routerSnapshotArgs(row),...routerCollectionDeviceArgs(row,c.device_id)];
  // The event is immutable within its device/source/revision while any
  // of its metric rows are retained. A retry cannot turn an older reading
  // into a fresh observation merely by changing its source timestamp.
  // Preserve the existing retention boundary and the exact same-time ACK.
  const eventPrefix="oracle:v1:"+c.revision+":"+sample.event_id+":";
  const conflict="(EXISTS(SELECT 1 FROM nms_metric_samples s WHERE s.device_id=? AND s.entity_kind='device' AND s.entity_key=? AND s.source_timestamp=? AND (s.agent_id IS NOT NULL OR s.metric_text IS NOT ? OR NOT EXISTS(SELECT 1 FROM json_each(?) r WHERE json_extract(r.value,'$.key')=s.metric_key AND json_extract(r.value,'$.value') IS s.metric_value))) OR EXISTS(SELECT 1 FROM nms_metric_samples s WHERE s.device_id=? AND s.entity_kind='device' AND s.entity_key=? AND s.source_timestamp<>? AND substr(s.metric_text,1,length(?))=?))";
  const conflictArgs=[c.device_id,entity,stamp,meta,metrics,c.device_id,entity,stamp,eventPrefix,eventPrefix];
  const result=await env.DB.batch([
   env.DB.prepare("SELECT "+guard+" AS authorized,"+conflict+" AS conflict").bind(...args,...conflictArgs),
   env.DB.prepare("INSERT INTO nms_metric_samples(device_id,entity_kind,entity_key,metric_key,metric_value,metric_text,source_timestamp,agent_id) SELECT ?,'device',?,json_extract(r.value,'$.key'),json_extract(r.value,'$.value'),?,?,NULL FROM json_each(?) r WHERE "+guard+" AND NOT "+conflict+" ON CONFLICT(device_id,entity_kind,entity_key,metric_key,source_timestamp) DO NOTHING").bind(c.device_id,entity,meta,stamp,metrics,...args,...conflictArgs),
   env.DB.prepare("SELECT COUNT(*) AS retained FROM nms_metric_samples s JOIN json_each(?) r ON s.metric_key=json_extract(r.value,'$.key') AND s.metric_value IS json_extract(r.value,'$.value') WHERE s.device_id=? AND s.entity_kind='device' AND s.entity_key=? AND s.source_timestamp=? AND s.metric_text=? AND s.agent_id IS NULL").bind(metrics,c.device_id,entity,stamp,meta)
  ]);
  const check=result[0]?.results?.[0] as {authorized?:number;conflict?:number}|undefined;
  if(check?.authorized===0)return noStore({success:false,error:"Measurement authorization changed"},409);
  if(check?.authorized!==1)throw Error("Missing authorization result");
  if(check.conflict===1)return noStore({success:false,error:"Conflicting retained measurement event or timestamp"},409);
  if(check.conflict!==0||Number((result[2]?.results?.[0] as any)?.retained)!==sample.metrics.length)throw Error("Missing exact measurement commit");
  return noStore({success:true,router_id:id,device_id:c.device_id,revision:c.revision,event_id:sample.event_id,source_timestamp:stamp,accepted_metrics:sample.metrics.length,payload_hash:payloadHash});
 }catch{return noStore({success:false,error:"Measurement storage unavailable"},503)}
}

// Caller must be an authenticated same-origin administrator with router manage
// permission. New or changed endpoints need explicit new read-only credentials;
// unchanged endpoints may reuse the encrypted credential only at the exact revision.
export async function oracleRouterAdmin(env:OracleSyncEnv,staffId:number,body:any){
 const id=body.router_id,op=body.operation;
 if(!Number.isSafeInteger(id)||id<1)return noStore({success:false,error:"Select an existing linked router."},400);
 const row=await linkedOracleRouter(env.DB,id);
 if(!row)return noStore({success:false,error:"Active inventory and HTTPS telemetry link required."},404);
 let regRaw=await setting(env.DB,oracleKey),reg=registration(regRaw);
 const key=routerGrantKey(id),raw=await setting(env.DB,key);
 if(typeof op==="string"&&op.startsWith("oracle_router_management_"))return oracleRouterManagementAdmin(env,staffId,body,row,regRaw,reg,raw);
 if(typeof op==="string"&&op.startsWith("oracle_router_collection_"))return oracleRouterCollectionAdmin(env,staffId,body,row,regRaw,reg,raw);
 if(op==="oracle_router_status")return noStore(routerTestStatus(routerGrant(raw),reg,row,raw));
 if(op==="oracle_router_revoke"){
   if(raw!==null&&!await saveControl(env.DB,key,raw,{revoked:true},staffId,op,id))return noStore({success:false,error:"Oracle test changed; refresh."},409);
   return noStore({success:true,message:"Oracle router test revoked; active router unchanged."});
 }
 if(op!=="oracle_router_stage")return noStore({success:false,error:"Unknown Oracle router operation."},400);
 const host=body.host,port=body.port,transport=body.transport;
 let serial=optionalRouterSerial(body.expected_routerboard_serial),tlsName=optionalTlsServerName(body.tls_server_name);
 const access=typeof host==="string"?ipv4Mode(host):null;
 const invalidRouterCandidate=(error:string)=>noStore({success:false,error},400);
 if(!access)return invalidRouterCandidate("Enter a valid public IPv4 or protected private IPv4 address.");
 if(!Number.isSafeInteger(port)||port<1||port>65535)return invalidRouterCandidate("Enter a custom API port between 1 and 65535.");
 if(!["api","api-ssl"].includes(transport))return invalidRouterCandidate("Select RouterOS API or API-SSL.");
 if(serial===undefined)return invalidRouterCandidate("An optional RouterBOARD serial must contain 3–64 letters, digits or hyphens.");
 if(tlsName===undefined||(transport==="api"&&tlsName!==null))return invalidRouterCandidate("Enter a valid optional TLS certificate DNS name for API-SSL only.");
 const previous=routerGrant(raw);
 const current=!!previous&&!!reg&&previous.generation===reg.generation&&previous.binding===routerBinding(row);
 const sameEndpoint=current&&previous!.host===host&&previous!.port===port&&previous!.transport===transport;
 if(body.expected_revision!==undefined&&(!current||body.expected_revision!==previous!.revision))return noStore({success:false,error:"Saved connection changed; reopen Edit and retry."},409);
 const reuseRevision=sameEndpoint&&body.expected_revision===previous!.revision;
 // When a compact edit leaves advanced pins empty, preserve the existing pins.
 // Older explicit clients without expected_revision keep their prior contract.
 if(reuseRevision){if(serial===null)serial=previous!.expected_routerboard_serial;if(tlsName===null)tlsName=previous!.tls_server_name;}
 let username=body.username,password=body.password;
 const reuseCredential=username===""||password==="";
 if(reuseCredential){
  if(!reuseRevision||serial!==previous!.expected_routerboard_serial||tlsName!==previous!.tls_server_name)return invalidRouterCandidate("Enter both credentials for a new or changed endpoint or identity.");
  let saved:any;
  try{saved=await decryptNmsSnmpCredential(previous!.ciphertext,env.NID_ENCRYPTION_KEY)}catch{return noStore({success:false,error:"Saved credentials unavailable; enter new credentials."},503)}
  if(!routerCredential(saved?.username,128)||!routerCredential(saved?.password,256))return invalidRouterCandidate("Saved credentials unavailable; enter new credentials.");
  if(username==="")username=saved.username;
  if(password===""){if(username!==saved.username)return invalidRouterCandidate("Enter a new password when changing username.");password=saved.password;}
 }
 if(!routerCredential(username,128)||!routerCredential(password,256))return invalidRouterCandidate("Enter the dedicated read-only API username and password.");
 if(body.read_only_confirmed!==true)return invalidRouterCandidate("Verify and confirm the dedicated read-only API credentials.");
 const publicPlain=access==="dst_nat"&&transport==="api";
 if(access==="dst_nat"&&body.source_restriction_confirmed!==true)return invalidRouterCandidate("Verify and confirm source-restricted access from the Oracle collector to the public API endpoint.");
 if(publicPlain&&body.public_plain_api_confirmed!==true)return invalidRouterCandidate("Public plain API sends credentials unencrypted. Explicitly acknowledge the risk and authorize this read-only connection test.");
 if(access==="private"&&body.private_route_confirmed!==true)return invalidRouterCandidate("Verify and confirm the protected private route from the Oracle collector.");
 let ciphertext:string;
 try{ciphertext=await encryptNmsSnmpCredential({username,password},env.NID_ENCRYPTION_KEY)}catch{return noStore({success:false,error:"Encrypted Oracle configuration storage unavailable."},503)}
 if(!reg){
   const current=await setupRegistration(env,staffId,regRaw,reg);
   if(current instanceof Response)return current;
   reg=current.reg;regRaw=current.raw;
 }
 const binding=routerBinding(row);
 const g:RouterGrant={generation:reg.generation,revision:await digestHex(JSON.stringify([binding,reg.generation,hexToken(),host,port,transport,serial,tlsName,ciphertext,publicPlain])),
  binding,host,port,transport,access_mode:access,expected_routerboard_serial:serial,tls_server_name:tlsName,...(access==="private"?{private_route_confirmed:true as const}:{source_restriction_confirmed:true as const}),...(publicPlain?{public_plain_api_confirmed:true as const}:{}),ciphertext,last_result:"pending",reason:null,verified_at:null};
 if(!await saveControl(env.DB,key,raw,g,staffId,op,id))return noStore({success:false,error:"Oracle test changed; refresh."},409);
 return noStore({...routerTestStatus(g,reg,row,JSON.stringify(g)),message:"Candidate saved encrypted; waiting for the enrolled Oracle host to test. Active router unchanged."});
}
// The host discovers only current authorized linked candidates. Credentials are
// still returned only for a pending exact-ID candidate. Terminal ACKs never expose
// credentials or claim an ERP telemetry ingestion.
export async function oracleRouterMachine(request:Request,env:OracleSyncEnv){
 const url=new URL(request.url);
 // Unimplemented management selectors must fail closed, even when combined
 // with a valid read-only collection, measurement or candidate credential
 // request. Never turn a prospective command claim into a read/test grant.
 if([...url.searchParams.keys()].some(key=>key.startsWith("management_")&&key!=="management_ack"&&key!=="management_authorize"))
   return noStore({success:false,error:"Unsupported Oracle management operation"},400);
 const managementAck=url.searchParams.has("management_ack"),managementAuthorize=url.searchParams.has("management_authorize");
 // Management selectors must never fall through to collection or read-only
 // credential/test delivery. Existing measurement bearer auth stays separate.
 if(!managementAck&&!managementAuthorize&&url.searchParams.get("measurements")==="1")return ingestOracleRouterMeasurement(request,env,url);
 const token=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("Authorization")||"")?.[1];
 const regRaw=await setting(env.DB,oracleKey),reg=registration(regRaw);
 if(!token||!reg||regRaw===null||!safeSecretEqual(await digestHex(token),reg.token_hash))return noStore({success:false,error:"Invalid Oracle configuration key"},401);
 if(managementAck&&managementAuthorize)return noStore({success:false,error:"Choose one Oracle management operation"},400);
 if(managementAck)return oracleManagementAck(request,env,url,regRaw,reg);
 // Only an existing immutable delivery and exact attempt token can consume
 // permission. Issuance remains unreachable pending the independent gates.
 if(managementAuthorize)return oracleManagementAuthorize(request,env,url,regRaw,reg);
 const manifest=url.searchParams.get("host_manifest")==="1",bundleRequest=url.searchParams.get("host_bundle")==="1";
 if(manifest||bundleRequest){
   if(request.method!=="GET")return noStore({success:false,error:"Method not allowed"},405);
   if(manifest&&bundleRequest||url.searchParams.has("router_id")||url.searchParams.has("collection"))return noStore({success:false,error:"Choose one Oracle host operation"},400);
   const bundle=await getOracleHostBundle();
   if(bundleRequest)return noStore({success:true,bundle});
   const cursorText=url.searchParams.get("cursor")??"0",cursor=Number(cursorText),reportedVersion=url.searchParams.get("controller_version");
   if(!/^\d{1,16}$/.test(cursorText)||!Number.isSafeInteger(cursor)||cursor<0||(reportedVersion!==null&&!hashPattern.test(reportedVersion)))return noStore({success:false,error:"Invalid host manifest cursor or version"},400);
   const page=await env.DB.prepare("SELECT r.id,t.id AS telemetry_router_id,r.branch_id,r.pop_id,s.value AS grant_value FROM erp_mikrotik_routers r JOIN network_ingest_routers t ON t.id=(SELECT min(t2.id) FROM network_ingest_routers t2 WHERE t2.mikrotik_router_id=r.id AND t2.is_active=1) JOIN settings s ON s.key=?||r.id WHERE r.is_active=1 AND r.id>? ORDER BY r.id LIMIT 51")
     .bind("nms.oracle.sync.router.v1.",cursor).all<RouterLink&{grant_value:string}>();
   const scanned=(page.results||[]).slice(0,50);
   // Old controllers and launcher discovery never receive collection data.
   // An opted-in controller discovers only the current exact approved grant.
   const collections=new Map<number,{revision:string;device_id:number;bandwidth_interface:string;ping_enabled:boolean;ping_target?:string}>();
   if(url.searchParams.get("collections")==="1"){
     const eligible=scanned.filter(row=>protectedRouterTest(routerGrant(row.grant_value),reg,row));
     if(eligible.length){
       const keys=eligible.map(row=>routerCollectionKey(row.id));
       const found=await env.DB.prepare("SELECT key,value FROM settings WHERE key IN ("+keys.map(()=>"?").join(",")+")").bind(...keys).all<{key:string;value:string}>();
       const grants=new Map((found.results||[]).map(row=>[row.key,row.value]));
       for(const row of eligible){
         const c=await currentRouterCollection(env,row,reg,routerGrant(row.grant_value),grants.get(routerCollectionKey(row.id))??null);
         if(c)collections.set(row.id,{revision:c.revision,device_id:c.device_id,bandwidth_interface:c.bandwidth_interface,ping_enabled:c.ping_enabled,...oraclePingFields(c)});
       }
     }
   }
   const routers=scanned.flatMap(row=>{
     const g=routerGrant(row.grant_value);
     return g&&g.generation===reg.generation&&g.binding===routerBinding(row)?[{router_id:row.id,telemetry_router_id:row.telemetry_router_id,revision:g.revision,result:g.last_result,
       host:g.host,port:g.port,transport:g.transport,access_mode:g.access_mode,expected_routerboard_serial:g.expected_routerboard_serial,tls_server_name:g.tls_server_name,...routerPathAttestations(g),...(collections.has(row.id)?{collection:collections.get(row.id)}:{})}]:[];
   });
   if(await setting(env.DB,oracleKey)!==regRaw)return noStore({success:false,error:"Oracle registration changed; retry the manifest"},409);
   if(cursor===0){
     const heartbeat=JSON.stringify({generation:reg.generation,last_seen_at:new Date().toISOString(),version:reportedVersion});
     const updated=await env.DB.prepare("INSERT INTO settings(key,value,updated_at) SELECT ?,?,datetime('now') WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
       .bind(oracleHostKey,heartbeat,oracleKey,regRaw).run();
     if(Number(updated.meta?.changes)!==1)return noStore({success:false,error:"Oracle registration changed; retry the manifest"},409);
   }
   return noStore({success:true,generation:reg.generation,version:bundle.version,capabilities:bundle.capabilities,routers,next_cursor:(page.results?.length||0)>50?scanned[scanned.length-1].id:null,collection_active:false,erp_ingest_verified:false});
 }
 const id=Number(url.searchParams.get("router_id"));
 if(!Number.isSafeInteger(id)||id<1)return noStore({success:false,error:"Router ID required"},400);
 const row=await linkedOracleRouter(env.DB,id),key=routerGrantKey(id),raw=await setting(env.DB,key),g=routerGrant(raw);
 if(!row||!g||raw===null||g.generation!==reg.generation||g.binding!==routerBinding(row))return noStore({success:false,error:"Oracle router candidate unavailable; reauthorize in ERP."},403);
 const current=()=>oracleSnapshotMatches(env.DB,[registrationSnapshotSQL,registrationSnapshotSQL,routerSnapshotSQL],
  [oracleKey,regRaw,key,raw,...routerSnapshotArgs(row)]);
 const receipt={success:true,router_id:id,telemetry_router_id:row.telemetry_router_id,revision:g.revision,result:g.last_result,reason:g.reason,verified_at:g.verified_at,collection_active:false,erp_ingest_verified:false};
 if(request.method==="GET"){
   if(url.searchParams.get("collection")==="1")return oracleRouterCollectionConfig(env,row,regRaw,reg,raw,g,request);
   if(g.last_result!=="pending")return await current()?noStore(receipt):noStore({success:false,error:"Candidate or router mapping changed"},409);
   let credential:any;
   try{credential=await decryptNmsSnmpCredential(g.ciphertext,env.NID_ENCRYPTION_KEY)}catch{return noStore({success:false,error:"Oracle credential unavailable"},503)}
   if(!routerCredential(credential?.username,128)||!routerCredential(credential?.password,256))return noStore({success:false,error:"Oracle credential unavailable"},503);
   if(!await current())return noStore({success:false,error:"Candidate or router mapping changed"},409);
   return noStore({...receipt,host:g.host,port:g.port,transport:g.transport,access_mode:g.access_mode,expected_routerboard_serial:g.expected_routerboard_serial,tls_server_name:g.tls_server_name,...routerPathAttestations(g),credential:{username:credential.username,password:credential.password}});
 }
 if(request.method!=="POST")return noStore({success:false,error:"Method not allowed"},405);
 if(!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))return noStore({success:false,error:"JSON required"},415);
 const parsed=await readOracleRouterJson(request);
 if(!parsed.ok)return noStore({success:false,error:parsed.large?"ACK too large":"Invalid ACK"},parsed.large?413:400);
 const b=parsed.body;
 if(!b||typeof b!=="object"||Array.isArray(b)||Object.keys(b).sort().join(",")!=="reason,result,revision"||
   b.revision!==g.revision||!["passed","failed"].includes(b.result)||!routerReasons.includes(b.reason)||(b.result==="passed")!==(b.reason==="verified"))
   return noStore({success:false,error:"ACK revision or result mismatch"},409);
 if(g.last_result!=="pending")return b.result===g.last_result&&b.reason===g.reason&&await current()?noStore(receipt):noStore({success:false,error:"Terminal test already recorded or candidate changed"},409);
 const next:RouterGrant={...g,last_result:b.result,reason:b.reason,verified_at:new Date().toISOString()};
 const updated=await env.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=? AND "+registrationSnapshotSQL+" AND "+routerSnapshotSQL)
   .bind(JSON.stringify(next),key,raw,oracleKey,regRaw,...routerSnapshotArgs(row)).run();
 if(Number(updated.meta?.changes)!==1)return noStore({success:false,error:"Candidate or router mapping changed during test"},409);
 return noStore({...receipt,result:next.last_result,reason:next.reason,verified_at:next.verified_at});
}

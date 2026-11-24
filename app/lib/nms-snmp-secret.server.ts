import {digestHex,safeSecretEqual,type AuthEnv} from "./auth.server";
const encoder=new TextEncoder();
function decodeKey(secret?:string):Uint8Array{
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
const grantKey=(id:number)=>"nms.oracle.sync.device.v1."+id;
const hashPattern=/^[a-f0-9]{64}$/;
const hexToken=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
type Registration={token_hash:string;generation:string};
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
async function rowFor(db:D1Database,id:number){
 return db.prepare("SELECT d.id,lower(coalesce(d.device_type,d.type,'')) AS kind,coalesce(d.management_host,d.ip_address) AS host,s.snmp_port AS port,s.snmp_version AS version,s.connection_mode AS mode,s.snmp_credential_ciphertext AS ciphertext,d.branch_id,d.pop_id,d.status,s.polling_enabled FROM network_devices d LEFT JOIN nms_device_settings s ON s.device_id=d.id WHERE d.id=?").bind(id).first<DeviceRow>();
}
async function candidate(env:OracleSyncEnv,r:DeviceRow|null,name:string,oid:string,authorizationNonce:string){
 if(!r||!["olt","switch"].includes(r.kind)||String(r.status||"").toLowerCase()==="archived"||!r.ciphertext||!r.host||
    !Number.isSafeInteger(r.port)||Number(r.port)<1||Number(r.port)>65535||r.polling_enabled!==0||!validIdentity(name,oid))return null;
 const path=ipv4Mode(r.host);
 if((r.mode==="wireguard_snmp"?path!=="private":r.mode==="direct_snmp"?path!=="dst_nat":true)||
    !["v2c","v3"].includes(String(r.version))||(r.kind==="switch"&&r.version!=="v2c")||
    (path==="dst_nat"&&(r.kind!=="olt"||r.version!=="v3")))return null;
 const c=await decryptNmsSnmpCredential(r.ciphertext,env.NID_ENCRYPTION_KEY);
 const valid=(v:unknown,min:number,max:number)=>typeof v==="string"&&v.length>=min&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
 // Existing net-snmp OLT implementation supports SHA1/AES authPriv.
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
async function candidateOrNull(env:OracleSyncEnv,row:DeviceRow|null,name:string,oid:string,authorizationNonce:string){
 try{return await candidate(env,row,name,oid,authorizationNonce)}catch{return null}
}
const noStore=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
const fresh=(stamp:string|null)=>!!stamp&&Date.now()-Date.parse(stamp)>=0&&Date.now()-Date.parse(stamp)<=10*60_000;
// The existing settings key-value table stores only token hashes and non-secret grants.
// A conditional UPDATE/INSERT and audit occur in one D1 batch.
async function saveControl(db:D1Database,key:string,previous:string|null,next:unknown,staffId:number,action:string,id:number|null){
 const value=JSON.stringify(next);
 const write=previous===null?db.prepare("INSERT OR IGNORE INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))").bind(key,value):
 db.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=?").bind(value,key,previous);
 const result=await db.batch([write,db.prepare("INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json) SELECT ?,?,'oracle_config_sync',?,? WHERE changes()=1").bind(staffId,action,id===null?null:String(id),JSON.stringify({device_id:id,changed:true}))]);
 return Number(result[0]?.meta?.changes)===1;
}
// Called only after the existing NMS staff authentication, same-origin and admin checks.
export async function oracleSyncAdmin(env:OracleSyncEnv,staffId:number,body:any){
 const op=body.operation;
 const raw=await setting(env.DB,oracleKey),reg=registration(raw);
 if(op==="oracle_sync_create_key"||op==="oracle_sync_replace_key"){
   if(op==="oracle_sync_create_key"&&raw!==null)return noStore({success:false,error:"Oracle key already exists; use explicit replacement."},409);
   if(op==="oracle_sync_replace_key"&&(!reg||body.confirm_replace!==true))return noStore({success:false,error:"Explicit replacement confirmation required."},400);
   const token=hexToken(),next={token_hash:await digestHex(token),generation:hexToken()};
   if(!await saveControl(env.DB,oracleKey,raw,next,staffId,op,null))return noStore({success:false,error:"Registration changed; refresh."},409);
   return noStore({success:true,oracle_config_token:token,message:"Copy the Oracle configuration key once. Replacement invalidates previous Oracle grants, not MikroTik tokens."});
 }
 const id=body.device_id;
 if(!Number.isSafeInteger(id)||id<1)return noStore({success:false,error:"Select a valid device."},400);
 const r=await rowFor(env.DB,id);
 if(!r||!["olt","switch"].includes(r.kind))return noStore({success:false,error:"Select an OLT or Switch."},404);
 const key=grantKey(id),old=await setting(env.DB,key),g=grant(old);
 const current=g&&reg&&g.generation===reg.generation?await candidateOrNull(env,r,g.expected_sys_name,g.expected_sys_object_id,g.authorization_nonce):null;
 const matches=!!current&&current.revision===g?.revision;
 if(op==="oracle_sync_status")return noStore({success:true,registered:!!reg,authorized:matches,configured:!!g,expected_sys_name:g?.expected_sys_name||"",expected_sys_object_id:g?.expected_sys_object_id||"",last_result:matches?g?.last_result:"pending",verified_at:matches?g?.verified_at:null,approved:matches&&g?.approved===true,needs_reauthorize:!!g&&!matches});
 if(op==="oracle_sync_revoke"){
   if(old===null)return noStore({success:true,message:"No grant exists."});
   if(!await saveControl(env.DB,key,old,{revoked:true},staffId,op,id))return noStore({success:false,error:"Grant changed; refresh."},409);
   return noStore({success:true,message:"Oracle device permission revoked."});
 }
 if(!reg)return noStore({success:false,error:"Generate the Oracle configuration key first."},409);
 if(op==="oracle_sync_authorize"){
   if(!validIdentity(body.expected_sys_name,body.expected_sys_object_id))return noStore({success:false,error:"Enter independently verified sysName and sysObjectID."},400);
   // A new authorization must never accept an ACK from an earlier grant, even for identical settings.
   const authorizationNonce=hexToken();
   const c=await candidateOrNull(env,r,body.expected_sys_name,body.expected_sys_object_id,authorizationNonce);
   if(!c)return noStore({success:false,error:"Save a paused Oracle connection with supported read-only credentials and valid IPv4 path first. Public OLT requires SHA1/AES SNMPv3 authPriv; Switch supports private v2c."},409);
   const next:Grant={generation:reg.generation,authorization_nonce:authorizationNonce,revision:c.revision,expected_sys_name:c.expected_sys_name,expected_sys_object_id:c.expected_sys_object_id,last_result:"pending",verified_at:null,approved:false};
   if(!await saveControl(env.DB,key,old,next,staffId,op,id))return noStore({success:false,error:"Grant changed; refresh."},409);
   return noStore({success:true,message:"Current saved revision authorized for Oracle read-only test; collection not approved."});
 }
 if(op==="oracle_sync_approve"){
   if(!matches||!g||g.last_result!=="passed"||!fresh(g.verified_at))return noStore({success:false,error:"A fresh matching Oracle test ACK is required."},409);
   if(!await saveControl(env.DB,key,old,{...g,approved:true},staffId,op,id))return noStore({success:false,error:"Grant changed; refresh."},409);
   return noStore({success:true,message:"Verified revision approved for collection on an explicitly enabled Oracle collector."});
 }
 return noStore({success:false,error:"Unknown Oracle sync operation."},400);
}
export async function oracleSyncMachine(request:Request,env:OracleSyncEnv){
 const token=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("Authorization")||"")?.[1];
 const reg=registration(await setting(env.DB,oracleKey));
 if(!token||!reg||!safeSecretEqual(await digestHex(token),reg.token_hash))return noStore({success:false,error:"Invalid Oracle configuration key"},401);
 const url=new URL(request.url),id=Number(url.searchParams.get("device_id"));
 if(!Number.isSafeInteger(id)||id<1)return noStore({success:false,error:"Device ID required"},400);
 const key=grantKey(id),raw=await setting(env.DB,key),g=grant(raw);
 if(!g||g.generation!==reg.generation)return noStore({success:false,error:"Device not authorized"},403);
 const r=await rowFor(env.DB,id),c=await candidateOrNull(env,r,g.expected_sys_name,g.expected_sys_object_id,g.authorization_nonce);
 if(!c||c.revision!==g.revision)return noStore({success:false,error:"Saved settings changed or unsupported; reauthorize in ERP"},409);
 if(request.method==="GET"){
   // No list/export: this token is limited to explicitly granted device revisions.
   return noStore({success:true,...c,approved:g.approved===true});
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
 const updated=await env.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=? AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)").bind(JSON.stringify(next),key,raw,oracleKey,JSON.stringify(reg)).run();
 if(Number(updated.meta?.changes)!==1)return noStore({success:false,error:"Permission changed during test"},409);
 return noStore({success:true,device_id:id,revision:g.revision,result:next.last_result,approved:next.approved});
}

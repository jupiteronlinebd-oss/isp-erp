import {digestHex, safeSecretEqual, type AuthEnv} from "./auth.server";

// Restricted, dependency-free WebAuthn profile: ES256 / P-256, attestation
// "none", exact configured HTTPS origin, RP ID = that origin's hostname,
// user verification required, no authenticator extensions. Unsupported
// authenticators fail closed. No claim of hardware attestation is made.
type Bytes=Uint8Array<ArrayBuffer>;
type Cbor=number|string|Bytes|Map<number|string,Cbor>;
export type NativePasskey={credentialId:string;x:string;y:string;signCount:number};
export type PasskeyScope={tenantId:string;staffId:number;origin:string;rpId:string};
export type RegistrationWire={id:string;rawId:string;type:string;response:{clientDataJSON:string;attestationObject:string}};
export type AssertionWire={id:string;rawId:string;type:string;response:{clientDataJSON:string;authenticatorData:string;signature:string;userHandle?:string|null}};
const encoder=new TextEncoder();
const decoder=new TextDecoder("utf-8",{fatal:true});
function invalid():never{throw Error("Invalid or unsupported WebAuthn evidence");}
export function toBase64Url(bytes:Uint8Array):string{
 let binary="";for(const b of bytes)binary+=String.fromCharCode(b);
 return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
export function fromBase64Url(value:unknown,max:number):Bytes{
 if(typeof value!=="string"||!value.length||value.length>Math.ceil(max*4/3)||!/^[A-Za-z0-9_-]+$/.test(value)||value.length%4===1)invalid();
 const bytes=Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(value.length/4)*4,"=")),c=>c.charCodeAt(0));
 if(bytes.length>max||toBase64Url(bytes)!==value)invalid();
 return bytes;
}
function equal(a:Uint8Array,b:Uint8Array):boolean{let d=a.length^b.length;for(let i=0;i<Math.max(a.length,b.length);i++)d|=(a[i]||0)^(b[i]||0);return d===0;}
const sha=async (data:Bytes)=>new Uint8Array(await crypto.subtle.digest("SHA-256",data));
function concat(a:Bytes,b:Bytes):Bytes{const out=new Uint8Array(a.length+b.length);out.set(a);out.set(b,a.length);return out;}
const hex=(bytes:Uint8Array)=>Array.from(bytes,x=>x.toString(16).padStart(2,"0")).join("");
const uuid=()=>crypto.randomUUID();
const random=(n:number)=>crypto.getRandomValues(new Uint8Array(n));
const changed=(r:D1Result)=>Number(r.meta?.changes||0)===1;
export function configuredPasskeyScope(env:AuthEnv&{STAFF_WEBAUTHN_ORIGIN?:string},staffId:number,request:Request):PasskeyScope|null{
 const origin=env.STAFF_WEBAUTHN_ORIGIN;
 if(!origin||env.STAFF_SESSION_D1_MODE!=="authoritative"||!Number.isSafeInteger(staffId)||staffId<=0)return null;
 let url:URL;try{url=new URL(origin);}catch{return null}
 if(url.protocol!=="https:"||url.origin!==origin||url.port||!url.hostname.includes(".")||!url.hostname.split(".").every(v=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v))||!/^[a-z]/i.test(url.hostname.split(".").at(-1)||"")||new URL(request.url).origin!==origin)return null;
 const id=env.PAYMENT_POLICY_TENANT_ID;
 const tenantId=env.PAYMENT_POLICY_MODE==="owner_standalone"&&!id&&!env.PAYMENT_POLICY_DB?"owner_standalone":env.PAYMENT_POLICY_MODE==="central_managed"&&env.PAYMENT_POLICY_DB&&env.PAYMENT_POLICY_DB!==env.DB&&typeof id==="string"&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(id)?id:null;
 return tenantId?{tenantId,staffId,origin,rpId:url.hostname}:null;
}
// Bounded CBOR subset sufficient for attestation-none and an ES256 COSE key.
// No indefinite lengths, tags, floating point, recursion beyond depth 8,
// duplicate map keys or unrecognized compound types.
class CborReader{
 private pos=0;
 private nodes=0;
 private readonly data:Bytes;
 constructor(data:Bytes){this.data=data;}
 get offset(){return this.pos;}
 private byte(){if(this.pos>=this.data.length)invalid();return this.data[this.pos++];}
 private size(extra:number):number{
  if(extra<24)return extra;
  const n=extra===24?1:extra===25?2:extra===26?4:0;
  if(!n)invalid();
  let value=0;for(let i=0;i<n;i++)value=value*256+this.byte();
  if(value<(n===1?24:n===2?256:65536))invalid();
  return value;
 }
 read(depth=0):Cbor{
  if(depth>8||++this.nodes>96)invalid();
  const first=this.byte(),major=first>>5,n=this.size(first&31);
  if(major===0)return n;if(major===1)return -1-n;
  if(major===2||major===3){if(n>16384||this.pos+n>this.data.length)invalid();const bytes=this.data.slice(this.pos,this.pos+n);this.pos+=n;return major===2?bytes:decoder.decode(bytes);}
  if(major===5){if(n>32)invalid();const map=new Map<number|string,Cbor>();for(let i=0;i<n;i++){const k=this.read(depth+1);if((typeof k!=="number"&&typeof k!=="string")||map.has(k))invalid();map.set(k,this.read(depth+1));}return map;}
  return invalid();
 }
}
const asMap=(x:unknown):Map<number|string,Cbor>=>x instanceof Map?x:invalid();
const asBytes=(x:unknown):Bytes=>x instanceof Uint8Array?new Uint8Array(x):invalid();
function wireId(value:unknown):string{
 if(!value||typeof value!=="object")invalid();
 const v=value as {type?:unknown;id?:unknown;rawId?:unknown};
 if(v.type!=="public-key"||typeof v.id!=="string"||v.id!==v.rawId)invalid();
 fromBase64Url(v.id,1023);return v.id;
}
function clientData(wire:unknown,scope:PasskeyScope,challenge:string,type:"webauthn.create"|"webauthn.get"):Bytes{
 const bytes=fromBase64Url(wire,4096);
 const data:unknown=JSON.parse(decoder.decode(bytes));
 if(!data||typeof data!=="object"||Array.isArray(data))invalid();
 const v=data as Record<string,unknown>;
 if(v.type!==type||v.origin!==scope.origin||v.challenge!==challenge||(v.crossOrigin!==undefined&&v.crossOrigin!==false)||v.topOrigin!==undefined)invalid();
 if(fromBase64Url(challenge,32).length!==32)invalid();
 return bytes;
}
async function authenticatorHeader(bytes:Bytes,scope:PasskeyScope,registration:boolean){
 if(bytes.length<37||!equal(bytes.slice(0,32),await sha(encoder.encode(scope.rpId))))invalid();
 const flags=bytes[32];
 if((flags&0x05)!==0x05||(flags&0x80)!==0||(flags&0x22)!==0||((flags&0x10)!==0&&(flags&0x08)===0)||Boolean(flags&0x40)!==registration)invalid();
 const signCount=new DataView(bytes.buffer,bytes.byteOffset+33,4).getUint32(0);
 return signCount;
}
async function importKey(x:string,y:string){
 if(fromBase64Url(x,32).length!==32||fromBase64Url(y,32).length!==32)invalid();
 return crypto.subtle.importKey("jwk",{kty:"EC",crv:"P-256",x,y,ext:true},{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
}
export async function verifyNativeRegistration(scope:PasskeyScope,challenge:string,wire:RegistrationWire):Promise<NativePasskey>{
 const credentialId=wireId(wire);
 clientData(wire.response?.clientDataJSON,scope,challenge,"webauthn.create");
 const encoded=fromBase64Url(wire.response?.attestationObject,16384),reader=new CborReader(encoded);
 const map=asMap(reader.read());if(reader.offset!==encoded.length||map.size!==3||map.get("fmt")!=="none"||asMap(map.get("attStmt")).size!==0)invalid();
 const auth=asBytes(map.get("authData")),signCount=await authenticatorHeader(auth,scope,true);
 if(auth.length<56)invalid();
 const n=new DataView(auth.buffer,auth.byteOffset+53,2).getUint16(0);
 if(n<1||n>1023||55+n>=auth.length||!equal(auth.slice(55,55+n),fromBase64Url(credentialId,1023)))invalid();
 const keyBytes=auth.slice(55+n),keyReader=new CborReader(keyBytes),key=asMap(keyReader.read());
 if(keyReader.offset!==keyBytes.length||key.size!==5||key.get(1)!==2||key.get(3)!==-7||key.get(-1)!==1)invalid();
 const x=toBase64Url(asBytes(key.get(-2))),y=toBase64Url(asBytes(key.get(-3)));
 await importKey(x,y);
 return {credentialId,x,y,signCount};
}
// WebAuthn ES256 signatures are ASN.1 DER; Web Crypto expects IEEE P1363.
// Accept only canonical positive integers, not a permissive ASN.1 decoder.
function es256Signature(der:Bytes):Bytes{
 let p=0;
 const byte=()=>{if(p>=der.length)invalid();return der[p++];};
 if(byte()!==0x30||byte()!==der.length-2||der.length>72)invalid();
 const out=new Uint8Array(64);
 for(let i=0;i<2;i++){
  if(byte()!==2)invalid();const n=byte();
  if(n<1||n>33||p+n>der.length)invalid();
  let v=der.slice(p,p+n);p+=n;
  if(v[0]&0x80)invalid();
  if(v.length>1&&v[0]===0){if(!(v[1]&0x80))invalid();v=v.slice(1);}
  if(v.length>32||v.every(b=>b===0))invalid();
  out.set(v,i*32+32-v.length);
 }
 if(p!==der.length)invalid();
 return out;
}
export async function passkeyUserHandle(scope:PasskeyScope){return toBase64Url(await sha(encoder.encode(JSON.stringify(["staff-passkey",scope.tenantId,scope.staffId]))));}
export async function verifyNativeAssertion(scope:PasskeyScope,challenge:string,credential:NativePasskey,wire:AssertionWire):Promise<number>{
 if(wireId(wire)!==credential.credentialId)invalid();
 const data=clientData(wire.response?.clientDataJSON,scope,challenge,"webauthn.get");
 const auth=fromBase64Url(wire.response?.authenticatorData,37);if(auth.length!==37)invalid();
 const counter=await authenticatorHeader(auth,scope,false);
 const handle=wire.response?.userHandle;
 if(handle!==undefined&&handle!==null&&handle!==""&&handle!==await passkeyUserHandle(scope))invalid();
 if(!Number.isSafeInteger(credential.signCount)||credential.signCount<0||credential.signCount>0xffffffff||(credential.signCount!==0||counter!==0)&&counter<=credential.signCount)invalid();
 const signature=es256Signature(fromBase64Url(wire.response?.signature,72));
 const key=await importKey(credential.x,credential.y);
 if(!await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},key,signature,concat(auth,await sha(data))))invalid();
 return counter;
}
type ChallengePurpose="register"|"authenticate";
type ChallengeRow={origin:string;account_fence:string;session_digest:string;expires_at_ms:number;consumed_by:string|null};
type StoredCredential={credential_id:string;public_key_x:string;public_key_y:string;sign_count:number;origin:string};
/** Account-local fence in the canonical account control table. A missing
 * configuration never silently disables a previously enrolled account. */
export async function readPasskeyRequirement(env:AuthEnv&{STAFF_WEBAUTHN_ORIGIN?:string},staffId:number):Promise<{required:boolean;schemaReady:boolean}>{
 try{
  const row=await env.DB.prepare("SELECT staff_passkey_required FROM hrm_staff_account_controls WHERE staff_id=?").bind(staffId).first<{staff_passkey_required:number}>();
  return {required:row?.staff_passkey_required===1,schemaReady:true};
 }catch(error){
  if(!env.STAFF_WEBAUTHN_ORIGIN&&/no such column: staff_passkey_required\b/i.test(String(error)))return {required:false,schemaReady:false};
  throw error;
 }
}

export async function loadStaffPasskey(db:D1Database,scope:Pick<PasskeyScope,"tenantId"|"staffId">):Promise<StoredCredential|null>{
 return db.prepare("SELECT credential_id,public_key_x,public_key_y,sign_count,origin FROM staff_passkey_credentials WHERE tenant_id=? AND staff_id=?").bind(scope.tenantId,scope.staffId).first<StoredCredential>();
}
const accountFence=(hash:string)=>digestHex("staff-passkey-fence|"+hash);
export async function issueNativeChallenge(db:D1Database,scope:PasskeyScope,purpose:ChallengePurpose,passwordHash:string,sessionDigest=""){
 if(!/^[0-9a-f]{64}$/i.test(passwordHash)||(purpose==="register"?!/^[0-9a-f]{64}$/.test(sessionDigest):sessionDigest!==""))invalid();
 const challenge=toBase64Url(random(32)),now=Date.now();
 const result=await db.prepare("INSERT INTO staff_passkey_challenges(tenant_id,staff_id,challenge_hash,purpose,origin,account_fence,session_digest,expires_at_ms) VALUES(?,?,?,?,?,?,?,?)").bind(scope.tenantId,scope.staffId,await digestHex(challenge),purpose,scope.origin,await accountFence(passwordHash),sessionDigest,now+300000).run();
 if(!changed(result))throw Error("Challenge storage unavailable");
 await db.prepare("DELETE FROM staff_passkey_challenges WHERE rowid IN (SELECT rowid FROM staff_passkey_challenges WHERE tenant_id=? AND expires_at_ms<=? LIMIT 32)").bind(scope.tenantId,now).run().catch(()=>{});
 return challenge;
}
async function challengeGuard(db:D1Database,scope:PasskeyScope,challenge:string,purpose:ChallengePurpose,passwordHash:string,sessionDigest:string){
 if(fromBase64Url(challenge,32).length!==32)invalid();
 const hash=await digestHex(challenge),fence=await accountFence(passwordHash);
 const row=await db.prepare("SELECT origin,account_fence,session_digest,expires_at_ms,consumed_by FROM staff_passkey_challenges WHERE tenant_id=? AND staff_id=? AND challenge_hash=? AND purpose=?").bind(scope.tenantId,scope.staffId,hash,purpose).first<ChallengeRow>();
 if(!row||row.consumed_by!==null||row.expires_at_ms<=Date.now()||row.origin!==scope.origin||!safeSecretEqual(row.account_fence,fence)||row.session_digest!==sessionDigest)invalid();
 return {hash,fence};
}
const recoveryHash=(scope:PasskeyScope,code:string)=>digestHex(JSON.stringify(["staff-passkey-recovery",scope.tenantId,scope.staffId,code]));
export async function makeRecoveryCodes(scope:PasskeyScope){
 const codes=Array.from({length:8},()=>hex(random(16)));
 if(new Set(codes).size!==8)throw Error("Recovery generation unavailable");
 return {codes,hashes:await Promise.all(codes.map(code=>recoveryHash(scope,code)))};
}
// Server-only enrollment: caller must have already checked a current password,
// authenticated staff session, same origin, and rate limit. The D1 guards
// fence credential changes; challenge consumption and all 8 hashes are atomic.
export async function enrollNativePasskey(db:D1Database,scope:PasskeyScope,passwordHash:string,sessionDigest:string,challenge:string,wire:RegistrationWire){
 const {hash,fence}=await challengeGuard(db,scope,challenge,"register",passwordHash,sessionDigest);
 const key=await verifyNativeRegistration(scope,challenge,wire),{codes,hashes}=await makeRecoveryCodes(scope),nonce=uuid(),now=Date.now();
 const result=await db.batch([
  db.prepare("UPDATE staff_passkey_challenges SET consumed_by=? WHERE tenant_id=? AND staff_id=? AND challenge_hash=? AND purpose='register' AND origin=? AND account_fence=? AND session_digest=? AND consumed_by IS NULL AND expires_at_ms>? AND EXISTS(SELECT 1 FROM staff_auth WHERE staff_id=? AND password_hash=?) AND EXISTS(SELECT 1 FROM staff_auth_session_records ss JOIN staff s ON s.id=ss.staff_id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE ss.tenant_id=? AND ss.staff_id=? AND ss.session_digest=? AND ss.revoked_at_ms IS NULL AND ss.expires_at_ms>? AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1 AND ss.created_at_ms>COALESCE(c.revoked_after_ms,0) AND COALESCE(c.staff_passkey_required,0)=0)").bind(nonce,scope.tenantId,scope.staffId,hash,scope.origin,fence,sessionDigest,now,scope.staffId,passwordHash,scope.tenantId,scope.staffId,sessionDigest,now),
  db.prepare("INSERT INTO staff_passkey_credentials(tenant_id,staff_id,credential_id,origin,public_key_x,public_key_y,sign_count,enrollment_id,created_at_ms) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM staff_passkey_challenges WHERE tenant_id=? AND staff_id=? AND challenge_hash=? AND consumed_by=?)").bind(scope.tenantId,scope.staffId,key.credentialId,scope.origin,key.x,key.y,key.signCount,nonce,now,scope.tenantId,scope.staffId,hash,nonce),
  ...hashes.map((code,i)=>db.prepare("INSERT INTO staff_passkey_recovery_codes(tenant_id,staff_id,code_hash,ordinal) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM staff_passkey_credentials WHERE tenant_id=? AND staff_id=? AND enrollment_id=?)").bind(scope.tenantId,scope.staffId,code,i+1,scope.tenantId,scope.staffId,nonce)),
  db.prepare("INSERT INTO hrm_staff_account_controls(staff_id,staff_passkey_required,revoked_after_ms) SELECT ?,1,? WHERE EXISTS(SELECT 1 FROM staff_passkey_credentials WHERE tenant_id=? AND staff_id=? AND enrollment_id=?) ON CONFLICT(staff_id) DO UPDATE SET staff_passkey_required=1,revoked_after_ms=max(revoked_after_ms,excluded.revoked_after_ms)").bind(scope.staffId,now,scope.tenantId,scope.staffId,nonce),
  db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,'account.passkey.enroll','account','staff',? WHERE EXISTS(SELECT 1 FROM staff_passkey_credentials WHERE tenant_id=? AND staff_id=? AND enrollment_id=?)").bind(scope.staffId,String(scope.staffId),scope.tenantId,scope.staffId,nonce)
 ]);
 if(result.length!==12||!result.every(changed))invalid();
 return codes;
}
export async function consumeNativeAssertion(db:D1Database,scope:PasskeyScope,passwordHash:string,challenge:string,wire:AssertionWire){
 const credential=await loadStaffPasskey(db,scope);
 if(!credential||credential.origin!==scope.origin)invalid();
 const {hash,fence}=await challengeGuard(db,scope,challenge,"authenticate",passwordHash,"");
 const next=await verifyNativeAssertion(scope,challenge,{credentialId:credential.credential_id,x:credential.public_key_x,y:credential.public_key_y,signCount:credential.sign_count},wire);
 const nonce=uuid(),now=Date.now();
 const result=await db.batch([
  db.prepare("UPDATE staff_passkey_challenges SET consumed_by=? WHERE tenant_id=? AND staff_id=? AND challenge_hash=? AND purpose='authenticate' AND origin=? AND account_fence=? AND session_digest='' AND consumed_by IS NULL AND expires_at_ms>? AND EXISTS(SELECT 1 FROM staff_auth WHERE staff_id=? AND password_hash=?) AND EXISTS(SELECT 1 FROM staff_passkey_credentials WHERE tenant_id=? AND staff_id=? AND credential_id=? AND sign_count=?)").bind(nonce,scope.tenantId,scope.staffId,hash,scope.origin,fence,now,scope.staffId,passwordHash,scope.tenantId,scope.staffId,credential.credential_id,credential.sign_count),
  db.prepare("UPDATE staff_passkey_credentials SET sign_count=? WHERE tenant_id=? AND staff_id=? AND credential_id=? AND sign_count=? AND EXISTS(SELECT 1 FROM staff_passkey_challenges WHERE tenant_id=? AND staff_id=? AND challenge_hash=? AND consumed_by=?)").bind(next,scope.tenantId,scope.staffId,credential.credential_id,credential.sign_count,scope.tenantId,scope.staffId,hash,nonce)
 ]);
 return result.length===2&&result.every(changed);
}
export async function consumeNativeRecoveryCode(db:D1Database,scope:PasskeyScope,passwordHash:string,code:unknown){
 if(typeof code!=="string"||!/^[0-9a-fA-F]{32}$/.test(code))return false;
 const hash=await recoveryHash(scope,code.toLowerCase());
 const result=await db.prepare("UPDATE staff_passkey_recovery_codes SET used_at_ms=? WHERE tenant_id=? AND staff_id=? AND code_hash=? AND used_at_ms IS NULL AND EXISTS(SELECT 1 FROM staff_passkey_credentials WHERE tenant_id=? AND staff_id=? AND origin=?) AND EXISTS(SELECT 1 FROM staff_auth WHERE staff_id=? AND password_hash=?)").bind(Date.now(),scope.tenantId,scope.staffId,hash,scope.tenantId,scope.staffId,scope.origin,scope.staffId,passwordHash).run();
 return changed(result);
}

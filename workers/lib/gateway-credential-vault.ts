import {deriveScopedAesGcmKey} from "./backup-crypto";

// Independent payment/messaging root secret. Bind ciphertext to trusted
// installation, purpose, provider, environment and immutable account reference.
export type GatewayCredentialScope={tenantId:string;purpose:"merchant"|"sms"|"whatsapp"|"ipn";provider:string;environment:"sandbox"|"live";accountRef:string;branchId:number;popId:number|null;apiBaseUrl:string|null};
const encoder=new TextEncoder();
const format="gateway-vault-v1";
const hex=(b:Uint8Array)=>Array.from(b,v=>v.toString(16).padStart(2,"0")).join("");
const bytes=(s:string)=>Uint8Array.from(s.match(/../g)??[],v=>parseInt(v,16));
const tenantPattern=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const safeId=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
function scopeBytes(s:GatewayCredentialScope):Uint8Array{
 if(!s||typeof s.tenantId!=="string"||!tenantPattern.test(s.tenantId)||!["merchant","sms","whatsapp","ipn"].includes(s.purpose)||typeof s.provider!=="string"||! /^[A-Za-z0-9_-]{1,80}$/.test(s.provider)||!["sandbox","live"].includes(s.environment)||typeof s.accountRef!=="string"||! /^vault:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s.accountRef)||!safeId(s.branchId)||(s.popId!==null&&!safeId(s.popId))||(s.apiBaseUrl!==null&&(typeof s.apiBaseUrl!=="string"||s.apiBaseUrl.length>2048)))throw Error("Invalid gateway credential scope");
 return encoder.encode(JSON.stringify([format,s.tenantId,s.purpose,s.provider,s.environment,s.accountRef,s.branchId,s.popId,s.apiBaseUrl]));
}
function credentialBytes(value:unknown):Uint8Array{
 if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid gateway credentials");
 const entries=Object.entries(value);
 if(!entries.length||entries.length>32||entries.some(([k,v])=>! /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k)||typeof v!=="string"||v.length>8192))throw Error("Invalid gateway credentials");
 const raw=encoder.encode(JSON.stringify(value));
 if(raw.length>65536)throw Error("Gateway credentials too large");
 return raw;
}
async function key(secret:string,context:Uint8Array,usage:KeyUsage){
 return deriveScopedAesGcmKey(secret,"erp:gateway-vault:v1",context,[usage]);
}
export async function sealGatewayCredentials(secret:string,scope:GatewayCredentialScope,value:unknown){
 const context=scopeBytes(scope),plain=credentialBytes(value),iv=crypto.getRandomValues(new Uint8Array(12));
 const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:context},await key(secret,context,"encrypt"),plain));
 return {encrypted_credentials:format+":"+hex(encrypted),encryption_iv:hex(iv)};
}
export async function openGatewayCredentials(secret:string,scope:GatewayCredentialScope,envelope:{encrypted_credentials:string;encryption_iv:string}):Promise<Record<string,string>>{
 const context=scopeBytes(scope),raw=envelope?.encrypted_credentials,iv=envelope?.encryption_iv;
 if(typeof raw!=="string"||!raw.startsWith(format+":")||raw.length>format.length+1+2*(65536+16)||! /^[0-9a-f]{32,}$/.test(raw.slice(format.length+1))||raw.slice(format.length+1).length%2!==0||typeof iv!=="string"||! /^[0-9a-f]{24}$/.test(iv))throw Error("Invalid gateway vault envelope");
 const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes(iv),additionalData:context},await key(secret,context,"decrypt"),bytes(raw.slice(format.length+1)));
 const result=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(plain));
 credentialBytes(result);
 return result;
}
// Always source identity from the existing immutable, provisioned database
// marker; never accept a tenant id supplied by a browser or a webhook.
export async function readGatewayTenant(db:D1Database):Promise<string|null>{
 try{
  const row=await db.prepare("SELECT tenant_id FROM nms_connection_tenant WHERE singleton=1").first<{tenant_id:string}>();
  return typeof row?.tenant_id==="string"&&tenantPattern.test(row.tenant_id)?row.tenant_id:null;
 }catch{return null;}
}
// D1 atomic attempt reservation, shared across isolates. Count successful
// checks too so parallel requests cannot bypass the cap or reset a window.
export async function reserveGatewayStepUp(db:D1Database,tenantId:string,staffId:number,now=Date.now()):Promise<boolean>{
 if(!tenantPattern.test(tenantId)||!safeId(staffId)||!Number.isSafeInteger(now)||now<0)return false;
 const r=await db.prepare(`INSERT INTO payment_credential_step_up_limits(tenant_id,staff_id,window_start_ms,attempts) VALUES(?,?,?,1)
 ON CONFLICT(tenant_id,staff_id) DO UPDATE SET
 window_start_ms=CASE WHEN window_start_ms<=excluded.window_start_ms-900000 THEN excluded.window_start_ms ELSE window_start_ms END,
 attempts=CASE WHEN window_start_ms<=excluded.window_start_ms-900000 THEN 1 ELSE attempts+1 END
 WHERE window_start_ms<=excluded.window_start_ms AND (window_start_ms<=excluded.window_start_ms-900000 OR attempts<5)`).bind(tenantId,staffId,now).run();
 return r.meta.changes===1;
}

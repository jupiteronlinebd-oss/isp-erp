import {isModuleKey,type ModuleKey} from "../../config/modules.registry";
export type PackageLimits={clients:number|null;routers:number|null;pops:number|null};
export type LicenseClaims={version:1;license_id:string;tenant_id:string;client_name:string;allowed_domains:string[];allowed_modules:ModuleKey[];expires_at:string;issued_at_ms?:number;limits?:PackageLimits};
export type LicenseResult={status:"active"|"expired";claims:LicenseClaims;centralSyncAllowed:boolean}|{status:"invalid";centralSyncAllowed:false};
// Signature is Ed25519 over UTF-8 domain separation prefix plus exact payload
// bytes, not reserialized JSON. The verification key and installation identity
// MUST come from trusted deployment configuration; never from the signed token.
const prefix=new TextEncoder().encode("ERP-LICENSE-V1\n");
function decode(value:string,max:number):Uint8Array<ArrayBuffer>{
 if(!value||value.length>max||!/^[A-Za-z0-9_-]+$/.test(value))throw Error("Invalid encoding");
 const raw=atob(value.replace(/-/g,"+").replace(/_/g,"/"));
 const canonical=btoa(raw).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
 if(canonical!==value)throw Error("Noncanonical encoding");
 const bytes=new Uint8Array(new ArrayBuffer(raw.length));
 for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
 return bytes;
}
function domain(value:unknown):string{
 if(typeof value!=="string"||value.length>253||!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(value)||value.includes(".."))throw Error("Invalid domain");
 const u=new URL("https://"+value);
 if(u.hostname!==value||u.host!==value||!value.includes(".")||/^[\d.]+$/.test(value)||value.split(".").some(s=>!s||s.length>63||s.startsWith("-")||s.endsWith("-")))throw Error("Invalid domain");
 return value;
}
export async function verifyLicense(token:string,publicKey:string,installation:{tenantId:string;origin:string},now=Date.now()):Promise<LicenseResult>{
 const invalid:LicenseResult={status:"invalid",centralSyncAllowed:false};
 try{
  if(typeof token!=="string"||token.length>24000||!Number.isSafeInteger(now)||now<0)return invalid;
  const [payload,signature,...extra]=token.split(".");
  if(extra.length||!payload||!signature)return invalid;
  const raw=decode(payload,22000),sig=decode(signature,100),keyBytes=decode(publicKey,60);
  if(sig.length!==64||keyBytes.length!==32)return invalid;
  const key=await crypto.subtle.importKey("raw",keyBytes,"Ed25519",false,["verify"]);
  const message=new Uint8Array(prefix.length+raw.length);message.set(prefix);message.set(raw,prefix.length);
  if(!await crypto.subtle.verify("Ed25519",key,sig,message))return invalid;
  const c=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw)) as Record<string,unknown>;
  const keys=["version","license_id","tenant_id","client_name","allowed_domains","allowed_modules","expires_at"];
  if(!c||typeof c!=="object"||Array.isArray(c))return invalid;
  const capped=Object.hasOwn(c,"limits")||Object.hasOwn(c,"issued_at_ms");
  if(capped)keys.push("limits","issued_at_ms");
  if(!c||typeof c!=="object"||Array.isArray(c)||Object.keys(c).length!==keys.length||keys.some(k=>!Object.hasOwn(c,k)))return invalid;
  if(c.version!==1||typeof c.license_id!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(c.license_id)||typeof c.tenant_id!=="string"||!/^[A-Za-z0-9_-]{1,64}$/.test(c.tenant_id)||c.tenant_id!==installation.tenantId||typeof c.client_name!=="string"||!c.client_name.trim()||c.client_name.length>160||/[\u0000-\u001f\u007f]/u.test(c.client_name))return invalid;
  if(!Array.isArray(c.allowed_domains)||!c.allowed_domains.length||c.allowed_domains.length>32||!Array.isArray(c.allowed_modules)||!c.allowed_modules.length||c.allowed_modules.length>64||!c.allowed_modules.every(isModuleKey))return invalid;
  const domains=c.allowed_domains.map(domain),modules=c.allowed_modules as ModuleKey[];
  if(new Set(domains).size!==domains.length||new Set(modules).size!==modules.length)return invalid;
  const url=new URL(installation.origin);
  if(url.protocol!=="https:"||url.origin!==installation.origin||url.username||url.password||url.port||!domains.includes(domain(url.hostname)))return invalid;
  if(typeof c.expires_at!=="string")return invalid;
  let expired=false;
  if(c.expires_at!=="lifetime"){
   if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(c.expires_at))return invalid;
   const expiry=Date.parse(c.expires_at);
   if(!Number.isFinite(expiry)||new Date(expiry).toISOString()!==c.expires_at)return invalid;
   expired=now>=expiry;
  }
  let cap: {issued_at_ms:number;limits:PackageLimits}|undefined;
  if(capped){
   const l=c.limits as PackageLimits,issued=c.issued_at_ms;
   if(!l||typeof l!=="object"||Array.isArray(l)||Object.keys(l).length!==3||!["clients","routers","pops"].every(k=>Object.hasOwn(l,k))||Object.values(l).some(v=>v!==null&&(!Number.isSafeInteger(v)||v<0))||typeof issued!=="number"||!Number.isSafeInteger(issued)||issued<=0||issued>now+60000)return invalid;
   cap={issued_at_ms:issued,limits:l};
  }
  const claims:LicenseClaims={version:1,license_id:c.license_id,tenant_id:c.tenant_id,client_name:c.client_name,allowed_domains:domains,allowed_modules:modules,expires_at:c.expires_at,...cap};
  return {status:expired?"expired":"active",claims,centralSyncAllowed:!expired};
 }catch{return invalid;}
}
export function licenseAllowsModule(result:LicenseResult,module:ModuleKey):boolean{
 return result.status==="active"&&result.claims.allowed_modules.includes(module);
}

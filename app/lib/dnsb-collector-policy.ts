// Canonical DNSB-LOG slot contract for the existing tenant-side collector
// settings. Planning is not a driver, connection proof, or activation.
import {deriveScopedAesGcmKey} from "../../workers/lib/backup-crypto";

export const COLLECTOR_PROTOCOLS=["syslog_udp","syslog_tcp","syslog_tls","rest_api","mysql","postgresql"] as const;
export const COLLECTOR_MODES=["auto","manual","mirror"] as const;
export type CollectorProtocol=typeof COLLECTOR_PROTOCOLS[number];
export type CollectorMode=typeof COLLECTOR_MODES[number];
export type CollectorSlot={slot:number;priority:number;name:string;kind:"managed"|"external";host:string;port:number|null;protocol:CollectorProtocol;username:string;requested:boolean};
export const COLLECTOR_ALERT_CHANNELS=["whatsapp","sms","email","android_push","dashboard","telegram","webhook"] as const;
export type CollectorAlertChannel=typeof COLLECTOR_ALERT_CHANNELS[number];
export type CollectorAlertPolicy={enabled:boolean;channels:Record<CollectorAlertChannel,boolean>;cooldownMinutes:number;heartbeatMinutes:number;logSilenceMinutes:number};
export type CollectorPolicy={mode:CollectorMode;manualSlot:number;slots:CollectorSlot[];alerts?:CollectorAlertPolicy};
type Envelope={format:"dnsb-vault-v1";iv:string;ciphertext:string};
export type StoredCollectorPolicy={schema:2;tenantId:string;revision:number;policy:CollectorPolicy;credentials:Record<string,Envelope>};
export type CollectorReceipt={tenantId:string;revision:number;slot:number;verified:boolean;healthy:boolean;checkedAt:number};
export const validTenant=(v:unknown):v is string=>typeof v==="string"&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v);
const slotNumber=(v:unknown):v is number=>typeof v==="number"&&Number.isInteger(v)&&v>=1&&v<=4;
const object=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=="object"||Array.isArray(v))throw Error("Invalid collector configuration");return v as Record<string,unknown>;};
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const string=(v:unknown,max:number)=>typeof v==="string"&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
const invalid=():never=>{throw Error("Invalid collector configuration");};
const format="dnsb-vault-v1";
const encoder=new TextEncoder();
const hex=(v:Uint8Array)=>Array.from(v,x=>x.toString(16).padStart(2,"0")).join("");
const bytes=(s:string)=>Uint8Array.from(s.match(/../g)??[],x=>parseInt(x,16));
export function defaultCollectorAlerts():CollectorAlertPolicy{
 return {enabled:false,channels:{whatsapp:false,sms:false,email:false,android_push:false,dashboard:false,telegram:false,webhook:false},cooldownMinutes:30,heartbeatMinutes:3,logSilenceMinutes:15};
}
export function parseCollectorAlerts(input:unknown):CollectorAlertPolicy{
 const a=object(input),channels=object(a.channels);
 const minute=(v:unknown):v is number=>typeof v==="number"&&Number.isInteger(v)&&v>=1&&v<=1440;
 if(!exact(a,["enabled","channels","cooldownMinutes","heartbeatMinutes","logSilenceMinutes"])||typeof a.enabled!=="boolean"||!exact(channels,[...COLLECTOR_ALERT_CHANNELS])||Object.values(channels).some(v=>typeof v!=="boolean")||!minute(a.cooldownMinutes)||!minute(a.heartbeatMinutes)||!minute(a.logSilenceMinutes))return invalid();
 return {enabled:a.enabled,channels:Object.fromEntries(COLLECTOR_ALERT_CHANNELS.map(k=>[k,channels[k]])) as CollectorAlertPolicy["channels"],cooldownMinutes:a.cooldownMinutes,heartbeatMinutes:a.heartbeatMinutes,logSilenceMinutes:a.logSilenceMinutes};
}
export function defaultCollectorPolicy():CollectorPolicy{
 return {mode:"auto",manualSlot:1,alerts:defaultCollectorAlerts(),slots:Array.from({length:4},(_,i)=>({slot:i+1,priority:i+1,name:"Collector "+(i+1),kind:i===0?"managed":"external",host:"",port:null,protocol:"rest_api",username:"",requested:false}))};
}
function validHost(host:string):boolean{
 if(!host)return true;
 // Config only; the actual host runner must additionally pin resolved
 // addresses to its approved network scope and authenticate the transport.
 if(host.startsWith("[")&&host.endsWith("]")){try{return new URL("https://"+host).hostname.toLowerCase()===host.toLowerCase()||Boolean(new URL("https://"+host).hostname);}catch{return false;}}
 if(!/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i.test(host))return false;
 return host.split(".").every(p=>p.length<=63&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(p));
}
export function parseCollectorPolicy(input:unknown):CollectorPolicy{
 const p=object(input);
 if(!(exact(p,["mode","manualSlot","slots"])||exact(p,["mode","manualSlot","slots","alerts"]))||!COLLECTOR_MODES.includes(p.mode as CollectorMode)||!slotNumber(p.manualSlot)||!Array.isArray(p.slots)||p.slots.length!==4)return invalid();
 const slots=p.slots.map(raw=>{
  const s=object(raw);
  if(!exact(s,["slot","priority","name","kind","host","port","protocol","username","requested"])||!slotNumber(s.slot)||!slotNumber(s.priority)||!string(s.name,80)||!String(s.name).trim()||!["managed","external"].includes(String(s.kind))||!string(s.host,253)||!validHost(String(s.host).trim())||(s.port!==null&&(typeof s.port!=="number"||!Number.isInteger(s.port)||s.port<1||s.port>65535))||!COLLECTOR_PROTOCOLS.includes(s.protocol as CollectorProtocol)||!string(s.username,100)||typeof s.requested!=="boolean")return invalid();
  if(s.requested&&(!String(s.host).trim()||s.port===null))return invalid();
  return {slot:s.slot,priority:s.priority,name:String(s.name).trim(),kind:s.kind as CollectorSlot["kind"],host:String(s.host).trim().toLowerCase(),port:s.port as number|null,protocol:s.protocol as CollectorProtocol,username:String(s.username).trim(),requested:s.requested};
 }).sort((a,b)=>a.slot-b.slot);
 if(new Set(slots.map(s=>s.slot)).size!==4||new Set(slots.map(s=>s.priority)).size!==4)return invalid();
 const targets=slots.filter(s=>s.requested).map(s=>JSON.stringify([s.host,s.port,s.protocol]));
 if(new Set(targets).size!==targets.length)return invalid();
 return {mode:p.mode as CollectorMode,manualSlot:p.manualSlot,slots,alerts:Object.hasOwn(p,"alerts")?parseCollectorAlerts(p.alerts):defaultCollectorAlerts()};
}
function scope(tenant:string,slot:CollectorSlot){
 if(!validTenant(tenant)||!slotNumber(slot.slot)||!slot.host||slot.port===null||["syslog_udp","syslog_tcp"].includes(slot.protocol))return invalid();
 return encoder.encode(JSON.stringify([format,tenant,slot.slot,slot.kind,slot.host,slot.port,slot.protocol,slot.username]));
}
export const sameCollectorTarget=(a:CollectorSlot,b:CollectorSlot)=>a.slot===b.slot&&a.kind===b.kind&&a.host===b.host&&a.port===b.port&&a.protocol===b.protocol&&a.username===b.username;
function validEnvelope(v:unknown):v is Envelope{
 if(!v||typeof v!=="object")return false;
 const x=v as Record<string,unknown>;
 return exact(x,["format","iv","ciphertext"])&&x.format===format&&typeof x.iv==="string"&&/^[a-f0-9]{24}$/.test(x.iv)&&typeof x.ciphertext==="string"&&x.ciphertext.length>=34&&x.ciphertext.length<=8224&&x.ciphertext.length%2===0&&/^[a-f0-9]+$/.test(x.ciphertext);
}
export async function sealCollectorSecret(root:string,tenant:string,slot:CollectorSlot,secret:string):Promise<Envelope>{
 const context=scope(tenant,slot);
 if(typeof secret!=="string"||!secret||encoder.encode(secret).length>4096)return invalid();
 const iv=crypto.getRandomValues(new Uint8Array(12)),key=await deriveScopedAesGcmKey(root,"erp:dnsb-collector-vault:v1",context,["encrypt"]);
 const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:context},key,encoder.encode(secret));
 return {format,iv:hex(iv),ciphertext:hex(new Uint8Array(ciphertext))};
}
// Internal host provisioning only. Do not expose decrypted values to UI/API.
export async function openCollectorSecret(root:string,tenant:string,slot:CollectorSlot,secret:unknown):Promise<string>{
 const context=scope(tenant,slot);if(!validEnvelope(secret))return invalid();
 const key=await deriveScopedAesGcmKey(root,"erp:dnsb-collector-vault:v1",context,["decrypt"]);
 const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes(secret.iv),additionalData:context},key,bytes(secret.ciphertext));
 return new TextDecoder("utf-8",{fatal:true}).decode(plain);
}
export function readCollectorPolicy(input:unknown,tenantId:string):StoredCollectorPolicy{
 const v=object(input);
 if(!validTenant(tenantId)||!exact(v,["schema","tenantId","revision","policy","credentials"])||v.schema!==2||v.tenantId!==tenantId||typeof v.revision!=="number"||!Number.isSafeInteger(v.revision)||v.revision<1)return invalid();
 const policy=parseCollectorPolicy(v.policy),credentials=object(v.credentials);
 const clean:Record<string,Envelope>={};
 for(const [key,value] of Object.entries(credentials)){
  const slot=policy.slots.find(s=>String(s.slot)===key);
  if(!slot||!validEnvelope(value))return invalid();
  scope(tenantId,slot);clean[key]=value;
 }
 return {schema:2,tenantId,revision:v.revision,policy,credentials:clean};
}
export function publicCollectorPolicy(v:StoredCollectorPolicy){
 return {revision:v.revision,policy:v.policy,configuredSlots:v.policy.slots.filter(s=>Object.hasOwn(v.credentials,String(s.slot))).map(s=>s.slot)};
}
export async function nextCollectorPolicy(current:StoredCollectorPolicy,tenantId:string,raw:unknown,changes:unknown,root:string):Promise<StoredCollectorPolicy>{
 if(!validTenant(tenantId)||current.tenantId!==tenantId||!Number.isSafeInteger(current.revision)||current.revision<0||current.revision>=Number.MAX_SAFE_INTEGER)return invalid();
 const policy=parseCollectorPolicy(raw),updates=object(changes),credentials:Record<string,Envelope>={};
 if(Object.keys(updates).some(k=>!["1","2","3","4"].includes(k)))return invalid();
 for(const slot of policy.slots){
  const key=String(slot.slot),previous=current.policy.slots.find(s=>s.slot===slot.slot);
  if(Object.hasOwn(updates,key)){
   const val=updates[key];if(typeof val!=="string")return invalid();
   if(val)credentials[key]=await sealCollectorSecret(root,tenantId,slot,val);
  }else if(previous&&sameCollectorTarget(previous,slot)&&current.credentials[key])credentials[key]=current.credentials[key];
 }
 return {schema:2,tenantId,revision:current.revision+1,policy,credentials};
}
export function planCollectorTargets(state:StoredCollectorPolicy,receipts:CollectorReceipt[],now:number,maxAgeMs:number){
 // Only server-authenticated, current-revision receipts are accepted by a
 // future runner. A socket connect / syslog send is NOT a durable ACK.
 if(!validTenant(state.tenantId)||!Number.isSafeInteger(state.revision)||state.revision<1||!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(maxAgeMs)||maxAgeMs<1)return invalid();
 const p=parseCollectorPolicy(state.policy),ordered=p.slots.filter(s=>s.requested).sort((a,b)=>a.priority-b.priority);
 const healthy=(id:number)=>{const candidates=receipts.filter(r=>r.tenantId===state.tenantId&&r.revision===state.revision&&r.slot===id);return candidates.length===1&&candidates[0].verified===true&&candidates[0].healthy===true&&Number.isSafeInteger(candidates[0].checkedAt)&&candidates[0].checkedAt<=now&&now-candidates[0].checkedAt<=maxAgeMs;};
 const configured=p.mode==="manual"?ordered.filter(s=>s.slot===p.manualSlot):p.mode==="mirror"?ordered.slice(0,2):ordered;
 const eligible=configured.filter(s=>healthy(s.slot));
 const targets=(p.mode==="auto"?eligible.slice(0,1):eligible).map(s=>s.slot);
 const required=p.mode==="mirror"?configured.map(s=>s.slot):p.mode==="manual"?[p.manualSlot]:targets;
 return {targets,required,ready:p.mode==="mirror"?required.length===2&&targets.length===2:targets.length===1};
}

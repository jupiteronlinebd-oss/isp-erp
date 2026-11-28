/** Shared, bounded delivery for the existing read-only SNMP collectors.
 * No polling, storage, scheduler or device control. The current receivers
 * deduplicate the same device/item/timestamp. Legacy delivery is in-process;
 * Oracle-managed collection requires persistence of one pending poll.
 */

import { isIP } from "node:net";
import { constants as fsConstants } from "node:fs";
import { lstat, open, link, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";
// Explicit paths are opt-in. Existing single-host configurations are unchanged.
const privateV4=host=>{
  const [a,b]=host.split(".").map(Number);
  return a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127);
};
const publicV4=host=>{
  const [a,b,c]=host.split(".").map(Number);
  return !privateV4(host)&&a>0&&a<224&&a!==127&&!(a===169&&b===254)&&
    !(a===192&&((b===0&&(c===0||c===2))||(b===88&&c===99)))&&
    !(a===198&&(b===18||b===19||(b===51&&c===100)))&&!(a===203&&b===0&&c===113);
};
const SYS_NAME="1.3.6.1.2.1.1.5.0",SYS_OBJECT="1.3.6.1.2.1.1.2.0";
export function resolveSnmpPaths(device,version){
  if(device.access_paths===undefined)
    return [{mode:"legacy",host:device.host,port:Number(device.port??161)}];
  if(!Array.isArray(device.access_paths)||device.access_paths.length<1||device.access_paths.length>2)
    throw Error("Configure one or two explicit SNMP access paths");
  if(typeof device.expected_sys_name!=="string"||!device.expected_sys_name.trim()||
     device.expected_sys_name!==device.expected_sys_name.trim()||device.expected_sys_name.length>255||
     typeof device.expected_sys_object_id!=="string"||device.expected_sys_object_id.length>128||
     !/^1(?:\.\d+){3,}$/.test(device.expected_sys_object_id))
    throw Error("Verified SNMP identity required for explicit paths");
  const seen=new Set();
  const paths=device.access_paths.map(p=>{
    if(!p||typeof p!=="object"||Array.isArray(p)||Object.keys(p).some(k=>!["mode","host","port"].includes(k))||
       typeof p.host!=="string"||isIP(p.host)!==4||!Number.isSafeInteger(p.port)||p.port<1||p.port>65535)
      throw Error("Invalid explicit SNMP path");
    if(p.mode==="private"){
      if(!privateV4(p.host))throw Error("Private path requires private IPv4");
    }else if(p.mode==="dst_nat"){
      if(version!=="v3"||!publicV4(p.host))throw Error("Public DST-NAT requires SNMPv3 authPriv");
    }else throw Error("Unsupported SNMP access mode");
    const key=p.host+":"+p.port;
    if(seen.has(key))throw Error("Duplicate SNMP access path");
    seen.add(key);return {mode:p.mode,host:p.host,port:p.port};
  });
  if(paths[0].host!==device.host||paths[0].port!==Number(device.port??161))
    throw Error("Primary SNMP path must match host and port");
  return paths;
}
// Switch v3 is explicit and identity-pinned; legacy v2c remains compatible.
// Public paths additionally need a locally confirmed source restriction.
export function switchSnmpVersion(device){
  const version=device.snmp_version===undefined?"v2c":device.snmp_version;
  if(!["v2c","v3"].includes(version))throw Error("Unsupported Switch SNMP version");
  if(version==="v3"){
    if(!Array.isArray(device.access_paths))throw Error("Switch SNMPv3 requires explicit identity-pinned paths");
    const paths=resolveSnmpPaths(device,version);
    if(paths.some(p=>p.mode==="dst_nat")&&device.source_restriction_confirmed!==true)
      throw Error("Public Switch SNMPv3 requires confirmed source restriction");
  }
  return version;
}
export function openSwitchSnmpSession(snmp,device,path,credential=null,env=process.env){
  const version=switchSnmpVersion(device);
  if(!resolveSnmpPaths(device,version).some(p=>p.mode===path.mode&&p.host===path.host&&p.port===path.port))
    throw Error("Switch SNMP path mismatch");
  const options={port:path.port,timeout:3500,retries:1,transport:"udp4"};
  const fromEnv=name=>{
    if(typeof name!=="string"||!/^[A-Z][A-Z0-9_]*$/.test(name)||!env[name])
      throw Error("Missing protected Switch SNMP environment secret");
    return env[name];
  };
  if(version==="v2c")return snmp.createSession(path.host,credential?.community??fromEnv(String(device.community_env||"SWITCH_SNMP_COMMUNITY")),{...options,version:snmp.Version2c});
  const valid=(v,min,max)=>typeof v==="string"&&v.length>=min&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
  const name=device.user,authKey=credential?.auth_password??fromEnv(device.auth_key_env),privKey=credential?.privacy_password??fromEnv(device.priv_key_env);
  if(!valid(name,1,64)||!valid(authKey,8,128)||!valid(privKey,8,128))throw Error("Invalid Switch SNMPv3 authPriv credential");
  return snmp.createV3Session(path.host,{name,level:snmp.SecurityLevel.authPriv,authProtocol:snmp.AuthProtocols.sha,authKey,privProtocol:snmp.PrivProtocols.aes,privKey},options);
}
async function verifyIdentity(session,device,isVarbindError){
  const rows=await new Promise((resolve,reject)=>session.get([SYS_NAME,SYS_OBJECT],
    (error,values)=>error?reject(error):resolve(values)));
  if(!Array.isArray(rows)||rows.length!==2||rows.some(v=>!v||isVarbindError(v)))
    throw Error("SNMP identity unavailable");
  const name=rows.find(v=>v.oid===SYS_NAME),obj=rows.find(v=>v.oid===SYS_OBJECT);
  const asText=v=>Buffer.isBuffer(v)?v.toString("utf8").trim():typeof v==="string"?v.trim():"";
  if(!name||!obj||asText(name.value)!==device.expected_sys_name||
     asText(obj.value)!==device.expected_sys_object_id)
    throw Error("SNMP identity mismatch; reconcile configured device");
}
const transportFailure=e=>e?.name==="RequestTimedOutError"||
  ["ETIMEDOUT","EHOSTUNREACH","ENETUNREACH","ECONNREFUSED"].includes(e?.code);
export async function collectSnmpPaths(device,version,openSession,collect,isVarbindError){
  const paths=resolveSnmpPaths(device,version);
  for(let i=0;i<paths.length;i++){
    const path=paths[i];let session;
    try{
      session=openSession(path);
      if(path.mode!=="legacy")await verifyIdentity(session,device,isVarbindError);
      // Complete sample from one session only. Delivery remains outside path
      // selection, so an ERP failure cannot trigger a duplicate device poll.
      return {data:await collect(session),mode:path.mode,index:i};
    }catch(e){
      if(path.mode==="legacy"||i===paths.length-1||!transportFailure(e))throw e;
    }finally{if(session)session.close();}
  }
  throw Error("No verified SNMP path");
}

// A single complete SNMP column must not silently overwrite an index.
// Keep optional missing/unsupported varbinds distinct from conflicting values.
export function walkSnmpColumn(session,oid,{repetitions,maxRows,parseIndex,isVarbindError}){
  return new Promise((resolve,reject)=>{
    const rows=new Map();let invalid=null;
    session.subtree(oid,repetitions,values=>{
      if(invalid)return true;
      for(const v of values){
        if(isVarbindError(v)||typeof v.oid!=="string"||!v.oid.startsWith(oid+"."))continue;
        const index=parseIndex(v.oid.slice(oid.length+1));
        if(index===null)continue;
        if(rows.has(index)){invalid=Error("Ambiguous SNMP column index");return true;}
        if(rows.size>=maxRows){invalid=Error("SNMP table limit exceeded");return true;}
        rows.set(index,v.value);
      }
      return false;
    },error=>invalid?reject(invalid):error?reject(error):resolve(rows));
  });
}
// Merge the two IF-MIB name columns without silently dropping later ports.
 // Each walk is bounded separately; a conflicting union larger than the
 // supported device sample limit must fail before any batch is delivered.
export function boundedSwitchIndexes(ifName,ifDescr){
  const indexes=new Set([...ifName.keys(),...ifDescr.keys()]);
  if(indexes.size>1000)throw Error("Switch interface sample limit exceeded");
  return [...indexes].sort((a,b)=>a-b);
}
export function assertUniqueSnmpItemKeys(rows){
  const seen=new Set();
  for(const row of rows){
    const id=row.type+":"+row.key;
    if(seen.has(id))throw Error("Ambiguous SNMP item key");
    seen.add(id);
  }
}

// Numeric SNMP fields are measurements, not truthy defaults. Missing fields,
// unsafe JS integers and values outside the wire type must stay unknown.
const UINT32_MAX=4294967295;
const UINT64_MAX=(1n<<64n)-1n;
// Accept actual numeric SNMP observations and a verified nonzero scale only.
// Null/boolean/hex/coercible objects and an invalid scale must never become
// a plausible 0 dBm reading. Vendor-specific sentinels still require MIB review.
export function parseOltOpticalDbm(value,scale=1){
  const decimal=(v,exponent=false)=>{
    if(typeof v==="number")return Number.isFinite(v)?v:null;
    if(typeof v!=="string"||v.length>64)return null;
    const pattern=exponent?/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/:/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
    if(!pattern.test(v.trim()))return null;
    const n=Number(v.trim());
    return Number.isFinite(n)?n:null;
  };
  const raw=decimal(value),multiplier=decimal(scale,true);
  if(raw===null||multiplier===null||multiplier===0)return null;
  const reading=raw*multiplier;
  return Number.isFinite(reading)&&reading >= -80 && reading <= 25?Math.round(reading*1000)/1000:null;
}

export function parseSnmpUint32(value){
  if(Buffer.isBuffer(value))value=value.toString("ascii").trim();
  if(typeof value==="string"){
    if(!/^\d{1,10}$/.test(value))return null;
    value=Number(value);
  }
  return Number.isSafeInteger(value)&&value>=0&&value<=UINT32_MAX?value:null;
}
export function parseSnmpCounter64(value){
  if(Buffer.isBuffer(value)){
    // Preserve net-snmp's eight-byte network-order Counter64 representation.
    if(value.length===8)return value.readBigUInt64BE();
    value=value.toString("ascii").trim();
  }
  if(typeof value==="number"&&!Number.isSafeInteger(value))return null;
  if(typeof value==="string"){
    if(!/^\d{1,20}$/.test(value))return null;
  }else if(typeof value!=="number"&&typeof value!=="bigint")return null;
  const count=BigInt(value);
  return count>=0n&&count<=UINT64_MAX?count:null;
}
export function calculateSnmpRateBps(current,prior,elapsed,maxGap){
  if(typeof current!=="bigint"||typeof prior!=="bigint"||
     current<0n||prior<0n||current>UINT64_MAX||prior>UINT64_MAX||
     current<prior||!Number.isFinite(elapsed)||!Number.isFinite(maxGap)||
     elapsed<2||elapsed>maxGap)return null;
  const delta=current-prior;
  if(delta>BigInt(Number.MAX_SAFE_INTEGER))return null;
  const rate=Number(delta)*8/elapsed;
  return rate<=1_000_000_000_000&&Number.isSafeInteger(Math.round(rate))?Math.round(rate):null;
}

// JSON.parse accepts duplicate keys (last value wins). A receipt or config
// grant with contradictory fields is not authoritative. Validate syntax first,
// then scan the validated tokens for duplicate decoded keys in each object.
function strictResponseJson(raw){
  const value=JSON.parse(raw,(_key,v)=>{
    if(typeof v==="number"&&!Number.isFinite(v))throw Error("Non-finite response number");
    return v;
  });
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Expected response object");
  const stack=[];
  const tokens=/"(?:[^"\\]|\\[\s\S])*"|[{}\[\]]/g;
  let m;
  while((m=tokens.exec(raw))!==null){
    const token=m[0];
    if(token==="{")stack.push(new Set());
    else if(token==="[")stack.push(null);
    else if(token==="}"||token==="]")stack.pop();
    else{
      let end=tokens.lastIndex;
      while(/[ \t\r\n]/.test(raw[end]||""))end++;
      if(raw[end]!==":")continue;
      const keys=stack[stack.length-1],key=JSON.parse(token);
      if(!keys||keys.has(key))throw Error("Ambiguous response field");
      keys.add(key);
    }
  }
  return value;
}
class ResponseReadInterrupted extends Error {}
async function boundedResponseJson(response,limit){
  if(!response.body)throw Error("Missing response body");
  const reader=response.body.getReader();
  const decoder=new TextDecoder("utf-8",{fatal:true});
  let size=0,raw="";
  try{
    while(true){
      // Only a rejected stream read indicates interrupted response transport.
      // Invalid JSON, encoding, size or conflicting receipt fields are not transient.
      let chunk;
      try { chunk=await reader.read(); }
      catch { throw new ResponseReadInterrupted("Response transport interrupted"); }
      const {done,value}=chunk;
      if(done)break;
      size+=value.byteLength;
      if(size>limit){await reader.cancel();throw Error("Oversized response");}
      raw+=decoder.decode(value,{stream:true});
    }
    raw+=decoder.decode();
  }finally{reader.releaseLock();}
  return strictResponseJson(raw);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
class SnmpDeliveryFailure extends Error {
  constructor(message,retryable){super(message);this.retryable=retryable;}
}
export async function deliverSnmpBatch(endpoint, token, batch, {fetcher=fetch, pause=sleep, maxAttempts=3, beforeAttempt,oracleRevision}={}) {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      !["/api/olt/collector", "/api/switch/collector"].includes(url.pathname))
    throw new Error("Invalid collector endpoint");
  const isOlt = url.pathname === "/api/olt/collector";
  const count = (isOlt ? batch.readings : batch.ports)?.length;
  const stamp = batch.source_timestamp;
  if (!Number.isSafeInteger(batch.device_id) || batch.device_id < 1 ||
      !Number.isSafeInteger(count) || count < 1 || count > (isOlt ? 150 : 512) ||
      typeof stamp !== "string" || !Number.isFinite(Date.parse(stamp)) ||
      typeof token !== "string" || token.length < 32 ||
      !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 3)
    throw new Error("Invalid collector batch or retry configuration");
  if(beforeAttempt!==undefined&&typeof beforeAttempt!=="function")throw new Error("Invalid collection authorization guard");
  if(oracleRevision!==undefined&&(typeof oracleRevision!=="string"||!/^[a-f0-9]{64}$/.test(oracleRevision)||!/^[a-f0-9]{64}$/.test(token)||typeof beforeAttempt!=="function"))
    throw new Error("Exact Oracle ingest revision, device token and authorization guard required");
  const body = JSON.stringify(batch); // identical observation and timestamp on retry
  const payloadHash=oracleRevision!==undefined?createHash("sha256").update(body,"utf8").digest("hex"):undefined;
  for (let attempt=1; attempt<=maxAttempts; attempt++) {
    // A revoked or changed ERP grant stops delivery, including retry after an
    // interrupted ACK. Never retry a denied permission as a transport failure.
    if(beforeAttempt)await beforeAttempt();
    let response;
    try {
      response = await fetcher(url, {
        method:"POST", redirect:"error",
        headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",Accept:"application/json",...(oracleRevision!==undefined?{"X-Oracle-Grant-Revision":oracleRevision,"X-Oracle-Payload-SHA256":payloadHash}:{})},
        body, signal:AbortSignal.timeout(20000)
      });
    } catch {
      if (attempt === maxAttempts) throw new SnmpDeliveryFailure("Collector transport failed; batch not acknowledged",true);
      await pause(1000 * 2**(attempt-1));
      continue;
    }
    if (response.ok) {
      let ack;
      try {
        // A small, unambiguous JSON receipt; never log raw responses.
        ack=await boundedResponseJson(response,8192);
      } catch (error) {
        // The receiver may have committed before the response stream failed.
        // Retry the identical batch, not a fresh poll; still require exact ACK.
        if (error instanceof ResponseReadInterrupted) {
          if (attempt === maxAttempts) throw new SnmpDeliveryFailure("Collector ACK transport failed; batch not acknowledged",true);
          await pause(1000 * 2**(attempt-1));
          continue;
        }
        throw new SnmpDeliveryFailure("Collector ACK missing or invalid",false);
      }
      if (ack?.success !== true || ack.device_id !== batch.device_id ||
          ack.accepted !== count || (isOlt ? ack.timestamp : ack.source_timestamp) !== stamp || (oracleRevision!==undefined&&ack.oracle_revision!==oracleRevision))
        throw new SnmpDeliveryFailure("Collector ACK does not match batch",false);
      // A successful older receiver may omit the digest. Keep the exact spool
      // for retry after a coordinated upgrade; never clear it on an unbound ACK.
      if(payloadHash!==undefined&&ack.payload_sha256!==payloadHash){
        throw new SnmpDeliveryFailure("Collector ACK payload digest missing or mismatched",ack.payload_sha256===undefined);
      }
      return ack;
    }
    // Drain/cancel without exposing response contents. Authentication and
    // validation failures are not retried. Keep the original poll timestamp.
    if (response.body) { try { await response.body.cancel(); } catch {} }
    const status=response.status;
    const retryable=status===408 || status===429 || (status>=500 && status<=599);
    if (!retryable || attempt===maxAttempts)
      throw new SnmpDeliveryFailure("Collector ingest HTTP "+status+"; batch not acknowledged",retryable);
    await pause(1000 * 2**(attempt-1));
  }
}


// Opt-in Oracle configuration pull. The local device list/MIB and identity pin
// remain the operator's trust boundary. Never fall back to legacy credentials
// after denied or changed permission. Credentials live only in memory.
// Configuration and measurement traffic must use the same locally trusted
// ERP installation. Never accept the destination from a remote grant.
function oracleCollectorEndpoint(endpoint,kind){
 if(typeof endpoint!=="string"&&!(endpoint instanceof URL))throw Error("Explicit collector HTTPS endpoint required");
 if(typeof endpoint==="string"&&(!endpoint.startsWith("https://")||/[\\\s?#]/.test(endpoint)))throw Error("Invalid collector endpoint");
 const url=new URL(endpoint);
 const allowed=kind===undefined?["/api/olt/collector","/api/switch/collector"]:[`/api/${kind}/collector`];
 if(url.protocol!=="https:"||url.username||url.password||url.search||url.hash||!allowed.includes(url.pathname))throw Error("Invalid collector endpoint");
 return url.href;
}
async function oracleJson(response){
 if(!response.ok){try{await response.body?.cancel()}catch{}throw Error("Oracle configuration request rejected ("+response.status+")")}
 return boundedResponseJson(response,16384);
}
function oracleUrl(id,collectorEndpoint){
 if(!Number.isSafeInteger(id)||id<1)throw Error("Invalid Oracle device ID");
 const u=new URL("/api/nms/agent-config",oracleCollectorEndpoint(collectorEndpoint));u.searchParams.set("collector","oracle");u.searchParams.set("device_id",String(id));return u;
}
function oracleHeaders(token){
 if(typeof token!=="string"||!/^[a-f0-9]{64}$/.test(token))throw Error("Oracle configuration key required");
 return {Authorization:"Bearer "+token,Accept:"application/json","Content-Type":"application/json"};
}
export async function pullOracleSnmpConfig(local,kind,token,{fetcher=fetch,collectorEndpoint}={}){
 if(!["test","collect"].includes(local.oracle_sync)||!["olt","switch"].includes(kind)||typeof local.expected_sys_name!=="string"||typeof local.expected_sys_object_id!=="string")throw Error("Explicit local Oracle opt-in and identity pin required");
 const pinnedEndpoint=oracleCollectorEndpoint(collectorEndpoint,kind);
 const url=oracleUrl(local.device_id,pinnedEndpoint),headers=oracleHeaders(token);
 if(local.oracle_sync==="collect")url.searchParams.set("collection","1");
 const c=await oracleJson(await fetcher(url,{headers,redirect:"error",signal:AbortSignal.timeout(15000)}));
 if(c?.success!==true||c.device_id!==local.device_id||c.kind!==kind||c.expected_sys_name!==local.expected_sys_name||c.expected_sys_object_id!==local.expected_sys_object_id||!(/^[a-f0-9]{64}$/.test(c.revision||""))||typeof c.approved!=="boolean"||!["v2c","v3"].includes(c.version)||(kind==="switch"&&(local.snmp_version??"v2c")!==c.version))throw Error("Oracle configuration identity or version mismatch");
 const secret=c.credential;
 const valid=(v,min,max)=>typeof v==="string"&&v.length>=min&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
 if(c.version==="v2c"?!valid(secret?.community,1,128)||["public","private"].includes(secret.community.toLowerCase()):!valid(secret?.security_name,1,64)||!valid(secret?.auth_password,8,128)||!valid(secret?.privacy_password,8,128))throw Error("Invalid Oracle credential");
 const device={...local,host:c.host,port:c.port,snmp_version:c.version,user:secret.security_name,access_paths:[{mode:c.path_mode,host:c.host,port:c.port}]};
 resolveSnmpPaths(device,c.version);
 if(kind==="switch")switchSnmpVersion(device);
 // Remote grants cannot attest the collector-side source ACL. Both OLT and
 // Switch public paths must match the locally verified endpoint. A changed IP
 // or port needs a fresh local review before any SNMP session is opened.
 if(c.path_mode==="dst_nat"&&(local.source_restriction_confirmed!==true||
    local.host!==c.host||Number(local.port??161)!==c.port))
   throw Error("Public Oracle SNMP endpoint requires locally verified source restriction");
 const allowCollect=c.approved&&local.oracle_sync==="collect";
 if(allowCollect&&(typeof c.ingest_token!=="string"||!/^[a-f0-9]{64}$/.test(c.ingest_token)||c.ingest_token===token))
   throw Error("Device-bound Oracle ingest credential required");
 return {device,credential:secret,revision:c.revision,approved:c.approved,allowCollect,collectorEndpoint:pinnedEndpoint,...(allowCollect?{ingestToken:c.ingest_token}:{})};
}
// Recheck the exact previously approved grant immediately before each upload.
 // Managed receivers also require the device/revision bearer and recheck
 // the approved grant and device snapshot inside their write transaction.
export function oracleCollectionGuard(sync,kind,token,{fetcher=fetch}={}){
 if(!sync||sync.allowCollect!==true||sync.approved!==true||!(/^[a-f0-9]{64}$/.test(sync.revision||""))||!["olt","switch"].includes(kind))
   throw Error("Approved Oracle collection grant required");
 const endpoint=oracleCollectorEndpoint(sync.collectorEndpoint,kind);
 const id=sync.device?.device_id,revision=sync.revision,headers=oracleHeaders(token);
 const url=oracleUrl(id,endpoint);
 url.searchParams.set("receipt_only","1");url.searchParams.set("revision",revision);
 return async()=>{
   const c=await oracleJson(await fetcher(url,{headers,redirect:"error",signal:AbortSignal.timeout(15000)}));
   if(c?.success!==true||c.device_id!==id||c.kind!==kind||c.revision!==revision||c.approved!==true||
      Object.keys(c).sort().join(",")!=="approved,device_id,kind,revision,success")
     throw Error("Oracle collection permission changed");
 };
}
export async function ackOracleSnmpConfig(id,revision,result,token,{fetcher=fetch,collectorEndpoint}={}){
 if(!/^[a-f0-9]{64}$/.test(revision)||!["passed","failed"].includes(result))throw Error("Invalid Oracle test ACK");
 const ack=await oracleJson(await fetcher(oracleUrl(id,collectorEndpoint),{method:"POST",headers:oracleHeaders(token),redirect:"error",signal:AbortSignal.timeout(15000),body:JSON.stringify({revision,result})}));
 if(ack?.success!==true||ack.device_id!==id||ack.revision!==revision||ack.result!==result||typeof ack.approved!=="boolean")throw Error("Oracle test ACK mismatch");
 return ack;
}
// Reuse existing identity guard. No metric or inventory writes during test.
export async function verifyOracleSnmpConfig(sync,openSession,isVarbindError,token,options={}){
 const pinnedEndpoint=oracleCollectorEndpoint(sync.collectorEndpoint);
 const ackOptions={...options,collectorEndpoint:pinnedEndpoint};
 try{await collectSnmpPaths(sync.device,sync.device.snmp_version,openSession,async()=>true,isVarbindError)}
 catch(error){
   // A previously approved managed poll may encounter a transient outage.
   // Do not revoke its approval on timeout alone. No test ACK, measurement
   // or delivery is permitted until identity succeeds on a later cycle.
   // Explicit tests and identity/auth/config errors retain failure semantics.
   if(sync.allowCollect===true&&sync.approved===true&&transportFailure(error))
     throw Error("Oracle SNMP transport temporarily unavailable; retry next cycle");
   await ackOracleSnmpConfig(sync.device.device_id,sync.revision,"failed",token,ackOptions);
   return false;
 }
 const ack=await ackOracleSnmpConfig(sync.device.device_id,sync.revision,"passed",token,ackOptions);
 return sync.allowCollect&&ack.approved;
}

// Keep the legacy bearer out of managed-only collector deployments. Invalid
// Oracle modes still fail closed in the existing managed configuration path.
export function legacySnmpTokenRequired(devices){
  return devices.some(device=>device?.oracle_sync===undefined);
}

// The two existing polling loops share one delivery rule. Managed readings
// must be persisted before any network send; a missing spool never falls
// back to the global legacy bearer or a volatile direct delivery.
export async function submitSnmpPoll(endpoint,legacyToken,device,batches,spool,options={}){
  if(device?.oracle_sync!==undefined){
    if(device.oracle_sync!=="collect"||typeof spool?.submit!=="function")
      throw Error("Managed Oracle collection requires a durable spool");
    return spool.submit(batches);
  }
  if(spool!==undefined)throw Error("Unexpected spool on legacy SNMP path");
  for(const batch of batches)await deliverSnmpBatch(endpoint,legacyToken,batch,options);
}

// One local, private, persistent file per device and ERP receiver. This is
// required for explicitly approved Oracle collection on the existing
// single-instance collector, not a new service.
// Do not put credentials in a spool. The current receivers reject readings
// older than ten minutes: keep blocked/expired records for explicit review;
// never change a source timestamp or replay under another grant revision.
const SPOOL_MAX=8*1024*1024, SPOOL_MAX_BATCHES=300;
export async function createOracleSnmpSpool(directory,sync,kind,token,{fetcher=fetch,pause=sleep,now=Date.now,beforeAttempt}={}){
 if(typeof directory!=="string"||!isAbsolute(directory)||typeof beforeAttempt!=="function"||
    !sync||sync.allowCollect!==true||sync.approved!==true||!(/^[a-f0-9]{64}$/.test(sync.revision||""))||
    typeof token!=="string"||!/^[a-f0-9]{64}$/.test(token)||token!==sync.ingestToken||
    !["olt","switch"].includes(kind)||!Number.isSafeInteger(sync.device?.device_id)||sync.device.device_id<1)
   throw Error("Explicit approved Oracle spool configuration required");
 const dir=await lstat(directory);
 if(!dir.isDirectory()||(dir.mode&0o077)!==0||typeof process.getuid!=="function"||dir.uid!==process.getuid())
   throw Error("Oracle spool directory must be private and owned by collector");
 const endpoint=oracleCollectorEndpoint(sync.collectorEndpoint,kind);
 const deviceId=sync.device.device_id,revision=sync.revision;
 const filename=join(directory,"snmp-"+createHash("sha256").update(endpoint+":"+deviceId).digest("hex")+".json");
 const expectedKeys=(kind==="olt"?["device_id","readings","snmp_version","source_timestamp"]:["device_id","ports","snmp_version","source_timestamp"]).sort().join(",");
 const validate=record=>{
   if(!record||Object.keys(record).sort().join(",")!=="batches,device_id,endpoint,revision"||
      record.endpoint!==endpoint||record.device_id!==deviceId||record.revision!==revision||
      !Array.isArray(record.batches)||record.batches.length<1||record.batches.length>SPOOL_MAX_BATCHES)
     throw Error("Oracle spool scope or revision mismatch; pending data retained");
   const stamp=record.batches[0]?.source_timestamp;
   const measured=Date.parse(stamp),age=now()-measured;
   if(typeof stamp!=="string"||!Number.isFinite(measured)||new Date(measured).toISOString()!==stamp||
      age< -60_000||age>9*60_000)
     throw Error("Oracle spool observation outside replay window; pending data retained");
   for(const b of record.batches){
     const rows=kind==="olt"?b?.readings:b?.ports;
     if(!b||Object.keys(b).sort().join(",")!==expectedKeys||b.device_id!==deviceId||
        b.source_timestamp!==stamp||b.snmp_version!==sync.device.snmp_version||
        !Array.isArray(rows)||rows.length<1||rows.length>(kind==="olt"?150:512))
       throw Error("Oracle spool batch scope mismatch; pending data retained");
   }
 };
 const syncDirectory=async()=>{const fd=await open(directory,fsConstants.O_RDONLY|fsConstants.O_DIRECTORY|fsConstants.O_NOFOLLOW);try{await fd.sync()}finally{await fd.close()}};
 const staging=filename+".staging";
 const readRecord=async path=>{
   let fd;
   try{fd=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW|fsConstants.O_NONBLOCK)}
   catch(e){if(e?.code==="ENOENT")return null;throw e}
   try{
     const original=await fd.stat();
     if(!original.isFile()||(original.mode&0o077)!==0||original.uid!==dir.uid||original.size<1||original.size>SPOOL_MAX)
       throw Error("Invalid private Oracle spool file");
     const raw=await fd.readFile("utf8");
     if(Buffer.byteLength(raw)>SPOOL_MAX)throw Error("Oracle spool poll exceeds size limit");
     const record=strictResponseJson(raw);
     validate(record);
     // Flush a fully written but not yet published stage before linking it.
     if(path===staging)await fd.sync();
     return {record,original};
   }finally{await fd.close()}
 };
 const sameFile=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
 const recover=async()=>{
   const stage=await readRecord(staging);
   const pending=await readRecord(filename);
   if(!stage)return pending;
   // A complete interrupted stage is the same observation, not a new poll.
   // An incomplete, expired or conflicting stage must remain for review.
   if(pending){
     if(!sameFile(stage.original,pending.original))throw Error("Conflicting Oracle staged and pending polls; retained");
   }else{
     if(!sameFile(stage.original,await lstat(staging)))throw Error("Oracle staged poll changed; retained");
     await link(staging,filename);
     await syncDirectory();
   }
   if(!sameFile(stage.original,await lstat(staging))||!sameFile(stage.original,await lstat(filename)))
     throw Error("Oracle staged poll changed; retained");
   await unlink(staging);
   await syncDirectory();
   return readRecord(filename);
 };
 const drain=async()=>{
   // Preserve terminally rejected data without automatically trying it again.
   try{await lstat(filename+".blocked");throw Error("Oracle spool terminal rejection; pending data retained")}catch(e){if(e?.code!=="ENOENT")throw e}
   const loaded=await recover();
   if(!loaded)return false;
   const {record,original}=loaded;
   for(const batch of record.batches){
     // Recheck on every retry, including after a process restart. Leave the
     // exact file intact if authorization, ACK or transport is uncertain.
     try{
       await deliverSnmpBatch(endpoint,token,batch,{fetcher,pause,oracleRevision:revision,beforeAttempt:async()=>{
         validate(record);await beforeAttempt();
       }});
     }catch(e){
       if(e instanceof SnmpDeliveryFailure&&!e.retryable){
         // No credentials or raw HTTP bodies in the terminal marker.
         const blocked=await open(filename+".blocked","wx",0o600);
         try{await blocked.sync()}finally{await blocked.close()}
         await syncDirectory();
       }
       throw e;
     }
   }
   const current=await lstat(filename);
   if(current.dev!==original.dev||current.ino!==original.ino)throw Error("Oracle spool changed during delivery");
   await unlink(filename);await syncDirectory();return true;
 };
 const submit=async batches=>{
   // Only local measured batches supplied by the existing collectors enter
   // this file. Do not overwrite an unresolved poll, even on process restart.
   const record={endpoint,device_id:deviceId,revision,batches};
   validate(record);
   const content=JSON.stringify(record);
   if(Buffer.byteLength(content)>SPOOL_MAX)throw Error("Oracle spool poll exceeds size limit");
   // Persist before the network recheck: an ERP outage after the measurement
   // must not lose the local observation. Delivery still rechecks the grant.
   // Stable per-device staging is recoverable after interruption, unlike a
   // randomly named temporary file. Never unlink on failed publication.
   for(const path of [filename,filename+".blocked"]){
     try{await lstat(path);throw Object.assign(Error("Unresolved Oracle poll retained"),{code:"EEXIST"})}
     catch(e){if(e?.code!=="ENOENT")throw e}
   }
   const fd=await open(staging,"wx",0o600);
   try{
     await syncDirectory();
     await fd.writeFile(content,"utf8");await fd.sync();
   }finally{await fd.close()}
   return drain();
 };
 return {drain,submit};
}


// Replay a previously measured, durably stored poll under its exact current
// ERP grant before opening another device session. A device outage must not
// prevent delivery of already verified observations, and a replay consumes
// this cycle so a restart cannot trigger an immediate duplicate poll.
export async function runOracleSnmpCycle(sync,kind,key,directory,{verify,poll,isRunning,fetcher=fetch,pause=sleep,now=Date.now}){
 if(!isRunning())return "stopped";
 if(sync.allowCollect!==true||sync.approved!==true){
   await verify(); // explicit test only, never construct a collection spool
   return "tested";
 }
 const guard=oracleCollectionGuard(sync,kind,key,{fetcher});
 const spool=await createOracleSnmpSpool(directory,sync,kind,sync.ingestToken,{beforeAttempt:guard,fetcher,pause,now});
 if(await spool.drain())return "replayed";
 if(!isRunning()||!await verify()||!isRunning())return "not_ready";
 await guard();
 if(!isRunning())return "stopped";
 await poll(spool);
 return "collected";
}

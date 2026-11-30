import {openGatewayCredentials,readGatewayTenant,type GatewayCredentialScope} from "./gateway-credential-vault";

type Env={DB:D1Database;PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string;MFS_SMS_INGEST_MODE?:string};
const encoder=new TextEncoder(),decoder=new TextDecoder("utf-8",{fatal:true});
const senders:Record<string,string>={mfs_sms_bkash:"bKash",mfs_sms_nagad:"NAGAD",mfs_sms_rocket:"16216",mfs_sms_upay:"Upay"};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hex=(b:Uint8Array)=>Array.from(b,v=>v.toString(16).padStart(2,"0")).join("");
const bytes=(s:string)=>Uint8Array.from(s.match(/../g)??[],v=>parseInt(v,16));
const reply=(status:number,body:object)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const denied=()=>reply(403,{success:false,error:"MFS evidence authentication failed"});
async function readBounded(request:Request){
 const reader=request.body?.getReader();if(!reader)throw Error("body missing");
 const chunks:Uint8Array[]=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>4096){await reader.cancel();throw Error("body too large");}chunks.push(value);}}
 finally{reader.releaseLock();}
 const raw=new Uint8Array(size);let offset=0;for(const c of chunks){raw.set(c,offset);offset+=c.length;}return raw;
}
// Sign exact body bytes through SHA-256; bind the request to the registered
// tenant, receiver, timestamp and event ID. This authenticates evidence from a
// device, NOT the underlying financial transaction or an SMS sender identity.
// V1 remains compatible with sandbox receivers only. V2 binds the provider
// and environment plus registered Branch/POP, so even a reused receiver key
// cannot move an unsubmitted event across environments or registered scopes.
// V2 is a draft-only contract; native enrollment must use this final tuple.
export async function mfsEvidenceSigningBytes(tenantId:string,deviceRef:string,timestamp:string,eventId:string,raw:Uint8Array,scope?:Pick<GatewayCredentialScope,"environment"|"provider">&{branch_id:number;pop_id:number|null}){
 const bodyDigest=hex(new Uint8Array(await crypto.subtle.digest("SHA-256",raw)));
 const fields=scope?["mfs-sms-evidence-v2",tenantId,deviceRef,scope.environment,scope.provider,scope.branch_id,scope.pop_id,timestamp,eventId,bodyDigest]:["mfs-sms-evidence-v1",tenantId,deviceRef,timestamp,eventId,bodyDigest];
 return {bodyDigest,message:encoder.encode(JSON.stringify(fields))};
}
export async function handleMfsSmsIngest(request:Request,env:Env,now=Date.now()):Promise<Response>{
 if(request.method!=="POST")return reply(405,{success:false,error:"POST required"});
 // Inactive by default. Even explicitly enabled intake only records evidence.
 if(env.MFS_SMS_INGEST_MODE!=="review-only")return reply(503,{success:false,error:"MFS evidence intake disabled"});
 const url=new URL(request.url);
 if(url.protocol!=="https:"||url.pathname!=="/api/ipn/mfs-sms-ingest"||url.search||request.headers.get("Content-Type")?.split(";",1)[0].trim().toLowerCase()!=="application/json")return reply(400,{success:false,error:"Invalid MFS evidence request"});
 const ref=request.headers.get("X-MFS-Device")??"",stamp=request.headers.get("X-MFS-Timestamp")??"",eventId=request.headers.get("X-MFS-Event")??"",signature=request.headers.get("X-MFS-Signature")??"";
 if(!ref.startsWith("vault:")||!uuid.test(ref.slice(6))||!uuid.test(eventId)||! /^\d{13}$/.test(stamp)||! /^[0-9a-f]{64}$/.test(signature)||!Number.isSafeInteger(now)||Math.abs(now-Number(stamp))>300000)return denied();
 const signatureVersion=request.headers.get("X-MFS-Signature-Version");
 if(signatureVersion!==null&&signatureVersion!=="1"&&signatureVersion!=="2")return denied();
 const tenantId=await readGatewayTenant(env.DB),secret=env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY;
 if(!tenantId||!secret)return reply(503,{success:false,error:"MFS evidence intake unavailable"});
 let raw:Uint8Array;try{raw=await readBounded(request);}catch{return reply(413,{success:false,error:"Invalid or oversized MFS evidence"});}
 try{
  // A receiver is a purpose-separated record in the existing gateway vault,
  // never an active merchant checkout account. Only explicitly verified rows
  // may supply a receiver key; normal draft creation does not enable intake.
  // Duplicate verified receiver identities are ambiguous even across provider/purpose.
  const uniqueReceiver="NOT EXISTS(SELECT 1 FROM payment_merchant_accounts b WHERE b.merchant_id=a.merchant_id AND b.id<>a.id AND b.status='verified')";
  // Retired branches, disabled POPs and reassigned POPs cannot accept or ACK evidence.
  // Repeat the current topology check in the atomic receipt guard, not only here.
  const activeScope="EXISTS(SELECT 1 FROM branches br WHERE br.id=a.branch_id AND br.status='active' AND (a.pop_id IS NULL OR EXISTS(SELECT 1 FROM pops p WHERE p.id=a.pop_id AND p.branch_id=br.id AND p.status='active')))";
  const row=await env.DB.prepare("SELECT id,provider,environment,merchant_id,branch_id,pop_id,api_base_url,encrypted_credentials,encryption_iv FROM payment_merchant_accounts a WHERE merchant_id=? AND status='verified' AND provider IN ('mfs_sms_bkash','mfs_sms_nagad','mfs_sms_rocket','mfs_sms_upay') AND "+uniqueReceiver+" AND "+activeScope+" LIMIT 1").bind(ref).first<{id:number;provider:string;environment:"sandbox"|"live";merchant_id:string;branch_id:number;pop_id:number|null;api_base_url:string|null;encrypted_credentials:string;encryption_iv:string}>();
  if(!row||!Object.hasOwn(senders,row.provider)||row.merchant_id!==ref)return denied();
  if(signatureVersion!=="2"&&row.environment!=="sandbox")return denied();
  const scope:GatewayCredentialScope={tenantId,purpose:"ipn",provider:row.provider,environment:row.environment,accountRef:ref,branchId:row.branch_id,popId:row.pop_id,apiBaseUrl:row.api_base_url};
  let key:CryptoKey;try{
   const credentials=await openGatewayCredentials(secret,scope,row);
   if(! /^[0-9a-f]{64}$/.test(credentials.ipnSecret??""))return denied();
   key=await crypto.subtle.importKey("raw",bytes(credentials.ipnSecret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
  }catch{return denied();}
  const signed=await mfsEvidenceSigningBytes(tenantId,ref,stamp,eventId,raw,signatureVersion==="2"?row:undefined);
  if(!await crypto.subtle.verify("HMAC",key,bytes(signature),signed.message))return denied();
  let data:any;try{const text=decoder.decode(raw);data=JSON.parse(text);if(JSON.stringify(data)!==text)throw Error("noncanonical");}catch{return reply(400,{success:false,error:"Invalid MFS evidence"});}
  if(!data||typeof data!=="object"||Array.isArray(data)||Object.keys(data).length!==5||!["sender","trxId","amountMinor","customerReference","payerPhone"].every(k=>Object.hasOwn(data,k))||data.sender!==senders[row.provider]||typeof data.trxId!=="string"||! /^[A-Za-z0-9_-]{4,80}$/.test(data.trxId)||!Number.isSafeInteger(data.amountMinor)||data.amountMinor<1||data.amountMinor>10000000000||typeof data.customerReference!=="string"||! /^[A-Za-z0-9._/-]{0,64}$/.test(data.customerReference)||typeof data.payerPhone!=="string"||! /^(?:[0-9]{7,15})?$/.test(data.payerPhone))return reply(400,{success:false,error:"Invalid MFS evidence fields"});
  // No raw SMS or full payer phone is retained. Only the review reference and
  // masked last four digits are stored. Never call the settlement service here.
  const guard="EXISTS(SELECT 1 FROM payment_merchant_accounts a WHERE a.id=? AND a.merchant_id=? AND a.provider=? AND a.environment=? AND a.status='verified' AND a.encrypted_credentials=? AND a.encryption_iv=? AND a.branch_id=? AND a.pop_id IS ? AND a.api_base_url IS ? AND "+uniqueReceiver+" AND "+activeScope+") AND EXISTS(SELECT 1 FROM nms_connection_tenant WHERE singleton=1 AND tenant_id=?)";
  const guardArgs=[row.id,ref,row.provider,row.environment,row.encrypted_credentials,row.encryption_iv,row.branch_id,row.pop_id,row.api_base_url,tenantId];
  const inserted=await env.DB.prepare("INSERT OR IGNORE INTO payment_mfs_sms_evidence(tenant_id,receiver_id,environment,provider,event_id,body_sha256,transaction_id,amount_minor,customer_reference,payer_suffix,received_at_ms,branch_scope_id,pop_scope_id) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE "+guard).bind(tenantId,row.id,row.environment,row.provider,eventId,signed.bodyDigest,data.trxId,data.amountMinor,data.customerReference,data.payerPhone.slice(-4),now,row.branch_id,row.pop_id,...guardArgs).run();
  if(inserted.meta.changes===1)return reply(201,{success:true,ack:eventId,status:"unverified_evidence"});
  // Exact retries receive the same ACK; a reused nonce or transaction with
  // different content or scope is rejected. Historic rows without a scope cannot
  // prove an exact scoped retry. The unique keys survive process restart.
  const prior=await env.DB.prepare("SELECT 1 AS matched FROM payment_mfs_sms_evidence WHERE tenant_id=? AND receiver_id=? AND event_id=? AND body_sha256=? AND environment=? AND provider=? AND branch_scope_id=? AND pop_scope_id IS ? AND "+guard).bind(tenantId,row.id,eventId,signed.bodyDigest,row.environment,row.provider,row.branch_id,row.pop_id,...guardArgs).first<{matched:number}>();
  if(prior?.matched===1)return reply(200,{success:true,ack:eventId,status:"unverified_evidence",duplicate:true});
  return reply(409,{success:false,error:"Conflicting or revoked MFS evidence"});
 }catch{return reply(503,{success:false,error:"MFS evidence intake unavailable"});}
}

import {canWriteD1Telemetry} from "../../app/lib/storage-governance.server";
import type { CollectorTelemetryEnv } from "../../app/lib/collector-telemetry.server";
import {installationTenant} from "../../app/lib/installation-identity.server";
import {featureEnabled} from "../../app/lib/enterprise-controls.server";
import {parseCollection,effectiveInventoryCollectionSql} from "../../app/lib/mikrotik-collection.server";
import {validPolicy,type SyncPolicy} from "../../app/lib/mikrotik-workspace";
import {mikrotikOperationSchema} from "../../app/lib/mikrotik-agent-operations-schema.server";
import type {PaymentPolicyEnv} from "../../app/lib/payment-tenant-policy.server";

type Env=CollectorTelemetryEnv & {DB:D1Database};
type Stream="inventory"|"sessions";
type Scope={tenant:string;router:number;token:string;collection:string|null;policy:string|null;counts:boolean};
type Batch={tenant_id:string;router_id:number;stream:Stream;generation:string;token_hash:string;collection_json:string|null;policy_json:string|null;
 expected_json:string;received_json:string;row_total:number;next_offset:number;page_count:number;byte_total:number;started_at_ms:number;expires_at_ms:number;
 completed_at_ms:number|null;commit_nonce:string|null;base_generation:string|null;published_generation:string|null;published_at_ms:number|null;published_token_hash:string|null};
export type AgentBatchReceipt={version:1;stream:Stream;phase:"begin"|"page"|"commit";generation:string;next_offset:number;complete:boolean};
export type AgentBatchResult={receipt?:AgentBatchReceipt;response?:Response;sessionCommitted?:boolean};
const kinds=["pppoe","hotspot","profile","pool","queue"] as const;
const maximumRows=50000,maximumBytes=16*1024*1024,maximumPages=1024;
const databaseNow="CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)";
const headers={"Cache-Control":"no-store"};
const reject=(status:number,error:string)=>({response:Response.json({success:false,error},{status,headers})});
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
const integer=(value:unknown,max:number):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0&&value<=max;
const printable=(value:unknown,max:number):value is string=>typeof value==="string"&&value.length>0&&value.length<=max&&!!value.trim()&&!/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value);
const uuid=(value:unknown):value is string=>typeof value==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const receipt=(batch:Batch,phase:AgentBatchReceipt["phase"]):AgentBatchReceipt=>({version:1,stream:batch.stream,phase,generation:batch.generation,next_offset:batch.next_offset,complete:batch.completed_at_ms!==null});
const readBatch=(db:D1Database,scope:Scope,stream:Stream)=>db.prepare("SELECT * FROM mikrotik_agent_sync_batches WHERE tenant_id=? AND router_id=? AND stream=?")
 .bind(scope.tenant,scope.router,stream).first<Batch>();

// This SQL is repeated inside each atomic write. A read-time token or policy
// check alone cannot authorize pages after revocation or a concurrent pause.
function authority(alias:string){
 return `EXISTS(SELECT 1 FROM reseller_wallet_installation i JOIN erp_mikrotik_routers r ON r.id=${alias}.router_id
 JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id WHERE i.singleton=1 AND i.tenant_id=${alias}.tenant_id AND r.is_active=1 AND t.is_active=1
 AND (t.token_hash=${alias}.token_hash OR t.pending_token_hash=${alias}.token_hash)
 AND (r.connection_mode='router_agent' OR EXISTS(SELECT 1 FROM mikrotik_router_connection_modes route WHERE route.router_id=r.id AND route.mode_key='outbound_agent' AND route.enabled=1))
 AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers managed WHERE managed.router_id=r.id AND managed.tenant_id<>i.tenant_id)
 AND (${effectiveInventoryCollectionSql}) IS ${alias}.collection_json
 AND (SELECT config_json FROM mikrotik_sync_policy policy WHERE policy.router_id=r.id) IS ${alias}.policy_json
 AND NOT EXISTS(SELECT 1 FROM mikrotik_sync_policy policy WHERE policy.router_id=r.id AND policy.tenant_id<>i.tenant_id)
 AND NOT EXISTS(SELECT 1 FROM settings feature WHERE feature.key IN ('enterprise.'||i.tenant_id||'.mikrotik_workspace','enterprise.'||i.tenant_id||'.network_device_workspace')
  AND coalesce(feature.value,'')<>'' AND feature.value<>'on'))`;
}
async function currentScope(env:Env,router:number,token:string):Promise<Scope|null>{
 const tenant=await installationTenant(env as PaymentPolicyEnv);
 if(!await featureEnabled(env as PaymentPolicyEnv,"mikrotik_workspace")||!await featureEnabled(env as PaymentPolicyEnv,"network_device_workspace"))return null;
 const row=await env.DB.prepare(`SELECT ${effectiveInventoryCollectionSql} collection_json,p.config_json policy_json,p.tenant_id policy_tenant
 FROM erp_mikrotik_routers r JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id
 LEFT JOIN mikrotik_sync_policy p ON p.router_id=r.id WHERE r.id=? AND r.is_active=1
 AND t.is_active=1 AND (t.token_hash=? OR t.pending_token_hash=?)
 AND (r.connection_mode='router_agent' OR EXISTS(SELECT 1 FROM mikrotik_router_connection_modes route WHERE route.router_id=r.id AND route.mode_key='outbound_agent' AND route.enabled=1))
 AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers managed WHERE managed.router_id=r.id AND managed.tenant_id<>i.tenant_id)`)
 .bind(tenant,router,token,token).first<{collection_json:string|null;policy_json:string|null;policy_tenant:string|null}>();
 if(!row||row.policy_tenant!==null&&row.policy_tenant!==tenant)return null;
 let policy:SyncPolicy|null=null;
 if(row.policy_json!==null){try{const value:unknown=JSON.parse(row.policy_json);if(!validPolicy(value))return null;policy=value;}catch{return null;}}
 const collection=parseCollection(row.collection_json);
 return {tenant,router,token,collection:row.collection_json,policy:row.policy_json,counts:collection.monitoring&&(!policy||policy.pull)};
}
function streamAllowed(scope:Scope,stream:Stream){
 if(stream==="sessions")return true; // Existing control observations are independent of optional discovery.
 const policy=scope.policy?JSON.parse(scope.policy) as SyncPolicy:null;
 return parseCollection(scope.collection).discovery&&(!policy||policy.pull&&policy.tabs.includes("discovery"));
}
function expectedCounts(input:unknown,stream:Stream):Record<string,number>|null{
 if(!object(input))return null;
 const keys=stream==="inventory"?[...kinds]:["sessions"];
 if(Object.keys(input).length!==keys.length||keys.some(key=>!integer(input[key],maximumRows)))return null;
 const values=Object.fromEntries(keys.map(key=>[key,Number(input[key])]));
 return Object.values(values).reduce((a,b)=>a+b,0)<=maximumRows?values:null;
}
export function validPppoeSummary(value:unknown):value is {version:1;complete:true;total:number;online:number;disabled:number}{
 return object(value)&&value.version===1&&value.complete===true&&integer(value.total,10000000)&&integer(value.online,value.total)&&integer(value.disabled,value.total);
}
export async function recordMikrotikAgentSummary(env:Env,router:number,token:string,value:unknown){
 if(!validPppoeSummary(value))return false;
 const scope=await currentScope(env,router,token);if(!scope?.counts)return false;
 if(env.COLLECTOR_TELEMETRY_MODE){
  const authorized=await env.DB.prepare(`SELECT 1 FROM
    (SELECT ? tenant_id,? router_id,? token_hash,? collection_json,? policy_json) b WHERE ${authority("b")}`)
    .bind(scope.tenant,scope.router,scope.token,scope.collection,scope.policy).first();
  if(!authorized)return false;
  const stamp=new Date(Math.floor(Date.now()/1000)*1000).toISOString();
  const payload={total_pppoe:value.total,active_pppoe:value.online,disabled_pppoe:value.disabled,
    source_timestamp:stamp,agent_key_fingerprint:await digest(token)};
  const {storeCollectorSample}=await import("../../app/lib/collector-telemetry.server");
  await storeCollectorSample(env,"pppoe_summary","router:"+router,await digest(JSON.stringify(payload)),payload);
  return true;
 }
 if(!await canWriteD1Telemetry(env.DB))return false;
 const [row]=await env.DB.batch([env.DB.prepare(`INSERT INTO mikrotik_agent_pppoe_summaries(tenant_id,router_id,token_hash,total_pppoe,active_pppoe,disabled_pppoe,observed_at)
 SELECT b.tenant_id,b.router_id,b.token_hash,?,?,?,datetime('now') FROM (SELECT ? tenant_id,? router_id,? token_hash,? collection_json,? policy_json) b WHERE ${authority("b")}
 ON CONFLICT(tenant_id,router_id) DO UPDATE SET token_hash=excluded.token_hash,total_pppoe=excluded.total_pppoe,active_pppoe=excluded.active_pppoe,disabled_pppoe=excluded.disabled_pppoe,observed_at=excluded.observed_at
 WHERE token_hash<>excluded.token_hash OR total_pppoe<>excluded.total_pppoe OR active_pppoe<>excluded.active_pppoe OR disabled_pppoe<>excluded.disabled_pppoe OR observed_at<=datetime('now','-60 seconds') OR observed_at>datetime('now')`)
 .bind(value.total,value.online,value.disabled,scope.tenant,scope.router,scope.token,scope.collection,scope.policy)]);
 if(Number(row.meta.changes)===1)return true;
 return !!await env.DB.prepare(`SELECT 1 FROM mikrotik_agent_pppoe_summaries s,(SELECT ? tenant_id,? router_id,? token_hash,? collection_json,? policy_json) b
 WHERE s.tenant_id=b.tenant_id AND s.router_id=b.router_id AND s.token_hash=b.token_hash AND s.total_pppoe=? AND s.active_pppoe=? AND s.disabled_pppoe=? AND ${authority("b")}`)
 .bind(scope.tenant,scope.router,scope.token,scope.collection,scope.policy,value.total,value.online,value.disabled).first();
}
function normalizeRows(input:unknown,stream:Stream,parseUptime:(value:string)=>number|null):Record<string,unknown>[]|null{
 if(!Array.isArray(input)||input.length<1||input.length>200)return null;
 const rows:Record<string,unknown>[]=[],seen=new Set<string>();
 for(const value of input){
  if(!object(value)||!printable(value.name,255))return null;
  if(stream==="sessions"){
   if(typeof value.session_id!=="string"||!/^[A-Za-z0-9:._-]{1,128}$/.test(value.session_id)||typeof value.session_uptime!=="string"||value.session_uptime.length>128)return null;
   const seconds=parseUptime(value.session_uptime);if(seconds===null||seen.has(value.session_id))return null;seen.add(value.session_id);
   rows.push({name:value.name,session_id:value.session_id,uptime_seconds:seconds});
  }else{
   if(typeof value.kind!=="string"||!(kinds as readonly string[]).includes(value.kind))return null;
   const key=value.kind+"\0"+value.name;if(seen.has(key))return null;seen.add(key);
   const account=value.kind==="pppoe"||value.kind==="hotspot";
   if(account&&(typeof value.disabled!=="boolean"||typeof value.profile!=="string"||value.profile.length>128||/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value.profile)))return null;
   if(value.kind==="pppoe"&&value.service!=="pppoe"&&value.service!=="any")return null;
   rows.push({kind:value.kind,name:value.name,...(account?{profile:value.profile,disabled:Number(value.disabled)}:{})});
  }
 }
 return rows;
}
async function digest(value:string){return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)))].map(v=>v.toString(16).padStart(2,"0")).join("");}
const activeRows=`SELECT j.value->>'name' name,lower(trim(j.value->>'name')) username,j.value->>'session_id' session_id,CAST(j.value->>'uptime_seconds' AS INTEGER) uptime_seconds
 FROM mikrotik_agent_sync_batches b JOIN mikrotik_agent_sync_pages p ON p.tenant_id=b.tenant_id AND p.router_id=b.router_id AND p.stream=b.stream AND p.generation=b.published_generation,json_each(p.payload_json) j
 WHERE b.tenant_id=? AND b.router_id=? AND b.stream='sessions' AND b.published_at_ms>=?
 AND EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens t WHERE t.router_id=b.router_id AND t.is_active=1 AND (t.token_hash=b.published_token_hash OR t.pending_token_hash=b.published_token_hash))`;

async function mirrorSessions(env:Env,batch:Batch,router:number,page?:{offset:number;rows:Record<string,unknown>[]},validateOnly=false){
 if(batch.stream!=="sessions"||env.COLLECTOR_TELEMETRY_MODE!=="receiver-v1"||env.COLLECTOR_SESSION_PAGE_MIRROR!=="1")return true;
 try{
  const {mirrorCollectorSessionPage}=await import("../../app/lib/collector-telemetry.server");
  const customers=!page&&!validateOnly&&env.COLLECTOR_SESSION_PAGE_STORAGE==="receiver"
   ? (await env.DB.prepare(`SELECT c.id,trim(c.username) username FROM customers c LEFT JOIN packages p ON p.id=c.package_id
       WHERE c.archived_at IS NULL AND lower(trim(c.protocol_type))='pppoe' AND trim(coalesce(c.username,''))<>''
        AND COALESCE(NULLIF(c.mikrotik_router_id,0),p.mikrotik_router_id)=? ORDER BY c.id LIMIT 50001`)
      .bind(router).all<{id:number;username:string}>()).results : undefined;
  if(customers&&customers.length>50000)return false;
  await mirrorCollectorSessionPage(env,router,batch.generation,batch.row_total,batch.expires_at_ms,page,validateOnly,customers);
  return true;
 }catch{return false;}
}

export async function handleMikrotikAgentBatch(env:Env,router:number,token:string,value:unknown,requestBytes:number,parseUptime:(value:string)=>number|null):Promise<AgentBatchResult>{
 if(requestBytes>=48000)return reject(413,"Sync batch request must be smaller than 48000 UTF-8 bytes.");
 if(!object(value)||value.version!==1||!(["inventory","sessions"] as unknown[]).includes(value.stream)||!(["begin","page","commit"] as unknown[]).includes(value.phase))return reject(400,"Invalid sync batch envelope.");
 const stream=value.stream as Stream,phase=value.phase as AgentBatchReceipt["phase"];
 if(value.defer_if_not_due!==undefined&&(typeof value.defer_if_not_due!=="boolean"||phase!=="begin"))return reject(400,"Sync deferral must be a boolean on a begin request.");
 let scope:Scope|null;
 try{scope=await currentScope(env,router,token);}catch(error){throw error;}
 if(!scope||!streamAllowed(scope,stream))return reject(403,"Router sync scope or collection is unavailable.");
 const db=env.DB,now=Date.now();
 const receiverPages=stream==="sessions"&&env.COLLECTOR_SESSION_PAGE_STORAGE==="receiver";
 if(receiverPages&&(env.COLLECTOR_TELEMETRY_MODE!=="receiver-v1"||env.COLLECTOR_SESSION_PAGE_MIRROR!=="1"))
  return reject(503,"Receiver session storage is not configured.");
 if(phase==="begin"){
  const expected=expectedCounts(value.expected,stream);if(!expected)return reject(400,"A complete typed sync manifest is required.");
  const previous=await readBatch(db,scope,stream);
  const minimum=stream==="inventory"?300000:30000;
  if(previous?.completed_at_ms!==null&&previous?.completed_at_ms!==undefined&&previous.started_at_ms>now-minimum){
   const retryAfter=Math.min(minimum/1000,Math.max(1,Math.ceil((previous.started_at_ms+minimum-now)/1000)));
   const retryHeaders={...headers,"Retry-After":String(retryAfter)};
   // A reboot or lost receipt can erase the router's local cadence. This
   // opt-in response conveys only the server's remaining wait: it never
   // creates a generation, certifies a snapshot or claims queued commands.
   if(value.defer_if_not_due===true)return {response:Response.json({success:true,sync_batch_deferred:{version:1,stream,phase:"begin",reason:"snapshot_not_due",retry_after_seconds:retryAfter}},{headers:retryHeaders})};
   return {response:Response.json({success:false,error:"Complete snapshot is not due yet."},{status:429,headers:retryHeaders})};
  }
  const generation=crypto.randomUUID(),total=Object.values(expected).reduce((a,b)=>a+b,0);
  const [created]=await db.batch([
   db.prepare(`INSERT INTO mikrotik_agent_sync_batches(tenant_id,router_id,stream,generation,token_hash,collection_json,policy_json,expected_json,received_json,row_total,started_at_ms,expires_at_ms,base_generation)
   SELECT b.tenant_id,b.router_id,?,?,b.token_hash,b.collection_json,b.policy_json,?,?,?,?,?,(SELECT generation FROM mikrotik_sync_snapshots WHERE tenant_id=b.tenant_id AND router_id=b.router_id)
   FROM (SELECT ? tenant_id,? router_id,? token_hash,? collection_json,? policy_json) b WHERE ${authority("b")}
   ON CONFLICT(tenant_id,router_id,stream) DO UPDATE SET generation=excluded.generation,token_hash=excluded.token_hash,collection_json=excluded.collection_json,policy_json=excluded.policy_json,
    expected_json=excluded.expected_json,received_json=excluded.received_json,row_total=excluded.row_total,next_offset=0,page_count=0,byte_total=0,started_at_ms=excluded.started_at_ms,expires_at_ms=excluded.expires_at_ms,
    completed_at_ms=NULL,commit_nonce=NULL,base_generation=excluded.base_generation`)
   .bind(stream,generation,JSON.stringify(expected),JSON.stringify(Object.fromEntries(Object.keys(expected).map(key=>[key,0]))),total,now,now+(stream==="sessions"?120000:600000),scope.tenant,router,token,scope.collection,scope.policy),
   ...(receiverPages?[]:[db.prepare(`DELETE FROM mikrotik_agent_sync_pages WHERE tenant_id=? AND router_id=? AND stream=? AND EXISTS(SELECT 1 FROM mikrotik_agent_sync_batches b
    WHERE b.tenant_id=mikrotik_agent_sync_pages.tenant_id AND b.router_id=mikrotik_agent_sync_pages.router_id AND b.stream=mikrotik_agent_sync_pages.stream AND b.generation=?
    AND mikrotik_agent_sync_pages.generation<>b.generation AND mikrotik_agent_sync_pages.generation IS NOT b.published_generation)`)
   .bind(scope.tenant,router,stream,generation)])
  ]);
  if(Number(created.meta.changes)!==1)return reject(409,"Router authorization changed before sync began.");
  const batch=await readBatch(db,scope,stream);if(!batch||batch.generation!==generation)return reject(409,"A newer sync superseded this upload.");
  return {receipt:receipt(batch,"begin")};
 }
 if(!uuid(value.generation))return reject(400,"A server sync generation is required.");
 const batch=await readBatch(db,scope,stream);
 if(!batch||batch.generation!==value.generation||batch.token_hash!==token||batch.collection_json!==scope.collection||batch.policy_json!==scope.policy)return reject(409,"Sync generation or authorization changed. Begin a fresh snapshot.");
 if(batch.expires_at_ms<=now||batch.started_at_ms>now)return reject(409,"Sync generation expired. Capture a fresh complete snapshot.");
 if(phase==="page"){
  if(!integer(value.offset,maximumRows))return reject(400,"Invalid sync offset.");
  const rows=normalizeRows(value.rows,stream,parseUptime);if(!rows)return reject(400,"Invalid typed sync rows.");
  const payload=JSON.stringify(rows),bytes=new TextEncoder().encode(payload).byteLength;
  if(bytes>=48000)return reject(413,"Normalized sync page must be smaller than 48000 UTF-8 bytes.");
  if(receiverPages){
   const offset=value.offset;
   const duplicate=offset<batch.next_offset;
   if(!duplicate&&(batch.completed_at_ms!==null||offset!==batch.next_offset||offset+rows.length>batch.row_total||
     batch.page_count>=maximumPages||batch.byte_total+bytes>maximumBytes))return reject(409,"Sync page exceeds its bounded manifest.");
   if(!await mirrorSessions(env,batch,router,{offset,rows}))return reject(503,"Receiver session page unavailable.");
   if(duplicate)return {receipt:receipt(batch,"page")};
   const next=offset+rows.length;
   const update=await db.prepare(`UPDATE mikrotik_agent_sync_batches AS b SET next_offset=?,page_count=page_count+1,
    byte_total=byte_total+?,received_json=? WHERE tenant_id=? AND router_id=? AND stream='sessions'
    AND generation=? AND next_offset=? AND completed_at_ms IS NULL AND expires_at_ms>${databaseNow} AND ${authority("b")}`)
    .bind(next,bytes,JSON.stringify({sessions:next}),scope.tenant,router,batch.generation,offset).run();
   if(Number(update.meta.changes)!==1)return reject(409,"Sync page lost its current authorization or sequence.");
   return {receipt:{...receipt(batch,"page"),next_offset:next}};
  }
  if(stream==="sessions"&&!await canWriteD1Telemetry(db))return reject(503,"D1 telemetry storage guard active.");
  const hash=await digest(payload);
  const previous=await db.prepare("SELECT payload_hash,row_count FROM mikrotik_agent_sync_pages WHERE tenant_id=? AND router_id=? AND stream=? AND generation=? AND page_offset=?")
   .bind(scope.tenant,router,stream,batch.generation,value.offset).first<{payload_hash:string;row_count:number}>();
  if(previous){
   if(previous.payload_hash!==hash||previous.row_count!==rows.length)return reject(409,"Conflicting sync page replay.");
   if(!await mirrorSessions(env,batch,router,{offset:value.offset,rows}))return reject(503,"Receiver session page unavailable.");
   return {receipt:receipt(batch,"page")};
  }
  if(batch.completed_at_ms!==null||value.offset!==batch.next_offset||batch.next_offset+rows.length>batch.row_total||batch.page_count>=maximumPages||batch.byte_total+bytes>maximumBytes)return reject(409,"Sync page is out of sequence or exceeds its bounded manifest.");
  const received=JSON.parse(batch.received_json) as Record<string,number>,expected=JSON.parse(batch.expected_json) as Record<string,number>;
  for(const row of rows){const key=stream==="sessions"?"sessions":String(row.kind);received[key]++;if(received[key]>expected[key])return reject(409,"Sync page exceeds a declared family count.");}
  if(!await mirrorSessions(env,batch,router,{offset:value.offset,rows}))return reject(503,"Receiver session page unavailable.");
  const [added,advanced]=await db.batch([
   db.prepare(`INSERT INTO mikrotik_agent_sync_pages(tenant_id,router_id,stream,generation,page_offset,payload_json,payload_hash,row_count,byte_count)
    SELECT b.tenant_id,b.router_id,b.stream,b.generation,?,?,?,?,? FROM mikrotik_agent_sync_batches b WHERE b.tenant_id=? AND b.router_id=? AND b.stream=? AND b.generation=?
    AND b.next_offset=? AND b.completed_at_ms IS NULL AND b.expires_at_ms>? AND b.expires_at_ms>${databaseNow} AND ${authority("b")} ON CONFLICT DO NOTHING`)
   .bind(value.offset,payload,hash,rows.length,bytes,scope.tenant,router,stream,batch.generation,value.offset,now),
   db.prepare(`UPDATE mikrotik_agent_sync_batches AS b SET next_offset=next_offset+?,page_count=page_count+1,byte_total=byte_total+?,received_json=?
    WHERE tenant_id=? AND router_id=? AND stream=? AND generation=? AND next_offset=? AND completed_at_ms IS NULL AND expires_at_ms>? AND expires_at_ms>${databaseNow} AND ${authority("b")}
    AND EXISTS(SELECT 1 FROM mikrotik_agent_sync_pages p WHERE p.tenant_id=b.tenant_id AND p.router_id=b.router_id AND p.stream=b.stream AND p.generation=b.generation AND p.page_offset=? AND p.payload_hash=?)`)
   .bind(rows.length,bytes,JSON.stringify(received),scope.tenant,router,stream,batch.generation,value.offset,now,value.offset,hash)
  ]);
  if(Number(added.meta.changes)!==1||Number(advanced.meta.changes)!==1)return reject(409,"Sync page lost its current authorization or sequence.");
  return {receipt:{...receipt(batch,"page"),next_offset:batch.next_offset+rows.length}};
 }
 if(batch.completed_at_ms!==null){
  if(!await mirrorSessions(env,batch,router))return reject(503,"Receiver session publication unavailable.");

  if(env.COLLECTOR_TELEMETRY_MODE&&!await publishReceiverCard(env,scope,now))return reject(503,"Collector card storage unavailable. Retry the commit.");
  return {receipt:receipt(batch,"commit"),sessionCommitted:false};
 } // Lost receipt retries never claim another command.
 if(batch.next_offset!==batch.row_total||batch.received_json!==batch.expected_json)return reject(409,"Sync snapshot is incomplete.");
 let projection:string[]|undefined;
 if(receiverPages){
  try{
   const {readCollectorSessionProjection}=await import("../../app/lib/collector-telemetry.server");
   const rows=await readCollectorSessionProjection(env,router,batch.generation,batch.row_total,batch.expires_at_ms);
   projection=projectionBindings(rows,batch.row_total);
  }catch{return reject(503,"Receiver session projection unavailable.");}
 }else if(!await mirrorSessions(env,batch,router,undefined,true))return reject(503,"Receiver session manifest could not be verified.");
 return await commitBatch(env,scope,batch,now,projection);
}

// Chunk the transient projection to fit within D1's per-value and bind limits.
function projectionBindings(rows:unknown[], expected:number) {
 const encoder=new TextEncoder(), ids=new Set<string>(), chunks:string[]=[];
 let items:string[]=[], size=2, total=0;
 if(rows.length!==expected)throw Error("Incomplete session projection");
 for(const row of rows){
  if(!object(row)||!printable(row.name,255)||typeof row.session_id!=="string"||
   !/^[A-Za-z0-9:._-]{1,128}$/.test(row.session_id)||!integer(row.uptime_seconds,Number.MAX_SAFE_INTEGER)||
   ids.has(row.session_id))throw Error("Invalid receiver session row");
  ids.add(row.session_id);
  const item=JSON.stringify({name:row.name,session_id:row.session_id,uptime_seconds:row.uptime_seconds});
  const bytes=encoder.encode(item).length+1;
  total+=bytes;
  if(total>maximumBytes+maximumRows)throw Error("Session projection too large");
  if(size+bytes>256*1024){
   chunks.push("["+items.join(",")+"]");
   items=[];size=2;
  }
  items.push(item);size+=bytes;
 }
 chunks.push("["+items.join(",")+"]");
 return chunks;
}

async function commitBatch(env:Env,scope:Scope,batch:Batch,now:number,projection?:string[]):Promise<AgentBatchResult>{
 const db=env.DB,nonce=crypto.randomUUID(),stream=batch.stream;
 const rowSource=`FROM mikrotik_agent_sync_pages p,json_each(p.payload_json) j WHERE p.tenant_id=b.tenant_id AND p.router_id=b.router_id AND p.stream=b.stream AND p.generation=b.generation`;
 const unique=stream==="sessions"?"j.value->>'session_id'":"(j.value->>'kind')||char(0)||(j.value->>'name')";
 const family=stream==="inventory"?`AND NOT EXISTS(SELECT 1 FROM json_each(b.expected_json) expected WHERE expected.value<>(SELECT count(*) ${rowSource} AND j.value->>'kind'=expected.key))`:"";
 const gate=db.prepare(`UPDATE mikrotik_agent_sync_batches AS b SET completed_at_ms=?,commit_nonce=?,published_generation=generation,published_at_ms=started_at_ms,published_token_hash=token_hash
 WHERE tenant_id=? AND router_id=? AND stream=? AND generation=? AND completed_at_ms IS NULL AND expires_at_ms>? AND expires_at_ms>${databaseNow} AND started_at_ms<=? AND started_at_ms<=${databaseNow}+1
 AND next_offset=row_total AND received_json=expected_json AND ${authority("b")}
 ${projection?"":`AND (SELECT coalesce(sum(row_count),0) FROM mikrotik_agent_sync_pages p WHERE p.tenant_id=b.tenant_id AND p.router_id=b.router_id AND p.stream=b.stream AND p.generation=b.generation)=row_total
 AND (SELECT count(*) FROM mikrotik_agent_sync_pages p WHERE p.tenant_id=b.tenant_id AND p.router_id=b.router_id AND p.stream=b.stream AND p.generation=b.generation)=page_count
 AND (SELECT count(DISTINCT ${unique}) ${rowSource})=row_total ${family}`}
 ${stream==="inventory"?"AND (SELECT generation FROM mikrotik_sync_snapshots s WHERE s.tenant_id=b.tenant_id AND s.router_id=b.router_id) IS b.base_generation":""}`)
 .bind(now,nonce,scope.tenant,scope.router,stream,batch.generation,now,now);
 const fence="SELECT * FROM mikrotik_agent_sync_batches WHERE tenant_id=? AND router_id=? AND stream=? AND generation=? AND commit_nonce=?";
 const args=[scope.tenant,scope.router,stream,batch.generation,nonce];
 const projectedRows=projection?.map(()=>"SELECT j.value row FROM snapshot,json_each(?) j").join(" UNION ALL ");
 const entries=`WITH snapshot AS MATERIALIZED (${fence}), entries AS MATERIALIZED (${projectedRows??`SELECT j.value row FROM snapshot b
  JOIN mikrotik_agent_sync_pages p ON p.tenant_id=b.tenant_id AND p.router_id=b.router_id AND p.stream=b.stream AND p.generation=b.generation,json_each(p.payload_json) j`})`;
 const statements:D1PreparedStatement[]=[gate];
 if(stream==="inventory"){
  statements.push(db.prepare(`INSERT INTO mikrotik_sync_snapshots(tenant_id,router_id,generation,collected_at,transport)
   SELECT tenant_id,router_id,generation,datetime(started_at_ms/1000,'unixepoch'),'outbound_agent' FROM (${fence}) WHERE 1
   ON CONFLICT(tenant_id,router_id) DO UPDATE SET generation=excluded.generation,collected_at=excluded.collected_at,transport=excluded.transport`).bind(...args));
  statements.push(db.prepare(`${entries} INSERT INTO mikrotik_sync_objects(tenant_id,router_id,generation,kind,name,profile,disabled)
   SELECT b.tenant_id,b.router_id,b.generation,e.row->>'kind',e.row->>'name',e.row->>'profile',e.row->>'disabled' FROM snapshot b,entries e WHERE 1
   ON CONFLICT(tenant_id,router_id,kind,name) DO UPDATE SET generation=excluded.generation,profile=excluded.profile,disabled=excluded.disabled
   WHERE generation<>excluded.generation OR profile IS NOT excluded.profile OR disabled IS NOT excluded.disabled`).bind(...args));
  statements.push(db.prepare(`DELETE FROM mikrotik_sync_objects WHERE tenant_id=? AND router_id=? AND generation<>? AND EXISTS(${fence})`)
   .bind(scope.tenant,scope.router,batch.generation,...args));
 }else{
  statements.push(...connectionStatements(db,entries,[...args,...projection??[]],batch.started_at_ms));
  if(await mikrotikOperationSchema(db))statements.push(...sessionIdentityStatements(db,entries,[...args,...projection??[]],batch.started_at_ms));
 }
 if(!env.COLLECTOR_TELEMETRY_MODE&&await canWriteD1Telemetry(db)){
 // Derive complete card data from committed local inventory and the last fully
 // published session pages. A separately supplied summary is never used here.
 statements.push(db.prepare(`WITH permitted AS MATERIALIZED (${fence}), sessions AS MATERIALIZED (${activeRows}), active_names AS MATERIALIZED (SELECT DISTINCT name FROM sessions), counts AS (
 SELECT s.tenant_id,s.router_id,s.generation,count(o.name) total,
  CASE WHEN EXISTS(SELECT 1 FROM mikrotik_agent_sync_batches a JOIN mikrotik_router_agent_tokens t ON t.router_id=a.router_id AND t.is_active=1
   AND (t.token_hash=a.published_token_hash OR t.pending_token_hash=a.published_token_hash) WHERE a.tenant_id=s.tenant_id AND a.router_id=s.router_id AND a.stream='sessions' AND a.published_at_ms>=?)
   THEN count(a.name) END online,
  count(CASE WHEN o.disabled=1 THEN 1 END) disabled
 FROM permitted b JOIN mikrotik_sync_snapshots s ON s.tenant_id=b.tenant_id AND s.router_id=b.router_id
 LEFT JOIN mikrotik_sync_objects o ON o.tenant_id=s.tenant_id AND o.router_id=s.router_id AND o.generation=s.generation AND o.kind='pppoe'
 LEFT JOIN active_names a ON a.name=o.name
 GROUP BY s.tenant_id,s.router_id,s.generation)
 INSERT INTO mikrotik_pppoe_card_samples(tenant_id,router_id,generation,total,online,offline,disabled)
 SELECT tenant_id,router_id,generation,total,online,CASE WHEN online IS NOT NULL THEN total-online END,disabled FROM counts WHERE 1
 ON CONFLICT(tenant_id,router_id) DO UPDATE SET generation=excluded.generation,total=excluded.total,online=excluded.online,offline=excluded.offline,disabled=excluded.disabled
 WHERE generation<>excluded.generation OR total<>excluded.total OR online IS NOT excluded.online OR offline IS NOT excluded.offline OR disabled IS NOT excluded.disabled`)
 .bind(...args,scope.tenant,scope.router,now-120000,now-120000));
 }
 if(!projection)statements.push(db.prepare(`DELETE FROM mikrotik_agent_sync_pages WHERE tenant_id=? AND router_id=? AND stream=? AND generation<>?
 AND EXISTS(${fence})`).bind(scope.tenant,scope.router,stream,batch.generation,...args));
 const [committed]=await db.batch(statements);
 if(Number(committed.meta.changes)!==1)return reject(409,"Incomplete, duplicate, superseded or unauthorized sync snapshot.");
 if(!await mirrorSessions(env,batch,scope.router))return reject(503,"Receiver session publication unavailable.");

 if(env.COLLECTOR_TELEMETRY_MODE&&!await publishReceiverCard(env,scope,now))return reject(503,"Collector card storage unavailable. Retry the commit.");
 return {receipt:{...receipt(batch,"commit"),complete:true},sessionCommitted:stream==="sessions"};
}

async function publishReceiverCard(env:Env,scope:Scope,now:number){
 try{
  const usePublishedMirror=env.COLLECTOR_SESSION_PAGE_MIRROR==="1";
  const counts=await env.DB.prepare(usePublishedMirror?`SELECT s.generation,s.collected_at,a.published_generation,a.published_at_ms,
      count(o.name) AS total,count(CASE WHEN o.disabled=1 THEN 1 END) AS disabled,NULL AS online
    FROM mikrotik_sync_snapshots s
    LEFT JOIN mikrotik_agent_sync_batches a ON a.tenant_id=s.tenant_id AND a.router_id=s.router_id AND a.stream='sessions'
      AND EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens t WHERE t.router_id=s.router_id AND t.is_active=1
        AND (t.token_hash=a.published_token_hash OR t.pending_token_hash=a.published_token_hash))
    LEFT JOIN mikrotik_sync_objects o ON o.tenant_id=s.tenant_id AND o.router_id=s.router_id AND o.generation=s.generation AND o.kind='pppoe'
    WHERE s.tenant_id=? AND s.router_id=? GROUP BY s.generation`:`WITH active_names AS MATERIALIZED (SELECT DISTINCT name FROM (${activeRows}))
    SELECT s.generation,s.collected_at,a.published_generation,a.published_at_ms,
      count(o.name) AS total,CASE WHEN a.published_generation IS NOT NULL THEN count(n.name) END AS online,
      count(CASE WHEN o.disabled=1 THEN 1 END) AS disabled
    FROM mikrotik_sync_snapshots s
    LEFT JOIN mikrotik_agent_sync_batches a ON a.tenant_id=s.tenant_id AND a.router_id=s.router_id AND a.stream='sessions'
      AND EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens t WHERE t.router_id=s.router_id AND t.is_active=1
        AND (t.token_hash=a.published_token_hash OR t.pending_token_hash=a.published_token_hash))
    LEFT JOIN mikrotik_sync_objects o ON o.tenant_id=s.tenant_id AND o.router_id=s.router_id AND o.generation=s.generation AND o.kind='pppoe'
    LEFT JOIN active_names n ON n.name=o.name
    WHERE s.tenant_id=? AND s.router_id=? GROUP BY s.generation`)
    .bind(...(usePublishedMirror?[scope.tenant,scope.router]:[scope.tenant,scope.router,now-120000,scope.tenant,scope.router]))
    .first<{generation:string;collected_at:string;published_generation:string|null;published_at_ms:number|null;total:number;online:number|null;disabled:number}>();
  if(!counts)return true;
  const fresh=counts.published_at_ms!==null&&counts.published_at_ms>=now-120000;
  const observed=fresh?counts.published_generation:null;
  let online=fresh?counts.online:null;
  if(usePublishedMirror&&observed){
   const names=(await env.DB.prepare(`SELECT name FROM mikrotik_sync_objects
     WHERE tenant_id=? AND router_id=? AND generation=? AND kind='pppoe' LIMIT 50001`)
     .bind(scope.tenant,scope.router,counts.generation).all<{name:string}>()).results;
   if(names.length!==counts.total||names.length>maximumRows)return false;
   const {countCollectorOnlineAccounts}=await import("../../app/lib/collector-telemetry.server");
   online=await countCollectorOnlineAccounts(env,scope.router,observed,names.map(({name})=>name));
  }
  const collected=Date.parse(counts.collected_at.replace(" ","T")+"Z");
  const {storeCollectorSample}=await import("../../app/lib/collector-telemetry.server");
  await storeCollectorSample(env,"pppoe_card","router:"+scope.router,counts.generation+":"+(observed??"none"),{
   generation:counts.generation,total:counts.total,online,disabled:counts.disabled,
   offline:online===null?null:counts.total-online,source_timestamp:new Date(Math.max(collected,fresh?counts.published_at_ms??0:0)).toISOString(),
  });
  return true;
 }catch{return false;}
}

function connectionStatements(db:D1Database,entries:string,args:unknown[],captured:number):D1PreparedStatement[]{
 const capturedAt=new Date(captured).toISOString().slice(0,19).replace("T"," ");
 const source=`${entries}, sessions AS MATERIALIZED (SELECT lower(trim(row->>'name')) username,count(*) amount,min(row->>'session_id') session_id FROM entries GROUP BY lower(trim(row->>'name'))),
 mapped AS MATERIALIZED (SELECT c.id,lower(trim(c.username)) username FROM customers c LEFT JOIN packages p ON p.id=c.package_id,snapshot b
  WHERE c.archived_at IS NULL AND lower(trim(c.protocol_type))='pppoe' AND trim(coalesce(c.username,''))<>'' AND COALESCE(NULLIF(c.mikrotik_router_id,0),p.mikrotik_router_id)=b.router_id),
 names AS MATERIALIZED (SELECT username,count(*) amount FROM mapped GROUP BY username),
 observed AS (SELECT c.id,CASE WHEN n.amount<>1 THEN 'unknown' WHEN s.username IS NULL THEN 'offline' ELSE 'online' END state,
  CASE WHEN s.amount=1 AND n.amount=1 THEN s.session_id END session_id FROM mapped c JOIN names n ON n.username=c.username LEFT JOIN sessions s ON s.username=c.username)
 INSERT INTO customer_connection_state(customer_id,connection_status,status_source,offline_since,last_online_at,last_checked_at,last_session_id,updated_at,online_since)
 SELECT id,state,'mikrotik',CASE WHEN state='offline' THEN ? END,CASE WHEN state='online' THEN ? END,?,session_id,?,CASE WHEN state='online' THEN ? END FROM observed WHERE 1
 ON CONFLICT(customer_id) DO UPDATE SET connection_status=excluded.connection_status,status_source='mikrotik',
 offline_since=CASE WHEN excluded.connection_status='online' THEN NULL WHEN excluded.connection_status='offline' THEN CASE WHEN customer_connection_state.connection_status='offline' THEN coalesce(customer_connection_state.offline_since,excluded.last_checked_at) ELSE excluded.last_checked_at END ELSE customer_connection_state.offline_since END,
 last_online_at=CASE WHEN excluded.connection_status='online' THEN excluded.last_checked_at ELSE customer_connection_state.last_online_at END,
 last_checked_at=excluded.last_checked_at,last_session_id=excluded.last_session_id,updated_at=excluded.updated_at,
 online_since=CASE WHEN excluded.connection_status<>'online' THEN NULL WHEN customer_connection_state.connection_status<>'online' OR customer_connection_state.online_since IS NULL
  OR customer_connection_state.last_checked_at IS NULL OR customer_connection_state.last_checked_at<datetime(excluded.last_checked_at,'-5 minutes')
  OR (excluded.last_session_id IS NOT NULL AND customer_connection_state.last_session_id IS NOT NULL AND excluded.last_session_id<>customer_connection_state.last_session_id)
  THEN excluded.last_checked_at ELSE customer_connection_state.online_since END
 WHERE (customer_connection_state.last_checked_at IS NULL OR customer_connection_state.last_checked_at<excluded.last_checked_at)
 AND (customer_connection_state.connection_status IS NOT excluded.connection_status OR customer_connection_state.last_session_id IS NOT excluded.last_session_id
  OR customer_connection_state.last_checked_at IS NULL OR customer_connection_state.last_checked_at<=datetime(excluded.last_checked_at,'-60 seconds'))`;
 return [db.prepare(source).bind(...args,capturedAt,capturedAt,capturedAt,capturedAt,capturedAt)];
}
function sessionIdentityStatements(db:D1Database,entries:string,args:unknown[],captured:number):D1PreparedStatement[]{
 const proof=`${entries}, sessions AS MATERIALIZED (SELECT lower(trim(row->>'name')) username,min(row->>'session_id') session_id,min(CAST(row->>'uptime_seconds' AS INTEGER)) uptime_seconds
  FROM entries GROUP BY lower(trim(row->>'name')) HAVING count(*)=1 AND length(lower(trim(row->>'name')))<=128),
 mapped AS MATERIALIZED (SELECT c.id,lower(trim(c.username)) username FROM customers c LEFT JOIN packages p ON p.id=c.package_id,snapshot b
  WHERE c.archived_at IS NULL AND lower(trim(c.protocol_type))='pppoe' AND COALESCE(NULLIF(c.mikrotik_router_id,0),p.mikrotik_router_id)=b.router_id),
 unique_names AS MATERIALIZED (SELECT username,min(id) customer_id FROM mapped GROUP BY username HAVING count(*)=1)`;
 const newUuid="lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-8'||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6)))";
 return [
  db.prepare(`${proof} UPDATE mikrotik_agent_session_observations AS previous SET active=0,observed_at_ms=? WHERE active=1 AND observed_at_ms<=?
   AND EXISTS(SELECT 1 FROM snapshot b WHERE b.tenant_id=previous.tenant_id AND b.router_id=previous.router_id)
   AND NOT EXISTS(SELECT 1 FROM sessions s JOIN unique_names c ON c.username=s.username WHERE c.customer_id=previous.customer_id AND s.username=previous.username AND s.session_id=previous.session_id)`).bind(...args,captured,captured),
  db.prepare(`${proof} INSERT INTO mikrotik_agent_session_observations(tenant_id,router_id,customer_id,username,session_id,incarnation,uptime_seconds,observed_at_ms,active)
   SELECT b.tenant_id,b.router_id,c.customer_id,s.username,s.session_id,${newUuid},s.uptime_seconds,?,1 FROM snapshot b,sessions s
   JOIN unique_names c ON c.username=s.username WHERE 1
   ON CONFLICT(tenant_id,router_id,customer_id) DO UPDATE SET
    incarnation=CASE WHEN mikrotik_agent_session_observations.active=0 OR mikrotik_agent_session_observations.username<>excluded.username OR mikrotik_agent_session_observations.session_id<>excluded.session_id
     OR excluded.uptime_seconds<mikrotik_agent_session_observations.uptime_seconds THEN excluded.incarnation ELSE mikrotik_agent_session_observations.incarnation END,
    username=excluded.username,session_id=excluded.session_id,uptime_seconds=excluded.uptime_seconds,observed_at_ms=excluded.observed_at_ms,active=1
   WHERE mikrotik_agent_session_observations.observed_at_ms<=excluded.observed_at_ms AND (mikrotik_agent_session_observations.active=0 OR mikrotik_agent_session_observations.username<>excluded.username
    OR mikrotik_agent_session_observations.session_id<>excluded.session_id OR excluded.uptime_seconds<mikrotik_agent_session_observations.uptime_seconds
    OR mikrotik_agent_session_observations.observed_at_ms<=excluded.observed_at_ms-60000
    OR EXISTS(SELECT 1 FROM mikrotik_agent_command_metadata operation JOIN mikrotik_agent_commands command ON command.id=operation.command_id
     WHERE operation.tenant_id=excluded.tenant_id AND operation.router_id=excluded.router_id AND operation.customer_id=excluded.customer_id
      AND operation.kind='kick' AND operation.outcome IS NULL AND command.status='pending'))`).bind(...args,captured)
 ];
}

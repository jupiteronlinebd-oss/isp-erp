import {hasPermission,isSameOrigin,type StaffSession} from "../../app/lib/auth.server";
import {modesFor,routerFor,withRest,type CascadeEnv} from "../../app/lib/mikrotik-cascade.server";
import {ipv4,subnetRange} from "../../app/lib/ipam";

type PoolMode="verified"|"pending"|"applying"|"failed"|"unconfirmed";
type Desired={router_id:number;enabled:boolean;upload_bps:number;download_bps:number;targets:string[]};
type PoolRow={pop_id:number;router_id:number;ownership_id:string;revision:number;desired_enabled:number;upload_bps:number;download_bps:number;targets_json:string;apply_state:PoolMode;applied_revision:number|null;applied_enabled:number|null;apply_token:string|null;apply_until_ms:number|null;result_code:string|null};
type Pop={id:number;branch_id:number;name:string;status:string};
type Inventory={id:number;name:string;connection_mode:string;updated_at:string|null};
type Command=(words:string[])=>Promise<Record<string,string>[]>;
export type NativePoolTransport=<T>(routerId:number,run:(command:Command)=>Promise<T>)=>Promise<T>;

const response=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const issue=(code:string,status:number)=>response({success:false,code},status);
const id=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>0;
const revision=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0;
const speed=(value:unknown):value is number=>id(value)&&value>=1_000&&value<=100_000_000_000;
const maxPrefixes=16;
const overlap=(a:{first:number;last:number},b:{first:number;last:number})=>a.first<=b.last&&b.first<=a.last;
function ranges(value:unknown,edited:boolean){
 if(!Array.isArray(value)||value.length<1||value.length>(edited?maxPrefixes:2048))return null;
 const out=[];
 for(const raw of value){
  if(typeof raw!=="string"||raw.length>32)return null;
  const address=raw.trim(),onlyIp=ipv4(address);
  const parsed=subnetRange(!edited&&onlyIp!==null?address+"/32":address);
  if(!parsed||edited&&(parsed.bits<16||parsed.first===0||parsed.last>=2**32-1||parsed.cidr!==address||out.some(p=>overlap(parsed,p))))return null;
  out.push(parsed);
 }
 return out;
}
function desired(value:Record<string,unknown>):Desired|null{
 const parsed=ranges(value.targets,true);
 if(!id(value.router_id)||typeof value.enabled!=="boolean"||!speed(value.upload_bps)||!speed(value.download_bps)||!parsed)return null;
 return {router_id:value.router_id,enabled:value.enabled,upload_bps:value.upload_bps,download_bps:value.download_bps,
  targets:parsed.sort((a,b)=>a.first-b.first||a.bits-b.bits).map(p=>p.cidr)};
}
function requested(row:PoolRow):Desired{
 const params=desired({router_id:row.router_id,enabled:row.desired_enabled===1,upload_bps:row.upload_bps,download_bps:row.download_bps,targets:JSON.parse(row.targets_json)});
 if(!params||!/^[-0-9a-f]{36}$/.test(row.ownership_id))throw new PoolError("INVALID_SAVED_STATE");
 return params;
}
async function popFor(db:D1Database,session:StaffSession,popId:number){
 const unrestricted=["admin","super_admin"].includes(session.role)?1:0;
 return db.prepare(`SELECT p.id,p.branch_id,p.name,p.status FROM pops p WHERE p.id=? AND p.branch_id IS NOT NULL
  AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=p.branch_id AND (s.pop_id IS NULL OR s.pop_id=p.id)))`)
  .bind(popId,unrestricted,session.staffId).first<Pop>();
}
const eligible=(db:D1Database,pop:Pop)=>db.prepare(`SELECT id,name,connection_mode FROM erp_mikrotik_routers WHERE is_active=1 AND pop_id=? AND branch_id=? ORDER BY id`)
 .bind(pop.id,pop.branch_id).all<Inventory>();
async function inventoryFor(db:D1Database,pop:Pop,routerId:number){
 return db.prepare("SELECT id,name,connection_mode,updated_at FROM erp_mikrotik_routers WHERE id=? AND is_active=1 AND pop_id=? AND branch_id=?")
  .bind(routerId,pop.id,pop.branch_id).first<Inventory>();
}
const findPool=(db:D1Database,popId:number)=>db.prepare("SELECT * FROM pop_bandwidth_pools WHERE pop_id=?").bind(popId).first<PoolRow>();
function view(row:PoolRow|null){
 return row?{pop_id:row.pop_id,...requested(row),revision:row.revision,apply_state:row.apply_state,applied_revision:row.applied_revision,
  applied_enabled:row.applied_enabled==null?null:row.applied_enabled===1,result_code:row.result_code}:null;
}
function audit(db:D1Database,staffId:number,popId:number,action:string,detail:unknown){
 return db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
  SELECT ?,?,'network','pop',?,? WHERE changes()=1`).bind(staffId,action,String(popId),JSON.stringify(detail));
}
const allowedTables=["simple","type","filter"] as const;
type Table=typeof allowedTables[number];
type RouterRow=Record<string,string|boolean>;
export type PoolRouter={list:(table:Table,fields:string)=>Promise<unknown>;add:(fields:Record<string,string>)=>Promise<unknown>;set:(key:string,fields:Record<string,string>)=>Promise<unknown>};
const resource=(table:Table)=>table==="filter"?"/ip/firewall/filter":"/queue/"+table;
const routerKey=(value:unknown):value is string=>typeof value==="string"&&/^\*[a-f0-9]+$/i.test(value);
function nativePool(command:Command):PoolRouter{
 const args=(fields:Record<string,string>)=>Object.entries(fields).map(([key,value])=>"="+key+"="+value);
 return {
  list:(table,fields)=>command([resource(table)+"/print","=.proplist="+fields]),
  add:fields=>command(["/queue/simple/add",...args(fields)]),
  set:(key,fields)=>{if(!routerKey(key))throw new PoolError("UNSAFE_QUEUE");return command(["/queue/simple/set","=.id="+key,...args(fields)]);},
 };
}
function restPool(call:(path:string,method?:string,body?:Record<string,string>)=>Promise<unknown>):PoolRouter{
 return {
  list:(table,fields)=>call(resource(table)+"?"+new URLSearchParams({".proplist":fields})),
  add:fields=>call("/queue/simple","PUT",fields),
  set:(key,fields)=>{if(!routerKey(key))throw new PoolError("UNSAFE_QUEUE");return call("/queue/simple/"+encodeURIComponent(key),"PATCH",fields);},
 };
}
class PoolError extends Error {constructor(readonly code:string){super(code);}}
const queueFields=".id,name,comment,target,parent,queue,max-limit,limit-at,burst-limit,burst-threshold,packet-marks,total-max-limit,total-limit-at,disabled,dynamic,invalid";
const typeFields="name,kind,pcq-rate,pcq-classifier,pcq-src-address-mask,pcq-dst-address-mask,pcq-burst-rate";
const isTrue=(v:unknown)=>v===true||v==="true"||v==="yes";
const isFalse=(v:unknown)=>v===false||v==="false"||v==="no";
const empty=(v:unknown)=>v===undefined||v===""||v==="none";
const scalar=(v:unknown)=>typeof v==="string"?v:"";
function rows(value:unknown):RouterRow[]{
 if(!Array.isArray(value)||value.length>8192||value.some(row=>!row||typeof row!=="object"||Array.isArray(row)))throw new PoolError("UNVERIFIED_ROUTER_RESPONSE");
 return value;
}
function pairRate(value:unknown){
 const parts=scalar(value).split("/");
 if(parts.length!==2)return null;
 return parts.map(part=>{
  const m=/^(\d+(?:\.\d+)?)([kmg]?)$/i.exec(part);
  if(!m)return NaN;
  return +m[1]*({k:1000,m:1000000,g:1000000000,"":1}[m[2].toLowerCase()]||1);
 });
}
const samePair=(v:unknown,a:number,b:number)=>{const values=pairRate(v);return values?.[0]===a&&values[1]===b;};
const asList=(v:unknown)=>typeof v==="string"?v.split(",").map(part=>part.trim()):[];
function owned(rows:RouterRow[],name:string,marker:string):RouterRow|undefined{
 const matches=rows.filter(row=>row.name===name||row.comment===marker);
 if(!matches.length)return;
 const row=matches[0];
 if(matches.length!==1||row.name!==name||row.comment!==marker||!routerKey(row[".id"])||!isFalse(row.dynamic)&&row.dynamic!==undefined)
  throw new PoolError("UNSAFE_QUEUE");
 if(rows.some(q=>q.parent===name||q.parent===row[".id"]))throw new PoolError("QUEUE_HAS_CHILDREN");
 return row;
}
const uploadType="pcq-upload-default",downloadType="pcq-download-default";
const pcq=uploadType+"/"+downloadType;
function sameConfig(row:RouterRow,params:Desired):boolean{
 const targets=ranges(asList(row.target),false);
 return isFalse(row.disabled)&&!isTrue(row.invalid)&&empty(row.parent)&&empty(row["packet-marks"])&&row.queue===pcq
  &&samePair(row["max-limit"],params.upload_bps,params.download_bps)&&samePair(row["limit-at"],0,0)
  &&samePair(row["burst-limit"],0,0)&&samePair(row["burst-threshold"],0,0)
  &&(row["total-max-limit"]===undefined||String(row["total-max-limit"])==="0")
  &&(row["total-limit-at"]===undefined||String(row["total-limit-at"])==="0")
  &&Boolean(targets)&&targets!.length===params.targets.length&&targets!.every(p=>params.targets.includes(p.cidr));
}
async function preflight(device:PoolRouter,all:RouterRow[],existing:RouterRow|undefined,params:Desired){
 const targets=ranges(params.targets,true)!;
 for(const q of all){
  if(q===existing||isTrue(q.disabled)||isTrue(q.invalid))continue;
  const others=ranges(asList(q.target),false);
  // Interface targets, empty/wildcard/unknown targets and overlapping queues
  // make it impossible to guarantee an isolated sequential Simple Queue cap.
  if(!others||others.some(other=>targets.some(target=>overlap(target,other))))throw new PoolError("OVERLAPPING_QUEUE");
 }
 const [types,filters]=await Promise.all([device.list("type",typeFields).then(rows),device.list("filter",".id,disabled,invalid,chain,action").then(rows)]);
 for(const [name,classifier,mask] of [[uploadType,"src-address","pcq-src-address-mask"],[downloadType,"dst-address","pcq-dst-address-mask"]]){
  const matches=types.filter(row=>row.name===name),type=matches[0];
  if(matches.length!==1||type.kind!=="pcq"||String(type["pcq-rate"])!=="0"||type["pcq-classifier"]!==classifier||String(type[mask])!=="32"||String(type["pcq-burst-rate"])!=="0")
   throw new PoolError("PCQ_TYPE_UNVERIFIED");
 }
 // FastTrack bypasses Simple Queues. Do not edit or disable firewall rules.
 if(filters.some(rule=>rule.action==="fasttrack-connection"&&!isTrue(rule.disabled)&&!isTrue(rule.invalid)))throw new PoolError("FASTTRACK_MAY_BYPASS_POOL");
}
export async function applyPopBandwidthPool(device:PoolRouter,params:Desired,ownershipId:string,readOnly:boolean,beforeWrite:()=>Promise<void>){
 const name="erp-pop-pool-"+ownershipId.replace(/-/g,""),marker="erp-pop-pool:"+ownershipId;
 const snapshot=async()=>rows(await device.list("simple",queueFields));
 const all=await snapshot(),existing=owned(all,name,marker);
 if(params.enabled)await preflight(device,all,existing,params);
 const matches=(row:RouterRow|undefined)=>params.enabled?Boolean(row&&sameConfig(row,params)):!row||isTrue(row.disabled);
 if(matches(existing))return {changed:false};
 if(readOnly)throw new PoolError("DESIRED_STATE_NOT_VERIFIED");
 await beforeWrite();
 if(!params.enabled){
  await device.set(existing![".id"] as string,{disabled:"yes"});
 }else{
  const fields={"name":name,comment:marker,target:params.targets.join(","),parent:"none",queue:pcq,
   "max-limit":params.upload_bps+"/"+params.download_bps,"limit-at":"0/0","burst-limit":"0/0","burst-threshold":"0/0",
   "packet-marks":"","total-max-limit":"0","total-limit-at":"0",disabled:"no"};
  if(existing)await device.set(existing[".id"] as string,fields);
  else await device.add(fields);
 }
 const after=owned(await snapshot(),name,marker);
 if(!matches(after))throw new PoolError("ROUTER_READBACK_MISMATCH");
 return {changed:true};
}

async function withConfiguredPoolRouter<T>(env:CascadeEnv,inventory:Inventory,withNative:NativePoolTransport,work:(device:PoolRouter,checkConfig:()=>Promise<void>)=>Promise<T>){
 const router=await routerFor(env.DB,inventory.id);
 if(!router||router.connection_mode!==inventory.connection_mode)throw new PoolError("ROUTER_SCOPE_CHANGED");
 const modes=(await modesFor(env.DB,router.id)).filter(mode=>mode.enabled).sort((a,b)=>a.priority-b.priority);
 const selected=modes[0];
 const checkConfig=async()=>{
  const [latest,configured]=await Promise.all([routerFor(env.DB,inventory.id),modesFor(env.DB,inventory.id)]);
  const live=configured.filter(mode=>mode.enabled).sort((a,b)=>a.priority-b.priority)[0];
  const identity=(mode:typeof selected|undefined)=>mode?JSON.stringify([mode.mode_key,mode.endpoint_url,mode.rest_username,mode.rest_ciphertext,mode.updated_at]):"";
  if(!latest||latest.connection_mode!==router.connection_mode||latest.host!==router.host||latest.username!==router.username||
     latest.password_ciphertext!==router.password_ciphertext||identity(live)!==identity(selected))throw new PoolError("ROUTER_TRANSPORT_CHANGED");
 };
 // Use the administrator-configured command route, never an alternate
 // transport after a write or an implicit transport merely because it exists.
 if(selected){
  if(selected.mode_key==="outbound_agent")throw new PoolError("POOL_UNSUPPORTED_BY_AGENT");
  if(selected.mode_key!=="direct_rest"&&selected.mode_key!=="tunnel_rest")throw new PoolError("POOL_TRANSPORT_UNAVAILABLE");
  return withRest(env,router,selected,call=>work(restPool(call),checkConfig));
 }
 if(inventory.connection_mode==="api_ssl")return withNative(inventory.id,command=>work(nativePool(command),checkConfig));
 if(inventory.connection_mode==="router_agent")throw new PoolError("POOL_UNSUPPORTED_BY_AGENT");
 throw new PoolError("POOL_TRANSPORT_UNAVAILABLE");
}
async function readBody(request:Request):Promise<Record<string,unknown>|null>{
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type")||"")||!request.body)return null;
 const reader=request.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
 try{
  let body="",size=0;
  while(true){
   const chunk=await reader.read();
   if(chunk.done)break;
   size+=chunk.value.byteLength;
   if(size>8192){await reader.cancel();return null;}
   body+=decoder.decode(chunk.value,{stream:true});
  }
  const parsed=JSON.parse(body+decoder.decode());
  return parsed&&typeof parsed==="object"&&!Array.isArray(parsed)?parsed:null;
 }catch{return null;}
 finally{reader.releaseLock();}
}
function sameDesired(a:Desired,b:Desired){
 return a.router_id===b.router_id&&a.enabled===b.enabled&&a.upload_bps===b.upload_bps&&a.download_bps===b.download_bps
  &&JSON.stringify(a.targets)===JSON.stringify(b.targets);
}
const applyLeaseMs=60000;
export async function handlePopBandwidthPool(request:Request,env:CascadeEnv,session:StaffSession,withNative:NativePoolTransport):Promise<Response>{
 if(!id(session?.staffId))return issue("AUTHENTICATION_REQUIRED",401);
 if(request.method!=="GET"&&request.method!=="POST")return issue("METHOD_NOT_ALLOWED",405);
 const write=request.method==="POST";
 const manage=hasPermission(session,"network.mikrotik.manage")&&hasPermission(session,"branches.manage");
 if(write&&!manage||!write&&!manage&&!hasPermission(session,"network.mikrotik.view"))return issue("NO_PERMISSION",403);
 if(write&&!isSameOrigin(request))return issue("CROSS_ORIGIN",403);
 const qs=new URL(request.url).searchParams.getAll("pop_id");
 const input=write?await readBody(request):null;
 const popId=write?input?.pop_id:qs.length===1&&/^[1-9]\d*$/.test(qs[0])?Number(qs[0]):null;
 if(!id(popId))return issue("INVALID_POP_REQUEST",400);
 const db=env.DB;
 try{
  // Env.DB is the authenticated installation selected by the existing Worker
  // tenant gate. There is no tenant or router address input from the request.
  const pop=await popFor(db,session,popId);
  if(!pop)return issue("POP_NOT_FOUND",404);
  const current=await findPool(db,pop.id);
  if(!write)return response({success:true,pop:{id:pop.id,name:pop.name,status:pop.status},pool:view(current),
    routers:(await eligible(db,pop)).results,can_manage:manage});
  if(!input||!revision(input.expected_revision)||!["save","sync","reconcile"].includes(String(input.action)))return issue("INVALID_POOL_REQUEST",400);
  const fields=input.action==="save"
    ?["action","pop_id","expected_revision","router_id","enabled","upload_bps","download_bps","targets"]
    :["action","pop_id","expected_revision"];
  if(Object.keys(input).some(key=>!fields.includes(key)))return issue("INVALID_POOL_REQUEST",400);
  if(String(pop.status).toLowerCase()!=="active")return issue("POP_INACTIVE",409);
  if(input.expected_revision!==(current?.revision??0))return issue("STALE_POOL_REVISION",409);
  const now=Date.now();
  if(input.action==="save"){
   const next=desired(input);
   if(!next)return issue("INVALID_POOL_SETTINGS",400);
   if(current?.apply_state==="applying"||current?.apply_state==="unconfirmed")return issue("RECONCILE_REQUIRED",409);
   if(!await inventoryFor(db,pop,next.router_id))return issue("ROUTER_NOT_IN_POP",404);
   if(current&&current.router_id!==next.router_id&&(current.applied_enabled!==0||current.applied_revision!==current.revision||current.apply_state!=="verified"))
    return issue("DISABLE_AND_VERIFY_OLD_ROUTER_FIRST",409);
   if(current&&sameDesired(requested(current),next))return response({success:true,pool:view(current),unchanged:true});
   const result=await db.batch([
    db.prepare(`INSERT INTO pop_bandwidth_pools(pop_id,router_id,ownership_id,revision,desired_enabled,upload_bps,download_bps,targets_json,apply_state,updated_ms)
      SELECT p.id,r.id,?,1,?,?,?,?,'pending',? FROM pops p JOIN erp_mikrotik_routers r ON r.pop_id=p.id AND r.branch_id=p.branch_id
      WHERE p.id=? AND p.branch_id=? AND lower(p.status)='active' AND r.id=? AND r.is_active=1 AND ?=(SELECT COALESCE((SELECT revision FROM pop_bandwidth_pools WHERE pop_id=p.id),0))
      ON CONFLICT(pop_id) DO UPDATE SET router_id=excluded.router_id,
        revision=pop_bandwidth_pools.revision+1,
        desired_enabled=excluded.desired_enabled,upload_bps=excluded.upload_bps,download_bps=excluded.download_bps,targets_json=excluded.targets_json,
        applied_revision=CASE WHEN pop_bandwidth_pools.router_id=excluded.router_id THEN pop_bandwidth_pools.applied_revision END,
        applied_enabled=CASE WHEN pop_bandwidth_pools.router_id=excluded.router_id THEN pop_bandwidth_pools.applied_enabled END,
        apply_state='pending',result_code=NULL,updated_ms=excluded.updated_ms
      WHERE pop_bandwidth_pools.revision=? AND pop_bandwidth_pools.apply_state NOT IN ('applying','unconfirmed')
        AND (pop_bandwidth_pools.router_id=excluded.router_id OR
           (pop_bandwidth_pools.applied_enabled=0 AND pop_bandwidth_pools.applied_revision=pop_bandwidth_pools.revision AND pop_bandwidth_pools.apply_state='verified'))`)
      .bind(crypto.randomUUID(),next.enabled?1:0,next.upload_bps,next.download_bps,JSON.stringify(next.targets),now,pop.id,pop.branch_id,next.router_id,input.expected_revision,input.expected_revision),
    audit(db,session.staffId,pop.id,"pop.bandwidth_pool.saved",{router_id:next.router_id,revision:input.expected_revision+1,
      enabled:next.enabled,upload_bps:next.upload_bps,download_bps:next.download_bps,target_count:next.targets.length}),
   ]);
   if(result[0].meta.changes!==1)return issue("STALE_POOL_REVISION",409);
   return response({success:true,pool:view(await findPool(db,pop.id))});
  }
  if(!current)return issue("POOL_NOT_FOUND",404);
  const params=requested(current),readOnly=input.action==="reconcile";
  if(current.apply_state==="applying"&&(current.apply_until_ms??Infinity)>now)return issue("SYNC_IN_PROGRESS",409);
  if(!readOnly&&["unconfirmed","applying"].includes(current.apply_state))return issue("RECONCILE_REQUIRED",409);
  const inventory=await inventoryFor(db,pop,params.router_id);
  if(!inventory)return issue("ROUTER_NOT_IN_POP",404);
  const applyToken=crypto.randomUUID();
  const started=await db.batch([
    db.prepare(`UPDATE pop_bandwidth_pools SET apply_state='applying',apply_token=?,apply_until_ms=?,result_code=NULL,updated_ms=?
      WHERE pop_id=? AND router_id=? AND revision=? AND (apply_state!='applying' OR apply_until_ms<=?)
      AND (?=1 OR apply_state!='unconfirmed' AND apply_state!='applying')
      AND EXISTS(SELECT 1 FROM pops p JOIN erp_mikrotik_routers r ON r.pop_id=p.id AND r.branch_id=p.branch_id WHERE p.id=? AND p.branch_id=? AND lower(p.status)='active' AND r.id=? AND r.is_active=1 AND r.connection_mode=?)`)
     .bind(applyToken,now+applyLeaseMs,now,pop.id,inventory.id,current.revision,now,readOnly?1:0,pop.id,pop.branch_id,inventory.id,inventory.connection_mode),
    audit(db,session.staffId,pop.id,readOnly?"pop.bandwidth_pool.reconcile_requested":"pop.bandwidth_pool.sync_requested",{router_id:inventory.id,revision:current.revision,enabled:params.enabled}),
  ]);
  if(started[0].meta.changes!==1)return issue("STALE_POOL_REVISION",409);
  let writeAttempted=false,changed=false,resultCode:string|null=null,nextState:PoolMode="verified";
  try{
   ({changed}=await withConfiguredPoolRouter(env,inventory,withNative,(device,checkConfig)=>applyPopBandwidthPool(device,params,current.ownership_id,readOnly,async()=>{
    await checkConfig();
    const [stillVisible,exactInventory]=await Promise.all([popFor(db,session,pop.id),inventoryFor(db,pop,inventory.id)]);
    if(stillVisible?.branch_id!==pop.branch_id||String(stillVisible.status).toLowerCase()!=="active"||exactInventory?.connection_mode!==inventory.connection_mode||exactInventory?.updated_at!==inventory.updated_at)
     throw new PoolError("ROUTER_SCOPE_CHANGED");
    const stillOurs=await db.prepare(`SELECT 1 FROM pop_bandwidth_pools WHERE pop_id=? AND router_id=? AND revision=?
       AND apply_state='applying' AND apply_token=? AND apply_until_ms>?`)
     .bind(pop.id,inventory.id,current.revision,applyToken,Date.now()).first();
    if(!stillOurs)throw new PoolError("POOL_CLAIM_EXPIRED");
    // Mark BEFORE the I/O. Nobody retries or switches routes on a lost write
    // acknowledgement; an explicit read-only reconcile must happen first.
    writeAttempted=true;
   })));
  }catch(error){
   resultCode=error instanceof PoolError?error.code:"ROUTER_READ_OR_TRANSPORT_FAILED";
   nextState=writeAttempted||readOnly&&!["DESIRED_STATE_NOT_VERIFIED","OVERLAPPING_QUEUE","FASTTRACK_MAY_BYPASS_POOL","PCQ_TYPE_UNVERIFIED","QUEUE_HAS_CHILDREN"].includes(resultCode)?"unconfirmed":"failed";
  }
  const result=await db.batch([
   db.prepare(`UPDATE pop_bandwidth_pools SET apply_state=?,result_code=?,apply_token=NULL,apply_until_ms=NULL,
      applied_revision=CASE WHEN ?='verified' THEN revision ELSE applied_revision END,
      applied_enabled=CASE WHEN ?='verified' THEN desired_enabled ELSE applied_enabled END,updated_ms=?
     WHERE pop_id=? AND router_id=? AND revision=? AND apply_state='applying' AND apply_token=?`)
    .bind(nextState,resultCode,nextState,nextState,Date.now(),pop.id,inventory.id,current.revision,applyToken),
   audit(db,session.staffId,pop.id,"pop.bandwidth_pool.sync_result",{router_id:inventory.id,revision:current.revision,
    state:nextState,code:resultCode,changed,read_only:readOnly}),
  ]);
  if(result[0].meta.changes!==1)return issue("RECONCILE_REQUIRED",409);
  return response({success:nextState==="verified",code:resultCode,changed,pool:view(await findPool(db,pop.id))},nextState==="verified"?200:409);
 }catch(error){
  if(error instanceof PoolError)return issue(error.code,409);
  return issue("POOL_STATE_UNAVAILABLE",503);
 }
}

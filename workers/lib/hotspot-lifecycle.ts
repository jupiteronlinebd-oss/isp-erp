import { customerGraceSql, validCalendarDate } from "../../app/lib/customer-grace";
import { linkedCustomerRouter } from "../../app/lib/customer-connection.server";
import { readHrmTimeZone } from "../../app/lib/hrm-attendance-reconcile.server";
import { hrmWorkDate } from "../../app/lib/hrm-punch-state";
import { modesFor, routerFor, withRest, type CascadeEnv } from "../../app/lib/mikrotik-cascade.server";
import { decryptPppoeSecret } from "../../app/lib/pppoe-secret.server";

/** Server-only contract. Supply the installation's verified tenant ID and its
 * physically isolated ERP D1 binding. Never copy a public slug, request field,
 * or untrusted header into this context. Staff paths also enforce existing ACL. */
export type HotspotContext = CascadeEnv & {tenantId:string};
type Value = string | number | boolean;
type Row = Record<string,Value>;
type Table = "identity" | "server" | "serverProfile" | "userProfile" | "user" | "active";
type Filters = Record<string,string>;
type Write = Partial<{name:string;server:string;profile:string;comment:string;password:string;disabled:"yes"|"no"}>;
const tables:Record<Table,string>={identity:"/system/identity",server:"/ip/hotspot",
  serverProfile:"/ip/hotspot/profile",userProfile:"/ip/hotspot/user/profile",user:"/ip/hotspot/user",active:"/ip/hotspot/active"};
const fields:Record<Table,string>={identity:"name",server:".id,name,profile,disabled,invalid",
  serverProfile:".id,name,use-radius",userProfile:".id,name,shared-users",
  user:".id,name,server,profile,comment,disabled",active:".id,user,server"};
type Command = (words:string[])=>Promise<Record<string,string>[]>;
export type NativeHotspotTransport=<T>(routerId:number,run:(command:Command)=>Promise<T>)=>Promise<T>;
export const nativeHotspotCommandPaths = Object.freeze([
  ...Object.values(tables).map(path=>path+"/print"),
  tables.user+"/add", tables.user+"/set", tables.active+"/remove",
]);
export type HotspotDevice = {
  list:(table:Table,filter?:Filters)=>Promise<Row[]>;
  addUser:(values:Write)=>Promise<unknown>;
  setUser:(id:string,values:Write)=>Promise<unknown>;
  removeActive:(id:string)=>Promise<unknown>;
};
type WithDevice = <T>(work:(device:HotspotDevice,verifyConfig:()=>Promise<void>)=>Promise<T>)=>Promise<T>;
type Status = "active" | "expired" | "disabled";
const fail = (code:string):never=>{throw new HotspotLifecycleError(code);};
class HotspotLifecycleError extends Error {}
const codeFor=(error:unknown)=>error instanceof HotspotLifecycleError?error.message:"HOTSPOT_ROUTER_UNCONFIRMED";
const numberId=(id:number)=>Number.isSafeInteger(id)&&id>0;
const tenantOk=(value:string)=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
const nameOk=(value:unknown):value is string=>typeof value==="string"&&
  value.length>=1&&value.length<=128&&value===value.trim()&&!/[\u0000-\u001F\u007F]/.test(value);
const routerIdWord=(id:unknown):id is string=>typeof id==="string"&&/^\*[A-Fa-f\d]{1,16}$/.test(id);
const off=(x:unknown)=>x==="no"||x===false||x==="false";
const on=(x:unknown)=>x==="yes"||x===true||x==="true";
export const validHotspotDeviceLimit=(n:unknown):n is number=>typeof n==="number"&&Number.isInteger(n)&&n>=1&&n<=32;
const withFields=(values:Write)=>Object.entries(values).map(([key,value])=>"="+key+"="+value);
const queryWords=(filter:Filters={})=>Object.entries(filter).map(([key,value])=>"?"+key+"="+value);

function rows(value:unknown):Row[]{
 if(!Array.isArray(value)||value.some(row=>!row||typeof row!=="object"||Array.isArray(row)))return fail("HOTSPOT_INVALID_READBACK");
 return value as Row[];
}
function nativeDevice(command:Command):HotspotDevice{
 return {
   async list(table,filter){return rows(await command([tables[table]+"/print","=.proplist="+fields[table],...queryWords(filter)]));},
   addUser:values=>command([tables.user+"/add",...withFields(values)]),
   setUser:(id,values)=>command([tables.user+"/set","=.id="+id,...withFields(values)]),
   removeActive:id=>command([tables.active+"/remove","=.id="+id]),
 };
}
type Rest=(path:string,method?:string,body?:Record<string,string>)=>Promise<unknown>;
function restDevice(call:Rest):HotspotDevice{
 return {
  async list(table,filter){const value=await call(tables[table]+"?"+new URLSearchParams({".proplist":fields[table],...filter}));return rows(table==="identity"&&value&&!Array.isArray(value)?[value]:value);},
  addUser:values=>call(tables.user,"PUT",values as Record<string,string>),
  setUser:(id,values)=>call(tables.user+"/"+encodeURIComponent(id),"PATCH",values as Record<string,string>),
  removeActive:id=>call(tables.active+"/"+encodeURIComponent(id),"DELETE"),
 };
}
function receipt(row:Row):string{
 const id=row[".id"];
 if(!routerIdWord(id))return fail("HOTSPOT_INVALID_READBACK");
 return id;
}
async function one(device:HotspotDevice,table:Table,name:string):Promise<Row>{
 const exact=(await device.list(table,{name})).filter(row=>row.name===name);
 if(exact.length!==1) return fail("HOTSPOT_CONFIGURATION_UNVERIFIED");
 return exact[0];
}
async function localServer(device:HotspotDevice,serverName:string){
 if(!nameOk(serverName))return fail("HOTSPOT_CONFIGURATION_UNVERIFIED");
 const server=await one(device,"server",serverName);
 if(!off(server.disabled)||on(server.invalid)||!nameOk(server.profile))return fail("HOTSPOT_CONFIGURATION_UNVERIFIED");
 const profile=await one(device,"serverProfile",server.profile);
 if(!off(profile["use-radius"]))return fail("HOTSPOT_RADIUS_ADAPTER_UNVERIFIED");
}
const scopedRouter=async(db:D1Database,id:number)=>db.prepare(
 "SELECT id,host,port,username,password_ciphertext,connection_mode,branch_id,pop_id,timeout_seconds FROM erp_mikrotik_routers WHERE id=? AND is_active=1"
).bind(id).first<Record<string,unknown>>();
const modeKey=(m:Awaited<ReturnType<typeof modesFor>>[number]|undefined)=>m?
 JSON.stringify([m.mode_key,m.endpoint_url,m.rest_username,m.rest_ciphertext,m.updated_at]):"";
async function deviceFor(ctx:HotspotContext,routerId:number,withNative?:NativeHotspotTransport):Promise<WithDevice>{
 const [inventory,router,modes]=await Promise.all([scopedRouter(ctx.DB,routerId),routerFor(ctx.DB,routerId),modesFor(ctx.DB,routerId)]);
 if(!inventory||!router)return fail("HOTSPOT_ROUTER_UNAVAILABLE");
 const selected=modes.find(mode=>mode.enabled===1);
 // No failover across transports after a possible write. Outbound agent and
 // RADIUS need their own verified capabilities; never assume support.
 const recheck=async()=>{
   const [current,configured]=await Promise.all([scopedRouter(ctx.DB,routerId),modesFor(ctx.DB,routerId)]);
   if(!current||JSON.stringify(current)!==JSON.stringify(inventory)||modeKey(configured.find(mode=>mode.enabled===1))!==modeKey(selected))
     fail("HOTSPOT_ROUTER_CHANGED");
 };
 if(selected){
  if(selected.mode_key!=="direct_rest"&&selected.mode_key!=="tunnel_rest")return fail("HOTSPOT_TRANSPORT_UNSUPPORTED");
  return work=>withRest(ctx,router,selected,call=>work(restDevice(call),recheck));
 }
 // Native API must be a private/trusted capability enforced by the caller's
 // existing backend transport. Do not open a raw public plaintext socket.
 if(withNative&&(router.connection_mode==="api_ssl"||router.connection_mode==="api"))
   return work=>withNative(routerId,command=>work(nativeDevice(command),recheck));
 return fail("HOTSPOT_TRANSPORT_UNSUPPORTED");
}

type RouterPolicy={allow_local_hotspot:number;hotspot_server_name:string|null;hotspot_router_identity:string|null;revision:number};
async function verifyIdentity(device:HotspotDevice,id:string|null){
 const live=await device.list("identity");
 if(!nameOk(id)||live.length!==1||live[0].name!==id)return fail("HOTSPOT_ROUTER_IDENTITY_MISMATCH");
}
const routerPolicy=(ctx:HotspotContext,id:number)=>ctx.DB.prepare(
 "SELECT allow_local_hotspot,hotspot_server_name,hotspot_router_identity,revision FROM hotspot_router_policies WHERE tenant_id=? AND router_id=?"
).bind(ctx.tenantId,id).first<RouterPolicy>();

/** Profiles for the authenticated settings UI; passwords/addresses are never returned. */
export async function listHotspotProfiles(ctx:HotspotContext,routerId:number,withNative?:NativeHotspotTransport,maxDevices=1):Promise<{profiles:string[];error?:string}>{
 if(!tenantOk(ctx.tenantId)||!numberId(routerId)||!validHotspotDeviceLimit(maxDevices))return {profiles:[],error:"HOTSPOT_INVALID_SCOPE"};
 try{
  const p=await routerPolicy(ctx,routerId);
  if(p?.allow_local_hotspot!==1||!nameOk(p.hotspot_server_name))return fail("HOTSPOT_CONFIGURATION_UNVERIFIED");
  const server=p.hotspot_server_name;
  return await (await deviceFor(ctx,routerId,withNative))(async(device,verifyConfig)=>{
    await verifyIdentity(device,p.hotspot_router_identity);
    await localServer(device,server);
    const profiles=(await device.list("userProfile")).filter(row=>String(row["shared-users"])===String(maxDevices)).map(row=>row.name).filter(nameOk);
    await verifyConfig();
    if(JSON.stringify(await routerPolicy(ctx,routerId))!==JSON.stringify(p))return fail("HOTSPOT_CONFIGURATION_CHANGED");
    return {profiles:[...new Set(profiles)].sort((a,b)=>a.localeCompare(b))};
  });
 }catch(error){return {profiles:[],error:codeFor(error)};}
}

type ManagedAccount={maxDevices:number;username:string;server:string;marker:string;profile:string|null;enabled:boolean;password?:string};
async function findManaged(device:HotspotDevice,d:ManagedAccount){
 // Router-level collision: never adopt a same-name record or an externally
 // created duplicate. Server-side query limits sensitive router inventory.
 const exact=(await device.list("user",{name:d.username})).filter(row=>String(row.name).toLowerCase()===d.username.toLowerCase());
 if(exact.length>1||exact.some(row=>row.name!==d.username||row.comment!==d.marker||row.server!==d.server))
   return fail("HOTSPOT_ACCOUNT_CONFLICT");
 return exact[0]??null;
}

export async function applyLocalHotspot(device:HotspotDevice,desired:ManagedAccount,beforeWrite:()=>Promise<void>){
 await localServer(device,desired.server);
 if(desired.enabled){
  if(!nameOk(desired.profile))return fail("HOTSPOT_CONFIGURATION_UNVERIFIED");
  const profile=await one(device,"userProfile",desired.profile);
  if(!validHotspotDeviceLimit(desired.maxDevices)||String(profile["shared-users"])!==String(desired.maxDevices))return fail("HOTSPOT_PROFILE_SHARED_USERS_MISMATCH");
 }
 const existing=await findManaged(device,desired);
 if(desired.enabled&&desired.profile){
  if(!existing){
    if(!desired.password)return fail("HOTSPOT_SOURCE_SECRET_UNAVAILABLE");
    await beforeWrite();
    await device.addUser({name:desired.username,server:desired.server,comment:desired.marker,
      profile:desired.profile,password:desired.password,disabled:"no"});
  }else if(!off(existing.disabled)||existing.profile!==desired.profile||desired.password){
    await beforeWrite();
    await device.setUser(receipt(existing),{profile:desired.profile,disabled:"no",...(desired.password?{password:desired.password}:{})});
  }
  const observed=await findManaged(device,desired);
  if(!observed||!off(observed.disabled)||observed.profile!==desired.profile)return fail("HOTSPOT_INVALID_READBACK");
  return;
 }
 // No account exists that this feature owns; don't clear another account's sessions.
 if(!existing)return;
 if(!on(existing.disabled)){
   await beforeWrite();
   await device.setUser(receipt(existing),{disabled:"yes"});
 }
 const observed=await findManaged(device,desired);
 if(!observed||!on(observed.disabled))return fail("HOTSPOT_INVALID_READBACK");
 const sessions=async()=>(await device.list("active",{user:desired.username,server:desired.server}))
   .filter(session=>session.user===desired.username&&session.server===desired.server);
 const active=await sessions();
 if(active.length>16)return fail("HOTSPOT_SESSION_LIMIT_REVIEW");
 for(const session of active){
   await beforeWrite();
   await device.removeActive(receipt(session));
 }
 if((await sessions()).length)return fail("HOTSPOT_INVALID_READBACK");
}

type Access={customer_id:number;hotspot_enabled:number;hotspot_status:Status;hotspot_username:string|null;router_id:number|null;
 managed_server_name:string|null;ownership_key:string;revision:number;password_fingerprint:string|null;lease_token:string|null;lease_until:number};
type Customer={username:string|null;pppoe_secret_ciphertext:string|null;package_id:number|null;status:string|null;billing_status:string|null;
 protocol_type:string|null;is_vip:number|null;expire_date:string|null;grace_until:string|null;archived_at:string|null;control:string|null;legacy_enabled:number|null};
const customer=(ctx:HotspotContext,customerId:number)=>ctx.DB.prepare(`SELECT c.username,c.pppoe_secret_ciphertext,c.package_id,c.status,
 c.billing_status,c.protocol_type,c.is_vip,c.expire_date,c.archived_at,${customerGraceSql} AS grace_until,
 control.desired_state AS control,legacy.desired_enabled AS legacy_enabled FROM customers c
 LEFT JOIN customer_connection_control control ON control.customer_id=c.id
 LEFT JOIN customer_mikrotik_service_desired legacy ON legacy.customer_id=c.id WHERE c.id=?`).bind(customerId).first<Customer>();
type PackagePolicy={allow_free_hotspot:number;hotspot_profile_name:string|null;max_hotspot_devices:number;revision:number};
const packagePolicy=(ctx:HotspotContext,id:number|null)=>id===null?Promise.resolve(null):ctx.DB.prepare(`
 SELECT hp.allow_free_hotspot,hp.hotspot_profile_name,hp.max_hotspot_devices,hp.revision FROM hotspot_package_policies hp
 JOIN packages p ON p.id=hp.package_id AND p.is_active=1 WHERE hp.tenant_id=? AND hp.package_id=?`)
 .bind(ctx.tenantId,id).first<PackagePolicy>();
const normalized=(s:string|null)=>String(s??"").trim().toLowerCase();
export function canonicalHotspotStatus(c:Customer,optedIn:boolean,today:string):Status{
 if(!optedIn||c.archived_at||normalized(c.protocol_type)!=="pppoe"||normalized(c.status)!=="active"||
   normalized(c.billing_status)!=="active"||c.control==="off"||c.legacy_enabled===0)return "disabled";
 if(!validCalendarDate(today))return fail("HOTSPOT_INVALID_CIVIL_DATE");
 if(c.is_vip===1)return "active";
 const expiry=String(c.expire_date??"").slice(0,10), grace=String(c.grace_until??"").slice(0,10);
 if(!validCalendarDate(expiry))return "disabled";
 return expiry>=today||(validCalendarDate(grace)&&grace>=today)?"active":"expired";
}
/** Find the first new civil date, not a fixed UTC offset. Scheduling uses the
 * current lease-run clock; existing cron processes any overdue records. */
export function activeHotspotRecheckSeconds(c:Customer,now:Date,day:string,timeZone:string):number{
 const cadence=3600;
 if(c.is_vip===1)return cadence;
 const expiry=String(c.expire_date??"").slice(0,10),grace=String(c.grace_until??"").slice(0,10);
 const last=validCalendarDate(grace)&&grace>expiry?grace:expiry;
 if(last!==day)return cadence;
 const low0=Math.floor(now.getTime()/1000);
 let low=low0,high=low0+cadence;
 if(hrmWorkDate(high*1000,timeZone)===day)return cadence;
 while(low+1<high){
   const mid=Math.floor((low+high)/2);
   if(hrmWorkDate(mid*1000,timeZone)===day)low=mid;else high=mid;
 }
 return Math.max(1,high-low0);
}
async function digest(cipher:string){
 const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(cipher));
 return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
}
const tenantArgs=(ctx:HotspotContext,id:number)=>[ctx.tenantId,id] as const;
const access=(ctx:HotspotContext,id:number)=>ctx.DB.prepare("SELECT * FROM hotspot_customer_access WHERE tenant_id=? AND customer_id=?")
 .bind(...tenantArgs(ctx,id)).first<Access>();
const noSharedUser=(ctx:HotspotContext,id:number,name:string)=>ctx.DB.prepare(
 "SELECT 1 AS collision FROM customers WHERE id<>? AND lower(trim(username))=lower(?) LIMIT 1"
).bind(id,name).first();

/** Worker or already ACL-scoped staff operation, never callable from the public route. */
export async function reconcileHotspotCustomer(ctx:HotspotContext,customerId:number,withNative?:NativeHotspotTransport,now=new Date(),requiredDue=false){
 if(!tenantOk(ctx.tenantId)||!numberId(customerId)||!Number.isFinite(now.getTime()))
   return {state:"blocked",error:"HOTSPOT_INVALID_SCOPE"} as const;
 const tok=crypto.randomUUID(),args=tenantArgs(ctx,customerId);
 const lease=await ctx.DB.prepare(`UPDATE hotspot_customer_access SET lease_token=?,lease_until=unixepoch()+60
  WHERE tenant_id=? AND customer_id=? AND (lease_token IS NULL OR lease_until<unixepoch())
  AND (?=0 OR next_check_at<=unixepoch() OR (error_code IS NULL AND last_expire_date IS NOT
    (SELECT expire_date FROM customers WHERE id=hotspot_customer_access.customer_id))) RETURNING *`)
 .bind(tok,...args,requiredDue?1:0).first<Access>();
 if(!lease)return {state:"skipped"} as const;
 const settle=async(status:Status|null,error:string|null,fingerprint:string|null,checkedExpiry:string|null=null,nextDelay=300)=>{
   const saved=ctx.DB.prepare(`UPDATE hotspot_customer_access SET hotspot_status=coalesce(?,hotspot_status),
    password_fingerprint=coalesce(?,password_fingerprint),error_code=?,checked_at=unixepoch(),
    last_expire_date=CASE WHEN ? IS NULL THEN last_expire_date ELSE ? END,
    next_check_at=unixepoch()+?,lease_token=NULL,lease_until=0
    WHERE tenant_id=? AND customer_id=? AND lease_token=? AND revision=?`)
   .bind(status,fingerprint,error,status,checkedExpiry,nextDelay,...args,tok,lease.revision);
   if(status&&status!==lease.hotspot_status){
    const audit=ctx.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
      SELECT NULL,'hotspot.service_verified','network','customer',?,? WHERE changes()=1`)
     .bind(String(customerId),JSON.stringify({tenant_id:ctx.tenantId,status}));
    const outcome=await ctx.DB.batch([saved,audit]);
    if(Number(outcome[0]?.meta?.changes)!==1)fail("HOTSPOT_CONFIGURATION_CHANGED");
   }else if(Number((await saved.run()).meta?.changes)!==1)fail("HOTSPOT_CONFIGURATION_CHANGED");
 };
 try{
  const c=await customer(ctx,customerId);
  if(!c)return fail("HOTSPOT_CUSTOMER_UNAVAILABLE");
  const policy=await packagePolicy(ctx,c.package_id);
  const zone=await readHrmTimeZone(ctx.DB),day=hrmWorkDate(now.getTime(),zone);
  const desired=canonicalHotspotStatus(c,lease.hotspot_enabled===1&&policy?.allow_free_hotspot===1,day);
  if(desired!=="active"&&lease.router_id===null){
   await settle(desired,null,null,c.expire_date,3600);
   return {state:desired} as const;
  }
  const mapping=c.archived_at?null:await linkedCustomerRouter(ctx.DB,customerId);
  const routerId=mapping?.router_id??(c.archived_at&&desired!=="active"?lease.router_id:null);
  if(!routerId||!numberId(routerId)||(lease.router_id!==null&&lease.router_id!==routerId))return fail("HOTSPOT_BINDING_CHANGED");
  const rp=await routerPolicy(ctx,routerId);
  if(!rp)return fail("HOTSPOT_CONFIGURATION_UNVERIFIED");
  const username=lease.hotspot_username??c.username,server=lease.managed_server_name??rp.hotspot_server_name;
  if(!nameOk(username)||!nameOk(server)||
    (desired==="active"&&(lease.hotspot_username!==null&&lease.hotspot_username!==c.username||
      rp.allow_local_hotspot!==1||rp.hotspot_server_name!==server||await noSharedUser(ctx,customerId,username))))
    return fail("HOTSPOT_BINDING_CHANGED");
  const snapshot=JSON.stringify([c,policy,rp,mapping]);
  const verify=async()=>{
   const [current,cp,rpNow,leaseNow,mappingNow]=await Promise.all([
    customer(ctx,customerId),packagePolicy(ctx,c.package_id),routerPolicy(ctx,routerId),access(ctx,customerId),
    c.archived_at?Promise.resolve(null):linkedCustomerRouter(ctx.DB,customerId),
   ]);
   if(leaseNow?.lease_token!==tok||leaseNow.lease_until<=Date.now()/1000||leaseNow.revision!==lease.revision||
     JSON.stringify([current,cp,rpNow,mappingNow])!==snapshot||
     (desired==="active"&&await noSharedUser(ctx,customerId,username)))return fail("HOTSPOT_CONFIGURATION_CHANGED");
  };
  let fingerprint:string|null=null;
  let secret:string|undefined;
  if(desired==="active"){
   if(!c.pppoe_secret_ciphertext)return fail("HOTSPOT_SOURCE_SECRET_UNAVAILABLE");
   fingerprint=await digest(c.pppoe_secret_ciphertext);
   // Keeping the same credential does not need a plaintext readback. An
   // outcome-unknown update never advances the fingerprint.
   if(fingerprint!==lease.password_fingerprint){
     try{secret=await decryptPppoeSecret(c.pppoe_secret_ciphertext,ctx.PPPOE_ENCRYPTION_KEY);}
     catch{return fail("HOTSPOT_SOURCE_SECRET_UNAVAILABLE");}
     if(!secret||secret.length>256)return fail("HOTSPOT_SOURCE_SECRET_UNAVAILABLE");
   }
  }
  await (await deviceFor(ctx,routerId,withNative))(async(device,transportUnchanged)=>{
   await verifyIdentity(device,rp.hotspot_router_identity);
   const verifyWriteScope=async()=>{await verify();await transportUnchanged();};
   let bound=lease.router_id!==null;
   const beforeWrite=async()=>{
    await verifyWriteScope();
    if(bound)return;
    const stored=await ctx.DB.prepare(`UPDATE hotspot_customer_access SET router_id=?,hotspot_username=?,managed_server_name=?
      WHERE tenant_id=? AND customer_id=? AND lease_token=? AND revision=? AND router_id IS NULL`)
    .bind(routerId,username,server,...args,tok,lease.revision).run();
    if(Number(stored.meta?.changes)!==1)return fail("HOTSPOT_BINDING_CHANGED");
    bound=true;
   };
   try {
    await applyLocalHotspot(device,{maxDevices:policy?.max_hotspot_devices??1,username,server,profile:policy?.hotspot_profile_name??null,enabled:desired==="active",password:secret,
      marker:"erp-hotspot:"+lease.ownership_key},beforeWrite);
   } catch(error) {
    // A known managed row may be removed by a router rollback. Recreate only
    // with the same persisted ownership after reading absence again.
    if(desired!=="active"||secret||!(error instanceof HotspotLifecycleError)||error.message!=="HOTSPOT_SOURCE_SECRET_UNAVAILABLE"||!c.pppoe_secret_ciphertext)throw error;
    try{secret=await decryptPppoeSecret(c.pppoe_secret_ciphertext,ctx.PPPOE_ENCRYPTION_KEY);}
    catch{return fail("HOTSPOT_SOURCE_SECRET_UNAVAILABLE");}
    if(!secret||secret.length>256)return fail("HOTSPOT_SOURCE_SECRET_UNAVAILABLE");
    await applyLocalHotspot(device,{maxDevices:policy?.max_hotspot_devices??1,username,server,profile:policy?.hotspot_profile_name??null,enabled:true,password:secret,
      marker:"erp-hotspot:"+lease.ownership_key},beforeWrite);
   }
   await verifyWriteScope();
  });
  await settle(desired,null,fingerprint,c.expire_date,desired==="active"?activeHotspotRecheckSeconds(c,now,day,zone):3600);
  return {state:desired} as const;
 }catch(error){
   const safe=codeFor(error);
   try{await settle(null,safe,null);}catch{/* lease expired or storage unavailable; future tick retries */}
   return {state:"blocked",error:safe} as const;
 }
}

/** Trigger for existing posted-settlement code only. Neither this queue nor a
 * paid invoice extends service; reconciliation re-reads canonical expiry,
 * disconnection controls, package policy and router ownership before writes. */
export async function enqueueVerifiedHotspotSettlement(ctx:HotspotContext,paymentId:number){
 if(!tenantOk(ctx.tenantId)||!numberId(paymentId))return false;
 const result=await ctx.DB.batch([
  ctx.DB.prepare(`INSERT OR IGNORE INTO hotspot_settlement_reconcile(tenant_id,payment_id,customer_id)
   SELECT h.tenant_id,p.id,h.customer_id FROM payments p
   JOIN payment_settlements s ON s.payment_id=p.id AND s.invoice_id=p.invoice_id
   JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=s.customer_id AND i.customer_id=p.customer_id
   JOIN hotspot_customer_access h ON h.tenant_id=? AND h.customer_id=i.customer_id
   WHERE p.id=? AND p.payment_status='completed' AND p.approved_at IS NOT NULL AND h.hotspot_enabled=1
   AND i.archived_at IS NULL AND i.status='paid' AND s.status IN ('auto_settled','manual_settled')
   AND s.verified_at IS NOT NULL AND s.verification_source LIKE 'provider-server-verify:%'`).bind(ctx.tenantId,paymentId),
  ctx.DB.prepare(`UPDATE hotspot_customer_access SET next_check_at=MIN(next_check_at,unixepoch()) WHERE tenant_id=? AND changes()=1
   AND customer_id=(SELECT customer_id FROM hotspot_settlement_reconcile WHERE tenant_id=? AND payment_id=?)`)
   .bind(ctx.tenantId,ctx.tenantId,paymentId),
 ]);
 return Number(result[0]?.meta?.changes)===1;
}

/** Compose with the existing bounded worker tick, not a new cron schedule.
 * Unclaimed rows and last verified outcomes persist across invocations. */
export async function runDueHotspotReconcile(ctx:HotspotContext,withNative?:NativeHotspotTransport,now=new Date()){
 if(!tenantOk(ctx.tenantId))return {eligible:0,reconciled:0,blocked:0};
 const due=await ctx.DB.prepare(`SELECT h.customer_id FROM hotspot_customer_access h
  JOIN customers c ON c.id=h.customer_id
  WHERE h.tenant_id=? AND (h.hotspot_enabled=1 OR h.router_id IS NOT NULL)
  AND (h.next_check_at<=unixepoch() OR (h.error_code IS NULL AND c.expire_date IS NOT h.last_expire_date))
  AND (h.lease_token IS NULL OR h.lease_until<unixepoch())
  ORDER BY MIN(h.next_check_at,unixepoch()),h.customer_id LIMIT 15`).bind(ctx.tenantId).all<{customer_id:number}>();
 const result={eligible:due.results.length,reconciled:0,blocked:0};
 for(const row of due.results){
   const outcome=await reconcileHotspotCustomer(ctx,row.customer_id,withNative,now,true);
   if(outcome.state==="blocked")result.blocked++;
   else if(outcome.state!=="skipped")result.reconciled++;
 }
 return result;
}

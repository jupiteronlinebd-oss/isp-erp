/**
 * Outbound RouterOS polling for CGNAT-connected MikroTik routers.
 * Never writes customers.status, invoices, payments or network telemetry.
 * Router commands are returned ONLY for unambiguous customer-to-router
 * assignments and globally unique PPPoE names.
 */
export type DesiredConnection = "on" | "off";
type Row = { customer_id:number; desired_state:DesiredConnection; sync_state:string; version:number; requested_at:string; last_error:string|null; requested_pppoe_username:string|null };
type RouterLink = { router_id:number; branch_id:number|null; pop_id:number|null };
const json = (value:unknown,status=200) => Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
export const validPositive = (n:unknown): n is number => typeof n==="number" && Number.isSafeInteger(n) && n>0;
export const validState = (s:unknown): s is DesiredConnection => s==="on" || s==="off";

/** Device binding must resolve to exactly one router; do not guess from a hostname. */
export async function linkedCustomerRouter(db:D1Database,customerId:number):Promise<RouterLink|null>{
 const devices=await db.prepare(
  "SELECT DISTINCT router_id FROM customer_network_devices WHERE customer_id=? AND router_id IS NOT NULL AND status!='retired' LIMIT 2"
 ).bind(customerId).all<{router_id:number}>();
 if((devices.results||[]).length>1)return null;
 // Packages already hold the selected MikroTik router in this ERP.
 // If device and package settings disagree, require an explicit mapping fix.
 const customer=await db.prepare(
  "SELECT p.mikrotik_router_id FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=? AND c.archived_at IS NULL"
 ).bind(customerId).first<{mikrotik_router_id:number|null}>();
 if(!customer)return null;
 const deviceId=devices.results?.[0]?.router_id||null;
 const packageId=customer.mikrotik_router_id||null;
 if(deviceId&&packageId&&Number(deviceId)!==Number(packageId))return null;
 const selected=deviceId||packageId;
 if(!selected)return null;
 return db.prepare("SELECT id AS router_id,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(selected).first<RouterLink>();
}
export async function customerConnectionRead(db:D1Database,customerId:number){
 const customer=await db.prepare("SELECT id,username FROM customers WHERE id=?").bind(customerId).first<{id:number;username:string|null}>();
 if(!customer)return null;
 const state=await db.prepare("SELECT * FROM customer_connection_control WHERE customer_id=?").bind(customerId).first();
 const mapping=await linkedCustomerRouter(db,customerId);
 const user=String(customer.username||"").trim();
 const count=user ? await db.prepare("SELECT COUNT(*) n FROM customers WHERE lower(trim(username))=lower(?)").bind(user).first<{n:number}>() : null;
 return {data:state||null,router_mapped:Boolean(mapping),pppoe_unique:Boolean(user&&Number(count?.n)===1)};
}
export async function requestConnection(db:D1Database,customerId:number,desired:DesiredConnection,actor:number,expectedVersion:number){
 const customer=await db.prepare("SELECT trim(COALESCE(username,'')) AS username FROM customers WHERE id=? AND archived_at IS NULL").bind(customerId).first<{username:string}>();
 if(!customer)return json({success:false,error:"Customer unavailable"},404);
 const requestedPppoe=customer.username;
 const previous=await db.prepare("SELECT desired_state,version,sync_state,requested_pppoe_username FROM customer_connection_control WHERE customer_id=?").bind(customerId).first<Row>();
 const version=Number(previous?.version||0);
 if(version!==expectedVersion)return json({success:false,error:"Connection state changed; refresh before retrying"},409);
 if(previous?.desired_state===desired&&previous.requested_pppoe_username===requestedPppoe)return json({success:true,data:previous,version,sync_state:previous.sync_state});
 const next=version+1;
 const command=previous
  ? db.prepare("UPDATE customer_connection_control SET desired_state=?,sync_state='pending',version=?,requested_pppoe_username=?,requested_by_staff_id=?,requested_at=datetime('now'),last_error=NULL,next_retry_at=NULL,retry_count=0 WHERE customer_id=? AND version=?")
   .bind(desired,next,requestedPppoe,actor,customerId,version)
  : db.prepare("INSERT OR IGNORE INTO customer_connection_control(customer_id,desired_state,sync_state,version,requested_pppoe_username,requested_by_staff_id) VALUES(? ,?,'pending',1,?,?)")
   .bind(customerId,desired,requestedPppoe,actor);
 const audit=db.prepare("INSERT INTO customer_connection_control_audit(customer_id,version,actor_staff_id,previous_desired_state,desired_state,action) SELECT ?,?,?,?,?, 'requested' WHERE EXISTS (SELECT 1 FROM customer_connection_control WHERE customer_id=? AND version=? AND desired_state=?)")
  .bind(customerId,next,actor,previous?.desired_state||null,desired,customerId,next,desired);
 const results=await db.batch([command,audit]);
 if(Number(results[0]?.meta?.changes)!==1 || Number(results[1]?.meta?.changes)!==1)
  return json({success:false,error:"Concurrent request; refresh and retry"},409);
 return json({success:true,desired_state:desired,sync_state:"pending",version:next});
}

/** Send a small bounded batch; failed ACKs may be retried, but never mistaken for sync. */
export async function pullConnectionCommands(db:D1Database,routerId:number):Promise<Response>{
 const query=`SELECT q.customer_id,q.desired_state,q.version,trim(c.username) AS pppoe_username
 FROM customer_connection_control q
 JOIN customers c ON c.id=q.customer_id
 LEFT JOIN packages p ON p.id=c.package_id
 LEFT JOIN (
  SELECT customer_id,MIN(router_id) AS device_router_id,COUNT(DISTINCT router_id) AS router_count
  FROM customer_network_devices WHERE router_id IS NOT NULL AND status!='retired' GROUP BY customer_id
 ) d ON d.customer_id=c.id
 JOIN erp_mikrotik_routers mr ON mr.id=COALESCE(d.device_router_id,p.mikrotik_router_id)
 AND mr.is_active=1 AND COALESCE(d.router_count,0)<=1
 AND (d.device_router_id IS NULL OR p.mikrotik_router_id IS NULL OR d.device_router_id=p.mikrotik_router_id)
 JOIN network_ingest_routers ir ON ir.mikrotik_router_id=mr.id AND ir.id=? AND ir.is_active=1
 WHERE c.archived_at IS NULL AND q.sync_state IN ('pending','failed')
   AND (q.next_retry_at IS NULL OR datetime(q.next_retry_at)<=datetime('now'))
   AND length(trim(COALESCE(c.username,'')))>0
   AND q.requested_pppoe_username=trim(c.username)
   AND NOT EXISTS (SELECT 1 FROM customers other WHERE other.id!=c.id AND lower(trim(other.username))=lower(trim(c.username)))
 ORDER BY q.requested_at,q.customer_id LIMIT 20`;
 const rows=await db.prepare(query).bind(routerId).all<{customer_id:number;desired_state:DesiredConnection;version:number;pppoe_username:string}>();
 return json({success:true,commands:rows.results||[]});
}
export async function acknowledgeConnectionCommand(db:D1Database,routerId:number,body:any):Promise<Response>{
 if(!validPositive(body?.customer_id)||!validPositive(body?.version)||!validState(body?.desired_state)||
    typeof body?.applied!=="boolean"||!["on","off",null].includes(body?.observed_state??null))
  return json({success:false,error:"Invalid acknowledgement"},400);
 const customerId=body.customer_id;
 const mapping=await linkedCustomerRouter(db,customerId);
 const router=await db.prepare("SELECT mikrotik_router_id FROM network_ingest_routers WHERE id=? AND is_active=1").bind(routerId).first<{mikrotik_router_id:number|null}>();
 if(!mapping||!router||Number(router.mikrotik_router_id)!==Number(mapping.router_id))
  return json({success:false,error:"Router mapping missing or ambiguous"},403);
 const current=await db.prepare("SELECT q.version,q.desired_state,q.sync_state,q.requested_pppoe_username,trim(COALESCE(c.username,'')) AS current_pppoe_username FROM customer_connection_control q JOIN customers c ON c.id=q.customer_id WHERE q.customer_id=? AND c.archived_at IS NULL").bind(customerId).first<Row & {current_pppoe_username:string}>();
 if(!current||current.version!==body.version||current.desired_state!==body.desired_state||current.requested_pppoe_username!==current.current_pppoe_username)
  return json({success:false,error:"Stale command; latest desired state wins"},409);
 if(current.sync_state==="synced")return json({success:true,sync_state:"synced",already_acknowledged:true});
 const applied=body.applied===true&&body.observed_state===current.desired_state;
 const detail=applied?null:(typeof body.error==="string"&&/^[a-z0-9_ -]{1,100}$/i.test(body.error)?body.error:"Router state not verified");
 const newState=applied?"synced":"failed";
 const write=db.prepare(
  "UPDATE customer_connection_control SET sync_state=?,last_attempt_at=datetime('now'),last_error=?,last_synced_at=CASE WHEN ?=1 THEN datetime('now') ELSE last_synced_at END,last_synced_state=CASE WHEN ?=1 THEN desired_state ELSE last_synced_state END,retry_count=CASE WHEN ?=1 THEN 0 ELSE retry_count+1 END,next_retry_at=CASE WHEN ?=1 THEN NULL ELSE datetime('now','+60 seconds') END WHERE customer_id=? AND version=? AND desired_state=? AND sync_state IN ('pending','failed')"
 ).bind(newState,detail,applied?1:0,applied?1:0,applied?1:0,applied?1:0,customerId,current.version,current.desired_state);
 const audit=db.prepare(
  "INSERT OR IGNORE INTO customer_connection_control_audit(customer_id,version,router_id,desired_state,action,detail) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM customer_connection_control WHERE customer_id=? AND version=? AND sync_state=?)"
 ).bind(customerId,current.version,routerId,current.desired_state,applied?"synced":"failed",detail,customerId,current.version,newState);
 const results=await db.batch([write,audit]);
 if(Number(results[0]?.meta?.changes)!==1)return json({success:false,error:"Concurrent command replaced"},409);
 return json({success:true,sync_state:newState,version:current.version});
}

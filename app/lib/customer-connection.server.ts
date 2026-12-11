import {routerMaintenance} from "./router-maintenance.server";
import { customerGraceSql } from "./customer-grace";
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
  "SELECT c.mikrotik_router_id AS customer_router_id,p.mikrotik_router_id AS package_router_id FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=? AND c.archived_at IS NULL"
 ).bind(customerId).first<{customer_router_id:number|null;package_router_id:number|null}>();
 if(!customer)return null;
 const deviceId=devices.results?.[0]?.router_id||null;
 // An explicit customer router assignment overrides the package default.
 // This must agree with the Router Agent poll's COALESCE(customer,package)
 // resolution; a device binding conflicting with the chosen router is unsafe.
 const selected=customer.customer_router_id||customer.package_router_id||deviceId;
 if(!selected||(deviceId&&Number(deviceId)!==Number(selected)))return null;
 return db.prepare("SELECT id AS router_id,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(selected).first<RouterLink>();
}
export async function customerConnectionRead(db:D1Database,customerId:number){
 const customer=await db.prepare("SELECT id,username FROM customers WHERE id=?").bind(customerId).first<{id:number;username:string|null}>();
 if(!customer)return null;
 const state=await db.prepare("SELECT * FROM customer_connection_control WHERE customer_id=?").bind(customerId).first();
 const mapping=await linkedCustomerRouter(db,customerId);
 const user=String(customer.username||"").trim();
 const count=user ? await db.prepare("SELECT COUNT(*) n FROM customers WHERE archived_at IS NULL AND lower(trim(username))=lower(?)").bind(user).first<{n:number}>() : null;
 // Expose read-only Router Agent diagnostics to the switch, so a stale agent
 // or failed command cannot masquerade as a successful Internet change.
 const agent=mapping ? await db.prepare(`SELECT r.name AS router_name,r.connection_mode,
   t.agent_version,t.last_seen_at,t.last_error AS agent_error,
   CASE WHEN t.is_active=1 AND t.last_seen_at>=datetime('now','-120 seconds') THEN 1 ELSE 0 END AS agent_online,
   (SELECT q.status FROM mikrotik_agent_commands q WHERE q.router_id=r.id AND q.customer_id=? ORDER BY q.id DESC LIMIT 1) AS command_status,
   (SELECT q.last_error FROM mikrotik_agent_commands q WHERE q.router_id=r.id AND q.customer_id=? ORDER BY q.id DESC LIMIT 1) AS command_error
   FROM erp_mikrotik_routers r LEFT JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id WHERE r.id=?`)
   .bind(customerId,customerId,mapping.router_id).first<{
     router_name:string;connection_mode:string;agent_version:string|null;
     last_seen_at:string|null;agent_error:string|null;agent_online:number;
     command_status:string|null;command_error:string|null
   }>().catch(()=>null) : null;
 return {data:state||null,router_mapped:Boolean(mapping),
   pppoe_unique:Boolean(user&&Number(count?.n)===1),
   agent:agent?.connection_mode==="router_agent"?agent:null};
}
/** Internal callers may atomically guard a scheduled request and append its
 * schedule/queue audit. SQL is server-owned, never supplied by an API caller.
 */
export type ConnectionRequestTransaction = {
 condition:string; bindings:(string|number|null)[];
 afterAccepted:(version:number)=>D1PreparedStatement[];
};
export async function requestConnection(db:D1Database,customerId:number,desired:DesiredConnection,actor:number|null,expectedVersion:number,transaction?:ConnectionRequestTransaction){
 const customer=await db.prepare("SELECT trim(COALESCE(username,'')) AS username FROM customers WHERE id=? AND archived_at IS NULL").bind(customerId).first<{username:string}>();
 if(!customer)return json({success:false,error:"Customer unavailable"},404);
 const requestedPppoe=customer.username;
 const previous=await db.prepare("SELECT desired_state,version,sync_state,requested_pppoe_username FROM customer_connection_control WHERE customer_id=?").bind(customerId).first<Row>();
 const version=Number(previous?.version||0);
 if(version!==expectedVersion)return json({success:false,error:"Connection state changed; refresh before retrying"},409);
 if(previous?.desired_state===desired&&previous.requested_pppoe_username===requestedPppoe)
  return transaction?json({success:false,error:"Scheduled Internet setting is no longer a change"},409):json({success:true,data:previous,version,sync_state:previous.sync_state});
 const next=version+1;
 const condition=transaction?" AND ("+transaction.condition+")":"";
 const bindings=transaction?.bindings||[];
 const command=previous
  ? db.prepare("UPDATE customer_connection_control SET desired_state=?,sync_state='pending',version=?,requested_pppoe_username=?,requested_by_staff_id=?,requested_at=datetime('now'),last_error=NULL,next_retry_at=NULL,retry_count=0 WHERE customer_id=? AND version=?"+condition)
   .bind(desired,next,requestedPppoe,actor,customerId,version,...bindings)
  : transaction
   ? db.prepare("INSERT OR IGNORE INTO customer_connection_control(customer_id,desired_state,sync_state,version,requested_pppoe_username,requested_by_staff_id) SELECT ?,?,'pending',1,?,? WHERE ("+transaction.condition+")")
     .bind(customerId,desired,requestedPppoe,actor,...bindings)
   : db.prepare("INSERT OR IGNORE INTO customer_connection_control(customer_id,desired_state,sync_state,version,requested_pppoe_username,requested_by_staff_id) VALUES(? ,?,'pending',1,?,?)")
     .bind(customerId,desired,requestedPppoe,actor);
 const result=transaction?(await db.batch([command,...transaction.afterAccepted(next)]))[0]:await command.run();
 // D1 counts audit-trigger writes too; the customer PK/version guard limits the target to one row.
 if(!(Number(result.meta?.changes)>0))
  return json({success:false,error:"Concurrent request; refresh and retry"},409);
 // The database trigger writes requested audit in the same SQLite transaction.
 return json({success:true,desired_state:desired,sync_state:"pending",version:next});
}

/** Send a small bounded batch; failed ACKs may be retried, but never mistaken for sync. */
export async function pullConnectionCommands(db:D1Database,routerId:number):Promise<Response>{
 if((await routerMaintenance(db,routerId,true)).paused)return json({success:true,commands:[]});
 // Configured routers send staff commands through the cascade. Keep legacy delivery for scheduled system intents.
 let cascade=false;
 try{cascade=!!await db.prepare("SELECT 1 AS ok FROM mikrotik_router_connection_modes m JOIN network_ingest_routers ir ON ir.mikrotik_router_id=m.router_id WHERE ir.id=? LIMIT 1").bind(routerId).first();}
 catch(error){if(!/no such table: (?:main\.)?mikrotik_router_connection_modes/i.test(String(error)))throw error;}
 const query=`SELECT q.customer_id,q.desired_state,q.version,trim(c.username) AS pppoe_username
 FROM customer_connection_control q
 JOIN customers c ON c.id=q.customer_id
 LEFT JOIN packages p ON p.id=c.package_id
 LEFT JOIN (
  SELECT customer_id,MIN(router_id) AS device_router_id,COUNT(DISTINCT router_id) AS router_count
  FROM customer_network_devices WHERE router_id IS NOT NULL AND status!='retired' GROUP BY customer_id
 ) d ON d.customer_id=c.id
 JOIN erp_mikrotik_routers mr ON mr.id=COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(p.mikrotik_router_id,0),d.device_router_id)
 AND mr.is_active=1 AND COALESCE(d.router_count,0)<=1
 AND (d.device_router_id IS NULL OR d.device_router_id=mr.id)
 JOIN network_ingest_routers ir ON ir.mikrotik_router_id=mr.id AND ir.id=? AND ir.is_active=1
 WHERE c.archived_at IS NULL AND q.sync_state IN ('pending','failed')
   AND (q.desired_state!='off' OR q.requested_by_staff_id IS NOT NULL OR (COALESCE(c.is_vip,0)=0 AND COALESCE(${customerGraceSql},'')<date('now','+6 hours')))
   AND (q.desired_state!='off' OR q.requested_by_staff_id IS NOT NULL OR NOT EXISTS (
     SELECT 1 FROM settings WHERE key='billing.grace_disconnect_version.'||c.id AND value=CAST(q.version AS TEXT))
     OR (substr(c.expire_date,1,10)<date('now','+6 hours') AND EXISTS (
       SELECT 1 FROM invoices i WHERE i.customer_id=c.id AND i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue')
       AND substr(i.due_date,1,10)<date('now','+6 hours') AND i.amount>coalesce((SELECT sum(p.amount+coalesce(p.discount_amount,0))
         FROM payments p WHERE p.invoice_id=i.id AND p.customer_id=i.customer_id AND p.payment_status='completed'),0))))
   AND (q.next_retry_at IS NULL OR datetime(q.next_retry_at)<=datetime('now'))
   AND length(trim(COALESCE(c.username,'')))>0
   AND q.requested_pppoe_username=trim(c.username)
   ${cascade?"AND q.requested_by_staff_id IS NULL":""}
   AND NOT EXISTS (SELECT 1 FROM customers other WHERE other.id!=c.id AND lower(trim(other.username))=lower(trim(c.username)))
 ORDER BY q.requested_at,q.customer_id LIMIT 20`;
 const rows=await db.prepare(query).bind(routerId).all<{customer_id:number;desired_state:DesiredConnection;version:number;pppoe_username:string}>();
 return json({success:true,commands:rows.results||[]});
}
export async function acknowledgeConnectionCommand(db:D1Database,routerId:number,body:any):Promise<Response>{
 const invalidFields:string[]=[];
 if(!validPositive(body?.customer_id))invalidFields.push("customer_id");
 if(!validPositive(body?.version))invalidFields.push("version");
 if(!validState(body?.desired_state))invalidFields.push("desired_state");
 if(typeof body?.applied!=="boolean")invalidFields.push("applied");
 if(!["on","off",null].includes(body?.observed_state??null))invalidFields.push("observed_state");
 if(invalidFields.length)return json({success:false,error:"Invalid acknowledgement",error_code:"invalid_acknowledgement",invalid_fields:invalidFields},400);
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
 // Recheck the exact username and active, unambiguous router assignment in
 // the final write: a concurrent rename/remap must not inherit an earlier ACK.
 const write=db.prepare(
  "UPDATE customer_connection_control SET sync_state=?,last_attempt_at=datetime('now'),last_attempt_router_id=?,last_error=?,last_synced_at=CASE WHEN ?=1 THEN datetime('now') ELSE last_synced_at END,last_synced_state=CASE WHEN ?=1 THEN desired_state ELSE last_synced_state END,retry_count=CASE WHEN ?=1 THEN 0 ELSE retry_count+1 END,next_retry_at=CASE WHEN ?=1 THEN NULL ELSE datetime('now','+60 seconds') END WHERE customer_id=? AND version=? AND desired_state=? AND sync_state IN ('pending','failed') AND EXISTS(SELECT 1 FROM customers c LEFT JOIN packages p ON p.id=c.package_id JOIN erp_mikrotik_routers mr ON mr.id=COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(p.mikrotik_router_id,0),(SELECT MIN(d.router_id) FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired')) AND mr.is_active=1 JOIN network_ingest_routers ir ON ir.mikrotik_router_id=mr.id AND ir.is_active=1 AND ir.id=? WHERE c.id=customer_connection_control.customer_id AND c.archived_at IS NULL AND trim(c.username)=customer_connection_control.requested_pppoe_username AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired' AND d.router_id<>mr.id))"
 ).bind(newState,routerId,detail,applied?1:0,applied?1:0,applied?1:0,applied?1:0,customerId,current.version,current.desired_state,routerId);
 const result=await write.run();
 // D1 includes the ACK audit trigger; zero or missing changes still reject a lost compare-and-swap.
 if(!(Number(result.meta?.changes)>0))return json({success:false,error:"Concurrent command replaced"},409);
 // Sync/failure audit is transactionally inserted by the update trigger.
 return json({success:true,sync_state:newState,version:current.version});
}

import { hasPermission, isSameOrigin, type StaffSession } from "./auth.server";
import { pullConnectionCommands, acknowledgeConnectionCommand } from "./customer-connection.server";

type DbEnv = { DB:D1Database };
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:{"Cache-Control":"no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const hash=async(token:string)=>{
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
 return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
};
const safeEqual=(a:string,b:string)=>{if(a.length!==b.length)return false;let x=0;for(let i=0;i<a.length;i++)x|=a.charCodeAt(i)^b.charCodeAt(i);return x===0;};
const newKey=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
const agentName=(v:unknown)=>typeof v==="string"&&/^[a-zA-Z0-9_-]{1,60}$/.test(v.trim())?v.trim():null;
async function hasRouterScope(db:D1Database,s:StaffSession,id:number){
 const r=await db.prepare(
  "SELECT ir.id,ir.is_active,ir.mikrotik_router_id,m.branch_id,m.pop_id FROM network_ingest_routers ir LEFT JOIN erp_mikrotik_routers m ON m.id=ir.mikrotik_router_id WHERE ir.id=?"
 ).bind(id).first<{id:number;is_active:number;mikrotik_router_id:number|null;branch_id:number|null;pop_id:number|null}>();
 if(!r||r.is_active!==1)return false;
 // Existing unlinked CGNAT routers may be managed by administrators, not by branch-scoped staff.
 if(admin(s))return true;
 if(!r.mikrotik_router_id||r.branch_id==null)return false;
 const scoped=await db.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id=?) LIMIT 1").bind(s.staffId,r.branch_id,r.pop_id).first();
 return Boolean(scoped);
}

/** Staff admin UI. Shows only metadata, never a previously issued agent key. */
export async function handlePppoeAgentSetup(request:Request,env:DbEnv,session:StaffSession):Promise<Response>{
 const db=env.DB,read=request.method==="GET";
 if(!read&&request.method!=="POST")return json({success:false,error:"Method not allowed"},405);
 if(!hasPermission(session,read?"network.mikrotik.view":"network.mikrotik.manage"))return json({success:false,error:"MikroTik permission required"},403);
 if(read){
  const rows=await db.prepare(
   "SELECT r.id AS router_id,r.name AS router_name,r.is_active,a.webhook_name,a.rotated_at,a.last_seen_at,CASE WHEN a.last_seen_at >= datetime('now','-120 seconds') THEN 1 ELSE 0 END AS agent_online,CASE WHEN a.token_hash IS NULL THEN 0 ELSE 1 END AS configured,r.id AS telemetry_router_id,r.mikrotik_router_id AS linked_inventory_router_id "+
   "FROM network_ingest_routers r LEFT JOIN mikrotik_pppoe_agents a ON a.router_id=r.id "+
   "LEFT JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id "+
   "WHERE r.is_active=1 AND (?=1 OR (m.id IS NOT NULL AND EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=m.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=m.pop_id)))) ORDER BY r.name"
  ).bind(admin(session)?1:0,session.staffId).all();
  const telemetry=admin(session)?await db.prepare("SELECT r.id,r.name,r.is_active,r.mikrotik_router_id,COALESCE(c.last_seen_at,r.last_seen_at) AS last_seen_at,CASE WHEN COALESCE(c.last_seen_at,r.last_seen_at)>=datetime('now','-120 seconds') THEN 1 ELSE 0 END AS telemetry_online FROM network_ingest_routers r LEFT JOIN network_ingest_credentials c ON c.router_id=r.id ORDER BY r.is_active DESC,r.name").all<{id:number;name:string;is_active:number;mikrotik_router_id:number|null;last_seen_at:string|null;telemetry_online:number}>():null;
  const telemetryRows=telemetry?.results||[];
  return json({success:true,agents:rows.results||[],telemetry_routers:telemetryRows,unlinked_telemetry:telemetryRows.filter(r=>r.is_active===1&&r.mikrotik_router_id==null).map(r=>({id:r.id,name:r.name})),can_link:admin(session)});
 }
 if(!isSameOrigin(request))return json({success:false,error:"Invalid request origin"},403);
 let body:any;
 try{body=await request.json();}catch{return json({success:false,error:"Malformed JSON"},400);}
 const id=Number(body?.router_id);
 if(!Number.isSafeInteger(id)||id<=0)return json({success:false,error:"Valid router ID required"},400);
 if(!await hasRouterScope(db,session,id))return json({success:false,error:"Router unavailable or outside assigned Branch/POP"},403);
 const name=agentName(body?.webhook_name);
 if(!name)return json({success:false,error:"Webhook Name must contain only letters, numbers, '-' or '_' (1-60 characters)"},400);
 const operation=String(body?.operation||"");
 if(!["create","rotate","rename"].includes(operation))return json({success:false,error:"Invalid operation"},400);
 const existing=await db.prepare("SELECT token_hash FROM mikrotik_pppoe_agents WHERE router_id=?").bind(id).first<{token_hash:string}>();
 if(operation==="create"&&existing)return json({success:false,error:"Agent key already exists. Rotate explicitly to replace it."},409);
 if(operation!=="create"&&!existing)return json({success:false,error:"No agent exists. Create a key first."},409);
 if(operation==="rename"){
  await db.prepare("UPDATE mikrotik_pppoe_agents SET webhook_name=? WHERE router_id=?").bind(name,id).run();
  await db.prepare("INSERT INTO system_logs(level,category,message,entity_type,entity_id,staff_id) VALUES('info','security','PPPoE agent webhook renamed','mikrotik_router',?,?)").bind(id,session.staffId).run();
  await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'mikrotik.pppoe_agent.webhook_renamed','network','mikrotik_router',?,?)").bind(session.staffId,String(id),JSON.stringify({webhook_name:name})).run();
  return json({success:true,webhook_name:name,router_id:id});
 }
 // Explicit create/rotate never modifies the working telemetry credential.
 const token=newKey(),tokenHash=await hash(token);
 if(operation==="create"){
  const result=await db.prepare("INSERT OR IGNORE INTO mikrotik_pppoe_agents(router_id,webhook_name,token_hash,created_by_staff_id) VALUES(?,?,?,?)").bind(id,name,tokenHash,session.staffId).run();
  if(Number(result.meta?.changes)!==1)return json({success:false,error:"Agent was already provisioned; reload before retrying"},409);
 }else{
  const result=await db.prepare("UPDATE mikrotik_pppoe_agents SET webhook_name=?,token_hash=?,rotated_at=datetime('now') WHERE router_id=? AND token_hash=?").bind(name,tokenHash,id,existing!.token_hash).run();
  if(Number(result.meta?.changes)!==1)return json({success:false,error:"Agent key changed concurrently; reload before retrying"},409);
 }
 await db.prepare("INSERT INTO system_logs(level,category,message,entity_type,entity_id,staff_id) VALUES('warning','security',?,'mikrotik_router',?,?)").bind(operation==="create"?"PPPoE agent key created":"PPPoE agent key rotated",id,session.staffId).run();
 await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'network','mikrotik_router',?,?)").bind(session.staffId,operation==="create"?"mikrotik.pppoe_agent.key_created":"mikrotik.pppoe_agent.key_rotated",String(id),JSON.stringify({webhook_name:name,token_stored_as_hash:true})).run();
 return json({success:true,router_id:id,webhook_name:name,token,warning:"Copy this one-time agent key now. Rotating an existing agent stops its old key until the router script is updated."});
}

/** Outbound HTTPS RouterOS control pull/ACK; independent of telemetry bearer. */
export async function handlePppoeAgentWebhook(request:Request,env:DbEnv,id:number):Promise<Response>{
 if(!Number.isSafeInteger(id)||id<=0)return json({success:false,error:"Invalid router"},400);
 if(request.method!=="GET"&&request.method!=="POST")return json({success:false,error:"Method not allowed"},405);
 const match=(request.headers.get("Authorization")||"").match(/^Bearer ([0-9a-f]{64})$/i);
 if(!match)return json({success:false,error:"Unauthorized"},401);
 const row=await env.DB.prepare("SELECT a.token_hash,ir.id AS telemetry_router_id,ir.mikrotik_router_id AS linked_inventory_router_id FROM mikrotik_pppoe_agents a JOIN network_ingest_routers ir ON ir.id=a.router_id AND ir.is_active=1 WHERE a.router_id=?").bind(id).first<{token_hash:string;telemetry_router_id:number;linked_inventory_router_id:number|null}>();
 if(!row||!safeEqual(await hash(match[1]),row.token_hash))return json({success:false,error:"Unauthorized"},401);
 await env.DB.prepare("UPDATE mikrotik_pppoe_agents SET last_seen_at=datetime('now') WHERE router_id=?").bind(id).run();
 // A CGNAT-only router can check in before exact customer-to-router mapping.
 // Return an empty queue rather than generating RouterOS retries or applying changes.
 if(row.linked_inventory_router_id==null){
  if(request.method==="GET")return json({success:true,commands:[],mapping_required:true,read_only:true});
  return json({success:false,error:"Router/customer mapping is required before acknowledging PPPoE changes."},409);
 }
 if(request.method==="GET")return pullConnectionCommands(env.DB,Number(row.telemetry_router_id));
 if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return json({success:false,error:"JSON required"},415);
 const raw=await request.text();
 if(raw.length>4096)return json({success:false,error:"ACK too large"},413);
 let body:unknown;try{body=JSON.parse(raw);}catch{return json({success:false,error:"Malformed JSON"},400);}
 return acknowledgeConnectionCommand(env.DB,Number(row.telemetry_router_id),body);
}

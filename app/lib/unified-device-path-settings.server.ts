import {endpointUrl} from "./mikrotik-cascade.server";
import type {StaffSession} from "./auth.server";
type Env={DB:D1Database; NMS_CONNECTION_TENANT_ID?:string};
type Path={id:string;priority:number;is_enabled:number;protocol:string;transport_via:string;task_scope:string;config_revision:number;verified_revision:number|null;last_check_status:string;identity_matches:number;endpoint:string|null;endpoint_port:number|null;collector_node_id:string|null;capabilities:string[]};
type Policy={device_id:number;policy_revision:number;unified_enabled:number;failover_mode:"AUTO"|"MANUAL";forced_connection_id:string|null;action_routing_mode:"auto"|"split"|"split_by_capability";monitoring_path_id:string|null;provisioning_path_id:string|null};
const response=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"private, no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const scope="d.id=? AND lower(COALESCE(d.device_type,d.type,'')) IN ('mikrotik','router','olt','switch') AND lower(COALESCE(d.status,''))<>'archived' AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=d.branch_id AND (s.pop_id IS NULL OR s.pop_id=d.pop_id)))";
const protocolNames=["https_rest","api_ssl","binary_api","ssh","telnet","snmp_v1","snmp_v2c","snmp_v3","snmp_traps","outbound_agent","netconf","tr069"];
const transportNames=["direct_public","cf_tunnel","oracle_vpn","lan_collector","router_agent"];
const taskNames=["all","monitoring_only","provisioning_only"];
const readCaps=["identity","pppoe_active","onu_optical"],writeCaps=["pppoe_create","pppoe_set_enabled","switch_port_set","onu_reboot"];
// A current revision by itself is not evidence of a reachable verified device.
// Plain API/Telnet and SNMP never qualify for a provisioning pin without a
// separate protected-path authorization/runtime contract.
const writeProtocols=["https_rest","api_ssl","ssh","netconf","outbound_agent"];
const allowed=(v:unknown,choices:string[]):v is string=>typeof v==="string"&&choices.includes(v);
const validId=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=160&&!/[\u0000-\u001f\u007f]/.test(v);
const plainObject=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
async function boundTenant(env:Env){
 const id=env.NMS_CONNECTION_TENANT_ID;
 if(!id||!/^[a-z0-9][a-z0-9-]{0,62}$/.test(id))return null;
 // Tenant is an authenticated installation binding, never a browser/job field.
 const marker=await env.DB.prepare("SELECT tenant_id FROM nms_connection_tenant WHERE singleton=1 AND tenant_id=?").bind(id).first();
 return marker?id:null;
}
async function snapshot(db:D1Database,tenant:string,deviceId:number){
 const policy=await db.prepare("SELECT device_id,policy_revision,unified_enabled,failover_mode,forced_connection_id,action_routing_mode,monitoring_path_id,provisioning_path_id FROM nms_device_connection_policy WHERE tenant_id=? AND device_id=?").bind(tenant,deviceId).first<Policy>();
 const rows=(await db.prepare("SELECT p.id,p.priority,p.is_enabled,p.protocol,p.transport_via,p.task_scope,p.config_revision,p.verified_revision,p.last_check_status,p.endpoint,p.endpoint_port,p.collector_node_id,CASE WHEN EXISTS(SELECT 1 FROM nms_device_connection_policy b WHERE b.tenant_id=p.tenant_id AND b.device_id=p.device_id AND b.expected_fingerprint IS NOT NULL AND length(trim(b.expected_fingerprint))>0 AND b.expected_fingerprint=p.observed_fingerprint) THEN 1 ELSE 0 END AS identity_matches FROM device_connection_paths p WHERE p.tenant_id=? AND p.device_id=? ORDER BY p.priority LIMIT 65").bind(tenant,deviceId).all<Omit<Path,"capabilities">>()).results;
 const caps=(await db.prepare("SELECT c.path_id,c.capability FROM nms_connection_path_capabilities c JOIN device_connection_paths p ON p.tenant_id=c.tenant_id AND p.device_id=c.device_id AND p.id=c.path_id AND p.config_revision=c.config_revision WHERE c.tenant_id=? AND c.device_id=? AND p.verified_revision=p.config_revision").bind(tenant,deviceId).all<{path_id:string;capability:string}>()).results;
 const paths:Path[]=rows.map(r=>({...r,capabilities:caps.filter(c=>c.path_id===r.id).map(c=>c.capability)}));
 return {policy,paths};
}
export function validateUnifiedPolicy(raw:unknown,policy:Policy,paths:Path[]){
 if(!plainObject(raw)||raw.expected_revision!==policy.policy_revision||paths.length>64)throw Error("REVISION_CONFLICT");
 const mode=raw.connection_mode,routing=raw.action_routing_mode,order=raw.path_order;
 if(!allowed(mode,["auto","manual"])||!allowed(routing,["auto","split","split_by_capability"])||!Array.isArray(order)||order.length!==paths.length||!order.every(validId)||new Set(order).size!==order.length||order.some(id=>!paths.some(p=>p.id===id)))throw Error("INVALID_SETTINGS");
 const pin=raw.pinned_path_id??null,monitor=raw.monitoring_path_id??null,provision=raw.provisioning_path_id??null;
 const find=(id:unknown)=>validId(id)?paths.find(p=>p.id===id&&p.is_enabled===1&&p.verified_revision===p.config_revision&&p.last_check_status==="online"&&p.identity_matches===1):undefined;
 if(mode==="manual"?!find(pin):pin!==null)throw Error("INVALID_PIN");
 if(routing==="split_by_capability"){
  const m=find(monitor),w=find(provision);
  if(!m||!w||m.task_scope==="provisioning_only"||w.task_scope==="monitoring_only"||!m.capabilities.some(c=>readCaps.includes(c))||!w.capabilities.some(c=>writeCaps.includes(c))||!writeProtocols.includes(w.protocol)||(mode==="manual"&&(pin!==monitor||pin!==provision)))throw Error("INVALID_CAPABILITY_PIN");
 }else if(monitor!==null||provision!==null)throw Error("INVALID_CAPABILITY_PIN");
 return {mode:mode.toUpperCase(),routing,order,pin:pin as string|null,monitor:monitor as string|null,provision:provision as string|null};
}
export async function unifiedPathSettings(env:Env,session:StaffSession,deviceId:number,operation:"read"|"initialize"|"add"|"save",input?:unknown):Promise<Response>{
 if(!Number.isSafeInteger(deviceId)||deviceId<=0)return response({success:false,error:"Valid device required"},400);
 const db=env.DB,args=[deviceId,admin(session)?1:0,session.staffId];
 const current=await db.prepare("SELECT d.id,d.mikrotik_router_id FROM network_devices d WHERE "+scope).bind(...args).first();
 if(!current)return response({success:false,error:"Device unavailable"},404);
 let tenant:string|null;
 try{tenant=await boundTenant(env);}catch{return response({success:false,error:"Unified configuration has not been provisioned"},503);}
 if(!tenant)return response({success:false,error:"Unified configuration has not been provisioned"},503);
 const state=await snapshot(db,tenant,deviceId);
 if(operation==="read")return response({success:true,...state,mode:"review_only"});
 // Settings remain a staging-only draft. Never change an active policy through
 // this incomplete adapter, or call existing router commands from this handler.
 if(state.policy?.unified_enabled)return response({success:false,error:"Active unified policy requires the verified runtime"},409);
 const token=crypto.randomUUID();
 const stillScoped="EXISTS(SELECT 1 FROM network_devices d WHERE "+scope+")";
 const guard="EXISTS(SELECT 1 FROM nms_device_connection_policy p WHERE p.tenant_id=? AND p.device_id=? AND p.unified_enabled=0 AND p.last_config_request_id=?)";
 const audit=(action:string,after:unknown)=>db.prepare("INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json) SELECT ?,?,'device',?,? WHERE "+guard).bind(session.staffId,action,String(deviceId),JSON.stringify(after),tenant,deviceId,token);
 if(operation==="initialize"){
  if(state.policy)return response({success:true,...state,mode:"review_only"});
  // Use explicit router inventory linkage and location, never equal integer IDs.
  const initialized=await db.batch([
   db.prepare("INSERT OR IGNORE INTO nms_device_connection_policy(tenant_id,device_id,last_config_request_id) SELECT ?,?,? WHERE "+stillScoped).bind(tenant,deviceId,token,...args),
   db.prepare("INSERT OR IGNORE INTO device_connection_paths(id,tenant_id,device_id,priority,is_enabled,protocol,transport_via,endpoint,credential_source,legacy_router_id,legacy_mode_key) "+
    "SELECT 'legacy:'||m.router_id||':'||m.mode_key,?,d.id,ROW_NUMBER() OVER(ORDER BY m.priority,m.mode_key),0,CASE WHEN m.mode_key='outbound_agent' THEN 'outbound_agent' ELSE 'https_rest' END,CASE m.mode_key WHEN 'direct_rest' THEN 'direct_public' WHEN 'tunnel_rest' THEN 'cf_tunnel' ELSE 'router_agent' END,m.endpoint_url,CASE WHEN m.mode_key='outbound_agent' THEN 'agent' WHEN m.rest_ciphertext IS NOT NULL THEN 'legacy_rest' ELSE 'legacy_router' END,m.router_id,m.mode_key "+
    "FROM network_devices d JOIN erp_mikrotik_routers r ON r.id=d.mikrotik_router_id AND r.is_active=1 AND r.branch_id IS d.branch_id AND r.pop_id IS d.pop_id JOIN mikrotik_router_connection_modes m ON m.router_id=r.id WHERE d.id=? AND lower(COALESCE(d.device_type,d.type,'')) IN ('mikrotik','router') AND (SELECT count(*) FROM network_devices n WHERE n.mikrotik_router_id=r.id)=1 AND "+guard).bind(tenant,deviceId,tenant,deviceId,token),
   audit("connection.policy.initialize",{disabled_import:true})
  ]);
  if(!initialized[0].meta.changes)return response({success:false,error:"Scope or policy changed; reload"},409);
 }else {
  if(!state.policy||!plainObject(input)||input.expected_revision!==state.policy.policy_revision)return response({success:false,error:"Reload current configuration"},409);
  if(operation==="add"){
   const protocol=input.protocol,transport=input.transport_via,task=input.task_scope??"all";
   if(!allowed(protocol,protocolNames)||!allowed(transport,transportNames)||!allowed(task,taskNames)||state.paths.length>=64||state.paths.some(p=>p.priority<1||p.priority>64))return response({success:false,error:"Invalid candidate"},400);
   const direct=transport==="direct_public"||transport==="cf_tunnel",agent=transport==="router_agent";
   if(direct&&protocol!=="https_rest"||agent!==(protocol==="outbound_agent")||(protocol.startsWith("snmp_")&&task==="provisioning_only"))return response({success:false,error:"Incompatible protocol and transport"},400);
   // New candidates are disabled; no secret, arbitrary command, or write grant.
   const endpoint=direct?endpointUrl(input.endpoint):input.endpoint==null||input.endpoint===""?null:typeof input.endpoint==="string"&&/^[A-Za-z0-9.-]{1,253}$/.test(input.endpoint)?input.endpoint:null;
   if(input.endpoint&&!endpoint)return response({success:false,error:"Invalid endpoint"},400);
   const port=input.endpoint_port??null;
   if(port!==null&&(typeof port!=="number"||!Number.isInteger(port)||port<1||port>65535)||agent&&(endpoint!==null||port!==null))return response({success:false,error:"Invalid port"},400);
   if(direct&&endpoint&&port!==null&&Number(new URL(endpoint).port||443)!==port)return response({success:false,error:"Endpoint and port disagree"},400);
   const rank=Math.max(0,...state.paths.map(p=>p.priority))+1;
   if(rank>64)return response({success:false,error:"Reorder candidates before adding"},409);
   if(state.paths.some(p=>p.protocol===protocol&&p.transport_via===transport&&p.endpoint===endpoint&&p.endpoint_port===port&&p.task_scope===task))return response({success:false,error:"Candidate already exists"},409);
   const id=crypto.randomUUID();
   const result=await db.batch([
    db.prepare("UPDATE nms_device_connection_policy SET policy_revision=policy_revision+1,last_config_request_id=? WHERE tenant_id=? AND device_id=? AND policy_revision=? AND unified_enabled=0 AND "+stillScoped).bind(token,tenant,deviceId,input.expected_revision,...args),
    db.prepare("INSERT INTO device_connection_paths(id,tenant_id,device_id,priority,is_enabled,protocol,transport_via,task_scope,endpoint,endpoint_port,credential_source) SELECT ?,?,?,?,0,?,?,?,?,?,'none' WHERE "+guard).bind(id,tenant,deviceId,rank,protocol,transport,task,endpoint,port,tenant,deviceId,token),
    audit("connection.path.add",{id,protocol,transport,task,enabled:false})
   ]);
   if(!result[0].meta.changes)return response({success:false,error:"Scope or policy changed; reload"},409);
  }else{
   let next;try{next=validateUnifiedPolicy(input,state.policy,state.paths);}catch(e){return response({success:false,error:e instanceof Error?e.message:"Invalid policy"},400);}
   const order=JSON.stringify(next.order);
   // Recheck enabled and currently verified pins in the same write transaction.
   // A concurrent verifier can revoke a capability without trusting a stale UI.
   const currentIdentity=" AND p.last_check_status=\'online\' AND nms_device_connection_policy.expected_fingerprint IS NOT NULL AND length(trim(nms_device_connection_policy.expected_fingerprint))>0 AND p.observed_fingerprint=nms_device_connection_policy.expected_fingerprint";
   const pinGuard=" AND (? IS NULL OR EXISTS(SELECT 1 FROM device_connection_paths p WHERE p.tenant_id=nms_device_connection_policy.tenant_id AND p.device_id=nms_device_connection_policy.device_id AND p.id=? AND p.is_enabled=1 AND p.verified_revision=p.config_revision"+currentIdentity+"))";
   const capGuard=(task:string,caps:string)=>" AND (? IS NULL OR EXISTS(SELECT 1 FROM device_connection_paths p JOIN nms_connection_path_capabilities c ON c.tenant_id=p.tenant_id AND c.device_id=p.device_id AND c.path_id=p.id AND c.config_revision=p.config_revision WHERE p.tenant_id=nms_device_connection_policy.tenant_id AND p.device_id=nms_device_connection_policy.device_id AND p.id=? AND p.is_enabled=1 AND p.verified_revision=p.config_revision"+currentIdentity+" AND "+task+" AND c.capability IN ("+caps+")))";
   const monitorGuard=capGuard("p.task_scope<>'provisioning_only'","'identity','pppoe_active','onu_optical'");
   const writeGuard=capGuard("p.task_scope<>'monitoring_only' AND p.protocol IN ('https_rest','api_ssl','ssh','netconf','outbound_agent')","'pppoe_create','pppoe_set_enabled','switch_port_set','onu_reboot'");
   const result=await db.batch([
    db.prepare("UPDATE nms_device_connection_policy SET failover_mode=?,forced_connection_id=?,action_routing_mode=?,monitoring_path_id=?,provisioning_path_id=?,policy_revision=policy_revision+1,last_config_request_id=? WHERE tenant_id=? AND device_id=? AND policy_revision=? AND unified_enabled=0 AND "+stillScoped+" AND (SELECT COUNT(*) FROM device_connection_paths p WHERE p.tenant_id=nms_device_connection_policy.tenant_id AND p.device_id=nms_device_connection_policy.device_id)=? AND NOT EXISTS(SELECT 1 FROM device_connection_paths p WHERE p.tenant_id=nms_device_connection_policy.tenant_id AND p.device_id=nms_device_connection_policy.device_id AND (p.id NOT IN(SELECT value FROM json_each(?)) OR p.priority NOT BETWEEN 1 AND 64))"+pinGuard+monitorGuard+writeGuard).bind(next.mode,next.pin,next.routing,next.monitor,next.provision,token,tenant,deviceId,input.expected_revision,...args,next.order.length,order,next.pin,next.pin,next.monitor,next.monitor,next.provision,next.provision),
    db.prepare("UPDATE device_connection_paths SET priority=priority+100000 WHERE tenant_id=? AND device_id=? AND "+guard).bind(tenant,deviceId,tenant,deviceId,token),
    db.prepare("UPDATE device_connection_paths SET priority=(SELECT CAST(j.key AS INTEGER)+1 FROM json_each(?) j WHERE j.value=device_connection_paths.id) WHERE tenant_id=? AND device_id=? AND "+guard).bind(order,tenant,deviceId,tenant,deviceId,token),
    audit("connection.policy.save",{...next,review_only:true})
   ]);
   if(!result[0].meta.changes)return response({success:false,error:"Scope or policy changed; reload"},409);
  }
 }
 return response({success:true,...await snapshot(db,tenant,deviceId),mode:"review_only"});
}

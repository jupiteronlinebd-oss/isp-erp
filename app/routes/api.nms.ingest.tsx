import type { ActionFunctionArgs } from "react-router";
import { digestHex, safeSecretEqual, type AuthEnv } from "../lib/auth.server";
import { readNmsIngestBody } from "../lib/nms-ingest-body.server.mjs";
import { collectionPermitted, collectionAllowedSql, collectionDeviceSql } from "../lib/collector-policy.server";
import { deliverNmsAlerts, evaluateNmsAlerts } from "../../workers/lib/nms-alerts";
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const validStamp=(v:unknown)=>typeof v==="string"&&Number.isFinite(Date.parse(v));
const key=(v:unknown,max=100)=>typeof v==="string"&&v.trim()?v.trim().slice(0,max):null;

export async function action({request,context}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;if(request.method!=="POST")return json({success:false,error:"Method not allowed"},405);
 const auth=request.headers.get("Authorization")||"",token=auth.startsWith("Bearer ")?auth.slice(7).trim():"";
 if(!/^[0-9a-f]{64}$/i.test(token))return json({success:false,error:"Bearer token required"},401);
 const contentType=request.headers.get("Content-Type")||"";
 if(!/^application\/json(?:\s*;|\s*$)/i.test(contentType))return json({success:false,error:"JSON content type required"},415);
 const lengthHeader=request.headers.get("Content-Length");
 if(lengthHeader!==null&&(!/^\d+$/.test(lengthHeader)||Number(lengthHeader)>1048576))return json({success:false,error:"Payload too large"},413);
 const tokenHash=await digestHex(token),agent=await env.DB.prepare("SELECT id,token_hash,is_active FROM nms_agent_registrations WHERE token_hash=?").bind(tokenHash).first<any>();
 if(!agent||Number(agent.is_active)!==1||!safeSecretEqual(tokenHash,String(agent.token_hash)))return json({success:false,error:"Invalid agent token"},401);
 const parsed=await readNmsIngestBody(request);
 if(!parsed.ok)return json({success:false,error:parsed.reason==="too_large"?"Payload too large":"Malformed JSON"},parsed.reason==="too_large"?413:400);
 const ingestEvent=async(body:any):Promise<Response>=>{
 const eventId=key(body?.event_id,160),type=key(body?.event_type,30),stamp=body?.timestamp,deviceId=Number(body?.device_id);
 if(!eventId||!validStamp(stamp)||!Number.isSafeInteger(deviceId)||deviceId<1||!["heartbeat","inventory","metric","onu_snapshot","pppoe_snapshot","alert"].includes(type||""))return json({success:false,error:"Invalid event envelope"},400);
 const mapped=await env.DB.prepare("SELECT 1 FROM nms_agent_device_map WHERE agent_id=? AND device_id=?").bind(agent.id,deviceId).first();if(!mapped)return json({success:false,error:"Device is not assigned to this agent"},403);
 const payloadHash=await digestHex(JSON.stringify(body));
 const findEvent = () => env.DB.prepare(
   "SELECT agent_id, payload_hash FROM nms_ingest_events WHERE event_id=?"
 ).bind(eventId).first<{agent_id: number; payload_hash: string}>();
 // Receipt identifies the committed event envelope, not every submitted row,
 // downstream alerts, another destination, or long-term retention.
 const receipt = {version:1,scope:"event_commit",event_id:eventId,device_id:deviceId,payload_hash:payloadHash};
 const existingEvent = await findEvent();
 const replayResponse = (event: NonNullable<typeof existingEvent>) =>
   event.agent_id === Number(agent.id) && event.payload_hash === payloadHash
     ? json({success:true,duplicate:true,receipt})
     : json({success:false,error:"Event ID conflict"},409);
 if (existingEvent) return replayResponse(existingEvent);
 // Keep uncommitted samples in the collector spool while collection is paused.
 if(!await collectionPermitted(env.DB,[["collector",agent.id],["device",deviceId]]))
   return json({success:false,paused:true,error:"Collection is paused; retain this event for retry"},503);
 const metrics=Array.isArray(body.metrics)?body.metrics.slice(0,120):[];
 // Fence admission inside the same transaction as all observations. On denial
 // the scalar SELECT yields NULL, violating the existing NOT NULL payload_hash
 // constraint and rolling back the entire batch. A zero-row INSERT would not
 // abort the later observation writes. No schema or legacy receipt change.
 const admission = `EXISTS(SELECT 1 FROM nms_agent_registrations a
   JOIN nms_agent_device_map m ON m.agent_id=a.id
   WHERE a.id=? AND a.token_hash=? AND a.is_active=1 AND m.device_id=?)
   AND ${collectionAllowedSql("collector","?")} AND ${collectionDeviceSql("device","?")}`;
 const statements: D1PreparedStatement[] = [env.DB.prepare(
   `INSERT INTO nms_ingest_events(event_id,agent_id,event_type,source_timestamp,payload_hash) VALUES(?,?,?,?,(SELECT ? WHERE ${admission}))`
 ).bind(eventId,agent.id,type,stamp,payloadHash,agent.id,tokenHash,deviceId,agent.id,deviceId)];
 // Preserve source attribution across an overlapping primary/backup poll. Only
 // an observation actually written by this transaction can drive its alerts.
 const metricAlertCandidates:{statement:number;metric:any}[]=[];
 for(const item of metrics){const kind=key(item?.entity_kind,20),entity=key(item?.entity_key,120),metric=key(item?.metric_key,80),value=item?.value==null?null:Number(item.value),txt=key(item?.text,500);if(!kind||!entity||!metric||!["device","interface","vlan","pon","onu"].includes(kind)||(value!==null&&!Number.isFinite(value)))continue;metricAlertCandidates.push({statement:statements.length,metric:{device_id:deviceId,entity_kind:kind,entity_key:entity,metric_key:metric,metric_value:value,metric_text:txt}});statements.push(env.DB.prepare("INSERT INTO nms_metric_samples(device_id,entity_kind,entity_key,metric_key,metric_value,metric_text,source_timestamp,agent_id) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(device_id,entity_kind,entity_key,metric_key,source_timestamp) DO UPDATE SET metric_value=excluded.metric_value,metric_text=excluded.metric_text,received_at=datetime('now') WHERE nms_metric_samples.agent_id=excluded.agent_id").bind(deviceId,kind,entity,metric,value,txt,stamp,agent.id));}
 const interfaces=Array.isArray(body.interfaces)?body.interfaces.slice(0,256):[];const sampleMs=Date.parse(String(stamp)),currentStamp=new Date(sampleMs).toISOString();
 const interfaceAlertMetrics:{statement:number;metric:any}[]=[],onuUpdates:{statement:number;onu:any}[]=[];
 for(const item of interfaces){const index=Number(item?.if_index),name=key(item?.if_name,120),descr=key(item?.if_descr,240),inOctets=item?.rx_octets==null?null:Number(item.rx_octets),outOctets=item?.tx_octets==null?null:Number(item.tx_octets),oper=item?.oper_status==null?null:Number(item.oper_status),typeValue=item?.if_type==null?null:Number(item.if_type);if(!Number.isSafeInteger(index)||index<1||!name||(inOctets!==null&&(!Number.isFinite(inOctets)||inOctets<0))||(outOctets!==null&&(!Number.isFinite(outOctets)||outOctets<0))||(oper!==null&&(!Number.isInteger(oper)||oper<1||oper>7))||(typeValue!==null&&(!Number.isInteger(typeValue)||typeValue<1)))continue;
  const prior=await env.DB.prepare("SELECT if_name,if_type,last_in_octets,last_out_octets,last_sample_at FROM nms_discovered_interfaces WHERE device_id=? AND if_index=?").bind(deviceId,index).first<any>(),priorMs=prior?.last_sample_at?Date.parse(String(prior.last_sample_at)):NaN,elapsed=(sampleMs-priorMs)/1000;
  // A reused ifIndex or changed interface identity must establish a fresh baseline.
  // Fence the exact baseline read as well as its timestamp against concurrent collectors.
  if(prior&&prior.if_name===name&&(prior.if_type??null)===typeValue&&elapsed>=1&&elapsed<=3600){const rates:[string,number|null][]=[["rx_bps",inOctets!==null&&prior.last_in_octets!=null&&inOctets>=Number(prior.last_in_octets)?(inOctets-Number(prior.last_in_octets))*8/elapsed:null],["tx_bps",outOctets!==null&&prior.last_out_octets!=null&&outOctets>=Number(prior.last_out_octets)?(outOctets-Number(prior.last_out_octets))*8/elapsed:null]];for(const [metric,value] of rates)if(value!==null&&Number.isFinite(value))statements.push(env.DB.prepare("INSERT INTO nms_metric_samples(device_id,entity_kind,entity_key,metric_key,metric_value,source_timestamp,agent_id) SELECT ?,'interface',?,?,?,?,? WHERE EXISTS(SELECT 1 FROM nms_discovered_interfaces WHERE device_id=? AND if_index=? AND last_sample_at=? AND if_name=? AND if_type IS ? AND last_in_octets IS ? AND last_out_octets IS ?) ON CONFLICT(device_id,entity_kind,entity_key,metric_key,source_timestamp) DO NOTHING").bind(deviceId,name,metric,value,stamp,agent.id,deviceId,index,prior.last_sample_at,prior.if_name,prior.if_type??null,prior.last_in_octets??null,prior.last_out_octets??null));}
  if(oper!==null){statements.push(env.DB.prepare("INSERT INTO nms_metric_samples(device_id,entity_kind,entity_key,metric_key,metric_value,source_timestamp,agent_id) VALUES(?,'interface',?,'oper_status',?,?,?) ON CONFLICT(device_id,entity_kind,entity_key,metric_key,source_timestamp) DO NOTHING").bind(deviceId,name,oper,stamp,agent.id));}
  // Historical readings may be retained, but must not roll back the current counter baseline.
  if(oper!==null)interfaceAlertMetrics.push({statement:statements.length,metric:{device_id:deviceId,entity_kind:"interface",entity_key:name,metric_key:"oper_status",metric_value:oper}});
  statements.push(env.DB.prepare("INSERT INTO nms_discovered_interfaces(device_id,if_index,if_name,if_descr,if_type,oper_status,last_in_octets,last_out_octets,last_sample_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,datetime('now')) ON CONFLICT(device_id,if_index) DO UPDATE SET if_name=excluded.if_name,if_descr=excluded.if_descr,if_type=excluded.if_type,oper_status=excluded.oper_status,last_in_octets=excluded.last_in_octets,last_out_octets=excluded.last_out_octets,last_sample_at=excluded.last_sample_at,updated_at=datetime('now') WHERE julianday(nms_discovered_interfaces.last_sample_at) IS NULL OR julianday(excluded.last_sample_at)>julianday(nms_discovered_interfaces.last_sample_at)").bind(deviceId,index,name,descr,typeValue,oper,inOctets,outOctets,currentStamp));
 }
 const onus=Array.isArray(body.onus)?body.onus.slice(0,512):[];
 for(const onu of onus){
  const pon=key(onu?.pon_port_key,80),onuKey=key(onu?.onu_key,120),status=key(onu?.status,20);
  if(!pon||!onuKey||!["online","offline","los","unknown"].includes(status||""))continue;
  const rx=onu.rx_power_dbm==null?null:Number(onu.rx_power_dbm),tx=onu.tx_power_dbm==null?null:Number(onu.tx_power_dbm),distance=onu.distance_m==null?null:Number(onu.distance_m);
  if((rx!==null&&!Number.isFinite(rx))||(tx!==null&&!Number.isFinite(tx))||(distance!==null&&(!Number.isFinite(distance)||distance<0)))continue;
  const values={serial_number:key(onu.serial_number,120),learned_mac:key(onu.learned_mac,32)?.toUpperCase()||null,status,rx_power_dbm:rx,tx_power_dbm:tx,client_code:key(onu.client_code,100),user_name:key(onu.user_name,120),client_name:key(onu.client_name,160),client_mac_address:key(onu.client_mac_address,32)?.toUpperCase()||null,ip_address:key(onu.ip_address,64),olt_port:key(onu.olt_port,120),last_deregister_time:key(onu.last_deregister_time,80),distance_m:distance,last_deregister_reason:key(onu.last_deregister_reason,240),description:key(onu.description,240),olt_label:key(onu.olt_label,160)};
  // Capture the actual previous row inside the atomic batch, not a pre-batch read
  // that can become stale if a second collector commits first.
  statements.push(env.DB.prepare("INSERT INTO nms_olt_onu_previous_snapshots(onu_id,snapshot_at,snapshot_json) SELECT id,?,json_object('serial_number',serial_number,'learned_mac',learned_mac,'status',status,'rx_power_dbm',rx_power_dbm,'tx_power_dbm',tx_power_dbm,'client_code',client_code,'user_name',user_name,'client_name',client_name,'client_mac_address',client_mac_address,'ip_address',ip_address,'olt_port',olt_port,'last_deregister_time',last_deregister_time,'distance_m',distance_m,'last_deregister_reason',last_deregister_reason,'description',description,'olt_label',olt_label,'last_seen_at',last_seen_at,'pon_port_key',pon_port_key,'onu_key',onu_key,'synced_at',last_seen_at) FROM nms_olt_onus WHERE olt_device_id=? AND pon_port_key=? AND onu_key=? AND (last_seen_at IS NULL OR julianday(last_seen_at) IS NULL OR julianday(?)>julianday(last_seen_at)) ON CONFLICT(onu_id) DO UPDATE SET snapshot_at=excluded.snapshot_at,snapshot_json=excluded.snapshot_json").bind(currentStamp,deviceId,pon,onuKey,currentStamp));
  onuUpdates.push({statement:statements.length,onu});
  statements.push(env.DB.prepare("INSERT INTO nms_olt_onus(olt_device_id,pon_port_key,onu_key,serial_number,learned_mac,status,rx_power_dbm,tx_power_dbm,last_seen_at,client_code,user_name,client_name,client_mac_address,ip_address,olt_port,last_deregister_time,distance_m,last_deregister_reason,description,olt_label) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(olt_device_id,pon_port_key,onu_key) DO UPDATE SET serial_number=COALESCE(excluded.serial_number,nms_olt_onus.serial_number),learned_mac=COALESCE(excluded.learned_mac,nms_olt_onus.learned_mac),status=excluded.status,rx_power_dbm=excluded.rx_power_dbm,tx_power_dbm=excluded.tx_power_dbm,last_seen_at=excluded.last_seen_at,client_code=COALESCE(excluded.client_code,nms_olt_onus.client_code),user_name=COALESCE(excluded.user_name,nms_olt_onus.user_name),client_name=COALESCE(excluded.client_name,nms_olt_onus.client_name),client_mac_address=COALESCE(excluded.client_mac_address,nms_olt_onus.client_mac_address),ip_address=COALESCE(excluded.ip_address,nms_olt_onus.ip_address),olt_port=COALESCE(excluded.olt_port,nms_olt_onus.olt_port),last_deregister_time=COALESCE(excluded.last_deregister_time,nms_olt_onus.last_deregister_time),distance_m=COALESCE(excluded.distance_m,nms_olt_onus.distance_m),last_deregister_reason=COALESCE(excluded.last_deregister_reason,nms_olt_onus.last_deregister_reason),description=COALESCE(excluded.description,nms_olt_onus.description),olt_label=COALESCE(excluded.olt_label,nms_olt_onus.olt_label) WHERE nms_olt_onus.last_seen_at IS NULL OR julianday(nms_olt_onus.last_seen_at) IS NULL OR julianday(excluded.last_seen_at)>julianday(nms_olt_onus.last_seen_at)").bind(deviceId,pon,onuKey,values.serial_number,values.learned_mac,status,rx,tx,currentStamp,values.client_code,values.user_name,values.client_name,values.client_mac_address,values.ip_address,values.olt_port,values.last_deregister_time,distance,values.last_deregister_reason,values.description,values.olt_label));
 }
 // Liveness is evidence of an authorized committed event, not of subsequent
 // alert or mapping processing. Commit it with the receipt and observations.
 const acceptedMetrics=statements.length-1;
 statements.push(env.DB.prepare("UPDATE nms_agent_registrations SET last_seen_at=datetime('now'),last_error=NULL WHERE id=? AND token_hash=? AND is_active=1").bind(agent.id,tokenHash));
 let committed:{meta?:{changes?:number}}[]=[];
 try {
   // Commit the receipt and its observations together so failed writes can be retried.
   committed=await env.DB.batch(statements);
 } catch {
   const committedEvent = await findEvent().catch(() => null);
   if (committedEvent) return replayResponse(committedEvent);
   return json({success:false,error:"Could not store observations"},503);
 }
 // Only rows that actually advanced may drive snapshot-derived alerts or mappings.
 const advancedOnus=onuUpdates.filter(item=>(committed?.[item.statement]?.meta?.changes||0)>0).map(item=>item.onu);
 const advancedInterfaces=interfaceAlertMetrics.filter(item=>(committed?.[item.statement]?.meta?.changes||0)>0).map(item=>item.metric);
 // Correlate only an unambiguous active PPPoE caller-id MAC match. A manually
 // confirmed mapping is never overwritten by automatic discovery.
 // A committed receipt acknowledges observations only. Report incomplete derived
 // processing separately; exact receipt replay must not repeat side effects.
 const postCommitWarnings=new Set<string>();
 const warnPostCommit=(code:string)=>{if(!postCommitWarnings.has(code)){postCommitWarnings.add(code);console.warn("NMS post-commit processing incomplete",code);}};
 for(const onu of advancedOnus){
  const mac=key(onu?.learned_mac,32)?.toUpperCase().replace(/[:\-\s]/g,"");if(!mac||!/^[0-9A-F]{12}$/.test(mac))continue;
  const onuKey=key(onu?.onu_key,120),pon=key(onu?.pon_port_key,80);if(!onuKey||!pon)continue;
  // Recheck the live session, router/device assignment, location, MAC ambiguity
  // and current ONU in the same SQL statement as the mapping write.
  try{
   await env.DB.prepare("INSERT INTO nms_onu_pppoe_mappings(onu_id,customer_id,pppoe_username,caller_id_mac,confidence,last_confirmed_at) SELECT o.id,s.customer_id,s.pppoe_username,upper(coalesce(s.caller_id,'')),'auto_mac',datetime('now') FROM nms_olt_onus o JOIN network_devices nd ON nd.id=o.olt_device_id JOIN network_pppoe_sessions s ON s.status='active' AND s.customer_id IS NOT NULL JOIN network_ingest_routers ir ON ir.id=s.router_id AND ir.is_active=1 JOIN erp_mikrotik_routers mr ON mr.id=ir.mikrotik_router_id AND mr.is_active=1 AND nd.branch_id IS mr.branch_id AND nd.pop_id IS mr.pop_id WHERE o.olt_device_id=? AND o.pon_port_key=? AND o.onu_key=? AND o.last_seen_at=? AND replace(replace(replace(upper(trim(o.learned_mac)),':',''),'-',''),' ','')=? AND (EXISTS(SELECT 1 FROM network_device_router_links l WHERE l.device_id=nd.id AND l.router_id=mr.id AND l.removed_at IS NULL) OR EXISTS(SELECT 1 FROM network_ingest_device_map dm WHERE dm.device_id=nd.id AND dm.router_id=ir.id)) AND replace(replace(replace(upper(trim(s.caller_id)),':',''),'-',''),' ','')=? AND NOT EXISTS(SELECT 1 FROM network_pppoe_sessions other WHERE other.status='active' AND other.customer_id IS NOT NULL AND other.customer_id<>s.customer_id AND replace(replace(replace(upper(trim(other.caller_id)),':',''),'-',''),' ','')=?) ORDER BY s.last_seen_at DESC LIMIT 1 ON CONFLICT(onu_id) DO UPDATE SET customer_id=excluded.customer_id,pppoe_username=excluded.pppoe_username,caller_id_mac=excluded.caller_id_mac,confidence='auto_mac',last_confirmed_at=datetime('now'),router_bridge_interface=CASE WHEN customer_id=excluded.customer_id AND pppoe_username=excluded.pppoe_username THEN router_bridge_interface END,router_vlan_id=CASE WHEN customer_id=excluded.customer_id AND pppoe_username=excluded.pppoe_username THEN router_vlan_id END WHERE nms_onu_pppoe_mappings.confidence<>'manual' AND nms_onu_pppoe_mappings.confidence<>'unlinked'").bind(deviceId,pon,onuKey,currentStamp,mac,mac,mac).run();
  }catch{warnPostCommit("onu_mapping_unavailable");}
 }
 // Multiple writes to the same stored key can succeed in one batch, but only
 // the final committed value (including an explicit null) represents that sample.
 const committedMetrics=new Map<string,(typeof metricAlertCandidates)[number]['metric']>();
 for(const item of metricAlertCandidates){if((committed?.[item.statement]?.meta?.changes||0)>0){const m=item.metric,k=JSON.stringify([m.entity_kind,m.entity_key,m.metric_key]);committedMetrics.delete(k);committedMetrics.set(k,m);}}
 const cleanMetrics=[...committedMetrics.values()].filter(m=>m.metric_value!==null).concat(advancedInterfaces);
 const cleanOnus:any[]=[];
 for(const onu of advancedOnus){
  const pon=key(onu?.pon_port_key,80),onuKey=key(onu?.onu_key,120);if(!pon||!onuKey)continue;
  try{
   const found=await env.DB.prepare("SELECT id,olt_device_id,pon_port_key,onu_key,status,rx_power_dbm FROM nms_olt_onus WHERE olt_device_id=? AND pon_port_key=? AND onu_key=? AND last_seen_at=?").bind(deviceId,pon,onuKey,currentStamp).first<any>();
   if(found)cleanOnus.push(found);
  }catch{warnPostCommit("onu_alert_read_unavailable");}
 }
 try{await evaluateNmsAlerts(env.DB,deviceId,cleanMetrics,cleanOnus);}
 catch{warnPostCommit("alert_evaluation_unavailable");}
 const ctx=(context as any).cloudflare?.ctx;
 if(ctx?.waitUntil){
  try{ctx.waitUntil(deliverNmsAlerts(env.DB,15).catch(()=>console.warn("NMS alert delivery unavailable")));}
  catch{warnPostCommit("alert_delivery_schedule_unavailable");}
 }
 // The optional support migration and incident queue must not invalidate an accepted collector receipt.
 if(advancedOnus.length){
  const analysis=import("../lib/smart-noc.server").then(({processOpticalSupport})=>processOpticalSupport(env,deviceId)).catch(()=>console.warn("Support optical analysis unavailable"));
  if(context.cloudflare.ctx)context.cloudflare.ctx.waitUntil(analysis);else await analysis;
 }
 return json({success:true,accepted_metrics:acceptedMetrics,receipt,...(postCommitWarnings.size?{post_commit_warnings:[...postCommitWarnings]}:{})});
 };
 const body:any=parsed.body;
 if(body && typeof body==="object" && !Array.isArray(body) && Object.hasOwn(body,"events")){
   // A batch reduces HTTP/auth overhead; each event retains its own atomic
   // receipt. Partial success never authorizes discarding uncommitted events.
   if(Object.keys(body).some(k=>k!=="events") || !Array.isArray(body.events) ||
      body.events.length<1 || body.events.length>16 ||
      body.events.some((event:any)=>!event || typeof event!=="object" || Array.isArray(event) || Object.hasOwn(event,"events")))
     return json({success:false,error:"Batch requires 1 to 16 event objects"},400);
   // The batch shares the single-event observation budget. Sixteen envelopes
   // must not multiply the bounded per-request DB work by sixteen.
   for(const [field,limit] of [["metrics",120],["interfaces",256],["onus",512]] as const){
     const count=body.events.reduce((total:number,event:any)=>total+(Array.isArray(event[field])?event[field].length:0),0);
     if(count>limit)return json({success:false,error:`Batch exceeds the total ${field} limit of ${limit}`},413);
   }
   const results:{index:number;status:number;result:Record<string,unknown>}[]=[];
   for(const [index,event] of body.events.entries()){
     let response:Response;
     try{response=await ingestEvent(event);}
     catch{response=json({success:false,error:"Observation processing unavailable; retain this event for retry"},503);}
     results.push({index,status:response.status,result:await response.json() as Record<string,unknown>});
   }
   const accepted=results.filter(row=>row.status===200 && row.result.success===true && row.result.receipt).length;
   return json({success:accepted===results.length,batch:true,accepted_events:accepted,results},accepted===results.length?200:207);
 }
 return ingestEvent(body);
}


type AlertMetric={device_id:number;entity_kind:string;entity_key:string;metric_key:string;metric_value:number|null;metric_text?:string|null};
type AlertOnu={id:number;olt_device_id:number;pon_port_key:string;onu_key:string;status:string;rx_power_dbm:number|null};
const powerText=(v:number|null)=>v==null?"unknown":`${v.toFixed(2)} dBm`;
export async function evaluateNmsAlerts(db:D1Database,deviceId:number,metrics:AlertMetric[],onus:AlertOnu[]):Promise<void>{
 const device=await db.prepare("SELECT branch_id,pop_id,name FROM network_devices WHERE id=?").bind(deviceId).first<any>();if(!device)return;
 const rules=(await db.prepare("SELECT id,rule_type,threshold,branch_id,pop_id FROM nms_alert_rules WHERE is_enabled=1 AND (branch_id IS NULL OR branch_id=?) AND (pop_id IS NULL OR pop_id=?)").bind(device.branch_id,device.pop_id).all<any>()).results||[];
 for(const metric of metrics){if(metric.entity_kind==="interface"&&metric.metric_key==="oper_status"){const message=`${device.name}: port ${metric.entity_key} is down.`;for(const rule of rules.filter((r:any)=>r.rule_type==="device_down")){if(Number(metric.metric_value)!==1)await upsert(db,rule.id,deviceId,null,null,"critical",message,"interface",metric.entity_key);else await db.prepare("UPDATE nms_alert_events SET resolved_at=datetime('now') WHERE rule_id=? AND device_id=? AND entity_kind='interface' AND entity_key=? AND resolved_at IS NULL").bind(rule.id,deviceId,metric.entity_key).run();}}
  if(metric.metric_key!=="temperature_c")continue;for(const rule of rules.filter((r:any)=>r.rule_type==="high_temperature")){if(rule.threshold==null||Number(metric.metric_value)>=Number(rule.threshold))await upsert(db,rule.id,deviceId,null,null,"critical",`${device.name}: temperature ${metric.metric_value} °C`);else await db.prepare("UPDATE nms_alert_events SET resolved_at=datetime('now') WHERE rule_id=? AND device_id=? AND entity_kind IS NULL AND resolved_at IS NULL").bind(rule.id,deviceId).run();}}
 for(const onu of onus){for(const rule of rules.filter((r:any)=>r.rule_type==="onu_power")){if(onu.status!=="online"||(onu.rx_power_dbm!=null&&rule.threshold!=null&&Number(onu.rx_power_dbm)<=Number(rule.threshold)))await upsert(db,rule.id,deviceId,onu.id,null,onu.status==="online"?"warning":"critical",`${device.name} PON ${onu.pon_port_key} ONU ${onu.onu_key}: ${onu.status}, Rx ${powerText(onu.rx_power_dbm)}`);else await db.prepare("UPDATE nms_alert_events SET resolved_at=datetime('now') WHERE rule_id=? AND onu_id=? AND resolved_at IS NULL").bind(rule.id,onu.id).run();}
  const path=await db.prepare("SELECT p.leaf_splitter_id,s.name splitter_name FROM nms_onu_paths p JOIN nms_splitters s ON s.id=p.leaf_splitter_id WHERE p.onu_id=?").bind(onu.id).first<any>();if(!path)continue;
  const groupRule=rules.find((r:any)=>r.rule_type==="group_power_drop");if(!groupRule)continue;
  const ancestors=await db.prepare("WITH RECURSIVE chain(id,parent_splitter_id,name) AS (SELECT id,parent_splitter_id,name FROM nms_splitters WHERE id=? UNION ALL SELECT s.id,s.parent_splitter_id,s.name FROM nms_splitters s JOIN chain c ON c.parent_splitter_id=s.id) SELECT id,name FROM chain").bind(path.leaf_splitter_id).all<any>();
  for(const ancestor of ancestors.results||[]){const group=await db.prepare("WITH RECURSIVE subtree(id) AS (SELECT ? UNION ALL SELECT s.id FROM nms_splitters s JOIN subtree p ON s.parent_splitter_id=p.id) SELECT COUNT(*) total,SUM(CASE WHEN o.status<>'online' OR o.rx_power_dbm IS NULL OR o.rx_power_dbm<=COALESCE(?, -27) OR o.last_seen_at<datetime('now','-5 minutes') THEN 1 ELSE 0 END) impaired FROM nms_onu_paths p JOIN subtree t ON t.id=p.leaf_splitter_id JOIN nms_olt_onus o ON o.id=p.onu_id").bind(ancestor.id,groupRule.threshold).first<any>();const total=Number(group?.total||0),impaired=Number(group?.impaired||0);if(total>=2&&impaired===total)await upsert(db,groupRule.id,deviceId,null,Number(ancestor.id),"critical",`${ancestor.name}: all ${total} mapped ONUs are offline or have weak optical power; check feeder fiber/splitter.`);else await db.prepare("UPDATE nms_alert_events SET resolved_at=datetime('now') WHERE rule_id=? AND splitter_id=? AND resolved_at IS NULL").bind(groupRule.id,ancestor.id).run();}
 }

  // Reuse existing alert rules/events. Only committed ONU observations trigger
  // evaluation; stale or absent telemetry is not evidence of a fiber cut.
  await evaluatePonLos(db,deviceId,onus.map(onu=>onu.pon_port_key));
}
export async function evaluatePonLos(db:D1Database,deviceId:number,ports:string[]):Promise<void>{
 const keys=[...new Set(ports.filter(p=>typeof p==="string"&&p.length>0&&p.length<=80))];
 if(!keys.length)return;
 const encoded=JSON.stringify(keys);
 const fresh="julianday(o.last_seen_at) BETWEEN julianday('now','-3 minutes') AND julianday('now')";
 await db.batch([
  db.prepare(`INSERT INTO nms_alert_events(rule_id,device_id,entity_kind,entity_key,severity,message,delivery_status)
    SELECT r.id,d.id,'pon',o.pon_port_key,'critical',
      COALESCE(d.name,'OLT') || ': PON ' || o.pon_port_key || ': multiple recent LOS reports; suspected fiber outage.','pending'
    FROM nms_olt_onus o JOIN network_devices d ON d.id=o.olt_device_id
    JOIN nms_alert_rules r ON r.is_enabled=1 AND r.rule_type='group_power_drop'
      AND (r.branch_id IS NULL OR r.branch_id=d.branch_id) AND (r.pop_id IS NULL OR r.pop_id=d.pop_id)
    WHERE o.olt_device_id=? AND o.pon_port_key IN (SELECT value FROM json_each(?))
      AND o.status='los' AND ${fresh}
      AND NOT EXISTS(SELECT 1 FROM nms_alert_events e WHERE e.rule_id=r.id AND e.device_id=d.id
        AND e.entity_kind='pon' AND e.entity_key=o.pon_port_key AND e.resolved_at IS NULL)
    GROUP BY r.id,d.id,o.pon_port_key HAVING COUNT(DISTINCT o.onu_key)>=2`).bind(deviceId,encoded),
  // Resolve only when all known ONUs on this PON are freshly online.
  // Missing, unknown or stale observations cannot establish recovery.
  db.prepare(`UPDATE nms_alert_events SET resolved_at=datetime('now')
    WHERE device_id=? AND entity_kind='pon' AND entity_key IN (SELECT value FROM json_each(?))
      AND resolved_at IS NULL AND rule_id IN (SELECT id FROM nms_alert_rules WHERE rule_type='group_power_drop')
      AND EXISTS(SELECT 1 FROM nms_olt_onus o WHERE o.olt_device_id=nms_alert_events.device_id
        AND o.pon_port_key=nms_alert_events.entity_key AND o.status='online' AND ${fresh})
      AND NOT EXISTS(SELECT 1 FROM nms_olt_onus o WHERE o.olt_device_id=nms_alert_events.device_id
        AND o.pon_port_key=nms_alert_events.entity_key AND (o.status<>'online' OR COALESCE(julianday(o.last_seen_at),0)
          NOT BETWEEN julianday('now','-3 minutes') AND julianday('now')))`).bind(deviceId,encoded)
 ]);
}
async function upsert(db:D1Database,ruleId:number,deviceId:number,onuId:number|null,splitterId:number|null,severity:string,message:string,entityKind:string|null=null,entityKey:string|null=null){
 // Single SQL statement avoids a read-then-insert race between collectors.
 await db.prepare(`INSERT INTO nms_alert_events(rule_id,device_id,onu_id,splitter_id,entity_kind,entity_key,severity,message,delivery_status)
   SELECT ?,?,?,?,?,?,?,?,'pending' WHERE NOT EXISTS(SELECT 1 FROM nms_alert_events WHERE rule_id=? AND device_id=?
     AND COALESCE(onu_id,0)=COALESCE(?,0) AND COALESCE(splitter_id,0)=COALESCE(?,0)
     AND COALESCE(entity_kind,'')=COALESCE(?,'') AND COALESCE(entity_key,'')=COALESCE(?,'') AND resolved_at IS NULL)`)
   .bind(ruleId,deviceId,onuId,splitterId,entityKind,entityKey,severity,message,ruleId,deviceId,onuId,splitterId,entityKind,entityKey).run();
}

export async function deliverNmsAlerts(db:D1Database,limit=15):Promise<void>{
 const rows=(await db.prepare("SELECT e.id,e.message,e.severity,r.webhook_url,r.webhook_kind FROM nms_alert_events e JOIN nms_alert_rules r ON r.id=e.rule_id WHERE e.delivery_status='pending' AND r.is_enabled=1 AND r.webhook_url IS NOT NULL ORDER BY e.detected_at LIMIT ?").bind(limit).all<any>()).results||[];
 for(const row of rows){try{const url=new URL(String(row.webhook_url));const host=url.hostname.toLowerCase();if(url.protocol!=="https:"||host==="localhost"||host.endsWith(".local")||host==="::1"||/^127\.|^10\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\./.test(host))throw new Error("Webhook URL is not an allowed public HTTPS address");const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({source:"JOS ERP NMS",severity:row.severity,message:row.message,alert_id:row.id})});if(!response.ok)throw new Error(`Webhook returned ${response.status}`);await db.prepare("UPDATE nms_alert_events SET delivery_status='sent' WHERE id=?").bind(row.id).run();}catch(error){await db.prepare("UPDATE nms_alert_events SET delivery_status='failed' WHERE id=?").bind(row.id).run();console.error("NMS webhook delivery failed",{alertId:row.id,error:error instanceof Error?error.message:String(error)});}}
}
export async function detectNmsDeviceOutages(db:D1Database):Promise<void>{
 const rules=(await db.prepare("SELECT id,threshold,branch_id,pop_id FROM nms_alert_rules WHERE is_enabled=1 AND rule_type='device_down'").all<any>()).results||[];if(!rules.length)return;
 const agents=(await db.prepare("SELECT a.id agent_id,a.router_device_id,d.name,d.branch_id,d.pop_id,a.last_seen_at FROM nms_agent_registrations a JOIN network_devices d ON d.id=a.router_device_id WHERE a.is_active=1 AND a.agent_name='jos-erp-telemetry-heartbeat'").all<any>()).results||[];
 for(const agent of agents){const rule=rules.find((r:any)=>(r.branch_id==null||Number(r.branch_id)===Number(agent.branch_id))&&(r.pop_id==null||Number(r.pop_id)===Number(agent.pop_id)));if(!rule)continue;const minutes=Math.min(60,Math.max(1,Number(rule.threshold)||3)),last=agent.last_seen_at?Date.parse(String(agent.last_seen_at)):0;if(last&&Date.now()-last<=minutes*60_000)continue;await upsert(db,rule.id,Number(agent.router_device_id),null,null,"critical",`${agent.name}: telemetry agent has not checked in for over ${minutes} minutes.`);}
 const fresh=(await db.prepare("SELECT a.router_device_id FROM nms_agent_registrations a WHERE a.is_active=1 AND a.agent_name='jos-erp-telemetry-heartbeat' AND a.last_seen_at>=datetime('now','-3 minutes')").all<any>()).results||[];for(const agent of fresh)await db.prepare("UPDATE nms_alert_events SET resolved_at=datetime('now') WHERE device_id=? AND entity_kind IS NULL AND message LIKE '%telemetry agent has not checked in%' AND resolved_at IS NULL AND rule_id IN (SELECT id FROM nms_alert_rules WHERE rule_type='device_down')").bind(agent.router_device_id).run();
 const targetDevices=(await db.prepare("SELECT DISTINCT d.id,d.name,d.branch_id,d.pop_id,COALESCE(i.last_sample_at,'') last_sample_at FROM network_devices d JOIN nms_device_settings s ON s.device_id=d.id JOIN nms_agent_device_map m ON m.device_id=d.id JOIN nms_agent_registrations a ON a.id=m.agent_id AND a.is_active=1 AND a.agent_name='jos-erp-telemetry-heartbeat' LEFT JOIN (SELECT device_id,MAX(last_sample_at) last_sample_at FROM nms_discovered_interfaces GROUP BY device_id) i ON i.device_id=d.id WHERE s.connection_mode='outbound_agent' AND s.polling_enabled=1 AND s.snmp_credential_ciphertext IS NOT NULL").all<any>()).results||[];
 for(const device of targetDevices){const rule=rules.find((r:any)=>(r.branch_id==null||Number(r.branch_id)===Number(device.branch_id))&&(r.pop_id==null||Number(r.pop_id)===Number(device.pop_id)));if(!rule)continue;const minutes=Math.min(60,Math.max(1,Number(rule.threshold)||3)),stale=!device.last_sample_at||Date.parse(String(device.last_sample_at))<Date.now()-minutes*60_000,message=`${device.name}: assigned SNMP telemetry has not reported in over ${minutes} minutes.`;if(stale){await upsert(db,rule.id,Number(device.id),null,null,"critical",message);}else await db.prepare("UPDATE nms_alert_events SET resolved_at=datetime('now') WHERE rule_id=? AND device_id=? AND entity_kind IS NULL AND message LIKE '%assigned SNMP telemetry has not reported%' AND resolved_at IS NULL").bind(rule.id,device.id).run();}
}


// DNSB-LOG shares the NMS alert lifecycle. This pure transition planner does
// not send notifications or assert delivery. Its caller must atomically
// persist the returned state and deduplicated channel intents before dispatch.
import type {CollectorAlertChannel,StoredCollectorPolicy} from "../../app/lib/dnsb-collector-policy";
export type CollectorAlertCondition="collector_down"|"log_stop"|"disk_critical";
export type CollectorAlertEvidence={
 tenantId:string;revision:number;slot:number;verified:boolean;healthy:boolean;checkedAt:number;
 expectsLogs:boolean;expectSince:number|null;lastDurableLogAt:number|null;diskUsedPercent:number|null;
};
type Incident={active:boolean;sequence:number;lastNoticeAt:number|null};
export type CollectorAlertState={tenantId:string;revision:number;slot:number;evaluatedAt:number;incidents:Record<CollectorAlertCondition,Incident>};
export type CollectorAlertIntent={eventId:string;tenantId:string;revision:number;slot:number;condition:CollectorAlertCondition;transition:"opened"|"reminder"|"recovered";channel:CollectorAlertChannel};
const collectorConditions:CollectorAlertCondition[]=["collector_down","log_stop","disk_critical"];
const validTime=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0;
export function planCollectorAlerts(config:StoredCollectorPolicy,evidence:CollectorAlertEvidence,previous:CollectorAlertState|null,now:number):{state:CollectorAlertState|null;intents:CollectorAlertIntent[]}{
 const policy=config.policy.alerts;
 if(!policy?.enabled)return {state:previous,intents:[]};
 const slot=config.policy.slots.find(s=>s.slot===evidence.slot&&s.requested);
 if(!slot||!evidence.verified||evidence.tenantId!==config.tenantId||evidence.revision!==config.revision||config.revision<1||!validTime(now)||!validTime(evidence.checkedAt)||evidence.checkedAt>now)return {state:previous,intents:[]};
 if(previous&&(previous.tenantId!==config.tenantId||previous.revision!==config.revision||previous.slot!==slot.slot||!validTime(previous.evaluatedAt)||previous.evaluatedAt>=now))return {state:previous,intents:[]};
 const fresh=now-evidence.checkedAt<=policy.heartbeatMinutes*60000;
 const observed:Record<CollectorAlertCondition,boolean|null>={collector_down:!fresh||!evidence.healthy,log_stop:null,disk_critical:null};
 // Old/missing observations can never establish recovery. Silence is only
 // meaningful for a stream explicitly expected to be producing receipts.
 if(fresh&&evidence.healthy){
  if(evidence.expectsLogs&&validTime(evidence.expectSince)&&evidence.expectSince<=evidence.checkedAt){
   if(evidence.lastDurableLogAt===null||(validTime(evidence.lastDurableLogAt)&&evidence.lastDurableLogAt<=evidence.checkedAt)){
    const anchor=Math.max(evidence.expectSince,evidence.lastDurableLogAt??0);
    observed.log_stop=now-anchor>=policy.logSilenceMinutes*60000;
   }
  }
  if(typeof evidence.diskUsedPercent==="number"&&Number.isFinite(evidence.diskUsedPercent)&&evidence.diskUsedPercent>=0&&evidence.diskUsedPercent<=100)observed.disk_critical=evidence.diskUsedPercent>=90;
 }
 const incidents={} as CollectorAlertState["incidents"];
 const intents:CollectorAlertIntent[]=[];
 const channels=(Object.keys(policy.channels) as CollectorAlertChannel[]).filter(c=>policy.channels[c]===true);
 for(const condition of collectorConditions){
  const prior=previous?.incidents[condition]??{active:false,sequence:0,lastNoticeAt:null};
  if(typeof prior.active!=="boolean"||!Number.isSafeInteger(prior.sequence)||prior.sequence<0||prior.sequence>=Number.MAX_SAFE_INTEGER||(prior.lastNoticeAt!==null&&(!validTime(prior.lastNoticeAt)||prior.lastNoticeAt>now)))throw Error("Invalid collector alert state");
  const conditionNow=observed[condition];
  let transition:CollectorAlertIntent["transition"]|null=null;
  if(conditionNow===true){
   if(!prior.active)transition="opened";
   else if(prior.lastNoticeAt===null||now-prior.lastNoticeAt>=policy.cooldownMinutes*60000)transition="reminder";
  }else if(conditionNow===false&&prior.active)transition="recovered";
  const next:Incident={active:conditionNow===null?prior.active:conditionNow,sequence:prior.sequence+(transition?1:0),lastNoticeAt:transition?now:prior.lastNoticeAt};
  incidents[condition]=next;
  if(transition)for(const channel of channels){
   const eventId=[config.tenantId,config.revision,slot.slot,condition,next.sequence,channel].join(":");
   intents.push({eventId,tenantId:config.tenantId,revision:config.revision,slot:slot.slot,condition,transition,channel});
  }
 }
 return {state:{tenantId:config.tenantId,revision:config.revision,slot:slot.slot,evaluatedAt:now,incidents},intents};
}

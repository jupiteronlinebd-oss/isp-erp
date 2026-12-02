import {decryptNmsSnmpCredential, ipv4Mode, saveControl, validIdentity, type OracleSyncEnv} from "./nms-snmp-secret.server";
import {tenantForWorkspace, unavailable} from "./mikrotik-workspace.server";
import type {Device} from "./olt-switch";
import {collectionAllowedSql,collectionDeviceSql,readCollectorControl,collectorNodeSelection,collectorControlKey} from "./collector-policy.server";

const prefix="nms.oracle.inspector.";
type Grant={access?:"private"|"dst_nat";device:string;tenant:string;generation:string;revision:number;host:string;port:number;sysName:string;sysObject:string;due:number;lease?:string;collectorNode?:string;collectorPolicy?:string|null;lastResult?:string;lastRead?:number;lastAttempt?:number;probeId?:string;requestedAt?:number;completedAt?:number;probeResult?:string;probeTicks?:number};
export type InspectorNode={id:string;tenant:string;pop_id:number;token_hash:string};
const keyFor=(tenant:string,id:string)=>prefix+tenant+"."+id;
const read=(db:D1Database,key:string)=>db.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<string>("value");
const failures=["timeout","identity_mismatch","invalid_reply","host_policy","unreachable","v3_unavailable","authentication","privacy","unknown_user","unsupported_protocol","access_denied","unknown_oid","agent_error"] as const;
const registrationKey="nms.oracle.sync.registration.v1";

const eligibleDevice=`d.archived_at IS NULL AND d.collector_hash IS NULL AND d.snmp_ro_enabled=1 AND (d.snmp_version='2c' OR (d.snmp_version='3' AND d.device_category IN ('OLT','SWITCH')))
    AND (d.id NOT LIKE 'inventory:%' OR EXISTS(SELECT 1 FROM network_devices n
      LEFT JOIN network_workspace_devices w ON w.device_id=n.id
      WHERE d.id='inventory:'||n.id AND lower(coalesce(n.status,''))<>'archived' AND n.branch_id IS d.branch_id AND n.pop_id IS d.pop_id
      AND (w.tenant_id IS NULL OR w.tenant_id=d.tenant_id) AND coalesce(json_extract(w.config_json,'$.collection.monitoring'),1)=1))`;
const collectionEnabled=`(${collectionAllowedSql("inspector","d.id")}) AND
  (d.id NOT LIKE 'inventory:%' OR (${collectionDeviceSql("device","substr(d.id,11)")}))`;
export async function activeInspectorCount(db:D1Database,tenant:string,generation:string) {
  return await db.prepare(`SELECT count(*) AS assigned,
    coalesce(sum(coalesce(json_extract(s.value,'$.lastAttempt'),json_extract(s.value,'$.lastRead'),0)>=unixepoch()-max(180,2*coalesce(d.polling_interval_sec,60))),0) AS active
    FROM network_olt_switches d JOIN settings s ON s.key=?||d.id
    WHERE d.tenant_id=? AND ${eligibleDevice} AND ${collectionEnabled} AND json_extract(s.value,'$.generation')=?
    AND json_extract(s.value,'$.revision')=d.revision`).bind(prefix+tenant+".",tenant,generation).first<{assigned:number;active:number}>()??{assigned:0,active:0};
}

export async function inspectorStatus(env:OracleSyncEnv,tenant:string,d:Device){
  const [raw,registration]=await Promise.all([read(env.DB,keyFor(tenant,d.id)),read(env.DB,registrationKey)]);
  const g:Grant|null=raw?JSON.parse(raw):null;
  const current=!!g?.generation&&g.generation===JSON.parse(registration??"null")?.generation&&g.revision===d.revision;
  return {active:current,registered:!!registration,needsReview:!!g?.generation&&!current,
    access:g?.access??"private",host:g?.host??"",port:g?.port??d.snmp_port,sysName:g?.sysName??"",sysObject:g?.sysObject??"",
    probe:current&&g?.probeId?{id:g.probeId,requestedAt:g.requestedAt,completedAt:g.completedAt,result:g.completedAt?g.probeResult:null,ticks:g.completedAt?g.probeTicks:null}:null,
    lastResult:current?g?.lastResult:null,lastRead:current?g?.lastRead:null};
}
export async function configureInspector(env:OracleSyncEnv,tenant:string,staffId:number,d:Device,b:Record<string,unknown>){
  if(!d.canEdit||d.readonly)return unavailable(403,"Device management permission required.");
  if(b.revision!==d.revision)return unavailable(409,"Device settings changed. Refresh before continuing.");
  const key=keyFor(tenant,d.id),previous=await read(env.DB,key);
  let next:Partial<Grant>={};
  if(b.test===true){
    const g:Grant|null=previous?JSON.parse(previous):null;
    const reg=JSON.parse(await read(env.DB,registrationKey)??"null");
    if(!g?.generation||g.generation!==reg?.generation||g.revision!==d.revision||!d.snmp_ro_enabled||d.enrolled)return unavailable(409,"Enable Oracle polling for the current device settings first.");
    if(typeof b.request_id!=="string"||! /^[a-f0-9-]{36}$/i.test(b.request_id))return unavailable(400,"A test request ID is required.");
    const now=Math.floor(Date.now()/1000);
    if(g.probeId===b.request_id||g.probeId&&now-(g.requestedAt??0)<30)return {id:g.probeId,status:"queued"};
    next={...g,probeId:b.request_id,requestedAt:now,completedAt:undefined,lease:undefined,due:0};
    if(!await saveControl(env.DB,key,previous,next,staffId,"inspector_snmp_test",d.id))return unavailable(409,"Collector settings changed. Retry the test.");
    return {id:b.request_id,status:"queued"};
  }
  if(b.enabled===true){
    const reg=JSON.parse(await read(env.DB,registrationKey)??"null");
    if(!reg?.generation)return unavailable(409,"Register this installation's Oracle host first.");
    if(!d.snmp_ro_enabled||!(d.snmp_version==="2c"||d.snmp_version==="3"&&d.device_category!=="ROUTER")||d.enrolled)return unavailable(409,"Choose a supported read-only SNMP profile without another assigned inspector collector.");
    const access=b.access??"private";
    if(d.snmp_access==="dst_nat"&&access!=="dst_nat")return unavailable(400,"Use the saved public SNMPv3 connection path.");
    if(typeof b.host!=="string"||!Number.isInteger(b.port)||Number(b.port)<1||Number(b.port)>65535||!["private","dst_nat"].includes(String(access))||ipv4Mode(b.host)!==access)
      return unavailable(400,"Enter the management IPv4 and UDP port for the selected connection path.");
    if(access==="dst_nat"&&(d.snmp_access!=="dst_nat"||d.snmp_version!=="3"||!["OLT","SWITCH"].includes(d.device_category)||b.host!==d.host||b.port!==d.snmp_port))
      return unavailable(400,"Public DST NAT requires SNMPv3 authPriv and this device’s saved public IP and UDP port.");
    if(!validIdentity(b.sysName,b.sysObject))return unavailable(400,"Enter the device's verified sysName and sysObjectID.");
    next={access:access==="dst_nat"?"dst_nat":"private",device:d.id,tenant,generation:reg.generation,revision:d.revision,host:b.host,port:Number(b.port),sysName:String(b.sysName),sysObject:String(b.sysObject),due:0};
  }else if(b.enabled!==false)return unavailable(400,"Choose an Oracle collection setting.");
  if(!await saveControl(env.DB,key,previous,next,staffId,b.enabled?"inspector_snmp_enable":"inspector_snmp_disable",d.id))
    return unavailable(409,"Collector settings changed. Refresh and try again.");
  return {id:d.id};
}
export async function pollInspector(request:Request,env:OracleSyncEnv,regRaw:string,generation:string,node?:InspectorNode){
  if(request.method!=="POST"||!request.headers.get("Content-Type")?.startsWith("application/json"))return unavailable(405,"JSON POST required.");
  const body=await (await import("./network-config-backup.server")).readBackupJson(request,2048);
  if(!body||typeof body!=="object"||Array.isArray(body))return unavailable(400,"Invalid collection request.");
  const b=body as Record<string,unknown>,db=env.DB,tenant=await tenantForWorkspace(env),now=Math.floor(Date.now()/1000);
  const headers={"Cache-Control":"no-store"};
  const valid="EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)";
  const active=eligibleDevice;
  const control=await readCollectorControl(db);
  if(node&&node.tenant!==tenant)return unavailable(403,"Collector installation mismatch.");
  const selected=node?await collectorNodeSelection(db,tenant,control):null;
  const ownership=node?" AND d.pop_id=?":control.primary_node_id?
    " AND NOT EXISTS(SELECT 1 FROM collector_hosts c WHERE c.tenant_id=d.tenant_id AND c.id=? AND c.pop_id=d.pop_id)":"";
  const ownerArgs=node?[node.pop_id]:control.primary_node_id?[control.primary_node_id]:[];
  const policyFence=" AND (SELECT value FROM settings WHERE key=?) IS ?";
  const policyArgs=[collectorControlKey,control.version];
  const capable="CASE WHEN json_valid(capabilities) THEN EXISTS(SELECT 1 FROM json_each(capabilities) WHERE value='inspector-snmp-read') ELSE 0 END";
  const freshness="-"+control.offline_after_seconds+" seconds";
  const nodeFence=node?` AND EXISTS(SELECT 1 FROM collector_hosts WHERE tenant_id=? AND id=? AND token_hash=? AND enabled=1 AND pop_id=?
    AND last_seen_at>=datetime('now',?) AND ${capable})`+(node.id===control.backup_node_id?` AND EXISTS(SELECT 1 FROM collector_hosts
    WHERE tenant_id=? AND id=? AND enabled=1 AND token_hash IS NOT NULL AND pop_id=?
      AND (last_seen_at IS NULL OR last_seen_at<datetime('now',?) OR NOT (${capable})))`:""):"";
  const nodeArgs=node?[tenant,node.id,node.token_hash,node.pop_id,freshness,
    ...(node.id===control.backup_node_id?[tenant,control.primary_node_id,node.pop_id,freshness]:[])]:[];
  if(b.op==="poll"){
    // The managed primary/backup replaces only read polling, after explicit
    // assignment. Legacy host polling is unchanged until that assignment exists.
    if(node&&selected?.selected_node_id!==node.id)
      return Response.json({task:null,standby:true,selected_node_id:selected?.selected_node_id??null},{headers});
    const row=await db.prepare(`SELECT s.key,s.value,d.host AS saved_host,d.snmp_port AS saved_port,d.snmp_version version,d.snmp_ro_community_enc cipher,d.polling_interval_sec interval_sec FROM network_olt_switches d
      JOIN settings s ON s.key=?||d.id WHERE d.tenant_id=? AND ${active} AND ${collectionEnabled}${ownership}
      AND json_extract(s.value,'$.generation')=? AND json_extract(s.value,'$.revision')=d.revision AND json_extract(s.value,'$.due')<=?
      ORDER BY json_extract(s.value,'$.due'),s.key LIMIT 1`).bind(prefix+tenant+".",tenant,...ownerArgs,generation,now).first<{key:string;value:string;saved_host:string;saved_port:number;version:string;cipher:string;interval_sec:number}>();
    if(!row)return Response.json({task:null},{headers});
    const g:Grant=JSON.parse(row.value),secret=await decryptNmsSnmpCredential(row.cipher,env.NID_ENCRYPTION_KEY);
    if(g.tenant!==tenant||secret.tenant!==tenant||secret.device!==g.device||secret.mode!=="ro"||(row.version==="3"?(!secret.value||typeof secret.value!=="object"):typeof secret.value!=="string"))return unavailable(409,"Invalid read profile.");
    if(g.access==="dst_nat"&&(row.version!=="3"||g.host!==row.saved_host||g.port!==row.saved_port||ipv4Mode(g.host)!=="dst_nat"))return unavailable(409,"The saved NAT endpoint changed.");
    const lease=crypto.randomUUID(),next={...g,lease,collectorNode:node?.id,collectorPolicy:node?control.version:undefined,due:now+Math.max(30,row.interval_sec||60)};
    const updated=await db.prepare(`UPDATE settings SET value=? WHERE key=? AND value=? AND ${valid}${policyFence}${nodeFence}
      AND EXISTS(SELECT 1 FROM network_olt_switches d WHERE d.tenant_id=? AND d.id=? AND d.revision=? AND ${active} AND ${collectionEnabled}${ownership})`)
      .bind(JSON.stringify(next),row.key,row.value,registrationKey,regRaw,...policyArgs,...nodeArgs,tenant,g.device,g.revision,...ownerArgs).run();
    return Response.json({task:updated.meta.changes?{device:g.device,lease,expires_ms:next.due*1000,...(g.access==="dst_nat"?{access:"dst_nat"}:{}),host:g.host,port:g.port,sysName:g.sysName,sysObject:g.sysObject,...(row.version==="3"?{version:"3",usm:secret.value}:{community:secret.value})}:null},{headers});
  }
  if(b.op!=="ack"||typeof b.device!=="string"||b.device.length>100||typeof b.lease!=="string"||!b.lease)return unavailable(400,"Invalid observation.");
  const key=keyFor(tenant,b.device),raw=await read(db,key),g:Grant|null=raw?JSON.parse(raw):null;
  if(!g||g.tenant!==tenant||g.generation!==generation||g.lease!==b.lease||g.due<=now)return unavailable(409,"Observation expired.");
  if((g.collectorNode??null)!==(node?.id??null)||node&&(g.collectorPolicy!==control.version||selected?.selected_node_id!==node.id))
    return unavailable(409,"Collector assignment changed.");
  const ok=b.result==="read";
  if(ok?(b.sysName!==g.sysName||b.sysObject!==g.sysObject||!Number.isInteger(b.ticks)||Number(b.ticks)<0||Number(b.ticks)>4294967295):!failures.some(f=>f===b.result))return unavailable(400,"Invalid SNMP observation.");
  const next={...g,lease:undefined,lastResult:String(b.result),lastAttempt:now,...(g.probeId&&!g.completedAt?{completedAt:now,probeResult:String(b.result),probeTicks:ok?Number(b.ticks):undefined}:{}),...(ok?{lastRead:now}:{})};
  const statements=[db.prepare(`UPDATE settings SET value=? WHERE key=? AND value=? AND ${valid}${node?policyFence+nodeFence:""}
    AND EXISTS(SELECT 1 FROM network_olt_switches d WHERE d.tenant_id=? AND d.id=? AND d.revision=? AND ${active}${node?" AND "+collectionEnabled:""}${ownership})`)
    .bind(JSON.stringify(next),key,raw,registrationKey,regRaw,...(node?[...policyArgs,...nodeArgs]:[]),tenant,g.device,g.revision,...ownerArgs)];
  if(ok)statements.push(db.prepare(`UPDATE network_olt_switches AS d SET last_sample=?,uptime_text=?,oper_status='online'
    WHERE tenant_id=? AND id=? AND revision=? AND ${active} AND changes()=1 AND (last_sample IS NULL OR last_sample<=?)`)
    .bind(now,Math.floor(Number(b.ticks)/100)+" s",tenant,g.device,g.revision,now));
  if(!(await db.batch(statements))[0].meta.changes)return unavailable(409,"Collection configuration changed.");
  return Response.json({accepted:true},{headers});
}

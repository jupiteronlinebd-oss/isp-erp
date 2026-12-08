/** Oracle-backed raw measurements for the existing ingest status response.
 * Canonical inventory, permissions, collection policy and mutable state remain
 * in ERP D1. The disabled path stays in the original Worker handler. */
import {getStaffSession,hasPermission,type AuthEnv,type StaffSession} from "../../app/lib/auth.server";
import {hardwareAccess} from "../../app/lib/hardware-permissions.server";
import {hardwareAllowed,deviceRight} from "../../app/lib/hardware-permissions";
import {tenantForWorkspace} from "../../app/lib/mikrotik-workspace.server";
import {parseCollection,routerCollection} from "../../app/lib/mikrotik-collection.server";
import {collectorPolicyRevisionKey,collectorControlKey,collectorDevicePrefix} from "../../app/lib/collector-policy.server";
import {oracleHistoryEnabled,type OracleHistoryEnv} from "../../app/lib/oracle-history.server";
import {readOracleIngestStatus,type OracleLiveTarget,type OracleLiveMinimum} from "../../app/lib/oracle-live-history.server";

type StatusEnv=AuthEnv&OracleHistoryEnv;
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const unavailable=()=>reply({success:false,error:"Recorded history is temporarily unavailable"},503);
const admin=(actor:StaffSession)=>actor.role==="admin"||actor.role==="super_admin";
const categoryPermission=(actor:StaffSession)=>admin(actor)||["network.mikrotik.view","network.olt.view","network.switch.view"].some(right=>hasPermission(actor,right));

export async function handleOracleNetworkIngestStatus(request:Request,env:StatusEnv,actor:StaffSession):Promise<Response>{
  if(request.method!=="GET")return reply({success:false,error:"Method not allowed."},405);
  if(!categoryPermission(actor))return reply({success:false,error:"Network category view permission required."},403);
  const url=new URL(request.url),pingOnly=url.searchParams.get("view")==="ping",selected=url.searchParams.get("router_id");
  if(selected!==null&&!/^[1-9][0-9]*$/.test(selected))return reply({success:false,error:"Invalid router selection."},400);
  const selectedId=selected===null?null:Number(selected);
  if(selectedId!==null&&!Number.isSafeInteger(selectedId))return reply({success:false,error:"Invalid router selection."},400);
  try{
    if(!oracleHistoryEnabled(env))return unavailable();
    const scope=async(session:StaffSession)=>{
      if(!categoryPermission(session))throw reply({success:false,error:"Network permissions changed."},403);
      const tenant=await tenantForWorkspace(env),access=await hardwareAccess(env.DB,session);
      const canMikrotik=access.head||hasPermission(session,"network.mikrotik.view");
      const canOlt=access.head||hasPermission(session,"network.olt.view"),canSwitch=access.head||hasPermission(session,"network.switch.view");
      const erpRows=canMikrotik?await env.DB.prepare("SELECT id,name,host,port,routeros_version,board_name,last_test_status,branch_id,pop_id FROM erp_mikrotik_routers r WHERE is_active=1 AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?) ORDER BY name").bind(tenant).all<any>():{results:[] as any[]};
      const visibleErp=(erpRows.results||[]).filter(row=>hardwareAllowed(access,"mikrotik.view",row.branch_id,row.pop_id));
      const visibleErpIds=new Set(visibleErp.map(row=>Number(row.id)));
      if(selectedId!==null&&!visibleErpIds.has(selectedId))throw reply({success:false,error:"Router outside your permissions."},403);
      const ingestRows=canMikrotik?await env.DB.prepare("SELECT r.id,r.name,r.is_active,r.mikrotik_router_id,COALESCE(c.last_seen_at,r.last_seen_at) AS last_seen_at, COALESCE((SELECT value FROM settings WHERE key='network.mikrotik.collection.inventory.'||r.mikrotik_router_id),(SELECT value FROM settings WHERE key='network.mikrotik.collection.telemetry.'||r.id)) AS collection_settings FROM network_ingest_routers r LEFT JOIN network_ingest_credentials c ON c.router_id=r.id ORDER BY r.name").all<any>():{results:[] as any[]};
      const routers=(ingestRows.results||[]).filter(row=>(row.mikrotik_router_id==null?access.head:visibleErpIds.has(Number(row.mikrotik_router_id)))&&(selectedId===null||Number(row.mikrotik_router_id)===selectedId));
      if(routers.length>5000||routers.some(row=>!Number.isSafeInteger(row.id)||row.id<=0)||new Set(routers.map(row=>row.id)).size!==routers.length)throw Error("Invalid history router scope");
      const policies=new Map<number,ReturnType<typeof parseCollection>>(routers.filter(row=>row.is_active===1&&(row.mikrotik_router_id==null||visibleErpIds.has(Number(row.mikrotik_router_id)))).map(row=>[Number(row.id),parseCollection(row.collection_settings)]));
      const enabled:number[]=[];
      if(pingOnly)for(const row of routers){if(row.is_active===1&&(await routerCollection(env.DB,"telemetry",Number(row.id))).ping)enabled.push(Number(row.id));}
      const targets:OracleLiveTarget[]=pingOnly?(await env.DB.prepare("SELECT target_key,name,address,updated_at FROM network_ping_targets WHERE is_enabled=1 ORDER BY id LIMIT 257").all<OracleLiveTarget>()).results:[];
      if(!Array.isArray(targets)||targets.length>256)throw Error("Invalid history target scope");
      const revisionKeys=[...new Set([collectorPolicyRevisionKey(collectorControlKey),...routers.map(row=>
        collectorPolicyRevisionKey(collectorDevicePrefix+(row.mikrotik_router_id==null?"telemetry."+row.id:"inventory."+row.mikrotik_router_id)))])];
      const revisions=await env.DB.prepare("SELECT wanted.value AS key,(SELECT value FROM settings WHERE key=wanted.value) AS revision FROM json_each(?) wanted ORDER BY key")
        .bind(JSON.stringify(revisionKeys)).all<{key:string;revision:string|null}>();
      if(!revisions.success||!Array.isArray(revisions.results)||revisions.results.length!==revisionKeys.length)throw Error("Collection revision unavailable");
      const devices:any[]=[];
      if(!pingOnly){
        const deviceRows=await env.DB.prepare("SELECT id,name,type,device_type,ip_address,status,branch_id,pop_id FROM network_devices ORDER BY type,name").all<any>();
        for(const row of deviceRows.results||[]){
          const kind=String(row.device_type||row.type||"").toLowerCase();
          if((access.head||(kind==="olt"?canOlt:kind==="switch"?canSwitch:false))&&hardwareAllowed(access,deviceRight(kind,"view")??"mikrotik.view",row.branch_id,row.pop_id))devices.push(row);
        }
      }
      // Heartbeat/status values can advance during the remote read. Revalidate
      // authority and exact names/configuration without treating ordinary
      // liveness updates as revocation or fabricating a global transaction.
      const stamp=JSON.stringify({tenant,head:access.head,grants:access.grants,
        rights:[canMikrotik,canOlt,canSwitch],
        erp:visibleErp.map(({id,name,branch_id,pop_id})=>({id,name,branch_id,pop_id})),
        routers:routers.map(({id,name,is_active,mikrotik_router_id,collection_settings})=>({id,name,is_active,mikrotik_router_id,collection_settings})),
        devices:devices.map(({id,type,device_type,branch_id,pop_id})=>({id,type,device_type,branch_id,pop_id})),enabled,targets,revisions:revisions.results});
      return {tenant,routers,visibleErp,policies,enabled,targets,devices,stamp};
    };
    const before=await scope(actor),ids=before.routers.map(row=>Number(row.id));
    const requestedRouters=pingOnly?before.routers.filter(row=>before.enabled.includes(Number(row.id))):before.routers;
    const samplesFor=(rows:any[],feature:keyof ReturnType<typeof parseCollection>)=>rows.filter(row=>before.policies.get(Number(row.router_id))?.[feature]);
    let measurements={pingSamples:[] as any[],pingHistory:[] as any[],trafficSamples:[] as any[]};
    if(requestedRouters.length){
      const rawEnv=env as typeof env & import("../../app/lib/raw-history-source.server").RawHistorySourceEnv;
      const rawSource=rawEnv.RAW_HISTORY_SOURCE_MODE&&rawEnv.RAW_HISTORY_SOURCE_MODE!=="disabled"
        ?await (await import("../../app/lib/raw-history-source.server")).resolveRawHistorySource(rawEnv):env.DB;
      const minimum=await rawSource.prepare(pingOnly?
        "SELECT (SELECT COALESCE(MAX(id),0) FROM network_router_ping_samples) AS network_router_ping_samples,(SELECT COALESCE(MAX(id),0) FROM network_custom_ping_samples) AS network_custom_ping_samples,0 AS network_traffic_samples":
        "SELECT (SELECT COALESCE(MAX(id),0) FROM network_router_ping_samples) AS network_router_ping_samples,0 AS network_custom_ping_samples,(SELECT COALESCE(MAX(id),0) FROM network_traffic_samples) AS network_traffic_samples").first<OracleLiveMinimum>();
      if(!minimum||Object.values(minimum).some(value=>!Number.isSafeInteger(value)||value<0))return unavailable();
      measurements=await readOracleIngestStatus(env,{tenant:before.tenant,
        routers:requestedRouters.map(({id,name,mikrotik_router_id})=>({id,name,mikrotik_router_id})),
        targets:before.targets,minimum,asOfMs:Date.now(),mode:pingOnly?"ping":"full"});
    }
    let mappings:any[]=[],telemetry:any[]=[],links:any[]=[],linkEvents:any[]=[];
    if(!pingOnly&&ids.length){
      const marks=ids.map(()=>"?").join(",");
      const results=await Promise.all([
        env.DB.prepare("SELECT router_id,device_id FROM network_ingest_device_map WHERE router_id IN ("+marks+") ORDER BY router_id,device_id").bind(...ids).all<any>(),
        env.DB.prepare("SELECT t.*,r.name AS router_name FROM network_router_telemetry t JOIN network_ingest_routers r ON r.id=t.router_id WHERE t.router_id IN ("+marks+") ORDER BY t.received_at DESC").bind(...ids).all<any>(),
        env.DB.prepare("SELECT s.*,r.name AS router_name FROM network_router_link_state s JOIN network_ingest_routers r ON r.id=s.router_id WHERE s.router_id IN ("+marks+") ORDER BY r.name,s.interface_name").bind(...ids).all<any>(),
        env.DB.prepare("SELECT e.*,r.name AS router_name FROM network_router_link_events e JOIN network_ingest_routers r ON r.id=e.router_id WHERE e.router_id IN ("+marks+") ORDER BY e.source_timestamp DESC LIMIT 100").bind(...ids).all<any>()
      ]);
      if(results.some(result=>!result.success||!Array.isArray(result.results)))return unavailable();
      [mappings,telemetry,links,linkEvents]=results.map(result=>result.results);
    }
    const current=await getStaffSession(env,new Request(request));
    if(!current||current.staffId!==actor.staffId)return reply({success:false,error:"Network permissions changed."},403);
    if((await scope(current)).stamp!==before.stamp)return reply({success:false,error:"Network scope or configuration changed; reload."},409);
    const routers=before.routers.map(({collection_settings,...router})=>router);
    if(pingOnly)return reply({success:true,routers,erpRouters:before.visibleErp.map(({id,name})=>({id,name})),pingSamples:measurements.pingSamples,selectedRouterId:selectedId});
    const deviceIds=new Set(before.devices.map(row=>Number(row.id)));
    return reply({success:true,routers,devices:before.devices,mappings:mappings.filter(row=>deviceIds.has(Number(row.device_id))),
      trafficSamples:samplesFor(measurements.trafficSamples,"graph"),telemetry:samplesFor(telemetry,"monitoring"),
      pingSamples:samplesFor(measurements.pingSamples,"ping"),pingHistory:samplesFor(measurements.pingHistory,"ping"),
      linkStates:samplesFor(links,"monitoring"),linkEvents:samplesFor(linkEvents,"monitoring"),erpRouters:before.visibleErp});
  }catch(error){return error instanceof Response?error:unavailable();}
}

import {agentOnline} from "./mikrotik-cascade.server";
import type {workspacePolicy} from "./mikrotik-workspace.server";
import {routerConnectionState,routerTimestamp,type RouterCardData,type SubscriberCounts,type LinkStatus} from "./router-card";
import type {CollectionPolicy} from "./mikrotik-collection.server";

type Source=Awaited<ReturnType<typeof workspacePolicy>>;
type Health={mode:string;status:string;checked_at:string;public_ip:string|null;tunnel_ip:string|null;version:string|null};
type Telemetry={version:string|null;cpu:number|null;total:number|null;free:number|null;uptime:string|null;seen:string};
type Measurement=Partial<Telemetry>&{mode:string;checkedAt:string;startedAt?:string};
type LegacyHealth={mode_key:string;health_status:string;last_checked_at:string|null};
type AgentSummary={total_pppoe:number;active_pppoe:number;disabled_pppoe:number;observed_at:string};
// The agent poll writer deduplicates unchanged counts for five minutes. Allow
// one 45-second agent liveness window for its next poll, independently of the
// selected measurement interval; a live authenticated agent is still required.
const ACTIVE_OBSERVATION_MAX_AGE_MS=(5*60+45)*1000;
const AGENT_SUMMARY_MAX_AGE_MS=120000;
// Dashboard presence follows the authenticated poll/telemetry two-minute
// heartbeat horizon. The separate 45-second command and session fences stay
// in agentOnline; selecting a faster card refresh must not shorten liveness.
const HEARTBEAT_MAX_AGE_MS=120000;
const ms=routerTimestamp;
function newest(...dates:(string|null|undefined)[]){return dates.filter((s):s is string=>Number.isFinite(ms(s))&&ms(s)<=Date.now()).sort((a,b)=>ms(b)-ms(a))[0]??null}
export async function readRouterCard(db:D1Database,tenant:string,id:number,source:Source,collection:CollectionPolicy,mayViewCounts:boolean):Promise<RouterCardData>{
  const {policy,legacy}=source;
  const present=(key:string)=>policy.routes.some(r=>r.enabled&&r.key===key);
  const row=await db.prepare(`SELECT
    r.updated_at updated,
    (SELECT updated_at FROM mikrotik_router_connection_modes WHERE router_id=r.id ORDER BY julianday(updated_at) DESC LIMIT 1) configured,
    (SELECT json_group_array(json_object('mode_key',mode_key,'health_status',health_status,'last_checked_at',last_checked_at)) FROM mikrotik_router_connection_modes WHERE router_id=r.id AND enabled=1) legacy_health,
    (SELECT json_object('seen',t.received_at,'version',t.routeros_version,'cpu',t.cpu_load,'total',t.total_memory,'free',t.free_memory,'uptime',t.uptime)
      FROM network_router_telemetry t JOIN network_ingest_routers n ON n.id=t.router_id WHERE n.mikrotik_router_id=r.id AND n.is_active=1 ORDER BY t.received_at DESC LIMIT 1) telemetry,
    (SELECT measurement FROM mikrotik_sync_monitor WHERE tenant_id=i.tenant_id AND router_id=r.id) monitor,
    (SELECT json_group_array(json_object('mode',mode,'status',status,'checked_at',checked_at,'public_ip',public_ip,'tunnel_ip',tunnel_ip,'version',version))
      FROM mikrotik_sync_health WHERE tenant_id=i.tenant_id AND router_id=r.id) health,
    (SELECT json_object('total',c.total,'online',c.online,'offline',c.offline,'disabled',c.disabled)
      FROM mikrotik_pppoe_card_samples c JOIN mikrotik_sync_snapshots s USING(tenant_id,router_id,generation) WHERE c.tenant_id=i.tenant_id AND c.router_id=r.id) counts,
    (SELECT collected_at FROM mikrotik_sync_snapshots s WHERE s.tenant_id=i.tenant_id AND s.router_id=r.id) collected,
    (SELECT transport FROM mikrotik_sync_snapshots s WHERE s.tenant_id=i.tenant_id AND s.router_id=r.id) transport,
    (SELECT observed_at FROM mikrotik_sync_observations WHERE tenant_id=i.tenant_id AND router_id=r.id) observed,
    (SELECT active_pppoe FROM mikrotik_sync_observations WHERE tenant_id=i.tenant_id AND router_id=r.id) active
    FROM erp_mikrotik_routers r JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE r.id=? AND r.is_active=1
    AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)`).bind(tenant,id)
    .first<{updated:string|null;configured:string|null;legacy_health:string;telemetry:string|null;monitor:string|null;health:string;counts:string|null;collected:string|null;transport:string|null;observed:string|null;active:number|null}>();
  const monitoring=collection.monitoring;
  const telemetry:Telemetry|null=monitoring&&present("outbound_agent")&&row?.telemetry?JSON.parse(row.telemetry):null;
  const receipt:Measurement|null=monitoring&&row?.monitor?JSON.parse(row.monitor):null;
  const monitor=receipt&&present(receipt.mode)?receipt:null;
  const health:Health[]=JSON.parse(row?.health??"[]").filter((h:Health)=>present(h.mode)).sort((a:Health,b:Health)=>ms(b.checked_at)-ms(a.checked_at));
  const legacyHealth:LegacyHealth[]=JSON.parse(row?.legacy_health??"[]");
  const states:Record<string,LinkStatus>={},polls:(string|null|undefined)[]=[];
  const configured=[row?.updated,row?.configured].filter((value):value is string=>Number.isFinite(ms(value))).sort((a,b)=>ms(b)-ms(a))[0];
  const heartbeatFresh=(s:string|null|undefined)=>!!s&&Date.now()-ms(s)>=0&&Date.now()-ms(s)<=HEARTBEAT_MAX_AGE_MS;
  for(const r of policy.routes.filter(r=>r.enabled)){
    const mode=legacy.find(l=>l.mode_key===r.key),h=health.find(h=>h.mode===r.key);
    if(r.key==="outbound_agent"){
      // workspacePolicy exposes this timestamp only for an active agent key.
      // Monitoring or discovery timestamps cannot certify control-agent health.
      const check=row?newest(mode?.last_seen_at):null;
      states[r.key]=heartbeatFresh(check)?"Active":check?"Offline":"Standby";
      if(check)polls.push(check);
      continue;
    }
    const discovery=collection.discovery&&row?.transport===r.key?row.collected:null;
    const raw=legacyHealth.find(item=>item.mode_key===r.key);
    const connection=routerConnectionState([
      {at:discovery,verified:true},{at:h?.checked_at,verified:h?.status==="verified"},
      {at:monitor?.mode===r.key?monitor.checkedAt:null,startedAt:monitor?.startedAt,verified:true},
      {at:raw?.last_checked_at,verified:raw?.health_status==="connected"}
    ],{notBefore:configured});
    states[r.key]=connection.status;
    if(connection.verified)polls.push(connection.seen);
  }
  const successful=health.filter(h=>h.status==="verified"),seen=newest(telemetry?.seen,monitor?.checkedAt,collection.discovery?row?.collected:null,...polls);
  const latestMonitor=monitor&&(!telemetry||ms(monitor.checkedAt)>=ms(telemetry.seen));
  const a=latestMonitor?monitor:telemetry,b=latestMonitor?telemetry:monitor;
  const ram=[a,b].find(x=>x?.total!=null&&x.free!=null&&x.free>=0&&x.total>=x.free);
  const data:Record<string,string|number|null>={};
  if(policy.metrics.includes("version"))data.RouterOS=a?.version??b?.version??successful.find(h=>h.version)?.version??null;
  if(policy.metrics.includes("publicIp"))data["Public IP"]=successful.find(h=>h.public_ip)?.public_ip??null;
  if(policy.metrics.includes("tunnelIp"))data["Tunnel IP"]=successful.find(h=>h.tunnel_ip)?.tunnel_ip??null;
  if(monitoring&&policy.metrics.includes("cpu"))data["CPU %"]=a?.cpu??b?.cpu??null;
  if(monitoring&&policy.metrics.includes("ram"))data["RAM used / total"]=ram?Math.round((ram.total!-ram.free!)/1048576)+" / "+Math.round(ram.total!/1048576)+" MiB":null;
  if(monitoring&&policy.metrics.includes("uptime"))data.Uptime=a?.uptime??b?.uptime??null;
  if(policy.metrics.includes("poll"))data["Last Poll"]=seen;
  let counts:SubscriberCounts|null=null;
  let countsBasis:RouterCardData["countsBasis"]="accounts";
  if(mayViewCounts&&monitoring&&policy.metrics.includes("active")){
    counts=collection.discovery&&row?.counts?JSON.parse(row.counts) as SubscriberCounts:{total:null,online:null,offline:null,disabled:null};
    const observationAge=Date.now()-ms(row?.observed);
    const agentSeen=legacy.find(l=>l.mode_key==="outbound_agent")?.last_seen_at??null;
    if(row&&present("outbound_agent")&&agentOnline(agentSeen)){
      // This bounded receipt is a measurement only. It never certifies an
      // inventory page, a customer's offline state, or a session for Kick.
      let summary:AgentSummary|null=null;
      try{
        summary=await db.prepare(`SELECT s.total_pppoe,s.active_pppoe,s.disabled_pppoe,s.observed_at
          FROM mikrotik_agent_pppoe_summaries s JOIN mikrotik_router_agent_tokens a ON a.router_id=s.router_id
          WHERE s.tenant_id=? AND s.router_id=? AND a.is_active=1
            AND (s.token_hash=a.token_hash OR s.token_hash=a.pending_token_hash)`).bind(tenant,id).first<AgentSummary>();
      }catch(error){
        if(!(error instanceof Error)||!/no such table: (?:main\.)?mikrotik_agent_pppoe_summaries\b/i.test(error.message))throw error;
      }
      const age=Date.now()-ms(summary?.observed_at);
      if(summary&&age>=0&&age<=AGENT_SUMMARY_MAX_AGE_MS&&
        [summary.total_pppoe,summary.active_pppoe,summary.disabled_pppoe].every(n=>Number.isSafeInteger(n)&&n>=0)&&
        summary.active_pppoe<=summary.total_pppoe&&summary.disabled_pppoe<=summary.total_pppoe&&
        (Object.values(counts).some(value=>value===null)||ms(summary.observed_at)>=ms(row.collected))){
        counts={total:summary.total_pppoe,online:summary.active_pppoe,offline:summary.total_pppoe-summary.active_pppoe,disabled:summary.disabled_pppoe};
      }else if(counts.total===null&&observationAge>=0&&observationAge<=ACTIVE_OBSERVATION_MAX_AGE_MS&&row.active!==null){
        counts.online=row.active;countsBasis="sessions";
      }
    }
  }
  const online=Object.values(states).includes("Active")||heartbeatFresh(telemetry?.seen)?true:seen||Object.values(states).includes("Offline")?false:null;
  return {states,online,seen:policy.metrics.includes("poll")?seen:null,metrics:data,counts,countsBasis};
}

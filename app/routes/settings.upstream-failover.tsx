import {featureEnabled} from "../lib/enterprise-controls.server";
import {Form,useLoaderData,useActionData} from "react-router";
import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {useState} from "react";
import {isSameOrigin} from "../lib/auth.server";
import {installationTenant} from "../lib/installation-identity.server";
import {upstreamAdmin,upstreamRules,type UpstreamEnv} from "../lib/upstream-failover.server";
import {oracleRecordedHistoryMode,pinOraclePrimaryReader,readOracleGatewaySla,type OracleHistoryEnv,type OracleGatewaySlaSample,type OraclePrimaryReadSession} from "../lib/oracle-history.server";
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as UpstreamEnv & OracleHistoryEnv,actor=await upstreamAdmin(env,request);
 const {rules}=await upstreamRules(env);
 const ports=await env.DB.prepare("SELECT p.device_id,p.if_index,p.if_name,d.name FROM switch_snmp_ports_latest p JOIN network_devices d ON d.id=p.device_id ORDER BY d.name,p.if_index").all<{device_id:number;if_index:number;if_name:string;name:string}>();
 let sla:OracleGatewaySlaSample[]|null=null;
 if(await featureEnabled(env,"upstream_sla")){
  let mode:ReturnType<typeof oracleRecordedHistoryMode>;
  try {mode=oracleRecordedHistoryMode(env);}catch{throw new Response("Recorded history is temporarily unavailable",{status:503});}
  if(mode!=="disabled"){
   const tenant=await installationTenant(env);
   const scope=async()=>{
    const result=await env.DB.prepare("SELECT r.id FROM network_ingest_routers r WHERE r.is_active=1 AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.mikrotik_router_id AND m.tenant_id<>?) ORDER BY r.id LIMIT 5001").bind(tenant).all<{id:number}>();
    const ids=result.results?.map(row=>row.id);
    if(!ids||ids.length>5000||ids.some(id=>!Number.isSafeInteger(id)||id<=0))throw new Response("Recorded history is temporarily unavailable",{status:503});
    return ids;
   };
   const ids=await scope();
   if(ids.length){
    const recheck=async()=>{
     const current=await upstreamAdmin(env,new Request(request));
     if(current.staffId!==actor.staffId||await installationTenant(env)!==tenant||!await featureEnabled(env,"upstream_sla")||
        JSON.stringify(await scope())!==JSON.stringify(ids))throw new Response("Upstream history access changed",{status:403});
    };
    try {
     let primary:OraclePrimaryReadSession|undefined;
     let minimumThroughId:number;
     if(mode==="primary"){
      primary=await pinOraclePrimaryReader(env,env.DB,tenant,recheck);
      minimumThroughId=primary.throughIds.network_router_ping_samples;
     }else{
      const rawEnv=env as typeof env & import("../lib/raw-history-source.server").RawHistorySourceEnv;
      const rawSource=rawEnv.RAW_HISTORY_SOURCE_MODE&&rawEnv.RAW_HISTORY_SOURCE_MODE!=="disabled"
        ?await (await import("../lib/raw-history-source.server")).resolveRawHistorySource(rawEnv):env.DB;
      const latest=await rawSource.prepare("SELECT COALESCE(MAX(id),0) AS through_id FROM network_router_ping_samples").first<{through_id:number}>();
      if(!latest||!Number.isSafeInteger(latest.through_id)||latest.through_id<0)throw new Error("Recorded history unavailable");
      minimumThroughId=latest.through_id;
     }
     sla=await readOracleGatewaySla(env,{tenant,routerIds:ids,minimumThroughId,asOfMs:Date.now()},primary);
    }catch(error){
     if(error instanceof Response)throw error;
     throw new Response("Recorded history is temporarily unavailable",{status:503,headers:{"Cache-Control":"private, no-store"}});
    }
    await recheck();
   }else sla=[];
  }else sla=(await env.DB.prepare(`SELECT s.router_id,s.target_label,COUNT(*) samples,
   ROUND(100.0*SUM(s.status='online')/COUNT(*),2) availability,ROUND(AVG(CASE WHEN s.status='online' THEN s.latency_ms END),2) latency,
   ROUND(AVG(s.packet_loss),2) loss,MAX(s.source_timestamp) last_seen
   FROM network_router_ping_samples s JOIN network_ingest_routers r ON r.id=s.router_id AND r.is_active=1
   WHERE s.target_key='gateway' AND datetime(s.source_timestamp) BETWEEN datetime('now','-1 day') AND datetime('now')
   GROUP BY s.router_id,s.target_label ORDER BY s.router_id`).all<OracleGatewaySlaSample>()).results;
 }
 return {rules,ports:ports.results,sla};
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as UpstreamEnv,actor=await upstreamAdmin(env,request);
 if(request.method!=="POST"||!isSameOrigin(request))throw new Response("Invalid request",{status:403});
 const tenant=await installationTenant(env),f=await request.formData(),key=String(f.get("key")||""),label=String(f.get("label")||"").trim(),revision=Number(f.get("revision")||0);
 if(!/^[a-z][a-z0-9_-]{0,47}$/.test(key)||!Number.isSafeInteger(revision)||revision<0)throw new Response("Invalid rule",{status:400});
 const change=String(f.get("change")),enabled=change==="enable"?1:0;
 if(change==="disable"||change==="enable"||change==="remove"){
  const sql=change==="remove"?"DELETE FROM upstream_failover_rules WHERE enabled=0 AND tenant_id=? AND rule_key=? AND revision=?":"UPDATE upstream_failover_rules SET enabled=?,updated_by=?,revision=revision+1 WHERE tenant_id=? AND rule_key=? AND revision=?";
  const args=change==="remove"?[tenant,key,revision]:[enabled,actor.staffId,tenant,key,revision];
  const r=await env.DB.prepare(sql).bind(...args).run();return {message:r.meta.changes?"Rule updated":"Reload to use the latest rule revision"};
 }
 const parse=(k:string)=>{const v=String(f.get(k)||"");if(!/^\d+:\d+$/.test(v))throw new Response("Choose a measured port",{status:400});return v.split(":").map(Number)};
 const [p,i]=parse("primary"),[b,j]=parse("backup"),raw=String(f.get("ceiling")||""),cap=raw?Number(raw):null;
 if(!label||label.length>100||p===b&&i===j||cap!==null&&(!Number.isFinite(cap)||cap<=0||cap>1e7))throw new Response("Invalid traffic rule",{status:400});
 const count=await env.DB.prepare("SELECT count(*) AS n FROM switch_snmp_ports_latest WHERE (device_id=? AND if_index=?) OR (device_id=? AND if_index=?)").bind(p,i,b,j).first<{n:number}>();
 if(count?.n!==2)throw new Response("Measured interfaces required",{status:400});
 const q=revision?env.DB.prepare("UPDATE upstream_failover_rules SET label=?,primary_device=?,primary_if=?,backup_device=?,backup_if=?,ceiling_mbps=?,updated_by=?,revision=revision+1 WHERE tenant_id=? AND rule_key=? AND revision=? AND enabled=0").bind(label,p,i,b,j,cap,actor.staffId,tenant,key,revision):env.DB.prepare("INSERT OR IGNORE INTO upstream_failover_rules(label,primary_device,primary_if,backup_device,backup_if,ceiling_mbps,updated_by,tenant_id,rule_key) VALUES(?,?,?,?,?,?,?,?,?)").bind(label,p,i,b,j,cap,actor.staffId,tenant,key);
 return {message:(await q.run()).meta.changes?"Saved":"Rule changed or enabled. Reload before editing."};
}
type Data=Awaited<ReturnType<typeof loader>>;
function Fields({ports,rule}:{ports:Data["ports"];rule?:Data["rules"][number]}){
 const opts=ports.map(p=><option key={p.device_id+":"+p.if_index} value={p.device_id+":"+p.if_index}>{p.name} · {p.if_name}</option>);
 return <Form method="post" className="expired-grid"><input type="hidden" name="revision" value={rule?.revision||0}/><label>Rule key<input name="key" defaultValue={rule?.rule_key} readOnly={!!rule} pattern="[a-z][a-z0-9_-]*" required/></label><label>Traffic group<input name="label" placeholder="IIG, GGC, FNA or BDIX" defaultValue={rule?.label} required/></label><label>Primary interface<select name="primary" defaultValue={rule?rule.primary_device+":"+rule.primary_if:""} required><option value="">Select port</option>{opts}</select></label><label>Backup interface<select name="backup" defaultValue={rule?rule.backup_device+":"+rule.backup_if:""} required><option value="">Select port</option>{opts}</select></label><label>Shift above Mbps (optional)<input name="ceiling" type="number" min=".001" step="any" defaultValue={rule?.ceiling_mbps??""}/></label><button>Save rule</button></Form>;
}
import "../components/expired-portal.css";
export default function Upstreams(){
 const {rules,ports,sla}=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),[edit,setEdit]=useState("");
 return <main className="support-workspace"><h1>Upstream traffic &amp; failover</h1>{sla&&<section><h2>Upstream SLA observations · 24 hours</h2><p>Gateway reachability uses the probes received. Missing samples are excluded.</p>
 {sla.length?<table><thead><tr>{["Router","Gateway","Probes","Reachable","Mean latency","Mean loss","Last observation"].map(c=><th key={c}>{c}</th>)}</tr></thead>
 <tbody>{sla.map(r=><tr key={r.router_id+"-"+r.target_label}><td>{r.router_id}</td><td>{r.target_label}</td><td>{r.samples}</td><td>{r.availability}%</td><td>{r.latency===null?"—":r.latency+" ms"}</td><td>{r.loss===null?"—":r.loss+"%"}</td><td>{r.last_seen}</td></tr>)}</tbody></table>:<p>No gateway probes in this period.</p>}</section>}{result&&<p role="status">{result.message}</p>}
 <details><summary>Add traffic group</summary><Fields ports={ports}/></details>
 {rules.map(r=><section key={r.rule_key} className="expired-editor"><h2>{r.label}</h2>
 <Form method="post"><input type="hidden" name="key" value={r.rule_key}/><input type="hidden" name="revision" value={r.revision}/><button name="change" value={r.enabled?"disable":"enable"}>{r.enabled?"Turn automation OFF":"Turn automation ON"}</button>{!r.enabled&&<><button type="button" onClick={()=>setEdit(edit===r.rule_key?"":r.rule_key)}>Edit</button><button name="change" value="remove">Remove</button></>}</Form>
 {!r.enabled&&edit===r.rule_key&&<Fields ports={ports} rule={r}/>}
 {!!r.enabled&&<dl>{[["Primary",r.ps,r.prx,r.ptx,r.pt],["Backup",r.bs,r.brx,r.btx,r.bt]].map(([k,s,rx,tx,at])=><div key={k}><dt>{k}</dt><dd>{s||"Unknown"} · RX {rx==null?"—":(Number(rx)/1e6).toFixed(2)} / TX {tx==null?"—":(Number(tx)/1e6).toFixed(2)} Mbps · {at||"Awaiting observation"}</dd></div>)}<dt>Requested path</dt><dd>{r.desired}</dd><dt>Last agent receipt</dt><dd>{r.applied||"Awaiting verified agent"}</dd></dl>}
 </section>)}</main>
}

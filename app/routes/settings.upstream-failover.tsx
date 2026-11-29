import {Form,useLoaderData,useActionData} from "react-router";
import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {useState} from "react";
import {isSameOrigin} from "../lib/auth.server";
import {installationTenant} from "../lib/installation-identity.server";
import {upstreamAdmin,upstreamRules,type UpstreamEnv} from "../lib/upstream-failover.server";
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as UpstreamEnv;await upstreamAdmin(env,request);
 const {rules}=await upstreamRules(env);
 const ports=await env.DB.prepare("SELECT p.device_id,p.if_index,p.if_name,d.name FROM switch_snmp_ports_latest p JOIN network_devices d ON d.id=p.device_id ORDER BY d.name,p.if_index").all<{device_id:number;if_index:number;if_name:string;name:string}>();
 return {rules,ports:ports.results};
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
 const {rules,ports}=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),[edit,setEdit]=useState("");
 return <main className="support-workspace"><h1>Upstream traffic &amp; failover</h1>{result&&<p role="status">{result.message}</p>}
 <details><summary>Add traffic group</summary><Fields ports={ports}/></details>
 {rules.map(r=><section key={r.rule_key} className="expired-editor"><h2>{r.label}</h2>
 <Form method="post"><input type="hidden" name="key" value={r.rule_key}/><input type="hidden" name="revision" value={r.revision}/><button name="change" value={r.enabled?"disable":"enable"}>{r.enabled?"Turn automation OFF":"Turn automation ON"}</button>{!r.enabled&&<><button type="button" onClick={()=>setEdit(edit===r.rule_key?"":r.rule_key)}>Edit</button><button name="change" value="remove">Remove</button></>}</Form>
 {!r.enabled&&edit===r.rule_key&&<Fields ports={ports} rule={r}/>}
 {!!r.enabled&&<dl>{[["Primary",r.ps,r.prx,r.ptx,r.pt],["Backup",r.bs,r.brx,r.btx,r.bt]].map(([k,s,rx,tx,at])=><div key={k}><dt>{k}</dt><dd>{s||"Unknown"} · RX {rx==null?"—":(Number(rx)/1e6).toFixed(2)} / TX {tx==null?"—":(Number(tx)/1e6).toFixed(2)} Mbps · {at||"Awaiting observation"}</dd></div>)}<dt>Requested path</dt><dd>{r.desired}</dd><dt>Last agent receipt</dt><dd>{r.applied||"Awaiting verified agent"}</dd></dl>}
 </section>)}</main>
}

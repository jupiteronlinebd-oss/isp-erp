import { useState } from "react";
import { Link, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import agent from "../../packages/portable-log-agent/agent.mjs?raw";
import ubuntu from "../../packages/portable-log-agent/install-ubuntu.sh?raw";
import windows from "../../packages/portable-log-agent/install-windows.ps1?raw";
import dockerfile from "../../packages/portable-log-agent/Dockerfile?raw";
import compose from "../../packages/portable-log-agent/docker-compose.yml?raw";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";

const files:Record<string,{body:string;type:string;name:string}>={
 agent:{body:agent,type:"text/javascript; charset=utf-8",name:"agent.mjs"},
 ubuntu:{body:ubuntu,type:"text/plain; charset=utf-8",name:"install-ubuntu.sh"},
 windows:{body:windows,type:"text/plain; charset=utf-8",name:"install-windows.ps1"},
 dockerfile:{body:dockerfile,type:"text/plain; charset=utf-8",name:"Dockerfile"},
 compose:{body:compose,type:"text/plain; charset=utf-8",name:"docker-compose.yml"}
};
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,session=await getStaffSession(env,request);
 if(!session)throw new Response("Unauthorized",{status:401});
 if(!(session.role==="admin"||session.role==="super_admin"))throw new Response("Forbidden",{status:403});
 const asset=new URL(request.url).searchParams.get("asset");
 if(asset){const file=files[asset];if(!file)throw new Response("Not found",{status:404});return new Response(file.body,{headers:{"Content-Type":file.type,"Content-Disposition":'attachment; filename="'+file.name+'"',"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});}
 return {base:new URL(request.url).origin};
}
const card:React.CSSProperties={border:"1px solid #dbe3ef",borderRadius:14,background:"#fff",padding:18};
const copyBtn:React.CSSProperties={border:0,borderRadius:8,padding:"9px 12px",background:"#174ea6",color:"#fff",fontWeight:700};
export default function LogAgentDownloads(){
 const {base}=useLoaderData<typeof loader>();const [copied,setCopied]=useState("");
 const command='tmp="$(mktemp -d)" && curl -fsSL "'+base+'/downloads/log-agent?asset=agent" -o "$tmp/agent.mjs" && curl -fsSL "'+base+'/downloads/log-agent?asset=ubuntu" -o "$tmp/install-ubuntu.sh" && sudo sh "$tmp/install-ubuntu.sh"';
 const copy=async(text:string,key:string)=>{await navigator.clipboard.writeText(text);setCopied(key);window.setTimeout(()=>setCopied(""),1800)};
 return <main style={{maxWidth:1120,margin:"0 auto",padding:"22px 16px",display:"grid",gap:16,color:"#172033"}}>
  <header><small style={{color:"#64748b"}}>Log & BTRC / Downloads</small><h1 style={{fontSize:28,margin:"5px 0"}}>Download Portable Log Agent</h1><p style={{color:"#64748b"}}>Download the existing agent runner and installation files from this ERP. Pairing credentials must be provisioned securely on the target host.</p></header>
  <nav aria-label="Log and BTRC sections" style={{position:"sticky",top:0,zIndex:5,display:"flex",gap:6,overflowX:"auto",padding:6,background:"#f1f5f9",borderRadius:12}}><Link to="/btrc/log-control" style={{padding:10,color:"#174ea6",fontWeight:700,whiteSpace:"nowrap"}}>Log Servers & Failover</Link><Link to="/btrc/log-control?tab=forensic" style={{padding:10,color:"#174ea6",fontWeight:700,whiteSpace:"nowrap"}}>BTRC Forensic Search</Link><Link to="/btrc/log-control?tab=disk" style={{padding:10,color:"#174ea6",fontWeight:700,whiteSpace:"nowrap"}}>Built-in & VPS Disk Settings</Link><Link to="/downloads/log-agent" aria-current="page" style={{padding:10,color:"#174ea6",fontWeight:700,whiteSpace:"nowrap"}}>Download Portable Agent</Link></nav>
  <section style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(250px,1fr))",gap:14}}>
   <article style={card}><h2>Windows</h2><p>Install Node.js 22+, download both files, securely provision the protected ProgramData config, then run elevated PowerShell.</p><a href="/downloads/log-agent?asset=agent" download>Download agent.mjs</a><br/><a href="/downloads/log-agent?asset=windows" download>Download install-windows.ps1</a><pre style={{whiteSpace:"pre-wrap",fontSize:12}}>ProgramData/JupiterBDLogAgent/agent-env.json</pre></article>
   <article style={card}><h2>Ubuntu / Linux</h2><p>Requires Node.js 22+, systemd and a root-owned environment file. The installer does not accept credentials in shell arguments.</p><button style={copyBtn} onClick={()=>copy(command,"linux")}>{copied==="linux"?"Copied":"Copy one-line installer command"}</button><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",fontSize:11,background:"#f8fafc",padding:10,borderRadius:8}}>{command}</pre><a href="/downloads/log-agent?asset=ubuntu" download>Download install-ubuntu.sh</a><p style={{fontSize:12,color:"#64748b"}}>Provision /etc/jupiterbd-log-agent.env with the pairing URL, token, server ID and allowed router source IPs before running the command.</p></article>
   <article style={card}><h2>Docker</h2><p>Use the existing Dockerfile and Compose file with a protected .agent.env, a persistent volume and a restricted firewall rule.</p><a href="/downloads/log-agent?asset=agent" download>Download agent.mjs</a><br/><a href="/downloads/log-agent?asset=dockerfile" download>Download Dockerfile</a><br/><a href="/downloads/log-agent?asset=compose" download>Download docker-compose.yml</a></article>
  </section>
  <section style={card}><h2>Security and runtime notes</h2><ul><li>Pairing token is one-time visible; store it in a protected OS secret file.</li><li>Set LOG_ALLOWED_SOURCE_IPS to explicitly permitted router IPv4 addresses.</li><li>Raw syslog data is not proof of subscriber attribution; use the ERP forensic search for audited canonical NAT mappings.</li><li>Agent ingestion, disk retention and remote config are heartbeat based; verify the target host reports the desired configuration revision before treating it as applied.</li></ul></section>
 </main>;
}

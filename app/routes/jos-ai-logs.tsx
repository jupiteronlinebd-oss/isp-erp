import { useUiLanguage } from "../lib/use-ui-language";
import { useEffect, useState } from "react";

type LogRow = {
  id:number; interaction_id:string; event_type:string; actor_type:string; actor_id:string|null;
  actor_role:string|null; actor_label:string|null; session_id:string|null; prompt_text:string|null;
  response_text:string|null; task_name:string|null; tool_name:string|null; permission_scope_json:string|null;
  input_json:string|null; output_json:string|null; status:string; error_text:string|null;
  ip_address:string|null; user_agent:string|null; created_at:string;
};
const panel:React.CSSProperties={background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:16};
const muted:React.CSSProperties={fontSize:12,color:"#64748b"};
function JsonBlock({value,t}:{value:string|null;t:(value:string)=>string}){if(!value)return <span style={muted}>{t("No data recorded")}</span>;try{return <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",fontSize:11,background:"#f6f8fb",padding:10,borderRadius:8,margin:"6px 0"}}>{JSON.stringify(JSON.parse(value),null,2)}</pre>}catch{return <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",fontSize:11}}>{value}</pre>}}
export default function JosAiLogsPage(){
  const { t } = useUiLanguage();
 const [rows,setRows]=useState<LogRow[]>([]);const [loading,setLoading]=useState(true);const [error,setError]=useState("");
 const [eventType,setEventType]=useState("");const [actorType,setActorType]=useState("");const [expanded,setExpanded]=useState<number|null>(null);
 const load=async()=>{setLoading(true);setError("");try{const q=new URLSearchParams({limit:"500"});if(eventType)q.set("event_type",eventType);if(actorType)q.set("actor_type",actorType);const r=await fetch("/api/jos-ai-logs?"+q.toString(),{credentials:"same-origin",headers:{Accept:"application/json"}});const d=await r.json() as any;if(!r.ok||!d.success)throw new Error(d.error||"Could not load Jos AI logs");setRows(Array.isArray(d.data)?d.data:[]);}catch(e){setError(e instanceof Error?e.message:"Unable to load logs");}finally{setLoading(false);}};
 useEffect(()=>{void load();},[eventType,actorType]);
 const field:React.CSSProperties={padding:"9px 10px",border:"1px solid #d5dee8",borderRadius:8,background:"#fff",fontSize:13};
 return <main style={{maxWidth:1500,margin:"0 auto",padding:18,display:"grid",gap:14}}>
  <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}>
   <div><div style={{fontSize:12,color:"#64748b",fontWeight:700}}>{t("SUPER ADMIN CONTROL CENTER")}</div><h1 style={{margin:"4px 0",color:"#173047"}}>{t("Jos AI — Activity & Audit Logs")}</h1><p style={{...muted,margin:0}}>Prompts, AI responses, task instructions, permission scope, tool calls and execution outcomes.</p></div>
   <button onClick={()=>void load()} style={{...field,fontWeight:700,cursor:"pointer"}}>↻ Refresh</button>
  </header>
  <section style={{...panel,display:"flex",gap:10,flexWrap:"wrap",alignItems:"center"}}>
   <label style={{display:"grid",gap:4,...muted}}>{t("Event Type")}<select value={eventType} onChange={e=>setEventType(e.target.value)} style={field}><option value="">{t("All events")}</option>{["prompt_received","response_generated","task_proposed","task_approved","task_rejected","tool_started","tool_completed","tool_failed","conversation_closed"].map(x=><option key={x} value={x}>{x.replaceAll("_"," ")}</option>)}</select></label>
   <label style={{display:"grid",gap:4,...muted}}>{t("Actor")}<select value={actorType} onChange={e=>setActorType(e.target.value)} style={field}><option value="">{t("All actors")}</option>{["super_admin","staff","client","system"].map(x=><option key={x} value={x}>{x.replaceAll("_"," ")}</option>)}</select></label>
   <div style={{marginLeft:"auto",fontSize:12,color:"#64748b"}}>{rows.length} records · newest first · max 500</div>
  </section>
  {error&&<div role="alert" style={{...panel,color:"#a12626",background:"#fff5f4"}}>{error}</div>}
  {loading?<div style={panel}>{t("Loading Jos AI audit logs…")}</div>:rows.length===0?<div style={{...panel,textAlign:"center",color:"#64748b"}}><strong style={{display:"block",color:"#173047",marginBottom:5}}>{t("No Jos AI activity recorded yet")}</strong>Logs will appear here after the Jos AI integration starts writing prompt, response and action events.</div>:rows.map(x=><section key={x.id} style={panel}>
   <button onClick={()=>setExpanded(expanded===x.id?null:x.id)} style={{display:"flex",width:"100%",border:0,padding:0,background:"transparent",textAlign:"left",alignItems:"center",gap:10,cursor:"pointer",flexWrap:"wrap",color:"#173047"}}>
    <strong style={{fontSize:13}}>{x.event_type.replaceAll("_"," ")}</strong><span style={{...muted}}>{x.actor_label||x.actor_type} · {x.actor_role||"role n/a"}</span><span style={{...muted,marginLeft:"auto"}}>{x.created_at}</span><span style={{fontSize:12}}> {expanded===x.id?"▲":"▼"} </span>
   </button>
   <div style={{...muted,marginTop:7}}>Interaction: {x.interaction_id} · Status: {x.status}{x.task_name?" · Task: "+x.task_name:""}{x.tool_name?" · Tool: "+x.tool_name:""}</div>
   {expanded===x.id&&<div style={{display:"grid",gap:10,marginTop:12}}>
    <div><strong style={{fontSize:12}}>{t("User Prompt / Instruction")}</strong><div style={{whiteSpace:"pre-wrap",fontSize:13,background:"#f6f8fb",padding:10,borderRadius:8,marginTop:5}}>{x.prompt_text||"Not recorded for this event"}</div></div>
    <div><strong style={{fontSize:12}}>{t("Jos AI Response")}</strong><div style={{whiteSpace:"pre-wrap",fontSize:13,background:"#f6f8fb",padding:10,borderRadius:8,marginTop:5}}>{x.response_text||"Not recorded for this event"}</div></div>
    <div><strong style={{fontSize:12}}>{t("Permission Scope")}</strong><JsonBlock value={x.permission_scope_json} t={t}/></div>
    <div><strong style={{fontSize:12}}>{t("Tool Input")}</strong><JsonBlock value={x.input_json} t={t}/></div>
    <div><strong style={{fontSize:12}}>{t("Tool Output / Result")}</strong><JsonBlock value={x.output_json} t={t}/></div>
    {x.error_text&&<div style={{color:"#a12626"}}><strong style={{fontSize:12}}>{t("Error")}</strong><p style={{fontSize:12,whiteSpace:"pre-wrap"}}>{x.error_text}</p></div>}
    <div style={muted}>Actor ID: {x.actor_id||"—"} · Session: {x.session_id||"—"} · IP: {x.ip_address||"—"} · User Agent: {x.user_agent||"—"}</div>
   </div>}
  </section>)}
  <p style={{...muted,margin:0}}>Restricted to the Super Admin role on the server. Logs are append-only by design; no edit or delete controls are provided. Avoid placing passwords, API keys or full payment credentials in AI prompts or tool payloads.</p>
 </main>;
}

import {useEffect,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
type Mode={mode_key:"direct_rest"|"tunnel_rest"|"outbound_agent"; priority:number;enabled:number;
  endpoint_url:string|null;health_status:string;latency_ms:number|null;last_checked_at:string|null;
  last_seen_at:string|null;last_error:string|null;is_active_route:number;username?:string;password?:string};
type SettingsResult={success:boolean;modes:Mode[];error?:string};
const labels={direct_rest:"Direct REST",tunnel_rest:"Cloudflare Zero Trust / Tunnel REST",outbound_agent:"Outbound HTTPS Agent"};
const priorityLabels=["Primary (1st)","Secondary (2nd)","Tertiary (3rd)"] as const;
// Swap by stable mode key, not object identity or visual array index. The
// server already requires exactly one of each rank; the UI keeps that invariant.
export function reorderRouterModes<T extends {mode_key:string;priority:number}>(rows:readonly T[],key:string,priority:number):T[]{
  const selected=rows.find(row=>row.mode_key===key);
  if(!selected||![1,2,3].includes(priority)||selected.priority===priority)return [...rows];
  const previous=selected.priority;
  return rows.map(row=>row.mode_key===key?{...row,priority}:row.priority===priority?{...row,priority:previous}:row);
}
const url="/api/mikrotik/connection-modes";
export function RouterFailoverSettings({id,name,canManage,onInstall,autoProbe=true,compact=false}:{id:number;name:string;canManage:boolean;onInstall?:()=>void;autoProbe?:boolean;compact?:boolean}){
  const {t}=useUiLanguage();
  const [live,setLive]=useState<Mode[]>([]),[draft,setDraft]=useState<Mode[]|null>(null);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    let loading=false;
    async function refresh(){
      if(loading||document.visibilityState==="hidden")return;
      loading=true;
      try{
        const r=await fetch(url+"?router_id="+id,{signal:controller.signal,cache:"no-store"});
        const j=await r.json() as SettingsResult;
        if(!r.ok||!j.success)throw Error(j.error||"Could not load connections");
        let latest=j.modes as Mode[];
        const stale=latest.some(m=>m.enabled && m.mode_key!=="outbound_agent" && (!m.last_checked_at ||
          Date.now()-Date.parse(m.last_checked_at.replace(" ","T")+"Z")>=30000));
        if(autoProbe && canManage && stale){
          const probe=await fetch(url,{method:"POST",signal:controller.signal,headers:{"Content-Type":"application/json"},
            body:JSON.stringify({op:"test_all",router_id:id})});
          const checked=await probe.json() as SettingsResult;
          if(probe.ok && checked.success)latest=checked.modes;
        }
        if(!controller.signal.aborted)setLive(latest);
      }catch(e){if(!controller.signal.aborted)setMessage(e instanceof Error?e.message:"Connection check failed");}
      finally{loading=false;}
    }
    void refresh();const interval=setInterval(refresh,15000);
    document.addEventListener("visibilitychange",refresh);
    return ()=>{controller.abort();clearInterval(interval);document.removeEventListener("visibilitychange",refresh);};
  },[id,canManage,autoProbe]);
  const edit=(key:string,fields:Partial<Mode>)=>setDraft(old=>(old??live).map(m=>m.mode_key===key?{...m,...fields}:m));
  async function send(op:"save"|"test_all"){
    setBusy(true);setMessage("");
    try{
      const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
        op,router_id:id,modes:(draft??live).map(m=>({...m,enabled:!!m.enabled}))})});
      const j=await r.json() as SettingsResult;if(!r.ok||!j.success)throw Error(j.error||"Request failed");
      setLive(j.modes);if(op==="save")setDraft(null);
      setMessage(t(op==="save"?"Connection settings saved":"Health check complete"));
    }catch(e){setMessage(e instanceof Error?e.message:"Request failed");}finally{setBusy(false);}
  }
  const active=live.find(m=>m.enabled&&m.is_active_route);
  const orderedModes=[...(draft??live)].sort((a,b)=>a.priority-b.priority);
  return <section className={"nm-failover-settings"+(compact?" nm-failover-compact":"")} data-section-key="mikrotik-connection-settings" aria-label={t("Router connection settings")} style={{display:"grid",gap:10,padding:16}}>
    <h3>{name} · {t("Router connections")}</h3>
    {live.length>0&&<strong>{active?"⚡ "+t("Active path")+" · "+t(labels[active.mode_key]):t("No confirmed active path")}</strong>}
    <p style={{margin:0,fontSize:13}}>{t("Choose each connection as primary, secondary or tertiary. Changing a priority swaps the two ranks. Disabled paths are skipped. Saving priorities does not verify or establish a connection.")}</p>
    {orderedModes.map(m=>{
      const state=live.find(r=>r.mode_key===m.mode_key)??m;
      const badge=!state.enabled?t("Disabled"):state.health_status==="connected"?"🟢 "+t("Connected"):state.health_status==="stale"?t("Last check expired"):state.health_status==="not_tested"?t("Not tested"):state.health_status==="unreachable"?"⚠️ "+t("Unreachable"):"🔴 "+t("Disconnected");
      return <fieldset data-mode={m.mode_key} key={m.mode_key} disabled={!canManage||busy} style={{display:"grid",gap:6}}>
        <legend>{t(priorityLabels[m.priority-1]??"Priority")} · {t(labels[m.mode_key])}</legend><strong>{badge}</strong>
        <label className="nm-mode-switch"><input name={m.mode_key+"-enabled"} type="checkbox" role="switch" checked={!!m.enabled} onChange={e=>edit(m.mode_key,{enabled:Number(e.target.checked)})}/> {t("Enabled")}</label>
        <label>{t("Priority")} <select name={m.mode_key+"-priority"} value={m.priority} onChange={e=>{
          const n=Number(e.target.value);setDraft(previous=>reorderRouterModes(previous??live,m.mode_key,n));
        }}>{priorityLabels.map((label,index)=><option key={index+1} value={index+1}>{t(label)}</option>)}</select></label>
        {m.mode_key==="tunnel_rest"&&<small>{t("Optional tunnel path. Configure and verify protected access before enabling. This setting does not create a Cloudflare Tunnel or Access policy.")}</small>}
        {m.mode_key!=="outbound_agent"&&<>
          <label>{t("HTTPS REST endpoint")} <input type="url" value={m.endpoint_url??""} placeholder="https://router.example/rest" onChange={e=>edit(m.mode_key,{endpoint_url:e.target.value})}/></label>
          {canManage&&<details><summary>{t("Set endpoint credentials")}</summary>
            <label>{t("Username")} <input autoComplete="off" value={m.username??""} onChange={e=>edit(m.mode_key,{username:e.target.value})}/></label>
            <label>{t("Password")} <input type="password" autoComplete="new-password" value={m.password??""} onChange={e=>edit(m.mode_key,{password:e.target.value})}/></label>
          </details>}
          {state.latency_ms!=null&&<small>{t("REST latency")} · {state.latency_ms} ms</small>}
          {state.last_checked_at&&<small>{t("Last checked")} · {state.last_checked_at} UTC</small>}
        </>}
        {m.mode_key==="outbound_agent"&&<small>{t("Last seen")} · {state.last_seen_at?state.last_seen_at+" UTC":t("Never")}</small>}
        {m.mode_key==="outbound_agent"&&!!state.enabled&&canManage&&onInstall&&<button type="button" onClick={onInstall}>{t("Set up two router scripts")}</button>}
        {!!state.last_error&&<small>{state.last_error}</small>}
      </fieldset>;
    })}
    {canManage&&<div><button type="button" disabled={busy||!draft} onClick={()=>void send("save")}>{t("Save priorities")}</button>{" "}
      <button type="button" disabled={busy||!!draft||!live.length} onClick={()=>void send("test_all")}>{t("Test All Connections")}</button></div>}
    {message&&<span role="status">{message}</span>}
  </section>;
}

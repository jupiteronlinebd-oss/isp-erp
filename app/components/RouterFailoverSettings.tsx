import {useEffect,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
type Mode={mode_key:"direct_rest"|"tunnel_rest"|"outbound_agent"; priority:number;enabled:number;
  endpoint_url:string|null;health_status:string;latency_ms:number|null;last_checked_at:string|null;
  last_seen_at:string|null;last_error:string|null;is_active_route:number;username?:string;password?:string};
type Maintenance={paused:number;revision:number;outage_delay_minutes:number|null};
type Candidate={id:number;source:number|null;source_name:string|null;name:string;client_code:string};
type NightSettings={profiles:string[];schedule:{zone:string;start_min:number;end_min:number;base_profile:string;boost_profile:string;enabled:number;revision:number}|null};
const clock=(minutes:number)=>String(Math.floor(minutes/60)).padStart(2,"0")+":"+String(minutes%60).padStart(2,"0");
type StandbySettings={sources:{id:number;name:string}[];plans:{source_id:number;mode:string;delay_minutes:number;revision:number}[]};
type SettingsResult={delivery?:{mode:string;revision:number}|null;standby?:StandbySettings|null;night?:NightSettings|null;canSetConflict?:boolean;conflict?:{mode:string;revision:number}|null;reprovision?:boolean;snapshots?:boolean;maintenance:Maintenance;success:boolean;modes:Mode[];error?:string};
const labels={direct_rest:"Mode 1 · Direct REST",tunnel_rest:"Mode 2 · Tunnel REST",outbound_agent:"Mode 3 · Outbound agent"};
const url="/api/mikrotik/connection-modes";
export function RouterFailoverSettings({id,name,canManage,onInstall,autoProbe=true,compact=false}:{id:number;name:string;canManage:boolean;onInstall?:()=>void;autoProbe?:boolean;compact?:boolean}){
  const {t}=useUiLanguage();
  const [live,setLive]=useState<Mode[]>([]),[draft,setDraft]=useState<Mode[]|null>(null);
  const [reprovision,setReprovision]=useState(false),[candidates,setCandidates]=useState<Candidate[]>([]),[selected,setSelected]=useState<number[]>([]),[cursor,setCursor]=useState(0);
  const [delivery,setDelivery]=useState<SettingsResult["delivery"]>(null);
  const [standby,setStandby]=useState<StandbySettings|null>(null),[sourceId,setSourceId]=useState(0);
  const [night,setNight]=useState<NightSettings|null>(null);
  const [canSetConflict,setCanSetConflict]=useState(false),[conflict,setConflict]=useState<SettingsResult["conflict"]>(null);
  const [snapshots,setSnapshots]=useState(false);
  const [maintenance,setMaintenance]=useState<Maintenance|null>(null);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState("");
  useEffect(()=>{
    setCandidates([]);setSelected([]);setCursor(0);setReprovision(false);setSnapshots(false);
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
        if(autoProbe && canManage && stale && !j.maintenance?.paused){
          const probe=await fetch(url,{method:"POST",signal:controller.signal,headers:{"Content-Type":"application/json"},
            body:JSON.stringify({op:"test_all",router_id:id})});
          const checked=await probe.json() as SettingsResult;
          if(probe.ok && checked.success)latest=checked.modes;
        }
        if(!controller.signal.aborted){setLive(latest);setMaintenance(j.maintenance);setSnapshots(j.snapshots===true);setReprovision(j.reprovision===true);setDelivery(j.delivery);setStandby(j.standby||null);setNight(j.night||null);setConflict(j.conflict);setCanSetConflict(j.canSetConflict===true);}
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
  const [delay,setDelay]=useState<string|null>(null);
  async function updateMaintenance(paused:boolean,minutes:number|null){
   if(!maintenance)return;
   setBusy(true);
   try{
    const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({op:"maintenance",router_id:id,paused,revision:maintenance.revision,outage_delay_minutes:minutes})});
    const j=await r.json() as SettingsResult;
    if(!r.ok)throw Error(j.error||"Could not save maintenance settings");
    setMaintenance(j.maintenance);setDelay(null);setMessage(t("Saved"));
   }catch(err){setMessage(err instanceof Error?err.message:"Could not save");}finally{setBusy(false);}
  }
  async function loadCandidates(after:number){
   setBusy(true);
   try{const r=await fetch(url+"?view=candidates&router_id="+id+"&after="+after,{cache:"no-store"});if(!r.ok)throw Error("Could not load eligible customers");
    const payload=await r.json() as {candidates:Candidate[]};setCandidates(payload.candidates);setSelected([]);setCursor(after);
   }catch(e){setMessage(e instanceof Error?e.message:"Could not load");}finally{setBusy(false);}
  }
  async function pushSelected(){
   setBusy(true);
   try{const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({op:"bulk_reprovision",router_id:id,customers:candidates.filter(c=>selected.includes(c.id)).map(c=>({id:c.id,source:c.source}))})});
    if(!r.ok)throw Error("Router reassignment failed");
    const payload=await r.json() as {moved:number};setMessage(payload.moved+" customers assigned and queued out of "+selected.length);await loadCandidates(cursor);
   }catch(e){setMessage(e instanceof Error?e.message:"Push failed");}finally{setBusy(false);}
  }
  const standbyPlan=standby?.plans.find(p=>p.source_id===sourceId);
  const active=live.find(m=>m.is_active_route);
  return <section className={"nm-failover-settings"+(compact?" nm-failover-compact":"")} data-section-key="mikrotik-connection-settings" aria-label={t("Router connection settings")} style={{display:"grid",gap:10,padding:16}}>
    <h3>{name} · {t("Router connections")}</h3>
    {canManage&&maintenance&&<div><label><input type="checkbox" checked={!!maintenance.paused} disabled={busy} onChange={e=>void updateMaintenance(e.target.checked,maintenance.outage_delay_minutes)}/> Temporary Off / Maintenance Mode</label>
     <form onSubmit={e=>{e.preventDefault();const value=delay??String(maintenance.outage_delay_minutes??"");void updateMaintenance(!!maintenance.paused,value===""?null:Number(value));}}>
      <label>Outage alert delay (minutes) <input type="number" min="1" max="1440" value={delay??maintenance.outage_delay_minutes??""} placeholder="Use alert rule" onChange={e=>setDelay(e.target.value)}/></label> <button disabled={busy||delay===null}>Save delay</button>
     </form></div>}
    {canSetConflict&&canManage&&<form key={id+"-delivery-"+(delivery?.revision??0)} onSubmit={async e=>{
      e.preventDefault();const f=new FormData(e.currentTarget);const release=((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement|null)?.value==="release";setBusy(true);
      try{const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({op:"delivery",router_id:id,revision:delivery?.revision??0,mode:release?"manual":f.get("mode"),release})});
       if(!r.ok)throw Error("Queue policy changed or unavailable");const v=await r.json() as SettingsResult;setDelivery(v.delivery);setMessage(release?"Current pending batch approved":"Queue policy saved");
      }catch(err){setMessage(err instanceof Error?err.message:"Could not save");}finally{setBusy(false);}
     }}><label>Offline sync policy <select name="mode" defaultValue={delivery?.mode||"auto"}><option value="auto">Automatic retry on reconnect</option><option value="manual">Manual batch push</option><option value="strict">Strict online-only</option></select></label>
      <button disabled={busy}>Save policy</button>{delivery?.mode==="manual"&&<button value="release" disabled={busy}>Release current pending batch</button>}</form>}
    {standby&&standby.sources.length>0&&canManage&&<details><summary>Standby router failover</summary>
     <label>Source router <select value={sourceId} onChange={e=>setSourceId(Number(e.target.value))}><option value={0}>Select</option>{standby.sources.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
     {sourceId>0&&<form key={sourceId+"-"+(standbyPlan?.revision??0)} onSubmit={async e=>{
      e.preventDefault();const f=new FormData(e.currentTarget);setBusy(true);
      try{const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({op:"standby",router_id:id,source:sourceId,mode:f.get("mode"),delay:Number(f.get("delay")),revision:standbyPlan?.revision??0})});
       if(!r.ok)throw Error("Standby assignment unavailable");const value=await r.json() as SettingsResult;setStandby(value.standby||null);setMessage("Standby assignment saved");
      }catch(e){setMessage(e instanceof Error?e.message:"Could not save");}finally{setBusy(false);}
     }}><label>Failover <select name="mode" defaultValue={standbyPlan?.mode||"manual"}><option value="manual">Manual batch push</option><option value="auto">Automatic after source retirement</option></select></label>
      <label>Delay in minutes <input type="number" min="1" max="1440" name="delay" defaultValue={standbyPlan?.delay_minutes??15} required/></label>
      <p>Automatic recovery requires an inactive source with no recent heartbeat, a connected standby in the same branch and POP, and matching profiles.</p><button disabled={busy}>Save standby</button></form>}
    </details>}
    {night&&canManage&&<details><summary>Off-peak night speed boost</summary><form key={String(id)+"-"+(night.schedule?.revision??0)} onSubmit={async e=>{
     e.preventDefault();const f=new FormData(e.currentTarget);const minutes=(k:string)=>{const [h,m]=String(f.get(k)).split(":").map(Number);return 60*h+m;};
     setBusy(true);
     try{const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({op:"night_schedule",router_id:id,schedule:{enabled:f.has("enabled")?1:0,zone:f.get("zone"),start_min:minutes("start"),end_min:minutes("end"),base_profile:f.get("base"),boost_profile:f.get("boost"),revision:night.schedule?.revision??0}})});
      if(!r.ok)throw Error("Check router connection, profiles, time zone and schedule revision");const v=await r.json() as SettingsResult;setNight(v.night||null);setMessage("Schedule saved");
     }catch(err){setMessage(err instanceof Error?err.message:"Could not save");}finally{setBusy(false);}
    }}><label><input name="enabled" type="checkbox" defaultChecked={!!night.schedule?.enabled}/> Enable schedule</label>
     <label>Time zone <input name="zone" required defaultValue={night.schedule?.zone||Intl.DateTimeFormat().resolvedOptions().timeZone}/></label>
     <label>Start <input type="time" name="start" required defaultValue={clock(night.schedule?.start_min??0)}/></label>
     <label>End <input type="time" name="end" required defaultValue={clock(night.schedule?.end_min??360)}/></label>
     <label>Daytime profile <select name="base" required defaultValue={night.schedule?.base_profile||""}><option value="">Select</option>{night.profiles.map(p=><option key={p}>{p}</option>)}</select></label>
     <label>Off-peak profile <select name="boost" required defaultValue={night.schedule?.boost_profile||""}><option value="">Select</option>{night.profiles.map(p=><option key={p}>{p}</option>)}</select></label>
     <p>The scheduler changes the profile on verified ERP-owned PPPoE accounts and restores it after the window.</p><button disabled={busy}>Save schedule</button>
    </form></details>}
    {canSetConflict&&canManage&&<form key={id+":"+(conflict?.revision??0)} onSubmit={async e=>{
     e.preventDefault();setBusy(true);const mode=String(new FormData(e.currentTarget).get("mode"));
     try{const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({op:"conflict_policy",router_id:id,revision:conflict?.revision??0,mode})});
      const payload=await r.json() as SettingsResult;if(!r.ok)throw Error(payload.error||"Could not save policy");setConflict(payload.conflict);setMessage("Conflict policy saved");
     }catch(err){setMessage(err instanceof Error?err.message:"Could not save");}finally{setBusy(false);}
    }}><label>RouterOS conflict policy <select name="mode" defaultValue={conflict?.mode||"hybrid"}><option value="hybrid">Smart Hybrid Mode</option><option value="erp">ERP Master Mode</option><option value="router">Router Master Mode</option><option value="quarantine">Conflict Quarantine Mode</option></select></label>
     <p>Enrollment uses authenticated REST to bind each ERP-owned secret to its RouterOS ID. Agent transports without identity readback hold writes.</p><button disabled={busy}>Save conflict policy</button></form>}
    {reprovision&&canManage&&<details><summary>Bulk push / Replace router</summary>
      <p>Select billing-only customers or customers on a stopped router in the same branch and POP. Their profile must already exist on this router. The agent applies queued changes after it connects.</p>
      <button type="button" disabled={busy} onClick={()=>void loadCandidates(0)}>Find eligible clients</button>
      {candidates.map(c=><label key={c.id} style={{display:"block"}}><input type="checkbox" checked={selected.includes(c.id)} disabled={busy||(!selected.includes(c.id)&&selected.length>=25)} onChange={e=>setSelected(e.target.checked?[...selected,c.id]:selected.filter(x=>x!==c.id))}/> {c.client_code} · {c.name} · {c.source_name||"Billing only"}</label>)}
      {candidates.length===50&&<button type="button" disabled={busy} onClick={()=>void loadCandidates(candidates[49].id)}>Next 50</button>}
      {selected.length>0&&<button type="button" disabled={busy} onClick={()=>void pushSelected()}>Bulk push to {name} ({selected.length})</button>}
    </details>}
    {snapshots&&canManage&&<details><summary>Encrypted router configuration snapshots</summary>
      <form method="post" encType="multipart/form-data" action={url+"?router_id="+id} target="_blank">
       <label>Current administrator password <input name="current_password" type="password" autoComplete="current-password" required/></label>
       <label>Native RouterOS backup <input type="file" name="backup" accept=".backup"/></label>
       <button name="kind" value="archive">Archive .backup</button>
       <button name="kind" value="backup">Download latest .backup</button>
       <button name="kind" value="rsc">Download latest router export (.rsc)</button>
      </form></details>}
    {live.length>0&&<strong>{active?"⚡ "+t("Active path")+" · "+labels[active.mode_key]:t("No confirmed active path")}</strong>}
    {(draft??live).map(m=>{
      const state=live.find(r=>r.mode_key===m.mode_key)??m;
      const badge=!state.enabled?t("Disabled"):state.health_status==="connected"?"🟢 "+t("Connected"):state.health_status==="stale"?t("Last check expired"):state.health_status==="not_tested"?t("Not tested"):state.health_status==="unreachable"?"⚠️ "+t("Unreachable"):"🔴 "+t("Disconnected");
      return <fieldset data-mode={m.mode_key} key={m.mode_key} disabled={!canManage||busy} style={{display:"grid",gap:6}}>
        <legend>{labels[m.mode_key]}</legend><strong>{badge}</strong>
        <label className="nm-mode-switch"><input name={m.mode_key+"-enabled"} type="checkbox" role="switch" checked={!!m.enabled} onChange={e=>edit(m.mode_key,{enabled:Number(e.target.checked)})}/> {t("Enabled")}</label>
        <label>{t("Priority")} <select name={m.mode_key+"-priority"} value={m.priority} onChange={e=>{
          const n=Number(e.target.value);setDraft((draft??live).map(row=>row===m?{...row,priority:n}:row.priority===n?{...row,priority:m.priority}:row));
        }}>{[1,2,3].map(n=><option key={n}>{n}</option>)}</select></label>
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

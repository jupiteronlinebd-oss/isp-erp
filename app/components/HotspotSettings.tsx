import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useUiLanguage } from "../lib/use-ui-language";

type Target = "package" | "customer" | "router";
type State = {
  revision:number; enabled:number; routerId?:number|null; profile?:string|null; maxDevices?:number;
  packageEnabled?:number; username?:string|null; status?:string; checkedAt?:number|null;
  errorCode?:string|null; server?:string|null; routerIdentity?:string|null; pool?:string|null; expiredProfile?:string|null; redirect?:number;
};
type RouterChoice={id:number;name:string};
const endpoint="/api/hotspot-settings";
const card={display:"grid",gap:9,marginTop:16,padding:12,border:"1px solid var(--erp-border,#dce4ef)",borderRadius:9} as const;
const control={display:"block",width:"100%",maxWidth:430,padding:8,boxSizing:"border-box"} as const;

async function get<T>(query:string,signal:AbortSignal):Promise<T|null>{
  const response=await fetch(endpoint+"?"+query,{credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"},signal});
  if(response.status===403||response.status===401)return null;
  const payload=await response.json();
  if(!response.ok||!payload.ok)throw new Error(payload.message||"Hotspot settings unavailable.");
  return payload.state as T;
}
async function post<T>(body:Record<string,unknown>):Promise<{state:T;message?:string}>{
  const response=await fetch(endpoint,{method:"POST",credentials:"same-origin",cache:"no-store",
    headers:{Accept:"application/json","Content-Type":"application/json"},body:JSON.stringify(body)});
  const payload=await response.json();
  if(!response.ok||!payload.ok)throw new Error(payload.message||"Unable to save Hotspot settings.");
  return payload;
}
export function HotspotSettings({target,id}:{target:Target;id:number}){
  // A changed record gets new form state; an old response cannot populate it.
  return <HotspotSettingsRecord key={target+":"+id} target={target} id={id}/>;
}
function HotspotSettingsRecord({target,id}:{target:Target;id:number}){
  const {t}=useUiLanguage(),heading=useId();
  const [record,setRecord]=useState<State|null>(null),[message,setMessage]=useState("");
  const [busy,setBusy]=useState(false),[fault,setFault]=useState(false),[show,setShow]=useState(false);
  const [enabled,setEnabled]=useState(false),[profile,setProfile]=useState(""),[profiles,setProfiles]=useState<string[]>([]);
  const [maxDevices,setMaxDevices]=useState(1);
  const mounted=useRef(false);
  function install(value:State){setRecord(value);setEnabled(Boolean(value.enabled));setProfile(value.profile||"");setMaxDevices(value.maxDevices??1);}
  useEffect(()=>{
    mounted.current=true;
    const abort=new AbortController();
    void get<State>(new URLSearchParams({target,id:String(id)}).toString(),abort.signal).then(v=>{
      if(v&&!abort.signal.aborted){install(v);setShow(true);}
    }).catch(error=>{if(!abort.signal.aborted){setMessage(error.message);setFault(true);setShow(true);}});
    return ()=>{mounted.current=false;abort.abort();};
  },[target,id]);
  async function refreshProfiles(){
    if(!record?.routerId||busy||!Number.isInteger(maxDevices)||maxDevices<1||maxDevices>32)return;
    setBusy(true);setFault(false);setMessage("");
    try{
      const {state}=await post<string[]>({target:"profiles",id:record.routerId,maxDevices});
      if(mounted.current){setProfiles(state);if(!state.includes(profile))setProfile("");if(!state.length)setMessage("No verified Hotspot profiles match this device limit.");}
    }catch(error){if(mounted.current){setMessage((error as Error).message);setFault(true);}}
    finally{if(mounted.current)setBusy(false);}
  }
  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!record||busy)return;
    const f=new FormData(event.currentTarget);
    setBusy(true);setFault(false);setMessage("");
    try {
      const result=await post<State>({target,id,enabled,revision:record.revision,profile,...(target==="package"?{maxDevices}:{}),
        ...(target==="router"?{server:String(f.get("server")||""),routerIdentity:String(f.get("routerIdentity")||""),pool:String(f.get("pool")||""),
          expiredProfile:String(f.get("expiredProfile")||""),redirect:f.get("redirect")==="on"}:{})});
      if(mounted.current){install(result.state);setMessage(result.message||"Saved.");}
    } catch(error){if(mounted.current){setMessage((error as Error).message);setFault(true);}}
    finally{if(mounted.current)setBusy(false);}
  }
  if(!show)return null;
  const title=target==="router"?"Hotspot & expired bill redirect":"Free Hotspot Access";
  return <section aria-labelledby={heading} style={card}>
    <h3 id={heading} style={{margin:0}}>{t(title)}</h3>
    {message&&<p role={fault?"alert":"status"} style={{margin:0}}>{t(message)}</p>}
    {record&&<form key={record.revision} onSubmit={save} style={{display:"grid",gap:9}}>
      <label><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}
        disabled={busy||(target==="customer"&&!record.packageEnabled&&!enabled)}/>{" "}
        {t(target==="router"?"Allow local Hotspot on this router":"Enable Free Hotspot Access")}</label>
      {target==="package"&&<>
        <small>{t("Save the package’s MikroTik router before selecting its Hotspot profile.")}</small>
        <label>{t("Maximum simultaneous Hotspot devices")}<input type="number" min={1} max={32} required value={maxDevices}
          onChange={e=>{setMaxDevices(Number(e.target.value));setProfile("");setProfiles([]);}} style={control}/></label>
        <button type="button" disabled={!record.routerId||busy} onClick={()=>void refreshProfiles()} style={{justifySelf:"start"}}>
          {t("Read Hotspot profiles from the router")}</button>
        <label>{t("Hotspot profile")}<select required={enabled} disabled={busy} value={profile}
          onChange={e=>setProfile(e.target.value)} style={control}>
          <option value="">{t("Select verified router profile")}</option>
          {profile&&!profiles.includes(profile)&&<option value={profile}>{profile}</option>}
          {profiles.map(name=><option key={name} value={name}>{name}</option>)}
        </select></label>
      </>}
      {target==="customer"&&<>
        <small>{t("Requested access and last router-verified state are separate.")}</small>
        {!record.packageEnabled&&<small>{t("The current package does not allow free Hotspot.")}</small>}
        <p style={{margin:0}}>{t(record.errorCode?"Last recorded state":"Last verified")}{" · "}{record.checkedAt?t(record.status||"disabled"):t("Not verified")}
          {record.username?" · "+record.username:""}
          {record.checkedAt&&!record.errorCode?" · "+new Date(record.checkedAt*1000).toLocaleString():""}</p>
        {record.errorCode&&<small role="status">{t("Awaiting router verification. Check the configured router and package.")}</small>}
      </>}
      {target==="router"&&<>
        <label>{t("Existing Hotspot server name")}<input name="server" required={enabled} defaultValue={record.server||""} maxLength={128} style={control}/></label>
        <label>{t("Expected RouterOS identity")}<input name="routerIdentity" required={enabled} defaultValue={record.routerIdentity||""} maxLength={128} style={control}/></label>
        <label>{t("Expired pool name")}<input name="pool" defaultValue={record.pool||""} maxLength={128} style={control}/></label>
        <label>{t("Expired PPP profile name")}<input name="expiredProfile" defaultValue={record.expiredProfile||""} maxLength={128} style={control}/></label>
        <label><input type="checkbox" name="redirect" defaultChecked={Boolean(record.redirect)}/>{" "}
          {t("Request automatic bill redirect (draft)")}</label>
        <p style={{margin:0}}>{t("Draft redirect settings do not change PPPoE profiles, firewall rules, or active sessions.")}</p>
      </>}
      <button type="submit" disabled={busy} style={{justifySelf:"start"}}>{t(busy?"Working…":"Save Hotspot settings")}</button>
    </form>}
  </section>;
}
export function HotspotRouterSettings(){
  const {t}=useUiLanguage(),label=useId();
  const [selected,setSelected]=useState(0),[routers,setRouters]=useState<RouterChoice[]|null>(null);
  const [message,setMessage]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    void get<RouterChoice[]>("target=routers",controller.signal).then(rows=>{if(rows&&!controller.signal.aborted)setRouters(rows);})
      .catch(error=>{if(!controller.signal.aborted)setMessage(error.message);});
    return ()=>controller.abort();
  },[]);
  if(!routers&&!message)return null;
  return <section style={card}><h3 style={{margin:0}}>{t("Hotspot router policy")}</h3>
    {message?<p role="status">{t(message)}</p>:<label htmlFor={label}>{t("MikroTik Router")}<select id={label}
      value={selected||""} onChange={e=>setSelected(Number(e.target.value))} style={control}>
      <option value="">{t("Select router")}</option>
      {routers?.map(router=><option key={router.id} value={router.id}>{router.name}</option>)}
    </select></label>}
    {selected>0&&<HotspotSettings target="router" id={selected}/>}
  </section>;
}

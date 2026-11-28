import { useEffect, useRef, useState, type FormEvent, type CSSProperties } from "react";
import { useUiLanguage } from "../lib/use-ui-language";

const endpoint="/api/hrm/device-connectors";
export const connectorProtocols={
  ZKTECO_ADMS:"ZKTeco ADMS (HTTP Push)",
  HIKVISION_ISAPI:"Hikvision ISAPI (outbound bridge)",
  LAN_COLLECTOR_PULL:"LAN Collector Pull",
  GENERIC_WEBHOOK:"Generic HTTPS Webhook",
} as const;
export type DeviceProtocol=keyof typeof connectorProtocols;
type Device={
  id:number; device_name:string; device_uid:string; serial_number?:string|null;
  protocol?:DeviceProtocol|null; branch_id?:number|null; connection_status?:string|null;
  last_heartbeat_at?:string|number|null; vendor?:string;enabled?:boolean|number;local_ip?:string|null;local_port?:number|null;
};
type Branch={id:number;name:string};
type Setup={adms?:string|null;adms_poll?:string|null;webhook?:string|null;adms_tokenized?:string|null;adms_poll_tokenized?:string|null};
type Snapshot={devices:Device[];branches:Branch[];setup:Setup;canManage:boolean};
type Credential={deviceId:number;protocol:DeviceProtocol;token:string;setup:Setup};

const panel:CSSProperties={display:"grid",gap:11,borderRadius:10,padding:14,background:"var(--erp-card,#f6f9fc)",border:"1px solid var(--erp-border,#dce6ef)",minWidth:0};
const row:CSSProperties={display:"flex",flexWrap:"wrap",gap:8,alignItems:"center"};
const button:CSSProperties={padding:"8px 11px",fontWeight:750,border:"1px solid #ccd9e5",borderRadius:8,color:"#163e5c",background:"#e8f0f9"};
const label:CSSProperties={display:"grid",gap:6,fontWeight:650,fontSize:13,minWidth:0};
const input:CSSProperties={minWidth:0,boxSizing:"border-box",padding:"9px 10px",width:"100%",border:"1px solid #ccd9e5",borderRadius:8,fontSize:14};

export function verifiedSetupUrl(value:unknown):string|null{
  if(typeof value!=="string")return null;
  try{const url=new URL(value);return url.protocol==="https:"&&!url.username&&!url.password&&!url.hash&&!url.search?url.toString():null;}
  catch{return null;}
}
function protocol(value:unknown):value is DeviceProtocol{
  return typeof value==="string"&&Object.hasOwn(connectorProtocols,value);
}
const positive=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>0;
function safeSetup(value:unknown):Setup {
  const raw=value&&typeof value==="object"?value as Setup:{};
  return {adms:verifiedSetupUrl(raw.adms),adms_poll:verifiedSetupUrl(raw.adms_poll),webhook:verifiedSetupUrl(raw.webhook)};
}
export function connectorCredentialSetup(value:unknown,token:string,defaults?:Setup):Setup {
  const incoming=value&&typeof value==="object"?value as Setup:{};
  const base=safeSetup(defaults??value);
  const withToken=(candidate:unknown,root:string|null|undefined)=>{
    const candidateUrl=verifiedSetupUrl(candidate);
    if(!root||!candidateUrl)return null;
    const expected=new URL(root);
    expected.pathname=expected.pathname.replace(/\/$/,"")+"/"+encodeURIComponent(token);
    return candidateUrl===expected.toString()?candidateUrl:null;
  };
  return {...base,adms_tokenized:withToken(incoming.adms_tokenized,base.adms),
    adms_poll_tokenized:withToken(incoming.adms_poll_tokenized,base.adms_poll)};
}
export function privateLanIpv4(host:string){
  const octets=host.split(".");
  if(octets.length!==4||octets.some(value=>!/^(?:0|[1-9]\d{0,2})$/.test(value)||Number(value)>255))return false;
  const [x,y]=octets.map(Number);
  return x===10||(x===192&&y===168)||(x===172&&y>=16&&y<=31);
}
function heartbeatTime(raw:Device["last_heartbeat_at"]){
  if(raw===null||raw===undefined)return null;
  const value=typeof raw==="number"?new Date(raw*1000):new Date(raw);
  return Number.isFinite(value.getTime())?value.toLocaleString():null;
}
export function connectorPayload(operation:"configure"|"rotate",deviceId:number,kind:DeviceProtocol,serial:string,branchId:number,localHost="",localPort=""){
  if(!positive(deviceId)||!protocol(kind)||!serial.trim()||serial.trim().length>120||/[\p{C}\p{Zl}\p{Zp}]/u.test(serial.trim()))return null;
  if(operation==="rotate")return {operation,device_id:deviceId};
  const host=localHost.trim(), port=localPort.trim();
  if(kind==="LAN_COLLECTOR_PULL"&&
    ((host&&!privateLanIpv4(host))||
     (port&&(!/^\d{1,5}$/.test(port)||Number(port)<1||Number(port)>65535))))return null;
  return {operation,device_id:deviceId,protocol:kind,serial_number:serial.trim(),...(positive(branchId)?{branch_id:branchId}:{}),
    ...(kind==="LAN_COLLECTOR_PULL"?{local_ip:host||null,local_port:port?Number(port):null}:{})};
}
async function response<T>(r:Response):Promise<T> {
  let data;try{data=await r.json();}catch{throw Error("Connector settings unavailable. Existing attendance devices are unchanged.");}
  if(!r.ok||!data?.success)throw Error(typeof data?.error==="string"?data.error:"Connector settings unavailable.");
  return data as T;
}
export function AttendanceConnectorWizard({initialDeviceId=0,initialUid="",onDismiss,onUpdated}:{
 initialDeviceId?:number;initialUid?:string;onDismiss:()=>void;onUpdated:()=>void;
}){
  const {t}=useUiLanguage();
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null),[deviceId,setDeviceId]=useState(initialDeviceId);
  const [serial,setSerial]=useState(""),[kind,setKind]=useState<DeviceProtocol>("GENERIC_WEBHOOK"),[branchId,setBranchId]=useState(0);
  const [localHost,setLocalHost]=useState(""),[localPort,setLocalPort]=useState("");
  const [credential,setCredential]=useState<Credential|null>(null),[showSecret,setShowSecret]=useState(false);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState("");
  const mounted=useRef(false), initialized=useRef(false), refreshId=useRef(0);
  function select(id:number,rows:Device[]){
    const current=rows.find(x=>x.id===id);
    setDeviceId(current?.id||0);setSerial(current?.serial_number||current?.device_uid||"");
    setKind(protocol(current?.protocol)?current.protocol:current?.vendor==="ZKTeco"?"ZKTECO_ADMS":current?.vendor==="Hikvision"?"HIKVISION_ISAPI":"GENERIC_WEBHOOK");
    setLocalHost(current?.local_ip||"");setLocalPort(positive(current?.local_port)?String(current.local_port):"");
    setBranchId(positive(current?.branch_id)?current.branch_id:0);setCredential(null);setShowSecret(false);
  }
  async function load(signal?:AbortSignal){
    const index=++refreshId.current;
    try {
      const r=await fetch(endpoint,{credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"},signal});
      const next=await response<Snapshot>(r);
      if(mounted.current&&!signal?.aborted&&index===refreshId.current){
        const rows=Array.isArray(next.devices)?next.devices.filter(d=>positive(d?.id)&&d.vendor!=="Mobile GPS"):[];
        setSnapshot({...next,devices:rows,setup:safeSetup(next.setup)});
        if(!initialized.current){
          initialized.current=true;
          // The legacy creator does not return its ID. Resolve the UID only
          // against permission-checked records for this exact installation.
          const resolve=initialDeviceId||rows.find(x=>x.device_uid===initialUid&&initialUid!=="")?.id||0;
          select(resolve,rows);
        }
      }
    }catch(e){if(mounted.current&&!signal?.aborted&&index===refreshId.current)setError((e as Error).message);}
  }
  useEffect(()=>{
    mounted.current=true;
    const ac=new AbortController();
    void load(ac.signal);
    const timer=window.setInterval(()=>void load(ac.signal),30000);
    return ()=>{mounted.current=false;ac.abort();window.clearInterval(timer);};
  },[]);
  const device=snapshot?.devices.find(d=>d.id===deviceId);
  const currentCredential=credential?.deviceId===deviceId?credential:null;
  const isEnabled=device?.enabled===true||device?.enabled===1;
  const setup=currentCredential?.setup||snapshot?.setup||{};
  async function save(operation:"configure"|"rotate"|"set_active"){
    if(!snapshot?.canManage||busy)return;
    const body=operation==="set_active"?(device?{operation,device_id:deviceId,enabled:!isEnabled}:null):connectorPayload(operation,deviceId,kind,serial,branchId,localHost,localPort);
    if(!body){setError("Choose a registered physical device and check the serial, host and port fields.");return;}
    if(operation==="configure"&&device?.protocol&&!window.confirm(t("Reconfigure this device? A replacement token may invalidate the device’s current connection.")))return;
    if(operation==="rotate"&&!window.confirm(t("Rotate the connector token? The old token will stop working until the device is updated.")))return;
    setBusy(true);setMessage("");setError("");
    // A new credential operation invalidates any prior displayed secret; the
    // retry path is explicit so an uncertain response cannot rotate it again.
    if(operation!=="set_active"){setCredential(null);setShowSecret(false);}
    try{
      const r=await fetch(endpoint,{method:"POST",credentials:"same-origin",cache:"no-store",
        headers:{Accept:"application/json","Content-Type":"application/json"},body:JSON.stringify(body)});
      const next=await response<{token?:string;setup?:Setup;message?:string}>(r);
      if(!mounted.current)return;
      if(typeof next.token==="string"&&/^[A-Za-z0-9._~-]{32,256}$/.test(next.token)){
        setCredential({token:next.token,deviceId,protocol:kind,setup:connectorCredentialSetup(next.setup,next.token,snapshot.setup)});
        setMessage("Connector settings saved. Copy the one-time token before leaving.");
      }else setMessage(next.message||(operation==="set_active"?"Connector activation state saved.":"Connector settings saved. The current token is not returned again."));
      await load();
      if(mounted.current)onUpdated();
    }catch(e){if(mounted.current)setError((e as Error).message);}
    finally{if(mounted.current)setBusy(false);}
  }
  const copy=async(value:string,name:string)=>{
    try{await navigator.clipboard.writeText(value);if(mounted.current){setMessage(name+" copied.");setError("");}}
    catch{if(mounted.current)setError("Clipboard access is unavailable. Select and copy the value manually.");}
  };
  const currentStatus=device?.connection_status, heartbeat=heartbeatTime(device?.last_heartbeat_at);
  const shownStatus=currentStatus==="online"?"Online":currentStatus==="offline"?"Offline":currentStatus==="disabled"?"Disabled":"Pending / not verified";
  const statusColor=currentStatus==="online"?"#087443":currentStatus==="offline"?"#ae2626":"#8a5c10";
  function submit(event:FormEvent<HTMLFormElement>){event.preventDefault();void save("configure");}
  const urlField=(title:string,value:string,secret=false)=><span style={label}><label>{t(title)}
    <input type={secret&&!showSecret?"password":"text"} readOnly autoComplete="off" value={value} style={input}/></label>
    <button type="button" style={{...button,justifySelf:"start"}} onClick={()=>void copy(value,title)}>{t("Copy")} · {t(title)}</button></span>;
  return <section aria-label={t("Configure physical attendance connector")} style={panel}>
    <div style={{...row,justifyContent:"space-between"}}>
      <h3 style={{margin:0}}>{t("Connect physical attendance device")}</h3>
      <button type="button" style={button} onClick={onDismiss}>{t("Close connector setup")}</button>
    </div>
    <p style={{margin:0,fontSize:13}}>{t("Register the machine in Attendance Devices first. Then enroll its exact serial and use authenticated HTTPS push or an outbound LAN bridge. A serial alone cannot authorize discovery or punches.")}</p>
    {error&&<p role="alert" style={{margin:0,color:"#ad2929"}}>{t(error)}</p>}
    {message&&<p role="status" style={{margin:0}}>{t(message)}</p>}
    {!snapshot&&!error&&<p role="status">{t("Loading authorized devices…")}</p>}
    {snapshot&&<form onSubmit={submit} style={{display:"grid",gap:9}}>
      <label style={label}>{t("Registered physical device")}<select required style={input}
        value={deviceId||""} disabled={busy} onChange={e=>select(Number(e.target.value),snapshot.devices)}>
        <option value="">{t("Choose a registered device")}</option>
        {snapshot.devices.map(d=><option key={d.id} value={d.id}>{d.device_name} · {d.device_uid}</option>)}
      </select></label>
      {device&&<>
        <div style={row}><strong style={{color:statusColor}}>{t(shownStatus)}</strong>
          {heartbeat&&<small>{t("Last authenticated heartbeat")}: {heartbeat}</small>}
          <button type="button" style={button} disabled={busy} onClick={()=>{setError("");void load();}}>{t("Refresh connector status")}</button></div>
        <label style={label}>{t("Protocol")}<select style={input} value={kind} disabled={!snapshot.canManage||busy}
          onChange={e=>{if(protocol(e.target.value)){setKind(e.target.value);setCredential(null);setShowSecret(false);}}}>
          {Object.entries(connectorProtocols).map(([value,name])=><option key={value} value={value}>{t(name)}</option>)}
        </select></label>
        <label style={label}>{t("Serial number")}<input required style={input} maxLength={120} autoComplete="off"
          value={serial} disabled={!snapshot.canManage||busy} onChange={e=>setSerial(e.target.value)}/></label>
        {snapshot.branches?.length>0&&<label style={label}>{t("Assigned branch")}<select style={input}
          value={branchId||""} disabled={!snapshot.canManage||busy} onChange={e=>setBranchId(Number(e.target.value))}>
          <option value="">{t("No additional branch restriction")}</option>
          {snapshot.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
        </select></label>}
        {kind==="LAN_COLLECTOR_PULL"&&<>
          <label style={label}>{t("Private LAN IPv4 address (optional)")}<input style={input} maxLength={15}
            value={localHost} disabled={!snapshot.canManage||busy} onChange={e=>setLocalHost(e.target.value)}/></label>
          <label style={label}>{t("Local port (optional)")}<input style={input} inputMode="numeric" maxLength={5}
            value={localPort} disabled={!snapshot.canManage||busy} onChange={e=>setLocalPort(e.target.value)}/></label>
        </>}
        {isEnabled&&<small>{t("Disable this connector before reconfiguring its settings.")}</small>}
        <div style={row}>
          {snapshot.canManage&&<button disabled={busy||isEnabled} style={button} type="submit">{t(busy?"Saving…":"Save connector")}</button>}
          {snapshot.canManage&&device.protocol&&<button disabled={busy} style={button} type="button" onClick={()=>void save("rotate")}>{t("Rotate token")}</button>}
          {snapshot.canManage&&device.protocol&&<button disabled={busy} style={button} type="button" onClick={()=>void save("set_active")}>{t(isEnabled?"Disable connector":"Enable connector")}</button>}
          <a href={"/modules/hrm-device-enrollment?device_id="+device.id} style={button}>{t("Map staff device IDs")}</a>
        </div>
      </>}
    </form>}
    {device&&<div style={{display:"grid",gap:8}}>
      {kind==="ZKTECO_ADMS"&&currentCredential?.setup.adms_tokenized&&urlField("ADMS push server (secret URL)",currentCredential.setup.adms_tokenized,true)}
      {kind==="ZKTECO_ADMS"&&currentCredential?.setup.adms_poll_tokenized&&urlField("ADMS polling server (secret URL)",currentCredential.setup.adms_poll_tokenized,true)}
      {kind==="ZKTECO_ADMS"&&!currentCredential&&<small>{t("A working ADMS URL is issued once with the token. Bare addresses are not accepted.")}</small>}
      {setup.webhook&&urlField("HTTPS webhook",setup.webhook)}
      <small>{t(kind==="ZKTECO_ADMS"
        ?"Use the issued tokenized paths for ADMS firmware that supports custom paths. If the terminal cannot use them, configure a trusted local outbound bridge; do not forward LAN ports."
        :kind==="LAN_COLLECTOR_PULL"||kind==="HIKVISION_ISAPI"
        ?"Set the terminal address and port privately in your local collector. Its verified HTTPS bridge sends punches outbound; Cloudflare never dials the private LAN."
        :"Send HTTPS requests with an X-Device-Token header. Do not place the token in a URL or share it with customers.")}</small>
      {!setup.adms&&!setup.webhook&&<small>{t("No verified HTTPS setup URL is configured for this installation.")}</small>}
      {currentCredential&&<div style={panel}>
        <label style={label}>{t("One-time connector token (X-Device-Token)")}
          <input type={showSecret?"text":"password"} value={currentCredential.token} autoComplete="off" readOnly style={input}/></label>
        <div style={row}>
          <button type="button" style={button} onClick={()=>void copy(currentCredential.token,"Token")}>{t("Copy token")}</button>
          <button type="button" style={button} onClick={()=>setShowSecret(v=>!v)}>{t(showSecret?"Hide token":"Show token")}</button>
        </div>
        <small>{t("This token is only displayed after issuance. Store it securely before closing. ADMS URLs containing the token are credentials too.")}</small>
      </div>}
    </div>}
  </section>;
}

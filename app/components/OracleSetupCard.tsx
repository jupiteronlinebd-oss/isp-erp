import { useEffect, useRef, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import buildOracleHostInstaller from "../lib/oracle-host-installer";

type OracleHostStatus = { registered: boolean; host: { connected: boolean; last_seen_at: string | null; version: string | null } };

export default function OracleSetupCard() {
  const { t } = useUiLanguage();
  const [status, setStatus] = useState<OracleHostStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [plainPolicy, setPlainPolicy] = useState<"keep"|"enable"|"disable">("keep");
  const [collectionPolicy, setCollectionPolicy] = useState<"keep"|"enable"|"disable">("keep");
  const [notice, setNotice] = useState("");
  const active = useRef(false);
  const sequence = useRef(0);
  const downloading = useRef(false);
  const requestController = useRef<AbortController | null>(null);

  const readStatus = async () => {
    if (!active.current || downloading.current) return;
    const current = ++sequence.current;
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    try {
      const response = await fetch("/api/nms", {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ operation: "oracle_sync_status" }),
      });
      const payload = await response.json() as Record<string, any>;
      if (!active.current || current !== sequence.current) return;
      if (!response.ok || payload.success !== true || typeof payload.registered !== "boolean" ||
          !payload.host || typeof payload.host.connected !== "boolean") throw new Error("status_unavailable");
      setStatus({ registered: payload.registered, host: {
        connected: payload.host.connected,
        last_seen_at: typeof payload.host.last_seen_at === "string" ? payload.host.last_seen_at : null,
        version: typeof payload.host.version === "string" ? payload.host.version : null,
      } });
      setNotice(currentNotice => currentNotice === "Could not check the Network Collector connection. Try again." ? "" : currentNotice);
    } catch {
      if (!active.current || current !== sequence.current || controller.signal.aborted) return;
      setStatus(null);
      setNotice("Could not check the Network Collector connection. Try again.");
    }
  };

  useEffect(() => {
    active.current = true;
    void readStatus();
    const timer = window.setInterval(() => void readStatus(), 15000);
    return () => {
      active.current = false;
      ++sequence.current;
      requestController.current?.abort();
      window.clearInterval(timer);
    };
  }, []);

  const downloadInstaller = async () => {
    if (!active.current || downloading.current) return;
    downloading.current = true;
    const current = ++sequence.current;
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    setBusy(true);
    setNotice("");
    let payload: any = null;
    let generated: { filename: string; script: string } | null = null;
    let downloadUrl: string | null = null;
    let downloaded = false;
    try {
      const response = await fetch("/api/nms", {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ operation: "oracle_sync_installer" }),
      });
      payload = await response.json() as Record<string, any>;
      if (!active.current || current !== sequence.current) return;
      if (!response.ok || payload.success !== true || !payload.installer || typeof payload.installer !== "object") throw new Error("installer_unavailable");
      generated = await buildOracleHostInstaller({ origin: window.location.origin, payload: payload.installer,
        ...(plainPolicy === "keep" ? {} : { allow_public_plain_api: plainPolicy === "enable" }),
        ...(collectionPolicy === "keep" ? {} : { allow_router_collection: collectionPolicy === "enable" }) });
      payload.installer.oracle_key = null;
      if (!active.current || current !== sequence.current) return;
      const file = new Blob([generated.script], { type: "text/x-shellscript;charset=utf-8" });
      generated.script = "";
      downloadUrl = URL.createObjectURL(file);
      const anchor = document.createElement("a");
      anchor.href = downloadUrl;
      anchor.download = generated.filename;
      anchor.click();
      const completedUrl = downloadUrl;
      window.setTimeout(() => URL.revokeObjectURL(completedUrl), 1000);
      downloadUrl = null;
      downloaded = true;
      setNotice("Collector setup script downloaded. Run it once on the collector Ubuntu host.");
    } catch {
      if (active.current && current === sequence.current && !controller.signal.aborted) setNotice("Could not prepare Collector setup. Please try again.");
    } finally {
      if (payload?.installer && typeof payload.installer === "object") payload.installer.oracle_key = null;
      if (generated) generated.script = "";
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
      downloading.current = false;
      if (active.current && current === sequence.current) {
        setBusy(false);
        if (downloaded) void readStatus();
      }
    }
  };

  const lastSeen = status?.host.last_seen_at;
  const lastSeenDate = lastSeen ? new Date(/Z$|[+-]\d{2}:\d{2}$/.test(lastSeen) ? lastSeen : lastSeen.replace(" ", "T") + "Z") : null;
  const lastSeenLabel = lastSeenDate && !Number.isNaN(lastSeenDate.getTime()) ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dhaka", dateStyle: "medium", timeStyle: "short" }).format(lastSeenDate) : null;
  const button: React.CSSProperties = { padding: "9px 14px", border: 0, borderRadius: 8, background: "#1e415c", color: "#fff", fontWeight: 700, cursor: "pointer" };

  return <section id="mikrotik-oracle-setup" data-section-key="mikrotik-oracle-setup" style={{ display: "grid", gap: 9, padding: 14, border: "1px solid #cbd5e1", borderRadius: 10, scrollMarginTop: 20 }}>
    <h2 style={{ margin: 0, fontSize: 17 }}>{t("Collector setup (one time)")}</h2>
    <p style={{ margin: 0, fontSize: 13 }}>{t("Run one setup script on the collector Ubuntu host for this ERP. Afterwards, saved router connections and IP or port changes sync automatically.")}</p>
    <div role="status" style={{ fontSize: 13 }}><strong>{t(status === null ? notice ? "Network Collector status unavailable" : "Checking Network Collector connection…" : !status.registered ? "Collector setup not started" : status.host.connected ? "Network Collector config sync connected" : "Waiting for Network Collector config sync")}</strong>{lastSeenLabel && <div>{t("Last Network Collector config sync")}: {lastSeenLabel}</div>}</div>
    <label style={{display:"grid",gap:5,fontSize:13}}>{t("Network Collector local public plain API policy")}
      <select name="oracle-public-plain-api-policy" value={plainPolicy} disabled={busy} onChange={e=>setPlainPolicy(e.target.value as "keep"|"enable"|"disable")}>
        <option value="keep">{t("Keep current policy (disabled for a new host)")}</option>
        <option value="enable">{t("Allow source-restricted public plain API tests")}</option>
        <option value="disable">{t("Disable public plain API tests")}</option>
      </select>
      <small>{t("Public plain API is unencrypted. An authorized collector administrator must run the private setup once to approve this policy; router-by-router installs are not needed. Existing keys are reused.")}</small>
    </label>
    <label style={{display:"grid",gap:5,fontSize:13}}>{t("Network Collector protected monitoring policy")}
      <select name="oracle-router-collection-policy" value={collectionPolicy} disabled={busy} onChange={e=>setCollectionPolicy(e.target.value as "keep"|"enable"|"disable")}>
        <option value="keep">{t("Keep current policy (disabled for a new host)")}</option>
        <option value="enable">{t("Allow authorized protected read-only monitoring")}</option>
        <option value="disable">{t("Disable protected monitoring")}</option>
      </select>
      <small>{t("Apply once on the existing collector host. Only individually authorized routers with protected identity verification are collected. This does not grant write access, change router settings or enable public plain API.")}</small>
    </label>
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <button name="oracle-setup-download" type="button" disabled={busy} style={button} onClick={() => void downloadInstaller()}>{t(busy ? "Preparing setup…" : "Download Collector setup")}</button>
      <button name="oracle-setup-status" type="button" disabled={busy} onClick={() => void readStatus()}>{t("Refresh status")}</button>
    </div>
    <small>{t("Run once on the collector Ubuntu host. No separate Network Collector install is needed for each router.")}</small>
    {notice && <p role="status" style={{ margin: 0, fontSize: 13 }}>{t(notice)}</p>}
  </section>;
}



type OracleCollectionOptions={router_id:number;can_authorize:boolean;test_revision?:string;devices:{id:number;name:string}[]};
type OracleCollectionStatus={state:string;revision?:string;device_id?:number;bandwidth_interface?:string;ping_enabled?:boolean;ping_target?:string;measurement_state?:string;erp_ingest_verified?:boolean;last_measurement?:{source:string;source_timestamp:string;metrics:{key:string;value:number|null}[]}};
// Opening/refreshing is read-only. Authorization is not host activation.
export function OracleRouterCollectionPanel({routerId}:{routerId:number}){
 const {t}=useUiLanguage();
 const [opened,setOpened]=useState(false);
 const [snapshot,setSnapshot]=useState<{status:OracleCollectionStatus;options:OracleCollectionOptions;checkedAt:string}|null>(null);
 const [device,setDevice]=useState(""),[iface,setIface]=useState(""),[ping,setPing]=useState(false),[pingTarget,setPingTarget]=useState(""),[confirmed,setConfirmed]=useState(false);
 const validPingTarget=/^(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}$/.test(pingTarget)&&pingTarget.split(".").every(x=>Number(x)<=255)&&Number(pingTarget.split(".")[0])>0&&Number(pingTarget.split(".")[0])<224&&Number(pingTarget.split(".")[0])!==127;
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState("");
 const active=useRef(false),pending=useRef(false),request=useRef<AbortController|null>(null);
 async function call<T extends object=Record<string,unknown>>(operation:string,extra:Record<string,unknown>,signal:AbortSignal){
  const res=await fetch("/api/nms",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},signal,body:JSON.stringify({operation,router_id:routerId,...extra})});
  const data=await res.json() as (T & {success?:unknown}) | null;
  if(!res.ok||data?.success!==true)throw Error("request_failed");
  return data;
 }
 async function run(operation?:"oracle_router_collection_authorize"|"oracle_router_collection_revoke"){
  if(!active.current||pending.current)return;
  let extra:Record<string,unknown>={};
  if(operation==="oracle_router_collection_authorize"){
   const options=snapshot?.options;
   if(!options?.can_authorize||!options.test_revision||snapshot?.status.state==="authorized"||!options.devices.some(d=>String(d.id)===device)||!confirmed||!iface.trim()||iface.trim()!==iface||iface.length>128||/[\u0000-\u001f\u007f]/.test(iface)||ping&&!validPingTarget)return;
   extra={test_revision:options.test_revision,device_id:Number(device),bandwidth_interface:iface,ping_enabled:ping,...(ping?{ping_target:pingTarget}:{}),collection_confirmed:true};
  }
  if(operation==="oracle_router_collection_revoke"&&(!snapshot||snapshot.status.state==="not_configured"||!window.confirm(t("Revoke this router's read-only collection authorization?"))))return;
  pending.current=true;setBusy(true);setNotice("");setSnapshot(null);setConfirmed(false);
  const controller=new AbortController();request.current=controller;
  try{
   if(operation)await call(operation,extra,controller.signal);
   const [status,options]=await Promise.all([call<OracleCollectionStatus>("oracle_router_collection_status",{},controller.signal),call<OracleCollectionOptions>("oracle_router_collection_options",{},controller.signal)]);
   if(!active.current||controller.signal.aborted)return;
   if(options.router_id!==routerId||typeof options.can_authorize!=="boolean"||!Array.isArray(options.devices)||!["authorized","not_configured","stale_or_revoked"].includes(status.state))throw Error("invalid_status");
   setSnapshot({status,options,checkedAt:new Date().toISOString()});
   if(operation)setNotice("Authorization updated. This does not prove that the host is collecting.");
  }catch{
   if(active.current&&!controller.signal.aborted)setNotice(operation?"Result unavailable. Refresh before attempting another change.":"Collection status unavailable. Refresh to try again.");
  }finally{
   if(request.current===controller){
    pending.current=false;
    if(active.current&&!controller.signal.aborted)setBusy(false);
   }
  }
 }
 useEffect(()=>{
  active.current=true;
  if(opened)void run();
  return()=>{active.current=false;request.current?.abort();pending.current=false;request.current=null};
 },[opened,routerId]);
 const status=snapshot?.status,options=snapshot?.options,measurement=status?.last_measurement;
 const canAuthorize=!!options?.can_authorize&&!!options.test_revision&&status?.state!=="authorized";
 const showMeasurement=status?.state==="authorized"&&(status.measurement_state==="fresh"||status.measurement_state==="stale")&&measurement?.source==="oracle-router"&&Array.isArray(measurement.metrics);
 const displayedPingTarget=status?.ping_target??"1.1.1.1";
 const metricLabels:Record<string,string>={cpu_load_percent:"CPU (%)",memory_total_bytes:"Total memory (bytes)",memory_free_bytes:"Free memory (bytes)",active_pppoe_sessions:"Active PPPoE sessions",rx_bps:"RX (bps)",tx_bps:"TX (bps)",sample_seconds:"Sample duration (s)",["ping_"+displayedPingTarget+"_sent"]:"Ping "+displayedPingTarget+" sent",["ping_"+displayedPingTarget+"_received"]:"Ping "+displayedPingTarget+" received",["ping_"+displayedPingTarget+"_packet_loss_percent"]:"Ping loss (%)",["ping_"+displayedPingTarget+"_min_rtt_us"]:"Min RTT (µs)",["ping_"+displayedPingTarget+"_avg_rtt_us"]:"Avg RTT (µs)",["ping_"+displayedPingTarget+"_max_rtt_us"]:"Max RTT (µs)"};
 return <section data-section-key="oracle-router-collection" style={{display:"grid",gap:8,padding:10,border:"1px solid #cbd5e1",borderRadius:8,fontSize:13}}>
  <button type="button" name="oracle-collection-open" aria-expanded={opened} onClick={()=>{if(!busy){setSnapshot(null);setConfirmed(false);setNotice("");setOpened(!opened)}}} disabled={busy}>{t("Read-only collection authorization & measurements")}</button>
  {opened&&<>
   <p style={{margin:0}}>{t("A fresh protected API test with a verified RouterBOARD serial is required. ERP authorization alone does not enable the host or prove live collection.")}</p>
   <div role="status" data-oracle-collection-state={status?.state||"unavailable"}>
    {t(busy?"Checking collection status…":status?.state==="authorized"?"Read-only collection authorized":status?.state==="stale_or_revoked"?"Collection authorization stale or revoked":status?.state==="not_configured"?"Collection not authorized":"Collection status unavailable")}
    {snapshot&&<div>{t("Last checked")}: {snapshot.checkedAt}</div>}
    {status?.state==="authorized"&&<div>{t("NMS device")}: #{status.device_id} · {t("Bandwidth interface name")}: {status.bandwidth_interface}</div>}
   </div>
   {status?.state==="authorized"&&<div role="status" data-oracle-measurement-state={status.measurement_state}>
    {t(status.measurement_state==="fresh"&&status.erp_ingest_verified===true?"Recent verified ERP measurement receipt":status.measurement_state==="stale"?"Historical receipt — stale":status.measurement_state==="invalid"?"Measurement receipt invalid":status.measurement_state==="no_sample"?"No verified measurements received":"Measurement unavailable")}
    {showMeasurement&&measurement&&<><div>{t("Source")}: {t("Network Collector")} · {measurement.source_timestamp}</div><dl style={{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))",gap:4,margin:0}}>{measurement.metrics.filter(m=>Object.prototype.hasOwnProperty.call(metricLabels,m.key)).map(m=><div key={m.key}><dt>{t(metricLabels[m.key])}</dt><dd style={{margin:0,fontWeight:600}}>{typeof m.value==="number"&&Number.isFinite(m.value)?m.value:"—"}</dd></div>)}</dl></>}
    <small>{t("A measurement receipt is not proof that the host is currently running.")}</small>
   </div>}
   {canAuthorize&&<div style={{display:"grid",gap:8}}>
    <label>{t("NMS device")} <select name="oracle-collection-device" value={device} onChange={e=>{setDevice(e.target.value);setConfirmed(false)}} disabled={busy}><option value="">{t("Select device")}</option>{options?.devices.map(d=><option key={d.id} value={String(d.id)}>{d.name} (#{d.id})</option>)}</select></label>
    {options?.devices.length===0&&<small>{t("No linked NMS router device in this Branch/POP.")}</small>}
    <label>{t("Bandwidth interface name")} <input name="oracle-collection-interface" value={iface} maxLength={128} onChange={e=>{setIface(e.target.value);setConfirmed(false)}} disabled={busy}/></label>
    <label><input type="checkbox" name="oracle-collection-ping" checked={ping} onChange={e=>{setPing(e.target.checked);setConfirmed(false)}} disabled={busy}/> {t("Measure ping")}</label>
    {ping&&<label>{t("Approved ping target (IPv4)")} <input name="oracle-collection-ping-target" value={pingTarget} maxLength={15} onChange={e=>{setPingTarget(e.target.value);setConfirmed(false)}} disabled={busy}/></label>}
    <label><input type="checkbox" name="oracle-collection-confirm" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={busy}/> {t("I confirm the linked device, verified interface and read-only collection.")}</label>
    <button type="button" name="oracle-collection-authorize" disabled={busy||!confirmed||!device||!iface.trim()||iface.trim()!==iface||/[\u0000-\u001f\u007f]/.test(iface)||ping&&!validPingTarget||!options?.devices.some(d=>String(d.id)===device)} onClick={()=>void run("oracle_router_collection_authorize")}>{t("Authorize read-only collection")}</button>
   </div>}
   {snapshot&&!canAuthorize&&status?.state!=="authorized"&&<small>{t("Run a fresh protected API test with the exact RouterBOARD serial before authorizing collection.")}</small>}
   <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button type="button" name="oracle-collection-refresh" disabled={busy} onClick={()=>void run()}>{t("Refresh status")}</button>{status&&status.state!=="not_configured"&&<button type="button" name="oracle-collection-revoke" disabled={busy} onClick={()=>void run("oracle_router_collection_revoke")}>{t("Revoke collection authorization")}</button>}</div>
   {notice&&<p role="status" style={{margin:0}}>{t(notice)}</p>}
  </>}
 </section>;
}

type ManagementEnrollmentStatus={router_id:number;state:"credential_staged"|"not_configured"|"stale_or_revoked";can_stage:boolean;test_revision?:string;transport?:string;host?:string;port?:number;staged_at?:string;credential_verified:false;management_enabled:false;queue_connected:false};
// Credential staging is not authorization to execute commands. No credential
// is sent to a read-only host or persisted in browser state/local storage.
export function OracleRouterManagementPanel({routerId}:{routerId:number}){
 const {t}=useUiLanguage();
 const [opened,setOpened]=useState(false),[snapshot,setSnapshot]=useState<ManagementEnrollmentStatus|null>(null);
 const [busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[notice,setNotice]=useState("");
 const username=useRef<HTMLInputElement|null>(null),password=useRef<HTMLInputElement|null>(null);
 const active=useRef(false),pending=useRef(false),request=useRef<AbortController|null>(null);
 const clear=()=>{if(username.current)username.current.value="";if(password.current)password.current.value=""};
 const credential=(value:string,max:number)=>value.length>0&&value.length<=max&&!/[\u0000-\u001f\u007f]/.test(value);
 async function call(operation:string,extra:Record<string,unknown>,signal:AbortSignal){
  const response=await fetch("/api/nms",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},signal,body:JSON.stringify({operation,router_id:routerId,...extra})});
  const data=await response.json() as Record<string, any>;
  if(!response.ok||data?.success!==true)throw Error("request_failed");
  return data;
 }
 async function run(operation?:"oracle_router_management_stage"|"oracle_router_management_revoke"){
  if(!active.current||pending.current)return;
  let extra:Record<string,unknown>={};
  if(operation==="oracle_router_management_stage"){
   const user=username.current?.value||"",secret=password.current?.value||"";
   if(!snapshot?.can_stage||!snapshot.test_revision||!confirmed||!credential(user,128)||!credential(secret,256)){
    setNotice("A fresh protected test, dedicated management credentials and confirmation are required.");return;
   }
   extra={test_revision:snapshot.test_revision,username:user,password:secret,management_confirmed:true};
  }
  if(operation==="oracle_router_management_revoke"&&(!snapshot||snapshot.state==="not_configured"||!window.confirm(t("Revoke this router's staged management credentials?"))))return;
  pending.current=true;setBusy(true);setSnapshot(null);setConfirmed(false);setNotice("");
  clear();
  const controller=new AbortController();request.current=controller;
  try{
   if(operation)await call(operation,extra,controller.signal);
   const status=await call("oracle_router_management_status",{},controller.signal);
   if(!active.current||controller.signal.aborted||request.current!==controller)return;
   if(status.router_id!==routerId||!["not_configured","credential_staged","stale_or_revoked"].includes(status.state)||typeof status.can_stage!=="boolean"||
      status.credential_verified!==false||status.management_enabled!==false||status.queue_connected!==false||
      (status.can_stage&&(typeof status.test_revision!=="string"||! /^[a-f0-9]{64}$/.test(status.test_revision))))throw Error("invalid_status");
   // Whitelist the response fields rather than retaining unexpected secrets.
   setSnapshot({router_id:routerId,state:status.state,can_stage:status.can_stage,
     ...(status.can_stage?{test_revision:status.test_revision}:{}),
     ...(typeof status.host==="string"?{host:status.host}:{}),
     ...(typeof status.transport==="string"?{transport:status.transport}:{}),
     ...(Number.isSafeInteger(status.port)?{port:status.port}:{}),
     ...(typeof status.staged_at==="string"?{staged_at:status.staged_at}:{}),
     credential_verified:false,management_enabled:false,queue_connected:false});
   if(operation)setNotice(operation==="oracle_router_management_stage"?"Credentials staged. Full management and write execution are not enabled.":"Staged credentials revoked. Existing read-only monitoring is unchanged.");
  }catch{
   if(active.current&&!controller.signal.aborted&&request.current===controller)setNotice(operation?"Result unavailable. Refresh before another change.":"Management status unavailable. Refresh to try again.");
  }finally{
   extra={};
   if(request.current===controller){pending.current=false;if(active.current&&!controller.signal.aborted)setBusy(false)}
  }
 }
 useEffect(()=>{
  active.current=true;
  if(opened)void run();
  return()=>{active.current=false;request.current?.abort();request.current=null;pending.current=false;clear()};
 },[opened,routerId]);
 return <section data-section-key="oracle-router-management" style={{display:"grid",gap:8,padding:10,border:"1px solid #cbd5e1",borderRadius:8,fontSize:13}}>
  <button type="button" name="oracle-management-open" aria-expanded={opened} disabled={busy} onClick={()=>{clear();setConfirmed(false);setSnapshot(null);setNotice("");setOpened(!opened)}}>{t("Management credentials (read/write API)")}</button>
  {opened&&<>
   <p style={{margin:0}}>{t("Use a dedicated management account on this verified router. A fresh protected API test with a matched RouterBOARD serial is required. Public plain API cannot authorize write access.")}</p>
   <div role="status" data-oracle-management-state={snapshot?.state||"unavailable"}>{t(busy?"Checking management status…":snapshot?.state==="credential_staged"?"Encrypted management credentials staged":snapshot?.state==="stale_or_revoked"?"Management credentials stale or revoked":snapshot?.state==="not_configured"?"Management credentials not configured":"Management status unavailable")}
    {snapshot?.host&&snapshot.port&&<div>{snapshot.transport?.toUpperCase()} · {snapshot.host}:{snapshot.port}</div>}
    {snapshot?.staged_at&&<small>{t("Staged at")}: {snapshot.staged_at}</small>}
   </div>
   <small>{t("Full management: disabled. Credentials are not yet verified; command queue and write execution are not enabled.")}</small>
   {snapshot?.can_stage&&<div style={{display:"grid",gap:6}}>
    <label>{t("Dedicated API username")} <input ref={username} name="oracle-management-user" autoComplete="off" maxLength={128} disabled={busy} onInput={()=>setConfirmed(false)}/></label>
    <label>{t("Dedicated API password")} <input ref={password} name="oracle-management-password" type="password" autoComplete="new-password" maxLength={256} disabled={busy} onInput={()=>setConfirmed(false)}/></label>
    <label><input type="checkbox" name="oracle-management-confirm" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> {t("I confirm these dedicated credentials are for this exact verified router.")}</label>
    <button type="button" name="oracle-management-stage" disabled={busy||!confirmed} onClick={()=>void run("oracle_router_management_stage")}>{t("Save encrypted management credentials")}</button>
   </div>}
   {snapshot&&!snapshot.can_stage&&<small>{t("Run a fresh protected API/API-SSL test with a verified serial to prepare management access.")}</small>}
   <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button type="button" name="oracle-management-refresh" disabled={busy} onClick={()=>void run()}>{t("Refresh status")}</button>{snapshot&&snapshot.state!=="not_configured"&&<button type="button" name="oracle-management-revoke" disabled={busy} onClick={()=>void run("oracle_router_management_revoke")}>{t("Revoke staged management credentials")}</button>}</div>
   {notice&&<p role="status" style={{margin:0}}>{t(notice)}</p>}
  </>}
 </section>;
}

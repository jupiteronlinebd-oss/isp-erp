import { useState } from "react";
import type { IpamSource, MapRow } from "../lib/ipam";
import { useUiLanguage } from "../lib/use-ui-language";

export const bindingStatus=(state?:string)=>{
  if(state==="verified")return "Verified on MikroTik";
  if(state==="failed")return "Router binding failed";
  if(state==="unconfirmed")return "Router binding unconfirmed";
  if(["queued","dispatch","claimed"].includes(state||""))return "Awaiting router confirmation";
  return "";
};

export function IpamAddressEditor({source,row,canConfigureRouter,onClose,onSaved}:{
  source:IpamSource;row:MapRow|null;canConfigureRouter:boolean;onClose:()=>void;onSaved:(message:string)=>void;
}){
  const {t}=useUiLanguage();
  const [ip,setIp]=useState(row?.ip||""),[name,setName]=useState(row?.displayName||"");
  const [mode,setMode]=useState("keep"),[confirmed,setConfirmed]=useState(false),[removing,setRemoving]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const ppp=row?.sources.includes("PPPoE"),dhcp=row?.sources.includes("DHCP");
  const kind=ppp&&!dhcp&&row?.users.length===1?"pppoe":dhcp&&!ppp?"dhcp":null;
  const owner=kind==="pppoe"?row!.users[0]:"";
  const eligible=Boolean(canConfigureRouter&&source.inventory_id&&kind&&row?.seen&&!row.stale&&!row.conflict&&row.macs.length===1);
  const needsConsent=mode==="router"&&!removing&&!row?.removed;
  const title=row?.removed?"Restore IP":removing?"Remove IP from list":row?"Edit IP":"Add IP";
  async function submit(event:React.FormEvent){
    event.preventDefault();
    if(busy)return;
    setBusy(true);setError("");
    const command=row?.removed?"restore":removing?"remove":row?"edit":"add";
    try{
      const response=await fetch("/api/ip-management",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({operation:"ipam_address",router_id:source.id,ip:ip.trim(),name,command,revision:row?.revision??0,
          fixedMode:mode,confirmRouter:confirmed,kind,mac:row?.macs[0],owner})});
      const result=await response.json() as {success?:boolean;error?:string;router_state?:string;router_note?:string};
      if(!response.ok||!result.success)throw Error(result.error||"Address update failed");
      const status=bindingStatus(result.router_state);
      onSaved(needsConsent&&status?t(status)+(result.router_note?" · "+t(result.router_note):""):
        t(command==="remove"?"IP moved to Removed IPs":command==="restore"?"IP restored":"IP saved"));
    }catch(e){setError(t(e instanceof Error?e.message:"Address update failed"));}
    finally{setBusy(false);}
  }
  return <form className="ipam-address-editor" onSubmit={submit}>
    <header><h4>{t(title)}</h4><span>{source.name} · HTTPS #{source.id}</span></header>
    <div className="ipam-editor-fields"><label>{t("IP address")}<input name="managed-ip" required autoComplete="off" readOnly={!!row}
      value={ip} placeholder="10.20.0.8" maxLength={15} onChange={e=>setIp(e.target.value)}/></label>
    {!row?.removed&&!removing&&<><label>{t("Display name")}<input name="managed-name" maxLength={100} value={name} onChange={e=>setName(e.target.value)}/></label>
      <label>{t("Fixed address")}<select name="managed-mode" value={mode} onChange={e=>{setMode(e.target.value);setConfirmed(false);}}>
        <option value="keep">{t(row?"Keep current setting":"No reservation")}</option>
        <option value="erp">{t("Fixed in ERP only")}</option><option value="router" disabled={!eligible}>{t("Fixed in ERP and MikroTik")}</option>
        {row?.fixed&&["none","failed"].includes(row.routerState||"none")&&<option value="none">{t("Clear ERP reservation")}</option>}
      </select></label></>}</div>
    {row?.removed||removing?<p>{t(removing?"This hides the IP from monitoring. Restore it any time from Removed IPs. Router assignments stay in place.":"Restore this address to the monitoring list?")}</p>:
      needsConsent?<label className="ipam-consent"><input name="managed-confirm" type="checkbox" required checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
        <span>{t("Apply this fixed assignment on the router")} · {kind==="pppoe"?"PPPoE "+owner:"DHCP"} · {row?.macs[0]} · {source.name}</span></label>:
      !eligible&&<p>{t(!source.inventory_id?"MikroTik fixing requires a paired command router.":!canConfigureRouter?"Router management permission required.":"MikroTik fixing requires a recent, unambiguous DHCP lease or PPPoE session and MAC.")}</p>}
    {error&&<p className="ipam-alert" role="alert">{error}</p>}
    <footer>{row&&!row.removed&&!removing&&<button name="managed-remove" className="ipam-danger" type="button" disabled={busy} onClick={()=>{setRemoving(true);setError("");}}>{t("Remove from list")}</button>}
      <button name="managed-cancel" type="button" disabled={busy} onClick={onClose}>{t("Cancel")}</button>
      <button className="ipam-primary" name="managed-save" type="submit" disabled={busy||(needsConsent&&!confirmed)}>{t(row?.removed?"Restore IP":removing?"Confirm removal":busy?"Saving":"Save")}</button></footer>
  </form>;
}

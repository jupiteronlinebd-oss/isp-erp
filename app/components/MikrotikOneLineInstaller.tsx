import {useEffect,useMemo,useState} from "react";
import {buildMikrotikFetchInstaller,type MikrotikInstallPart} from "../lib/mikrotik-fetch-installer";
import RouterSnmpInstallSettings from "./RouterSnmpInstallSettings";

export default function MikrotikOneLineInstaller({routerId,token,legacy=false}:{routerId:number;token:string;legacy?:boolean}){
  const [origin,setOrigin]=useState(""),[part,setPart]=useState<MikrotikInstallPart>(legacy?"legacy":"both");
  const [snmp,setSnmp]=useState(!legacy),[notice,setNotice]=useState("");
  const [snmpReady,setSnmpReady]=useState(false);
  useEffect(()=>{setOrigin(window.location.origin)},[]);
  const generated=useMemo(()=>{
    if(!origin)return {command:"",error:""};
    try{return {command:buildMikrotikFetchInstaller(routerId,token,origin,legacy?"legacy":part,snmp),error:""}}
    catch(error){return {command:"",error:error instanceof Error?error.message:"Installer is unavailable."}}
  },[routerId,token,origin,part,snmp,legacy]);
  return <section className="mk-w-one-line" data-menu-key="mikrotik-one-line-installer" aria-label="One-line MikroTik installer">
    <h3>{legacy?"Legacy PPPoE ON/OFF installer":"One-line MikroTik setup"}</h3>
    {!legacy&&<><label>Install <select value={part} onChange={event=>{setPart(event.target.value as MikrotikInstallPart);setNotice("")}}>
      <option value="both">PPPoE + Monitoring</option><option value="pppoe">PPPoE only</option><option value="monitor">Monitoring only</option>
    </select></label>
    <label><input type="checkbox" checked={snmp} onChange={event=>{setSnmp(event.target.checked);setSnmpReady(false);setNotice("")}}/> Apply saved read-only SNMP settings</label>
    {snmp&&<RouterSnmpInstallSettings routerId={routerId} onAvailabilityChange={setSnmpReady}/>}</>}
    <p>{legacy?"This compatibility agent controls existing PPPoE secrets only. It keeps the existing sender hook and refuses to replace an installed script. Use the full Router Agent installer for create, profile, password and session operations.":"Copy one line into the router terminal. The selected agents and saved SNMP settings are checked before installation; existing owned scheduler intervals are preserved."}</p>
    <label>RouterOS v7 terminal command
      <textarea aria-label="One-line MikroTik terminal command" readOnly autoComplete="off" spellCheck={false} rows={3}
        value={!legacy&&snmp&&!snmpReady?"":generated.command} onFocus={event=>event.currentTarget.select()}/>
    </label>
    <button type="button" disabled={!generated.command||!legacy&&snmp&&!snmpReady} onClick={async()=>{
      try{await navigator.clipboard.writeText(generated.command);setNotice("One-line installer copied.")}
      catch{setNotice("Select and copy the command manually.")}
    }}>Copy one-line installer</button>
    {!legacy&&snmp&&!snmpReady&&<p role="status">Save a current SNMP profile and collector source restriction to copy the combined installer.</p>}
    {generated.error&&<p role="alert">{generated.error}</p>}{notice&&<p role="status">{notice}</p>}
    <p className="mk-w-install-note">Check the router heartbeat, command receipts, Collector polling and graphs after setup. If installation stops, earlier steps may already have applied; review the terminal result before retrying.</p>
  </section>;
}

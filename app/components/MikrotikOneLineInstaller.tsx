import {useCallback,useEffect,useMemo,useState} from "react";
import {buildMikrotikFetchInstaller} from "../lib/mikrotik-fetch-installer";
import RouterSnmpInstallSettings from "./RouterSnmpInstallSettings";

export default function MikrotikOneLineInstaller({routerId,token,legacy=false}:{routerId:number;token:string;legacy?:boolean}){
  const [origin,setOrigin]=useState("");
  const [notice,setNotice]=useState("");
  const [excluded,setExcluded]=useState<{routerId:number;token:string}|null>(null);
  const [availability,setAvailability]=useState<{routerId:number;token:string;ready:boolean}|null>(null);
  const snmp=!legacy&&!(excluded?.routerId===routerId&&excluded.token===token);
  const snmpReady=availability?.routerId===routerId&&availability.token===token&&availability.ready;
  const ready=useCallback((value:boolean)=>setAvailability({routerId,token,ready:value}),[routerId,token]);
  const skipSnmp=()=>{setExcluded({routerId,token});setAvailability(null);setNotice("")};
  useEffect(()=>{setOrigin(window.location.origin)},[]);
  const generated=useMemo(()=>{
    if(!origin)return {command:"",error:""};
    try{return {command:buildMikrotikFetchInstaller(routerId,token,origin,legacy?"legacy":"both",snmp),error:""}}
    catch(error){return {command:"",error:error instanceof Error?error.message:"Installer is unavailable."}}
  },[routerId,token,origin,snmp,legacy]);
  return <section className="mk-w-one-line" data-menu-key="mikrotik-one-line-installer" aria-label="One-line MikroTik installer">
    <h3>{legacy?"Legacy PPPoE ON/OFF installer":"One-line MikroTik setup"}</h3>
    {!legacy&&<><p data-menu-key="mikrotik-installer-scope"><strong>PPPoE + Monitoring</strong></p>
    {snmp?<RouterSnmpInstallSettings routerId={routerId} compact onAvailabilityChange={ready} onSkipSnmp={skipSnmp}/>:
      <div data-menu-key="mikrotik-installer-without-snmp"><p role="status">SNMP is not included in this command.</p><button type="button" onClick={()=>{setExcluded(null);setAvailability(null);setNotice("")}}>Include SNMP</button></div>}</>}
    <p>{legacy?"This compatibility agent controls existing PPPoE secrets only. It keeps the existing sender hook and refuses to replace an installed script. Use the full Router Agent installer for create, profile, password and session operations.":"Paste this one line into the RouterOS v7 terminal."}</p>
    <label>RouterOS v7 terminal command
      <textarea aria-label="One-line MikroTik terminal command" readOnly autoComplete="off" spellCheck={false} rows={3}
        value={!legacy&&snmp&&!snmpReady?"":generated.command} onFocus={event=>event.currentTarget.select()}/>
    </label>
    <button type="button" disabled={!generated.command||!legacy&&snmp&&!snmpReady} onClick={async()=>{
      try{await navigator.clipboard.writeText(generated.command);setNotice("One-line installer copied.")}
      catch{setNotice("Select and copy the command manually.")}
    }}>Copy one-line installer</button>
    {generated.error&&<p role="alert">{generated.error}</p>}{notice&&<p role="status">{notice}</p>}
    <details className="mk-w-install-note"><summary>After setup</summary><p>Check the router heartbeat, command receipts, Collector polling and graphs. If installation stops, review the terminal result before retrying.</p></details>
  </section>;
}

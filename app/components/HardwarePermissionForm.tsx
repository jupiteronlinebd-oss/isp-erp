import {Form} from "react-router";
import {useState} from "react";
import {hardwareRights} from "../lib/hardware-permissions";
export function HardwareMatrix({grants}:{grants:string[]}) {
 return <fieldset className="hardware-matrix"><legend>Hardware permissions</legend>
  <input type="hidden" name="hardware_matrix" value="1"/>
  {(["switch","mikrotik","olt"] as const).map(kind=><fieldset key={kind}><legend>{{switch:"Switch",mikrotik:"MikroTik",olt:"OLT / ONU"}[kind]}</legend>
   {Object.entries(hardwareRights).filter(([key])=>key.startsWith(kind+".")).map(([key,label])=>
    <label key={key}><input type="checkbox" role="switch" name="rights" value={key} defaultChecked={grants.includes(key)}/>{label.split(" · ").at(-1)}</label>)}
  </fieldset>)}
 </fieldset>;
}
export function HardwarePermissionForm({scopes,policies}:{scopes:{id:string;name:string}[];policies:{scope:string;grants_json:string}[]}){
 const [scope,setScope]=useState(scopes[0]?.id??"");
 if(!scopes.length)return null;
 const stored=policies.find(p=>p.scope===scope);
 return <details><summary>Hardware permissions</summary><Form method="post"><input type="hidden" name="intent" value="hardware-permissions"/>
 <label>Branch / POP <select name="scope" value={scope} onChange={e=>setScope(e.target.value)}>{scopes.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
 <HardwareMatrix key={scope+String(stored?.grants_json)} grants={stored?JSON.parse(stored.grants_json):Object.keys(hardwareRights)}/><button>Save permissions</button></Form></details>;
}

import {Form} from "react-router";
import {useState} from "react";
import {hardwareRights} from "../lib/hardware-permissions";
export function HardwarePermissionForm({scopes,policies}:{scopes:{id:string;name:string}[];policies:{scope:string;grants_json:string}[]}){
 const [scope,setScope]=useState(scopes[0]?.id??"");
 if(!scopes.length)return null;
 const stored=policies.find(p=>p.scope===scope);
 return <details><summary>Hardware permissions</summary><Form method="post"><input type="hidden" name="intent" value="hardware-permissions"/>
 <label>Branch / POP <select name="scope" value={scope} onChange={e=>setScope(e.target.value)}>{scopes.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
 <fieldset key={scope+String(stored?.grants_json)}><legend>Allowed actions</legend>{Object.entries(hardwareRights).map(([key,label])=><label key={key} style={{display:"inline-block",margin:8}}><input type="checkbox" name="rights" value={key} defaultChecked={stored?JSON.parse(stored.grants_json).includes(key):true}/>{label}</label>)}</fieldset><button>Save permissions</button></Form></details>;
}

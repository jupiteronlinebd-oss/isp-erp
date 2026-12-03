import type {AuthEnv} from "./auth.server";
import {routerTransportTenant,type CascadeEnv,type Rest} from "./mikrotik-cascade.server";
import {directSessionUptime,withDirectTransport,type DirectTransport} from "./mikrotik-direct-operations.server";
import {workspacePolicy} from "./mikrotik-workspace.server";
import {orderedPaths,type SyncPolicy} from "./mikrotik-workspace";

/** Explicit read-only API refresh. Only the saved enabled modes are attempted;
 * every adapter independently checks tenant ownership and credential scope. */
export async function readRouterApi<T>(env:AuthEnv&CascadeEnv,id:number,work:(call:Rest)=>Promise<T>,allowedTransports?:readonly DirectTransport[],signal?:AbortSignal){
  signal?.throwIfAborted();
  const tenant=await routerTransportTenant(env,id),{policy}=await workspacePolicy(env.DB,tenant,id);
  if(!policy.pull)throw Error("Router-to-ERP sync is off.");
  for(const transport of orderedPaths(policy,["api","api_ssl","direct_rest","tunnel_rest"]).filter(path=>allowedTransports===undefined||allowedTransports.includes(path as DirectTransport))){
    signal?.throwIfAborted();
    try{return {value:await withDirectTransport(env,tenant,id,transport as DirectTransport,work,{signal}),transport};}
    catch{signal?.throwIfAborted();/* Read-only failure may try the next explicitly enabled mode. */}
  }
  throw Error("No enabled API route returned a verified current observation.");
}

/** One requested interface observation for the short, operator-started preview.
 * The existing adapters enforce identity, current credentials and read-only
 * allowlists. No observation, health row or collector policy is written here. */
export async function readRouterTrafficPreview(env:AuthEnv&CascadeEnv,id:number,policy:SyncPolicy,operation:string,name:string|null,signal?:AbortSignal){
  const reject=(status:number,error:string):never=>{throw Response.json({error},{status,headers:{"Cache-Control":"private, no-store"}});};
  if(operation!=="interfaces"&&operation!=="sample")return reject(400,"Invalid live traffic request.");
  const validName=(value:unknown):value is string=>typeof value==="string"&&value.trim().length>0&&value.length<=128&&!/[\u0000-\u001f\u007f,]/.test(value)&&!/^(?:all|\*)$/i.test(value);
  if(operation==="sample"&&!validName(name))return reject(400,"Select one interface for live traffic.");
  const allowed=orderedPaths(policy,["api","api_ssl","direct_rest","tunnel_rest"]) as DirectTransport[];
  if(!policy.pull||!allowed.length)return reject(409,"Live preview requires an enabled API, API-SSL or HTTPS/REST route. Agent and SNMP reports keep their configured interval.");
  const read=await readRouterApi(env,id,async call=>{
    if(operation==="interfaces"){
      const rows:unknown=await call("/interface?.proplist=name,type,disabled,running");
      if(!Array.isArray(rows)||rows.length>50000)throw Error("Invalid interface response.");
      const seen=new Set<string>(),interfaces:{name:string;type:string;running:boolean}[]=[];
      for(const row of rows){
        // Dynamic subscriber interfaces are not useful in this router-level
        // chooser. Keep physical and configured virtual interfaces bounded.
        if(row&&String(row.type).toLowerCase()==="pppoe-in")continue;
        if(!row||!validName(row.name)||seen.has(row.name))throw Error("Invalid interface identity.");
        seen.add(row.name);
        interfaces.push({name:row.name,type:typeof row.type==="string"?row.type.slice(0,64):"unknown",running:String(row.disabled).toLowerCase()!=="true"&&String(row.running).toLowerCase()==="true"});
      }
      return {interfaces:interfaces.slice(0,256),truncated:interfaces.length>256};
    }
    const rows:unknown=await call("/interface/monitor-traffic?interface="+encodeURIComponent(name!)+"&once=true");
    if(!Array.isArray(rows)||rows.length!==1||rows[0]?.name!==name)throw Error("Ambiguous interface sample.");
    const rate=(value:unknown)=>typeof value==="number"||typeof value==="string"&&/^\d+(?:\.\d+)?$/.test(value)?Number(value):NaN;
    const rx=rate(rows[0]["rx-bits-per-second"]),tx=rate(rows[0]["tx-bits-per-second"]);
    if(!Number.isFinite(rx)||!Number.isFinite(tx)||rx<0||tx<0)throw Error("Invalid interface traffic sample.");
    return {interface:name!,traffic:{rx_bps:rx,tx_bps:tx,observed_at:new Date().toISOString()}};
  },allowed,signal).catch(()=>reject(502,"No enabled API route returned a verified live interface reading. Check the connection and router read permissions."));
  return {success:true,routerId:id,transport:read.transport,...read.value};
}

export type ApiSessionObservation={
  online:boolean;sessionId:string|null;onlineSince:string|null;observedAt:string;
};
/** Presence establishes Online, but only one unambiguous current session with
 * a valid RouterOS uptime establishes the green timer's start time. */
export function apiSessionObservations(rows:unknown,observedMs:number){
  if(!Array.isArray(rows)||rows.length>50000||!Number.isFinite(observedMs)||observedMs<=0)
    throw Error("Invalid current PPPoE observation.");
  const observedAt=new Date(observedMs).toISOString(),groups=new Map<string,Record<string,unknown>[]>();
  for(const row of rows){
    if(!row||typeof row!=="object"||Array.isArray(row)||typeof row.name!=="string"||!row.name||
      typeof row.service!=="string"||row.service!=="pppoe")throw Error("Incomplete PPPoE session response.");
    const current=groups.get(row.name)??[];current.push(row);groups.set(row.name,current);
  }
  return (username:string):ApiSessionObservation=>{
    const matches=groups.get(username);
    if(!matches)return {online:false,sessionId:null,onlineSince:null,observedAt};
    const row=matches.length===1?matches[0]:null;
    const seconds=row?directSessionUptime(row.uptime):null;
    const start=seconds===null?null:observedMs-seconds*1000;
    return {online:true,sessionId:row&&typeof row["session-id"]==="string"?row["session-id"]:null,
      onlineSince:start!==null&&start>0?new Date(start).toISOString():null,observedAt};
  };
}

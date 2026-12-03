import type {AuthEnv} from "./auth.server";
import {routerTransportTenant,type CascadeEnv,type Rest} from "./mikrotik-cascade.server";
import {directSessionUptime,withDirectTransport,type DirectTransport} from "./mikrotik-direct-operations.server";
import {workspacePolicy} from "./mikrotik-workspace.server";
import {orderedPaths} from "./mikrotik-workspace";

/** Explicit read-only API refresh. Only the saved enabled modes are attempted;
 * every adapter independently checks tenant ownership and credential scope. */
export async function readRouterApi<T>(env:AuthEnv&CascadeEnv,id:number,work:(call:Rest)=>Promise<T>,allowedTransports?:readonly DirectTransport[]){
  const tenant=await routerTransportTenant(env,id),{policy}=await workspacePolicy(env.DB,tenant,id);
  if(!policy.pull)throw Error("Router-to-ERP sync is off.");
  for(const transport of orderedPaths(policy,["api","api_ssl","direct_rest","tunnel_rest"]).filter(path=>allowedTransports===undefined||allowedTransports.includes(path as DirectTransport))){
    try{return {value:await withDirectTransport(env,tenant,id,transport as DirectTransport,work),transport};}
    catch{/* Read-only failure may try the next explicitly enabled mode. */}
  }
  throw Error("No enabled API route returned a verified current observation.");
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

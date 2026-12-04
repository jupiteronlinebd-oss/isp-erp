export type LinkStatus="Active"|"Standby"|"Offline";
export type SubscriberCounts={total:number|null;online:number|null;offline:number|null;disabled:number|null};
export type RouterCardData={counts:SubscriberCounts|null;countsBasis?:"accounts"|"sessions";states:Record<string,LinkStatus>;metrics:Record<string,string|number|null>;online:boolean|null;seen:string|null};
// Presence is independent of the dashboard refresh interval. Command/session
// authorization keeps its own shorter fences; this is observed connectivity.
export const ROUTER_CONNECTION_MAX_AGE_MS=300000;
export const routerTimestamp=(value?:string|null)=>value?Date.parse(value.includes("T")?value:value.replace(" ","T")+"Z"):NaN;
export type ConnectionObservation={at?:string|null;startedAt?:string|null;verified:boolean};
export function routerConnectionState(observations:ConnectionObservation[],options:{now?:number;maxAge?:number;notBefore?:string|null}={}){
  const now=options.now??Date.now(),boundary=options.notBefore?routerTimestamp(options.notBefore):-Infinity;
  const latest=observations.filter(item=>{
    const at=routerTimestamp(item.at),startedAt=item.startedAt?routerTimestamp(item.startedAt):at;
    return Number.isFinite(at)&&Number.isFinite(startedAt)&&startedAt<=at&&at<=now&&startedAt>=boundary;
  }).sort((a,b)=>routerTimestamp(b.startedAt??b.at)-routerTimestamp(a.startedAt??a.at)||Number(a.verified)-Number(b.verified))[0];
  const verified=latest?.verified===true,seen=latest?.at??null;
  const status:LinkStatus=!latest?"Standby":!verified?"Offline":now-routerTimestamp(seen)<=(options.maxAge??ROUTER_CONNECTION_MAX_AGE_MS)?"Active":"Standby";
  return {status,seen,verified};
}
export function subscriberCounts(secrets:{name:string;disabled:number|null}[],sessions:unknown):SubscriberCounts {
  const names=new Set(secrets.map(s=>s.name));
  const disabled=secrets.every(s=>s.disabled!==null)?new Set(secrets.filter(s=>s.disabled===1).map(s=>s.name)).size:null;
  let online:number|null=null;
  if(Array.isArray(sessions)&&sessions.every(r=>r&&typeof r.name==="string"&&typeof r.service==="string")){
    online=new Set(sessions.filter(r=>r.service==="pppoe"&&names.has(r.name)).map(r=>r.name)).size;
  }
  return {total:names.size,online,offline:online===null?null:names.size-online,disabled};
}

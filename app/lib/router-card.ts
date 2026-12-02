export type LinkStatus="Active"|"Standby"|"Offline";
export type SubscriberCounts={total:number|null;online:number|null;offline:number|null;disabled:number|null};
export type RouterCardData={counts:SubscriberCounts|null;countsBasis?:"accounts"|"sessions";states:Record<string,LinkStatus>;metrics:Record<string,string|number|null>;online:boolean|null;seen:string|null};
export function subscriberCounts(secrets:{name:string;disabled:number|null}[],sessions:unknown):SubscriberCounts {
  const names=new Set(secrets.map(s=>s.name));
  const disabled=secrets.every(s=>s.disabled!==null)?new Set(secrets.filter(s=>s.disabled===1).map(s=>s.name)).size:null;
  let online:number|null=null;
  if(Array.isArray(sessions)&&sessions.every(r=>r&&typeof r.name==="string"&&typeof r.service==="string")){
    online=new Set(sessions.filter(r=>r.service==="pppoe"&&names.has(r.name)).map(r=>r.name)).size;
  }
  return {total:names.size,online,offline:online===null?null:names.size-online,disabled};
}

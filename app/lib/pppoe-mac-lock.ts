type Row = Record<string,string>;
export type MacRouterRead = {
  readSecrets: () => Promise<Row[]>;
  readActive: () => Promise<Row[]>;
};
type MacRouter = MacRouterRead & {
  setCallerId: (id:string, next:string) => Promise<void>;
};
const rawMac=/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i;
export function normalizePppoeMac(v:unknown) {
 if(typeof v!=="string"||!rawMac.test(v))return null;
 const normalized=v.toUpperCase();
 if(normalized==="00:00:00:00:00:00"||(Number.parseInt(normalized.slice(0,2),16)&1)!==0)return null;
 return normalized;
}
function parseSecret(rows:Row[],name:string) {
 const r=rows[0];
 if(rows.length!==1||r?.name!==name||r.service!=="pppoe"||!/^[*][0-9a-f]+$/i.test(r[".id"]||"")||typeof r["caller-id"]!=="string")return null;
 const caller=r["caller-id"]===""?"":normalizePppoeMac(r["caller-id"]);
 return caller===null?null:{id:r[".id"],caller};
}
function parseActive(rows:Row[],name:string) {
 if(rows.length===0)return {ok:true,mac:null,sessionId:null} as const;
 const r=rows[0],live=normalizePppoeMac(r?.["caller-id"]);
 if(rows.length!==1||r?.name!==name||r.service!=="pppoe"||!r["session-id"]||!live)return {ok:false} as const;
 return {ok:true,mac:live,sessionId:r["session-id"]} as const;
}
export async function inspectPppoeMac(link:MacRouterRead,name:string){
 const secret=parseSecret(await link.readSecrets(),name);
 if(!secret)return {ok:false,code:"SECRET_UNVERIFIABLE"} as const;
 const live=parseActive(await link.readActive(),name);
 if(!live.ok)return {ok:false,code:"SESSION_AMBIGUOUS"} as const;
 return {ok:true,secret,live,state:secret.caller?"locked":"unlocked"} as const;
}
export async function setPppoeMacFromLive(link:MacRouter,name:string,desired:"lock"|"unlock",expected:"locked"|"unlocked",verifiedFallback?:string){
 const first=await inspectPppoeMac(link,name);
 if(!first.ok)return first;
 if(first.state!==expected)return {ok:false,code:"LOCK_STATE_CHANGED"} as const;
 const fallback=normalizePppoeMac(verifiedFallback);
 if(fallback&&first.live.mac)return {ok:false,code:"ROUTER_STATE_CHANGED"} as const;
 if(desired==="lock"&&!first.live.mac&&!fallback)return {ok:false,code:"NO_ACTIVE_MAC"} as const;
 const next=desired==="unlock"?"":(first.live.mac||fallback!);
 const current=await inspectPppoeMac(link,name);
 if(!current.ok)return current;
 if(current.secret.id!==first.secret.id||current.secret.caller!==first.secret.caller||current.live.mac!==first.live.mac||current.live.sessionId!==first.live.sessionId)
  return {ok:false,code:"ROUTER_STATE_CHANGED"} as const;
 if(next!==current.secret.caller){
  try {await link.setCallerId(current.secret.id,next);}catch{return {ok:false,code:"WRITE_UNCONFIRMED"} as const;}
 }
 try{
  const readback=parseSecret(await link.readSecrets(),name);
  if(readback?.id===current.secret.id&&readback.caller===next)return {ok:true,state:next?"locked":"unlocked",liveMac:current.live.mac} as const;
 }catch{/* A write with no readback must not be retried blindly. */}
 return {ok:false,code:"WRITE_UNCONFIRMED"} as const;
}

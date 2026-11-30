import {neighborFields} from "./mikrotik-neighbors";
import {routerCommand,RouterSentenceReader} from "./mikrotik-wire.server";
import {decryptRouterPassword,routerHostIsPublic} from "./mikrotik-credentials.server";
import type {CascadeEnv,Rest} from "./mikrotik-cascade.server";

// Only the fixed management resources used by the ERP can reach the native adapter.
const readFields:Record<string,readonly string[]>={
  "/ip/neighbor":neighborFields,
  "/ppp/secret":[".id","name","profile","disabled","service","comment"],
  "/ip/hotspot/user":[".id","name","profile","disabled"],
  "/ppp/profile":["name"],"/ip/pool":["name"],"/queue/simple":["name"],"/ppp/active":[".id","name","service"],
  "/system/resource":["version","uptime","cpu-load","free-memory","total-memory"],"/system/identity":["name"],"/ip/cloud":["public-address"],"/ip/address":["address","interface"],
};
export async function withNativeApi<T>(env:CascadeEnv,id:number,work:(call:Rest)=>Promise<T>) {
  const r=await env.DB.prepare("SELECT host,port,username,password_ciphertext,timeout_seconds FROM erp_mikrotik_routers WHERE id=? AND is_active=1")
    .bind(id).first<{host:string;port:number;username:string;password_ciphertext:string;timeout_seconds:number}>();
  if(!r||!routerHostIsPublic(r.host)||r.host.endsWith(".invalid")||!Number.isInteger(r.port)||r.port<1||r.port>65535||
     !Number.isFinite(r.timeout_seconds)||r.timeout_seconds<=0)throw Error("No verified API-SSL endpoint configured.");
  const secret=await decryptRouterPassword(r.password_ciphertext,env.NID_ENCRYPTION_KEY);
  const {connect}=await import("cloudflare:sockets");
  const socket=connect({hostname:r.host,port:r.port},{secureTransport:"on",allowHalfOpen:false});
  const reader=new RouterSentenceReader(socket.readable.getReader()),writer=socket.writable.getWriter();
  let timer:ReturnType<typeof setTimeout>|undefined;
  const session=async()=>{
    await routerCommand(writer,reader,["/login","=name="+r.username,"=password="+secret]);
    return work(async(path,method="GET",body={})=>{
      const [raw,query]=path.split("?"),segments=raw.split("/"),last=decodeURIComponent(segments[segments.length-1]);
      const record=/^\*[0-9a-f]+$/i.test(last)?last:null;
      const base=record?segments.slice(0,-1).join("/"):raw,fields=readFields[base];
      if(!fields)throw Error("Unsupported router resource.");
      const params=new URLSearchParams(query);
      if(method==="GET" && !record){
        const props=(params.get(".proplist")||"").split(",");
        if(!props.length||!props.every(x=>fields.includes(x)))throw Error("Unsupported router fields.");
        const words=[base+"/print","=.proplist="+props.join(",")];
        for(const [k,v] of params){if(k===".proplist")continue;if(!["name","service","interface"].includes(k))throw Error("Unsupported lookup.");words.push("?"+k+"="+v)}
        return routerCommand(writer,reader,words);
      }
      const attrs=Object.entries(body);
      if(record&&method==="PATCH"&&["/ppp/secret","/ip/hotspot/user"].includes(base)&&attrs.length===1&&["true","false"].includes(body.disabled)){
        await routerCommand(writer,reader,[base+"/set","=.id="+record,"=disabled="+body.disabled]);return null;
      }
      if(record&&method==="DELETE"&&["/ppp/secret","/ip/hotspot/user","/ppp/active"].includes(base)){
        await routerCommand(writer,reader,[base+"/remove","=.id="+record]);return null;
      }
      if(!record&&base==="/ppp/secret"&&method==="PUT"&&body.service==="pppoe"&&attrs.every(([k])=>["name","password","service","profile","comment","disabled"].includes(k))){
        await routerCommand(writer,reader,[base+"/add",...attrs.map(([k,v])=>"="+k+"="+v)]);return null;
      }
      throw Error("Unsupported router operation.");
    });
  };
  try{return await Promise.race([session(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("API-SSL timed out.")),r.timeout_seconds*1000)})])}
  finally{clearTimeout(timer);void socket.close().catch(()=>{})}
}

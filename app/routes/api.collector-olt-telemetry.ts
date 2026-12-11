import type {ActionFunctionArgs} from "react-router";
import {collector} from "../lib/olt-switch-collector.server";
import type {OltEnv} from "../lib/olt-switch-inventory.server";
import {fault,reply} from "./api.olt-switches";
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return reply({error:"POST required."},405);
 if(!/^Bearer [a-f0-9]{64}$/.test(request.headers.get("Authorization")??""))return reply({error:"Collector authentication required."},401);
 if(Number(request.headers.get("content-length"))>262144)return reply({error:"Telemetry batch too large."},413);
 try{const stream=request.body?.getReader();if(!stream)return reply({error:"Expected telemetry."},400);
 const decoder=new TextDecoder();let bytes=0,body="";const chunks:Uint8Array[]=[];
 for(;;){const {done,value}=await stream.read();if(done)break;bytes+=value.length;if(bytes>262144){await stream.cancel();return reply({error:"Telemetry batch too large."},413)}chunks.push(value);body+=decoder.decode(value,{stream:true})}
 let b;try{b=JSON.parse(body+decoder.decode())}catch{return reply({error:"Invalid telemetry."},400)}
 if(!b||typeof b!=="object"||Array.isArray(b))return reply({error:"Invalid telemetry."},400);
 const result=await collector(context.cloudflare.env as OltEnv,request,b);
 // Only acknowledge the exact bounded request bytes after the existing
 // authenticated receiver has accepted every guarded mutation.
 if(b.op==="telemetry"&&Object.hasOwn(b,"policy_revisions")&&"accepted" in result&&result.accepted===true){
  const raw=new Uint8Array(bytes);let offset=0;
  for(const chunk of chunks){raw.set(chunk,offset);offset+=chunk.length}
  const hash=await crypto.subtle.digest("SHA-256",raw);
  return reply({...result,request_sha256:Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("")});
 }
 return reply(result);
 }catch(e){return fault(e)}
}

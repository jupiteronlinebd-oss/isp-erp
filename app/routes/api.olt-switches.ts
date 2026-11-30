import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {isSameOrigin} from "../lib/auth.server";
import {inspect,inventory,staffScope,type OltEnv} from "../lib/olt-switch-inventory.server";
import {mutate} from "../lib/olt-switch-commands.server";
export const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
export function fault(e:unknown){
 if(e instanceof Response)return e;
 if(String(e).includes("UNIQUE constraint failed"))return reply({error:"Device or operation already exists."},409);
 console.error("OLT/switch operation failed",e instanceof Error?e.name:"storage error");return reply({error:"Device management temporarily unavailable."},503);
}
const segments=(req:Request)=>new URL(req.url).pathname.split("/").slice(3).filter(Boolean).map(decodeURIComponent);
export async function loader({request,context}:LoaderFunctionArgs){
 try{const env=context.cloudflare.env as OltEnv,s=await staffScope(env,request),parts=segments(request);
 if(!parts.length)return reply(await inventory(env,s));
 if(parts.length===2&&parts[1]==="inspect")return reply(await inspect(env,s,parts[0]));
 return reply({error:"Unknown device operation."},404);
 }catch(e){return fault(e)}
}
export async function action({request,context}:ActionFunctionArgs){
 try{if(!isSameOrigin(request))return reply({error:"Same-origin request required."},403);
 const env=context.cloudflare.env as OltEnv,s=await staffScope(env,request),parts=segments(request);
 let op:string;
 if(request.method==="POST"&&!parts.length||request.method==="PUT"&&parts.length===1)op="save";
 else if(request.method==="DELETE"&&parts.length===1)op="delete";
 else if(request.method==="POST"&&parts.length===2&&["enroll","test-snmp","snmp-write"].includes(parts[1]))op=parts[1];
 else return reply({error:"Unsupported device operation."},405);
 const b=await request.json().catch(()=>null);if(!b||typeof b!=="object"||Array.isArray(b))return reply({error:"Invalid settings."},400);
 return reply(await mutate(env,s,parts[0],op,b as Record<string,unknown>),op==="snmp-write"||op==="test-snmp"?202:200);
 }catch(e){return fault(e)}
}

import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { erpSearchKeys, type ErpSearchKey } from "../lib/erp-search.shared";
import { searchErp } from "../lib/erp-search.server";
const reply=(payload:unknown,status=200)=>Response.json(payload,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
export async function loader(){return reply({error:"Method not allowed"},405);}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return reply({error:"Method not allowed"},405);
 if(!isSameOrigin(request)||(request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase()!=="application/json")return reply({error:"Request not allowed"},403);
 const env=context.cloudflare.env as AuthEnv;
 let session;try{session=await getStaffSession(env,request,false,{throwOnError:true});}catch{return reply({error:"Search temporarily unavailable"},503);}
 if(!session)return reply({error:"Authentication required"},401);
 if(Number(request.headers.get("Content-Length"))>1024)return reply({error:"Invalid search"},400);
 let body:any;
 try{
  const raw=await request.text();
  if(raw.length>1024)return reply({error:"Invalid search"},400);
  body=JSON.parse(raw);
 }catch{return reply({error:"Invalid search"},400);}
 if(typeof body?.q!=="string"||body.q.length>100||body.category!==undefined&&!erpSearchKeys.includes(body.category))return reply({error:"Invalid search"},400);
 return reply(await searchErp(env.DB,session,body.q,body.category as ErpSearchKey|undefined));
}

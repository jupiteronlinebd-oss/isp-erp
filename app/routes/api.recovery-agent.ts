import type {ActionFunctionArgs} from "react-router";
import {agent} from "../lib/disaster-recovery.server";
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST"||!request.headers.get("content-type")?.includes("application/json"))throw new Response("JSON POST required",{status:415});
 const result=await agent(context.cloudflare.env,request,await request.json() as Record<string,unknown>);
 return Response.json(result,{headers:{"Cache-Control":"no-store"}});
}

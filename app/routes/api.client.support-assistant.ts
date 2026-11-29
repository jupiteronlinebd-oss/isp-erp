import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {assistantAccess,supportHistory,supportPost} from "../lib/support-conversation.server";
export async function loader({context,request}:LoaderFunctionArgs){
  if(new URL(request.url).searchParams.has("availability")){
    await assistantAccess(context.cloudflare.env,request,"portal");
    return Response.json({enabled:true},{headers:{"Cache-Control":"private, no-store"}});
  }
  return supportHistory(context.cloudflare.env,request,"portal");
}
export function action({context,request}:ActionFunctionArgs){return supportPost(context.cloudflare.env,request,"portal");}

import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {assistantAccess,supportHistory,supportPost} from "../lib/support-conversation.server";
import {published} from "../lib/ui-settings.server";
import {supportHeaders} from "../lib/support-assistant.server";
export async function loader({context,request}:LoaderFunctionArgs){
  if(new URL(request.url).searchParams.has("request-id")){
    await assistantAccess(context.cloudflare.env,request,"app");
    return Response.json({requestId:crypto.randomUUID()},{headers:supportHeaders});
  }
  if(new URL(request.url).searchParams.has("availability")){
    const env=context.cloudflare.env;
    await assistantAccess(env,request,"app");
    const {config}=await published(env.DB,env.CACHE);
    const preset=config.theme.presets.find(p=>p.key===config.theme.activePreset)??config.theme.presets[0];
    const palette=(p:typeof preset.light)=>({primary:p.button,ink:p.text,onPrimary:p.buttonText,surface:p.card,background:p.background,border:p.border});
    return Response.json({enabled:true,theme:{mode:config.theme.mode,light:palette(preset.light),dark:palette(preset.dark),font:config.theme.typography.fontFamily},name:[config.branding.companyName,"Support Assistant"].filter(Boolean).join(" ")},{headers:supportHeaders});
  }
  return supportHistory(context.cloudflare.env,request,"app");
}
export function action({context,request}:ActionFunctionArgs){return supportPost(context.cloudflare.env,request,"app");}

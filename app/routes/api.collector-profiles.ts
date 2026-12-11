import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin} from "../lib/auth.server";
import {requireCollector,saveCatalog,canSelectPreset,catalogRows,type CatalogEnv} from "../lib/collector-profiles.server";
import {collectorDrivers,type Driver,type CollectorPreset} from "../lib/collector-profiles";
export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as CatalogEnv;
  const staff=await getStaffSession(env,request,false,{throwOnError:true});
  const driver=new URL(request.url).searchParams.get("driver") as Driver;
  const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
  if (!staff) return reply({error:"Sign in required."},401);
  if (!driver || !Object.hasOwn(collectorDrivers,driver)) return reply({error:"Invalid device driver."},400);
  if (!await canSelectPreset(env,staff,driver)) return reply({error:"Device access required."},403);
  try {
    let profiles=(await catalogRows(env,true)).filter(row=>row.preset.driver===driver);
    if(driver==="attendance"&&profiles.length){
      const enabled=await env.DB.prepare("SELECT adapter_code FROM hrm_device_adapters WHERE is_enabled=1").all<{adapter_code:string}>();
      const codes=new Set(enabled.results.map(a=>a.adapter_code));
      profiles=profiles.filter(row=>codes.has(row.preset.adapter));
    }
    return reply({profiles});
  }
  catch(e) {if(e instanceof Response)throw e;return reply({error:"Published profiles unavailable."},503);}
}

export async function action({context,request}:ActionFunctionArgs) {
  const env=context.cloudflare.env as CatalogEnv;
  if(request.method!=="POST"||!isSameOrigin(request))return new Response("Forbidden",{status:403});
  const staff=await requireCollector(env,request);
  const data=await request.json<{id:string;revision:number;publish:boolean;preset:CollectorPreset}>().catch(()=>null);
  if(!data||typeof data.id!=="string"||typeof data.publish!=="boolean")return new Response("Invalid profile.",{status:400});
  const revision=await saveCatalog(env,staff,data.id,data.revision,data.publish,data.preset);
  return Response.json({revision},{headers:{"Cache-Control":"no-store"}});
}

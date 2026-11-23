import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {manageRouterCollection,validCollection} from "../lib/mikrotik-collection.server";

async function handle(request:Request,env:AuthEnv,write:boolean){
  const fail=(error:string,status:number)=>Response.json({success:false,error},{status,headers:{"Cache-Control":"no-store"}});
  const session=await getStaffSession(env,request);
  if(!session)return fail("Sign in required.",401);
  if(!hasPermission(session,write?"network.mikrotik.manage":"network.mikrotik.view")&&
    (write||!hasPermission(session,"network.mikrotik.manage")))return fail("MikroTik permission required.",403);
  const url=new URL(request.url),kind=url.searchParams.get("kind"),id=Number(url.searchParams.get("id"));
  if((kind!=="inventory"&&kind!=="telemetry")||!Number.isSafeInteger(id)||id<=0)return fail("Invalid router.",400);
  if(!write)return manageRouterCollection(env.DB,session,kind,id);
  if(request.method!=="POST")return fail("POST required.",405);
  if(!isSameOrigin(request))return fail("Cross-origin request blocked.",403);
  let input: unknown;
  try { input=await request.json(); } catch { return fail("Invalid JSON.",400); }
  if(!input || typeof input!=="object" || !("policy" in input) || !("expected" in input))return fail("Invalid collection settings.",400);
  const {policy,expected}=input;
  if(!validCollection(policy)||(expected!==null&&(typeof expected!=="string"||expected.length>512)))return fail("Invalid collection settings.",400);
  return manageRouterCollection(env.DB,session,kind,id,{policy,expected});
}
export function loader({request,context}:LoaderFunctionArgs){return handle(request,context.cloudflare.env as AuthEnv,false);}
export function action({request,context}:ActionFunctionArgs){return handle(request,context.cloudflare.env as AuthEnv,true);}

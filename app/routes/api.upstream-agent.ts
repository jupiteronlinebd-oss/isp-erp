import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {safeSecretEqual} from "../lib/auth.server";
import {upstreamRules,type UpstreamEnv} from "../lib/upstream-failover.server";
import {installationTenant} from "../lib/installation-identity.server";
function authorize(env:UpstreamEnv,request:Request){
 const token=env.UPSTREAM_AGENT_TOKEN;
 if(!token||token.length<32||!safeSecretEqual(request.headers.get("Authorization")||"","Bearer "+token))throw new Response("Agent authentication required",{status:401});
}
const headers={"Cache-Control":"no-store"};
export async function loader({context,request}:LoaderFunctionArgs){
 const env:UpstreamEnv=context.cloudflare.env;authorize(env,request);
 const {tenant,rules}=await upstreamRules(env);
 return Response.json({tenant,rules:rules.filter(r=>r.enabled).map(r=>({key:r.rule_key,revision:r.revision,desired:r.desired,primary_stamp:r.pt,backup_stamp:r.bt}))},{headers});
}
export async function action({context,request}:ActionFunctionArgs){
 const env:UpstreamEnv=context.cloudflare.env;authorize(env,request);
 if(request.method!=="POST")throw new Response(null,{status:405});
 const value=await request.json() as Record<string,unknown>,tenant=await installationTenant(env);
 if(value.tenant!==tenant||typeof value.key!=="string"||typeof value.stamp!=="string"||!Number.isFinite(Date.parse(value.stamp))||Math.abs(Date.now()-Date.parse(value.stamp))>125000||!Number.isSafeInteger(value.revision)||!["primary","backup","held"].includes(String(value.state)))throw new Response("Invalid receipt",{status:400});
 await env.DB.prepare("INSERT OR IGNORE INTO upstream_failover_receipts(tenant_id,rule_key,revision,source_stamp,state) SELECT tenant_id,rule_key,revision,?,? FROM upstream_failover_rules WHERE tenant_id=? AND rule_key=? AND revision=? AND enabled=1").bind(value.stamp,value.state,tenant,value.key,value.revision).run();
 return Response.json({accepted:true},{headers});
}

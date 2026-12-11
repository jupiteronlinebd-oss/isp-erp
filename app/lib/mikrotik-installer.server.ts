import type {AuthEnv} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {featureEnabled} from "./enterprise-controls.server";
import {authenticatePppoeAgentRequest} from "./pppoe-agent.server";
import {authenticateMikrotikAgentRequest} from "../../workers/lib/mikrotik-agent";
import {buildPppoeAgentTerminalInstaller} from "./mikrotik-pppoe-agent-template";
import {buildMikrotikRouterAgentInstaller} from "./mikrotik-router-agent-installer";
import {readRouterEnrollment} from "./mikrotik-router-records.server";
import {workspacePolicy} from "./mikrotik-workspace.server";
import {routerSnmpInstall} from "./mikrotik-snmp-installer.server";
import type {MikrotikInstallPart} from "./mikrotik-fetch-installer";

type Env = AuthEnv & {NID_ENCRYPTION_KEY?:string;PPPOE_ENCRYPTION_KEY?:string;ERP_INSTALL_ORIGIN?:string};
const headers = {"Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"};
const fail = (status:number,error:string) => Response.json({success:false,error},{status,headers});

/** Device-authenticated download. GET never rotates a key or marks a node online. */
export async function handleMikrotikInstaller(request:Request,env:Env,id:number):Promise<Response>{
  if(request.method!=="GET")return fail(405,"Use GET to download the installer.");
  if(!Number.isSafeInteger(id)||id<1)return fail(400,"Invalid router ID.");
  const url=new URL(request.url);
  if(url.protocol!=="https:"||url.username||url.password)return fail(400,"A trusted HTTPS ERP origin is required.");
  if([...url.searchParams.keys()].some(key=>!["part","snmp"].includes(key)))return fail(400,"Installer credentials belong in the Authorization header.");
  const part=(url.searchParams.get("part")||"both") as MikrotikInstallPart;
  const snmp=url.searchParams.get("snmp")??(part==="both"?"1":"0");
  if(!["both","pppoe","monitor","legacy"].includes(part)||!["0","1"].includes(snmp))return fail(400,"Invalid installer selection.");
  const origin=env.ERP_INSTALL_ORIGIN||url.origin;
  if(origin!==url.origin)return fail(403,"Installer origin does not match this installation.");
  try{
    const tenant=await installationTenant(env);
    let program:string;
    let inventoryId:number|null=null;
    if(part==="legacy"){
      const identity=await authenticatePppoeAgentRequest(request,env,id);
      if(!identity)return fail(401,"Invalid or inactive PPPoE agent credential.");
      const token=request.headers.get("Authorization")!.slice(7);
      inventoryId=identity.linked_inventory_router_id;
      program=buildPppoeAgentTerminalInstaller(id,token,identity.webhook_name,origin);
    }else{
      const identity=await authenticateMikrotikAgentRequest(request,env);
      if(!identity||identity.routerId!==id)return fail(401,"Invalid or inactive Router Agent credential.");
      if(!await featureEnabled(env,"mikrotik_workspace"))return fail(404,"Router workspace is unavailable.");
      const pref=await workspacePolicy(env.DB,tenant,id);
      if(!pref.policy.routes.some(route=>route.key==="outbound_agent"&&route.enabled))return fail(403,"Outbound agent setup is disabled for this router.");
      const foreign=await env.DB.prepare("SELECT 1 FROM mikrotik_managed_routers WHERE router_id=? AND tenant_id<>?").bind(id,tenant).first();
      if(foreign)return fail(403,"Router is outside this installation.");
      const pair=await readRouterEnrollment(env,tenant,id);
      if(!pair&&part!=="pppoe"&&await env.DB.prepare("SELECT 1 FROM mikrotik_router_enrollment WHERE tenant_id=? AND router_id=?").bind(tenant,id).first()){
        return fail(409,"The saved installer credentials no longer match this router. Review its existing enrollment before replacing the monitoring script.");
      }
      const linked=await env.DB.prepare("SELECT id FROM network_ingest_routers WHERE mikrotik_router_id=? AND is_active=1 ORDER BY id LIMIT 2").bind(id).all<{id:number}>();
      let telemetryId=pair?.telemetryId??null;
      if(telemetryId===null&&linked.results.length===1)telemetryId=Number(linked.results[0].id);
      if(telemetryId===null&&part!=="pppoe")return fail(409,"Link exactly one HTTPS telemetry registration before installing both scripts.");
      if(pair&&!await env.DB.prepare("SELECT 1 FROM network_ingest_routers WHERE id=? AND mikrotik_router_id=? AND is_active=1").bind(pair.telemetryId,id).first()){
        return fail(409,"The saved telemetry registration has changed.");
      }
      const token=request.headers.get("Authorization")!.replace(/^Bearer\s+/i,"");
      inventoryId=id;
      program=buildMikrotikRouterAgentInstaller(token,origin,telemetryId,part,pair?.monitor??token,id);
    }
    let preflight="",snmpSource="";
    if(snmp==="1"){
      if(!inventoryId)return fail(409,"Link this PPPoE registration to its inventory router before configuring SNMP.");
      const plan=await routerSnmpInstall(env,inventoryId);
      if(!plan.configured)return fail(409,plan.reason);
      preflight=plan.preflight;
      snmpSource=plan.source;
    }
    // SNMP access/ownership is checked before either existing agent is changed.
    const source="{\n"+preflight+"\n"+program+"\n"+snmpSource+"\n}\n";
    return new Response(source,{headers:{...headers,"Content-Type":"text/plain; charset=utf-8","Content-Disposition":'attachment; filename="jupiter-setup-'+id+'.rsc"'}});
  }catch(error){
    if(error instanceof Response)return error;
    return fail(503,"Installer could not be prepared. Check router enrollment, SNMP settings and installation migrations.");
  }
}

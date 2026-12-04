import type {ActionFunctionArgs} from "react-router";
import {readNmsIngestBody} from "../lib/nms-ingest-body.server.mjs";
import {storeVpnNodeHostReport} from "../lib/vpn-node-host-report.server";
import {vpnErpOrigin,vpnReply,vpnFault,vpnFail,type VpnAdminEnv} from "../lib/vpn-node-operations.server";
export async function action({request,context}:ActionFunctionArgs){
  try{
    const env=context.cloudflare.env as VpnAdminEnv;vpnErpOrigin(request,env);
    if(request.method!=="POST"||!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))return vpnFail(415,"JSON POST required.");
    const parsed=await readNmsIngestBody(request,131072);
    if(!parsed.ok)return vpnFail(parsed.reason==="too_large"?413:400,"Invalid host report body.");
    return vpnReply(await storeVpnNodeHostReport(env,parsed.body));
  }catch(error){return vpnFault(error);}
}
export function loader(){return vpnReply({ok:false,error:"Signed POST required."},405);}

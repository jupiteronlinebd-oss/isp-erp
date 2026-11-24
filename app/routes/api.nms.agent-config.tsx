import type { LoaderFunctionArgs,ActionFunctionArgs } from "react-router";
import { digestHex, type AuthEnv } from "../lib/auth.server";
import { decryptNmsSnmpCredential,oracleSyncMachine,oracleRouterMachine } from "../lib/nms-snmp-secret.server";
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
export async function loader({request,context}:LoaderFunctionArgs){
 if(request.method!=="GET")return json({success:false,error:"Method not allowed"},405);
 if(new URL(request.url).searchParams.get("collector")==="oracle-router")return oracleRouterMachine(request,context.cloudflare.env as AuthEnv&{NID_ENCRYPTION_KEY?:string});
 if(new URL(request.url).searchParams.get("collector")==="oracle")return oracleSyncMachine(request,context.cloudflare.env as AuthEnv&{NID_ENCRYPTION_KEY?:string});
 const env=context.cloudflare.env as AuthEnv & {NID_ENCRYPTION_KEY?:string};const auth=request.headers.get("Authorization")||"",token=auth.startsWith("Bearer ")?auth.slice(7).trim():"";
 if(!/^[0-9a-f]{64}$/i.test(token))return json({success:false,error:"Bearer token required"},401);
 const tokenHash=await digestHex(token),agent=await env.DB.prepare("SELECT id,is_active FROM nms_agent_registrations WHERE token_hash=?").bind(tokenHash).first<any>();
 if(!agent||Number(agent.is_active)!==1)return json({success:false,error:"Invalid agent token"},401);
 const rows=await env.DB.prepare("SELECT d.id,d.name,COALESCE(d.management_host,d.ip_address) AS host,COALESCE(s.snmp_port,161) AS port,COALESCE(s.snmp_version,'v2c') AS version,s.snmp_credential_ciphertext FROM nms_agent_device_map m JOIN network_devices d ON d.id=m.device_id JOIN nms_device_settings s ON s.device_id=d.id WHERE m.agent_id=? AND COALESCE(s.connection_mode,'outbound_agent')='outbound_agent' AND s.polling_enabled=1 AND s.snmp_credential_ciphertext IS NOT NULL ORDER BY d.id LIMIT 64").bind(agent.id).all<any>();
 const devices=[];for(const d of rows.results||[]){const host=String(d.host||"").trim();if(!host||/[\s/\\]/.test(host)||host.length>253)continue;try{const credential=await decryptNmsSnmpCredential(String(d.snmp_credential_ciphertext),env.NID_ENCRYPTION_KEY);devices.push({device_id:Number(d.id),name:String(d.name),host,port:Number(d.port),version:String(d.version),credential});}catch{continue;}}
 return json({success:true,devices});
}

export async function action({request,context}:ActionFunctionArgs){
 if(request.method==="POST"&&new URL(request.url).searchParams.get("collector")==="oracle-router")return oracleRouterMachine(request,context.cloudflare.env as AuthEnv&{NID_ENCRYPTION_KEY?:string});
 if(request.method!=="POST"||new URL(request.url).searchParams.get("collector")!=="oracle")return json({success:false,error:"Method not allowed"},405);
 return oracleSyncMachine(request,context.cloudflare.env as AuthEnv&{NID_ENCRYPTION_KEY?:string});
}

import type {ActionFunctionArgs} from "react-router";
import {safeSecretEqual} from "../lib/auth.server";
import {authorizeOracleSnmpWrite,type OracleSnmpWriteGuard} from "../lib/nms-snmp-secret.server";
import {ingestSwitchSnmpPayload,SwitchSnmpValidationError,SwitchSnmpReplayConflict} from "../lib/switch-snmp.server";

/** Trust only a separately authenticated LAN collector. No device credentials cross HTTPS. */
export async function action({request,context}:ActionFunctionArgs){
  const response=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
  if(request.method!=="POST")return response({success:false,error:"POST required"},405);
  const env=context.cloudflare.env as {DB:D1Database;SWITCH_COLLECTOR_TOKEN?:string;NID_ENCRYPTION_KEY?:string};
  const expected=env.SWITCH_COLLECTOR_TOKEN||"";
  const managedRevision=request.headers.get("X-Oracle-Grant-Revision");
  if(managedRevision===null&&expected.length<32)return response({success:false,error:"Switch collector receiver not configured"},503);
  const auth=/^Bearer\s+(.+)$/i.exec(request.headers.get("Authorization")||"");
  if(!auth||(managedRevision===null?!safeSecretEqual(auth[1],expected):safeSecretEqual(auth[1],expected)))return response({success:false,error:"Unauthorized collector"},401);
  if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))
    return response({success:false,error:"JSON required"},415);
  if(Number(request.headers.get("Content-Length")||0)>160000)return response({success:false,error:"Payload too large"},413);
  const raw=await request.text();
  if(raw.length>160000)return response({success:false,error:"Payload too large"},413);
  let data:unknown;
  try{data=JSON.parse(raw);}catch{return response({success:false,error:"Invalid JSON"},400);}
  if(!data||typeof data!=="object"||Array.isArray(data))return response({success:false,error:"Invalid payload"},422);
  try{
    const payload=data as Parameters<typeof ingestSwitchSnmpPayload>[1];
    let writeGuard:OracleSnmpWriteGuard|undefined;
    if(managedRevision!==null){
      const authorization=await authorizeOracleSnmpWrite(env,auth[1],payload.device_id,"switch",managedRevision,payload.snmp_version);
      if("status" in authorization)return response({success:false,error:"Oracle collection permission invalid or changed"},authorization.status);
      writeGuard=authorization.guard;
    }
    const result=await ingestSwitchSnmpPayload(env.DB,payload,writeGuard);
    return response({success:true,...result,...(managedRevision!==null?{oracle_revision:managedRevision}:{})});
  }catch(error){
    if(error instanceof SwitchSnmpReplayConflict)
      return response({success:false,error:error.message},409);
    if(error instanceof SwitchSnmpValidationError)
      return response({success:false,error:error.message},422);
    // The existing collector retries 503 with the identical sample. Do not
    // report transient D1 failures as permanent validation errors or leak DB details.
    console.warn("Switch SNMP observation storage unavailable");
    return response({success:false,error:"Could not store switch observations"},503);
  }
}

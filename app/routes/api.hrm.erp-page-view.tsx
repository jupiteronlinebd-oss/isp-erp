import type {ActionFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin,digestHex,type AuthEnv} from "../lib/auth.server";
import {normalizeErpPagePath} from "../lib/hrm-erp-route-audit";
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))
  return Response.json({success:false,error:"Invalid request"},{status:403});
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return Response.json({success:false,error:"Authentication required"},{status:401});
 let body:unknown;try{body=await request.json()}catch{return Response.json({success:false,error:"JSON required"},{status:400});}
 const route=normalizeErpPagePath((body as {path?:unknown}|null)?.path);
 if(!route)return Response.json({success:false,error:"Invalid ERP route"},{status:400});
 // Sample duplicate route reloads to prevent high-volume audit traffic.
 const key="audit:erp-page:"+await digestHex(String(s.staffId)+"|"+route.path);
 if(await env.CACHE.get(key))return Response.json({success:true,recorded:false});
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) VALUES(?,'erp.page.view',?,'erp_route',?)")
 .bind(s.staffId,route.module,route.path).run();
 await env.CACHE.put(key,"1",{expirationTtl:60});
 return Response.json({success:true,recorded:true},{headers:{"Cache-Control":"no-store"}});
}

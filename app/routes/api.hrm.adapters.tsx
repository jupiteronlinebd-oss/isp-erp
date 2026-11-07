import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession,hasPermission,isSameOrigin,type AuthEnv } from "../lib/auth.server";
const allowed=(s:any,p:string)=>s.role==="admin"||s.role==="super_admin"||hasPermission(s,p);
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!allowed(s,"hrm.devices.view"))return Response.json({success:false,error:"Device view permission required"},{status:403});
 const {results}=await env.DB.prepare("SELECT id,adapter_code,vendor_name,model_pattern,protocol_name,transport,capabilities_json,adapter_version,implementation_status,is_enabled,notes FROM hrm_device_adapters ORDER BY vendor_name,model_pattern").all();
 return Response.json({success:true,adapters:results||[]},{headers:{"Cache-Control":"no-store"}});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return Response.json({success:false,error:"Invalid request"},{status:403});
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!allowed(s,"hrm.devices.manage"))return Response.json({success:false,error:"Device management permission required"},{status:403});
 let b:any;try{b=await request.json()}catch{return Response.json({success:false,error:"Invalid JSON"},{status:400})}
 const code=String(b?.adapter_code||"").trim().toLowerCase().replace(/[^a-z0-9._-]/g,"-").slice(0,80);
 const vendor=String(b?.vendor_name||"").trim().slice(0,80),model=String(b?.model_pattern||"").trim().slice(0,100);
 const protocol=String(b?.protocol_name||"to_be_configured").trim().slice(0,80);
 const transport=String(b?.transport||"on_premise_agent");
 if(!code||!vendor||!model)return Response.json({success:false,error:"Adapter code, vendor and model are required."},{status:400});
 if(!["on_premise_agent","mobile_gps","manual_import"].includes(transport))return Response.json({success:false,error:"Unsupported transport."},{status:400});
 try{
  await env.DB.prepare("INSERT INTO hrm_device_adapters(adapter_code,vendor_name,model_pattern,protocol_name,transport,capabilities_json,implementation_status,notes) VALUES(?,?,?,?,?,'[]','planned',?)").bind(code,vendor,model,protocol,transport,String(b?.notes||"").slice(0,500)).run();
  return Response.json({success:true,message:"Model profile saved as Planned. Live sync stays disabled until its adapter is implemented and tested."});
 }catch{return Response.json({success:false,error:"Adapter code already exists or profile could not be saved."},{status:409})}
}

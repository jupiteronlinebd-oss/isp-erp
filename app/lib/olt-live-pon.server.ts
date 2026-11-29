import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv, type StaffSession } from "./auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";
export const OLT_DEVICE_SCOPE_SQL="lower(COALESCE(d.device_type,d.type,''))='olt' AND lower(COALESCE(d.status,''))<>'archived' AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=d.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=d.pop_id)))";

/** Legacy PON resource routes use the same device scope as the live drilldown.
 * Manual database records are not authenticated collector observations. */
export const legacyOltJson=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
export function legacyOltPolicy(session:StaffSession,write:boolean){
  const admin=session.role==="admin"||session.role==="super_admin";
  if(!admin&&!hasPermission(session,write?"network.olt.manage":"network.olt.view"))return null;
  return {args:[Number(admin),session.staffId] as [number,number],
    customerDetails:admin||hasPermission(session,"customers.view")||hasPermission(session,"customers.list")};
}
export const OLT_CUSTOMER_SCOPE_SQL="c.id IS NOT NULL AND c.archived_at IS NULL AND (?=1 OR "+STAFF_CUSTOMER_SCOPE_SQL+")";
export async function requireLegacyOltScope(env:AuthEnv,request:Request,write=false){
  if(write&&!isSameOrigin(request))throw legacyOltJson({success:false,error:"Cross-origin request blocked"},403);
  const session=await getStaffSession(env,request,false,{throwOnError:true}).catch(()=>{
    throw legacyOltJson({success:false,error:"Session verification temporarily unavailable"},503);
  });
  if(!session)throw legacyOltJson({success:false,error:"Authentication required"},401);
  const scope=legacyOltPolicy(session,write);
  if(!scope)throw legacyOltJson({success:false,error:"OLT permission required"},403);
  return {db:env.DB,...scope};
}
export function legacyOltId(value:unknown){
  if((typeof value!=="number"&&typeof value!=="string")||String(value).trim()==="")throw legacyOltJson({success:false,error:"Invalid identifier"},400);
  const n=Number(value);
  if(!Number.isSafeInteger(n)||n<=0)throw legacyOltJson({success:false,error:"Invalid identifier"},400);
  return n;
}
export async function legacyOltBody(request:Request):Promise<Record<string,any>>{
  let value:unknown;try{value=await request.json();}catch{throw legacyOltJson({success:false,error:"Invalid JSON"},400);}
  if(!value||typeof value!=="object"||Array.isArray(value))throw legacyOltJson({success:false,error:"JSON object required"},400);
  return value as Record<string,any>;
}
export function legacyOltNumber(value:unknown){
  if(value===null||value===undefined||value==="")return null;
  if((typeof value!=="number"&&typeof value!=="string")||!Number.isFinite(Number(value)))throw legacyOltJson({success:false,error:"Invalid numeric reading"},400);
  return Number(value);
}

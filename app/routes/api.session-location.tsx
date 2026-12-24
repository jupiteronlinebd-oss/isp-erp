import type {ActionFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin,refreshStaffGeoVerification,destroyAdminSession,digestHex,isStaffGeoEnforced,readSessionToken,staffGeoPolicyMode,type AuthEnv} from "../lib/auth.server";
import {assessLoginLocation,geoLoginDecision,type GeoMode,type LoginSite} from "../lib/hrm-login-geofence";
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const unavailable=()=>json({success:false,error:"Session location verification temporarily unavailable; retry shortly",retryable:true},503);
async function currentGeoMode(env:AuthEnv,request:Request,session:{staffId:number;role:string}):Promise<GeoMode>{
 if(session.role==="admin"||session.role==="super_admin"||!(await isStaffGeoEnforced(env,request)))return"disabled";
 // The scoped administrator projection narrows RBAC, not the underlying
 // administrator's established GPS policy. Confirm the authoritative role;
 // an unrelated stored role named scoped_admin must not gain an exemption.
 if(session.role==="scoped_admin"){
  const staff=await env.DB.prepare("SELECT role FROM staff WHERE id=? AND is_active=1").bind(session.staffId).first<{role:string}>();
  if(staff?.role==="admin"||staff?.role==="super_admin")return"disabled";
 }
 return staffGeoPolicyMode(env,session.staffId);
}
export async function loader({request,context}:import("react-router").LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 try{
 const session=await getStaffSession(env,request,false,{throwOnError:true});
 if(!session)return json({success:false,error:"Session expired",should_logout:true},401);
 const mode=await currentGeoMode(env,request,session);
 return json({success:true,required:mode!=="disabled",timeout_enforced:mode==="block",mode});
 }catch{return unavailable();}
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return json({success:false,error:"Invalid method or origin"},403);
 if(!(request.headers.get("Content-Type")||"").includes("application/json"))return json({success:false,error:"JSON required"},415);
 const env=context.cloudflare.env as AuthEnv;
 try{
 const session=await getStaffSession(env,request,false,{throwOnError:true});
 if(!session)return json({success:false,error:"Session expired; sign in again",should_logout:true},401);
 const mode=await currentGeoMode(env,request,session);
 if(mode==="disabled")return json({success:true,required:false,timeout_enforced:false,mode});
 let payload:any;try{payload=await request.json()}catch{return json({success:false,error:"Valid location fix required"},400);}
 // A missing/null/boolean/array GPS field must never be coerced to 0/1: a
 // fabricated (0,0) fix can falsely trip an explicit block geofence.
 // Keep finite numeric strings compatible with older location clients.
 const fixNumber=(value:unknown):number=>
  typeof value==="number" ? value : typeof value==="string"&&value.trim()!=="" ? Number(value) : NaN;
 const lat=fixNumber(payload?.latitude),lon=fixNumber(payload?.longitude),accuracy=fixNumber(payload?.accuracy),capturedAt=fixNumber(payload?.captured_at);
 if(!Number.isFinite(lat)||lat< -90||lat>90||!Number.isFinite(lon)||lon< -180||lon>180||
   !Number.isFinite(accuracy)||accuracy<=0||accuracy>10000||
   !Number.isFinite(capturedAt)||capturedAt>Date.now()+30_000||capturedAt<Date.now()-30_000)
  return json({success:false,error:"Fresh browser location fix required"},400);
 const sites=(await env.DB.prepare(`SELECT l.id,l.name,l.latitude,l.longitude,l.radius_m FROM hrm_attendance_locations l
 WHERE l.is_active=1 AND (l.branch_id IS NULL OR EXISTS (SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=l.branch_id))
 ORDER BY l.id LIMIT 300`).bind(session.staffId).all<LoginSite>()).results;
 const assessment=assessLoginLocation(lat,lon,accuracy,sites);
 const decision=geoLoginDecision(mode,assessment.verdict);
 const ip=request.headers.get("CF-Connecting-IP")||"unknown";
 // Use the authenticated opaque staff session token (bearer or cookie), not Cookie-only.
 // Native restored sessions may carry only a bearer token; hashing an empty Cookie
 // previously shared the same sampling key across unrelated staff accounts.
 const verifiedToken=readSessionToken(request);
 if(!verifiedToken)return json({success:false,error:"Authenticated session required",should_logout:true},401);
 const sampleKey="auth:geo:sample:"+await digestHex(verifiedToken);
 const previous=await env.CACHE.get(sampleKey);
 let last:{at:number;verdict:string}|null=null;
 try{last=previous?JSON.parse(previous) as {at:number;verdict:string}:null}catch{}
 // Log a location checkpoint at least once per five minutes and on every geofence state change.
 if(!last||Date.now()-Number(last.at)>300_000||last.verdict!==assessment.verdict||decision==="block"){
  await env.DB.prepare(`INSERT INTO staff_geo_session_checkpoints
   (staff_id,event_type,verdict,latitude,longitude,accuracy_m,nearest_location_id,ip_address)
   VALUES(?,?,?,?,?,?,?,?)`).bind(session.staffId,decision==="block"?"geofence_block":decision==="alert"?"geofence_alert":"location_verified",
    assessment.verdict,lat,lon,accuracy,assessment.nearest_location_id,ip).run();
  await env.CACHE.put(sampleKey,JSON.stringify({at:Date.now(),verdict:assessment.verdict}),{expirationTtl:3600});
 }
 if(decision==="block"){
  await destroyAdminSession(env,request);
  return json({success:false,error:"Outside approved employee area; session ended",should_logout:true,verdict:assessment.verdict},403);
 }
 // Alert monitoring may recover after a delayed GPS fix. The request body cannot
 // select this exception, and the helper never recreates or extends the KV session.
 if(!(await refreshStaffGeoVerification(env,request,{allowStale:mode==="alert"}))){
  if(!(await getStaffSession(env,request,false,{throwOnError:true})))
   return json({success:false,error:"Session expired; sign in again",should_logout:true},401);
  return unavailable();
 }
 return json({success:true,required:true,timeout_enforced:mode==="block",mode,verdict:assessment.verdict,decision});
 }catch{return unavailable();}
}

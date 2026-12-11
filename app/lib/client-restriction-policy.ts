/** Pending/Inactive overlay only. No network I/O or service authorization.
 * Use the existing tenant/router-scoped profile inventory and dispatch path.
 * A plan is not permission to enable a secret or to change an active session.
 */
export type ClientRestrictionMode = "disable_secret" | "block_profile";
export type RestrictedProfileEvidence = Readonly<{
  tenantId:string; routerId:number; profile:string; restrictionVerified:true;
}>;
export type ClientRestrictionPlan =
  | {kind:"inherit"}
  | {kind:"hold"; reason:"invalid_binding"|"policy_unavailable"|"block_profile_unverified"}
  | {kind:"restricted"; mode:"disable_secret"; ensureSecret:true; disabled:true}
  | {kind:"restricted"; mode:"block_profile"; ensureSecret:true; disabled:false; profile:string};
const normalize=(value:unknown)=>typeof value==="string"?value.trim().toLowerCase():"";
const safeProfile=(value:unknown):value is string=>typeof value==="string" && value.length>0 && value.length<=128 && value===value.trim() && !/[\u0000-\u001f\u007f]/.test(value);

export function planPendingInactivePppoe(input:Readonly<{
  status:unknown; billingStatus:unknown; tenantId:string; routerId:number;
  mode:unknown; packageProfile:unknown; blockProfile?:unknown; evidence?:RestrictedProfileEvidence|null;
}>):ClientRestrictionPlan {
  const service=normalize(input.status), billing=normalize(input.billingStatus);
  // Left and existing administrative blocks retain their separate protections.
  if([service,billing].some(s=>["left","blocked","deactivated","suspended"].includes(s)))return {kind:"inherit"};
  if(![service,billing].some(s=>s==="pending"||s==="inactive"))return {kind:"inherit"};
  if(typeof input.tenantId!=="string"||!input.tenantId.trim()||!Number.isSafeInteger(input.routerId)||input.routerId<1)
    return {kind:"hold",reason:"invalid_binding"};
  if(input.mode==="disable_secret")return {kind:"restricted",mode:"disable_secret",ensureSecret:true,disabled:true};
  if(input.mode!=="block_profile")return {kind:"hold",reason:"policy_unavailable"};
  const proof=input.evidence, profile=input.blockProfile;
  if(!safeProfile(profile)||!safeProfile(input.packageProfile)||profile===input.packageProfile||!proof||proof.restrictionVerified!==true||
    proof.tenantId!==input.tenantId||proof.routerId!==input.routerId||proof.profile!==profile)
    return {kind:"hold",reason:"block_profile_unverified"};
  return {kind:"restricted",mode:"block_profile",ensureSecret:true,disabled:false,profile};
}

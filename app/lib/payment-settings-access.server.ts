import {hasPermission,type StaffSession} from "./auth.server";
import {paymentPortalTenant,permitsFeature,readPaymentPolicy,type PaymentPolicyEnv} from "./payment-tenant-policy.server";

// Standalone owner administrators have installation-wide scope when no explicit
// assignment exists. Managed tenants and explicitly scoped admins remain restricted.
export async function paymentBranchScope(env:PaymentPolicyEnv,s:StaffSession){
 if(s.role==="super_admin")return null;
 const assigned=(await env.DB.prepare("SELECT branch_id,pop_id FROM staff_branch_scopes WHERE staff_id=?").bind(s.staffId).all<{branch_id:number;pop_id:number|null}>()).results||[];
 const runtime=env;
 if(s.role==="admin"&&hasPermission(s,"payment.configure")&&hasPermission(s,"payments.settlement.settings")&&runtime.PAYMENT_POLICY_MODE==="owner_standalone"&&!runtime.PAYMENT_POLICY_TENANT_ID&&!runtime.PAYMENT_POLICY_DB&&!assigned.length)return null;
 return assigned;
}

export function canViewPaymentSettings(s:StaffSession) {
  return hasPermission(s,"payment.view") && (hasPermission(s,"payments.settlement.view") || hasPermission(s,"payments.settlement.settings"));
}
export function canManageMfs(s:StaffSession,tenant:string|null,unscoped:boolean,policy:ReadonlySet<string>) {
  return !!tenant && unscoped && permitsFeature(policy,"configure_credentials") && hasPermission(s,"payment.configure") &&
    hasPermission(s,"payments.settlement.settings") && (s.role==="admin" || s.role==="super_admin");
}
export async function settingsTabAccess(env:PaymentPolicyEnv,s:StaffSession) {
  const payments=canViewPaymentSettings(s),roles=s.role==="admin"||s.role==="super_admin";
  let mfs=false;
  if (payments && roles && hasPermission(s,"payment.configure") && hasPermission(s,"payments.settlement.settings")) {
    // Optional navigation must not take down Settings or Staff Permissions when
    // scope verification is temporarily unavailable. Deny only this tab; the
    // payment route still performs its own authoritative permission checks.
    try {
      const [scope,policy]=await Promise.all([paymentBranchScope(env,s),readPaymentPolicy(env)]);
      mfs=canManageMfs(s,paymentPortalTenant(env),scope===null,policy);
    } catch {
      mfs=false;
    }
  }
  return {payments,mfs,roles,settlements:hasPermission(s,"payments.settlement.view")};
}

import {hasPermission,type AuthEnv,type StaffSession} from "./auth.server";
import {paymentPortalTenant,permitsFeature,readPaymentPolicy,type PaymentPolicyEnv} from "./payment-tenant-policy.server";

export const canReadPaymentSettings=(staff:StaffSession)=>hasPermission(staff,"payment.view")&&
  (hasPermission(staff,"payments.settlement.view")||hasPermission(staff,"payments.settlement.settings"));

// Standalone owner administrators have installation-wide scope when no explicit
// assignment exists. Managed tenants and explicitly scoped admins remain restricted.
export async function paymentBranchScope(env:AuthEnv,staff:StaffSession){
  if(staff.role==="super_admin")return null;
  const assigned=(await env.DB.prepare("SELECT branch_id,pop_id FROM staff_branch_scopes WHERE staff_id=?")
    .bind(staff.staffId).all<{branch_id:number;pop_id:number|null}>()).results||[];
  const runtime=env as PaymentPolicyEnv;
  if(staff.role==="admin"&&hasPermission(staff,"payment.configure")&&hasPermission(staff,"payments.settlement.settings")&&
    runtime.PAYMENT_POLICY_MODE==="owner_standalone"&&!runtime.PAYMENT_POLICY_TENANT_ID&&!runtime.PAYMENT_POLICY_DB&&!assigned.length)return null;
  return assigned;
}

const mayConfigureUnscopedMfs=(env:AuthEnv,staff:StaffSession,policy:ReadonlySet<string>)=>
  (staff.role==="admin"||staff.role==="super_admin")&&Boolean(paymentPortalTenant(env))&&
  permitsFeature(policy,"configure_credentials")&&hasPermission(staff,"payment.configure")&&hasPermission(staff,"payments.settlement.settings");

export function canManagePaymentMfs(env:AuthEnv,staff:StaffSession,policy:ReadonlySet<string>,
  assigned:Awaited<ReturnType<typeof paymentBranchScope>>){
  return assigned===null&&mayConfigureUnscopedMfs(env,staff,policy);
}

export async function paymentNavigationFromSettlements(env:AuthEnv,staff:StaffSession){
  if(!canReadPaymentSettings(staff))return {settings:false,mfs:false,settlements:true};
  // Navigation metadata must not make the settlement ledger unavailable on a
  // policy/scope lookup failure, nor advertise MFS in that case.
  try{
    const policy=await readPaymentPolicy(env);
    const mfs=mayConfigureUnscopedMfs(env,staff,policy)&&await paymentBranchScope(env,staff)===null;
    return {settings:true,mfs,settlements:true};
  }catch{
    return {settings:true,mfs:false,settlements:true};
  }
}

import type {AuthEnv, StaffSession} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";
import {canSetGuard} from "./staff-network-guard.server";

const locationKey = (tenant:string) => "security.login_location." + tenant;

// Never trust a form, cookie, or policy hint for the login decision.
// Only an explicit OFF on the verified installation relaxes the requirement.
export async function loginLocationRequired(env:AuthEnv):Promise<boolean> {
  if (!paymentPortalTenant(env)) return true;
  const tenant = await installationTenant(env);
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
    .bind(locationKey(tenant)).first<{value:string}>();
  return row?.value !== "off";
}

export async function saveLoginLocation(env:AuthEnv, actor:StaffSession, mode:unknown, expected:unknown) {
  if (!await canSetGuard(env,actor)) throw new Response("Installation admin required",{status:403});
  if ((mode !== "on" && mode !== "off") || (expected !== "on" && expected !== "off") || mode === expected)
    throw new Response("Invalid login location setting",{status:400});
  const tenant = await installationTenant(env);
  const key = locationKey(tenant);
  // Compare and write in one statement. Recheck the administrator's scope at
  // write time and audit only the change that actually won the race.
  const [write] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO settings(key,value)
      SELECT ?,? WHERE EXISTS (
        SELECT 1 FROM staff s WHERE s.id=? AND s.is_active=1 AND s.role IN ('admin','super_admin')
        AND NOT EXISTS (SELECT 1 FROM enterprise_staff_scopes e WHERE e.staff_id=s.id)
      ) AND (CASE WHEN (SELECT value FROM settings WHERE key=?)='off' THEN 'off' ELSE 'on' END)=?
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')`)
      .bind(key,mode,actor.staffId,key,expected),
    env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
      SELECT ?,'security.login_location.change','security','tenant',?,?,? WHERE changes()=1`)
      .bind(actor.staffId,tenant,JSON.stringify({required:expected==="on"}),JSON.stringify({required:mode==="on"}))
  ]);
  if (write.meta.changes!==1) throw new Response("Reload settings",{status:409});
}

export function loginFix(input:{latitude?:unknown;longitude?:unknown;accuracy?:unknown}) {
  const numeric = (v:unknown) => typeof v==="number" ? v : typeof v==="string" && v.trim() ? Number(v) : NaN;
  const lat=numeric(input.latitude), lon=numeric(input.longitude), accuracy=numeric(input.accuracy);
  if (!Number.isFinite(lat) || Math.abs(lat)>90 || !Number.isFinite(lon) || Math.abs(lon)>180 ||
      !Number.isFinite(accuracy) || accuracy<=0 || accuracy>10000) return null;
  return {lat,lon,accuracy};
}

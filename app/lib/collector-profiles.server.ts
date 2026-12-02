import {getStaffSession,hasPermission,type AuthEnv,type StaffSession} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";
import {validCollectorPreset,type Driver,type PresetRow,type CollectorPreset} from "./collector-profiles";

export type CatalogEnv = AuthEnv & {
  COLLECTOR_CATALOG_DB?: D1Database;
  COLLECTOR_CATALOG_ISSUER?: string;
  COLLECTOR_CATALOG_PUBLISHER?: string;
};
export function canManageCollector(env: CatalogEnv, staff: StaffSession) {
  if (staff.role !== "super_admin") return false;
  const identity = paymentPortalTenant(env);
  if (!identity) return false;
  if (!env.COLLECTOR_CATALOG_DB) return env.PAYMENT_POLICY_MODE === "owner_standalone";
  if (env.COLLECTOR_CATALOG_DB===env.DB || env.COLLECTOR_CATALOG_DB===env.PAYMENT_POLICY_DB) return false;
  return env.COLLECTOR_CATALOG_PUBLISHER === "1" && identity === env.COLLECTOR_CATALOG_ISSUER;
}
// Each hosted ISP has its own authenticated installation and local D1.
export async function canOperateCollector(env: CatalogEnv, staff: StaffSession) {
  if (staff.role !== "super_admin" || env.COLLECTOR_CATALOG_DB===env.DB) return false;
  try { return !!await installationTenant(env); } catch { return false; }
}
export async function requireCollectorOperator(env: CatalogEnv, request: Request) {
  const staff = await getStaffSession(env,request,false,{throwOnError:true});
  if (!staff || !await canOperateCollector(env,staff)) throw new Response("Installation Super Admin required.",{status:403});
  return staff;
}
export async function requireCollector(env: CatalogEnv, request: Request) {
  const staff = await getStaffSession(env,request,false,{throwOnError:true});
  if (!staff || !canManageCollector(env,staff)) throw new Response("Collector administration requires the platform Super Admin.",{status:403});
  await installationTenant(env);
  return staff;
}
function catalog(env: CatalogEnv, tenant: string) {
  const shared = env.COLLECTOR_CATALOG_DB;
  if (shared && shared !== env.DB && shared !== env.PAYMENT_POLICY_DB && env.COLLECTOR_CATALOG_ISSUER)
    return {db:shared,issuer:env.COLLECTOR_CATALOG_ISSUER};
  if (!shared && env.PAYMENT_POLICY_MODE === "owner_standalone") return {db:env.DB,issuer:tenant};
  return null;
}
export async function catalogRows(env: CatalogEnv, published: boolean): Promise<PresetRow[]> {
  const source = catalog(env,await installationTenant(env));
  if (!source) {
    if (published) return [];
    throw new Response("Shared collector catalog binding or issuer is unavailable.",{status:503});
  }
  const rows = await source.db.prepare(`SELECT profile_id,revision,published,payload FROM (
    SELECT *, row_number() OVER (PARTITION BY profile_id ORDER BY revision DESC) AS pos
    FROM collector_profile_revisions WHERE issuer=? AND (?=0 OR published=1)
  ) WHERE pos=1 ORDER BY json_extract(payload,'$.name') COLLATE NOCASE,profile_id`).bind(source.issuer,published?1:0)
    .all<{profile_id:string;revision:number;published:number;payload:string}>();
  return rows.results.map(row => {
    const preset: unknown = JSON.parse(row.payload);
    if (!validCollectorPreset(preset)) throw new Error("Invalid collector profile revision");
    return {id:row.profile_id,revision:row.revision,published:!!row.published,preset};
  });
}
export async function saveCatalog(env: CatalogEnv, staff: StaffSession, id: string, revision: number, published: boolean, preset: CollectorPreset) {
  if (!canManageCollector(env,staff)) throw new Response("Forbidden",{status:403});
  const source = catalog(env,await installationTenant(env));
  if (!source) throw new Response("Collector catalog unavailable.",{status:503});
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) || !Number.isSafeInteger(revision) || revision<0 || !validCollectorPreset(preset))
    throw new Response("Invalid device profile.",{status:400});
  const result = await source.db.prepare(`INSERT INTO collector_profile_revisions
    (issuer,profile_id,revision,published,payload,actor_staff_id) SELECT ?,?,?,?,?,?
    WHERE COALESCE((SELECT MAX(revision) FROM collector_profile_revisions WHERE issuer=? AND profile_id=?),0)=?`)
    .bind(source.issuer,id,revision+1,published?1:0,JSON.stringify(preset),staff.staffId,source.issuer,id,revision).run();
  if (!result.meta.changes) throw new Response("This profile changed. Reload before saving.",{status:409});
  return revision+1;
}
export async function canSelectPreset(env: CatalogEnv, staff: StaffSession, driver: Driver) {
  if (driver === "attendance") return hasPermission(staff,"hrm.devices.manage");
  const {deviceContext}=await import("./device-workspace.server");
  const scope = await deviceContext(env,staff);
  const family = driver === "SWITCH" ? "switch" : driver === "OLT" ? "olt" : "mikrotik";
  return !scope.disabled.includes("action.add") && scope.grant(family,"view") && scope.grant(family,"add");
}

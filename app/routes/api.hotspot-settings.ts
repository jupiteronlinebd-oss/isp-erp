import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { linkedCustomerRouter } from "../lib/customer-connection.server";
import { readGatewayTenant } from "../../workers/lib/gateway-credential-vault";
import { listHotspotProfiles, validHotspotDeviceLimit, type HotspotContext, type NativeHotspotTransport } from "../../workers/lib/hotspot-lifecycle";

type Target = "package" | "customer" | "router";
type Operation = Target | "routers" | "profiles";
type Runtime = AuthEnv & { PPPOE_ENCRYPTION_KEY?: string; NID_ENCRYPTION_KEY?: string };
const data = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
const failure = (message: string, status: number) => data({ ok: false, message }, status);
const nativeString = (value: unknown) => typeof value === "string" && /^[^\p{C}\p{Zl}\p{Zp}]{1,128}$/u.test(value.trim()) ? value.trim() : null;
function id(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : (typeof value === "string" && /^[1-9]\d{0,15}$/.test(value) ? Number(value) : NaN);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}
const identity = "EXISTS(SELECT 1 FROM nms_connection_tenant WHERE singleton=1 AND tenant_id=?)";
const audit = (db: D1Database, staffId: number, tenantId: string, kind: Target, rowId: number, revision: number, changes: Record<string, unknown>) =>
  db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
    SELECT ?,'hotspot.settings.save','network',?,?,? WHERE changes()=1 AND ${identity}`)
    .bind(staffId, "hotspot_" + kind, String(rowId), JSON.stringify({ tenantId, revision, ...changes }), tenantId);

function permission(value: string): { target: Operation; keys: string[] } | null {
  switch(value) {
    case "package": return { target: value, keys: ["roles.manage", "network.mikrotik.manage"] };
    case "customer": return { target: value, keys: ["customers.view", "customers.update", "network.mikrotik.manage"] };
    case "router": case "routers": case "profiles": return { target: value, keys: ["network.mikrotik.manage"] };
    default: return null;
  }
}
async function authorize(env: Runtime, request: Request, value: string) {
  const policy = permission(value);
  if (!policy) return { error: failure("Unknown Hotspot settings target.",400) };
  const actor = await getStaffSession(env, request, false, { throwOnError: true });
  if (!actor) return { error: failure("Staff login required.",401) };
  if (!["admin","super_admin"].includes(actor.role) || !policy.keys.every(key => hasPermission(actor,key)))
    return { error: failure("Hotspot administrator permission required.",403) };
  // Existing bindings are physically isolated per ISP (legacy customer,
  // package and router tables do not have a tenant_id column). Match the
  // canonical server-provisioned DB marker, never an ID supplied in the form.
  const tenantId = await readGatewayTenant(env.DB);
  if (!tenantId) return { error: failure("This ERP installation does not have a verified ISP identity.",503) };
  const ctx: HotspotContext = { DB: env.DB, tenantId, PPPOE_ENCRYPTION_KEY: env.PPPOE_ENCRYPTION_KEY, NID_ENCRYPTION_KEY: env.NID_ENCRYPTION_KEY };
  return { actor, policy, tenantId, ctx };
}
async function router(db: D1Database, tenant: string, routerId: number) {
  return db.prepare(`SELECT r.id,r.name,COALESCE(p.allow_local_hotspot,0) enabled,p.hotspot_server_name server,p.hotspot_router_identity routerIdentity,
    p.expired_pool_name pool,p.expired_profile_name expiredProfile,COALESCE(p.enable_auto_bill_redirect,0) redirect,
    COALESCE(p.revision,0) revision
    FROM erp_mikrotik_routers r LEFT JOIN hotspot_router_policies p ON p.router_id=r.id AND p.tenant_id=?
    WHERE r.id=? AND r.is_active=1 AND ${identity}`).bind(tenant,routerId,tenant).first<{
    id:number; name:string; enabled:number; server:string|null; routerIdentity:string|null; pool:string|null;
    expiredProfile:string|null; redirect:number; revision:number;
  }>();
}
async function pack(db: D1Database, tenant: string, packageId: number) {
  return db.prepare(`SELECT p.id,p.mikrotik_router_id routerId,COALESCE(h.allow_free_hotspot,0) enabled,
    h.hotspot_profile_name profile,COALESCE(h.max_hotspot_devices,1) maxDevices,COALESCE(h.revision,0) revision
    FROM packages p LEFT JOIN hotspot_package_policies h ON h.package_id=p.id AND h.tenant_id=?
    WHERE p.id=? AND ${identity}`).bind(tenant,packageId,tenant).first<{
    id:number; routerId:number|null; enabled:number; profile:string|null; maxDevices:number; revision:number;
  }>();
}
async function customer(db: D1Database, tenant: string, customerId: number) {
  return db.prepare(`SELECT c.id,COALESCE(h.hotspot_enabled,0) enabled,
    COALESCE(h.hotspot_status,'disabled') status,h.hotspot_username username,h.checked_at checkedAt,
    COALESCE(h.revision,0) revision,COALESCE(p.allow_free_hotspot,0) packageEnabled,h.error_code errorCode
    FROM customers c
    LEFT JOIN hotspot_customer_access h ON h.customer_id=c.id AND h.tenant_id=?
    LEFT JOIN hotspot_package_policies p ON p.package_id=c.package_id AND p.tenant_id=?
    WHERE c.id=? AND c.archived_at IS NULL AND ${identity}`).bind(tenant,tenant,customerId,tenant).first<{
    id:number; enabled:number; status:string; username:string|null; checkedAt:number|null;
    revision:number; packageEnabled:number; errorCode:string|null;
  }>();
}
export async function loader({ request, context }: LoaderFunctionArgs) {
  if(request.method!=="GET") return failure("GET required.",405);
  try {
    const url = new URL(request.url), env = context.cloudflare.env as Runtime;
    const authorized = await authorize(env,request,url.searchParams.get("target") || "");
    if (authorized.error) return authorized.error;
    const { policy, tenantId } = authorized, db = env.DB;
    if (policy.target === "routers") {
      const result = await db.prepare(`SELECT id,name FROM erp_mikrotik_routers WHERE is_active=1 AND ${identity} ORDER BY name,id LIMIT 500`).bind(tenantId).all<{id:number;name:string}>();
      return data({ ok: true, state: result.results });
    }
    if(policy.target==="profiles") return failure("Explicit profile refresh required.",405);
    const rowId = id(url.searchParams.get("id")); if (!rowId) return failure("Select a valid ERP record.",400);
    const state = await (policy.target==="package" ? pack(db,tenantId,rowId) : policy.target==="customer" ? customer(db,tenantId,rowId) : router(db,tenantId,rowId));
    return state ? data({ ok: true, state }) : failure("ERP record unavailable.",404);
  } catch { return failure("Hotspot settings are unavailable. Existing service was not changed.",503); }
}
export async function action({ request, context }: ActionFunctionArgs) {
  if(request.method!=="POST")return failure("POST required.",405);
  if(!isSameOrigin(request))return failure("Same-origin request required.",403);
  if(request.headers.get("Content-Type")?.split(";")[0]!=="application/json")return failure("JSON required.",415);
  if((Number(request.headers.get("Content-Length"))||0)>4096)return failure("Request too large.",413);
  let input: Record<string,unknown>;
  try {
    const reader=request.body?.getReader(); if(!reader)throw new Error();
    const text = new TextDecoder("utf-8",{fatal:true});
    let length=0,raw="";
    while(true){const {value,done}=await reader.read();if(done)break;length+=value.byteLength;
      if(length>4096){await reader.cancel();return failure("Request too large.",413);}raw+=text.decode(value,{stream:true});}
    input=JSON.parse(raw+text.decode());
    if(!input||typeof input!=="object"||Array.isArray(input))throw new Error();
  } catch { return failure("Invalid JSON.",400); }
  try {
    const env=context.cloudflare.env as Runtime, db=env.DB;
    const authorized=await authorize(env,request,typeof input.target==="string"?input.target:"");
    if(authorized.error)return authorized.error;
    const { actor, policy, tenantId, ctx }=authorized;
    const native=(context as typeof context & {hotspotNativeTransport?:NativeHotspotTransport}).hotspotNativeTransport;
    const rowId=id(input.id); if(!rowId)return failure("Select a valid ERP record.",400);
    if(policy.target==="routers")return failure("Router list is read-only.",405);
    if(policy.target==="profiles"){
      const item=await router(db,tenantId,rowId);
      if(!item||!item.enabled)return failure("Select a router with an enabled local Hotspot policy.",409);
      const maxDevices=input.maxDevices??1;
      if(!validHotspotDeviceLimit(maxDevices))return failure("Invalid device limit.",400);
      const {profiles,error}=await listHotspotProfiles(ctx,rowId,native,maxDevices);
      if(error)return failure("Hotspot profiles could not be verified on the configured router.",503);
      return data({ok:true,state:profiles});
    }
    const rev=input.revision;
    if(typeof input.enabled!=="boolean"||typeof rev!=="number"||!Number.isSafeInteger(rev)||rev<0)
      return failure("Invalid settings or revision.",400);
    const enabled=input.enabled?1:0;
    let mutation:D1PreparedStatement;
    let values:Record<string,unknown>;
    if(policy.target==="package"){
      const row=await pack(db,tenantId,rowId);
      if(!row)return failure("Package unavailable.",404);
      const profile=enabled ? nativeString(input.profile) : null;
      const maxDevices=input.maxDevices??row.maxDevices;
      if(!validHotspotDeviceLimit(maxDevices))return failure("Invalid device limit.",400);
      if(enabled&&(!row.routerId||!profile))return failure("Select a verified Hotspot profile on the package's saved router.",400);
      if(enabled){
        const supported=await router(db,tenantId,row.routerId!);
        if(!supported?.enabled)return failure("Local Hotspot is not configured on this package's router.",409);
        const {profiles,error}=await listHotspotProfiles(ctx,row.routerId!,native,maxDevices);
        if(error)return failure("Hotspot profiles could not be verified on the configured router.",503);
        if(!profiles.includes(profile!))return failure("Hotspot profile unavailable or does not match the device limit.",409);
      }
      mutation=db.prepare(`INSERT INTO hotspot_package_policies(tenant_id,package_id,allow_free_hotspot,hotspot_profile_name,max_hotspot_devices)
        SELECT ?,?,?,?,? WHERE ${identity} AND EXISTS(SELECT 1 FROM packages WHERE id=? AND mikrotik_router_id IS ?)
        AND COALESCE((SELECT revision FROM hotspot_package_policies WHERE tenant_id=? AND package_id=?),0)=?
        ON CONFLICT(tenant_id,package_id) DO UPDATE SET allow_free_hotspot=excluded.allow_free_hotspot,
        hotspot_profile_name=excluded.hotspot_profile_name,max_hotspot_devices=excluded.max_hotspot_devices,revision=hotspot_package_policies.revision+1`)
        .bind(tenantId,rowId,enabled,profile,maxDevices,tenantId,rowId,row.routerId,tenantId,rowId,rev);
      values={enabled,profile,maxDevices};
    }else if(policy.target==="router"){
      const row=await router(db,tenantId,rowId);
      if(!row)return failure("Active router unavailable.",404);
      const server=nativeString(input.server),routerIdentity=nativeString(input.routerIdentity),pool=nativeString(input.pool),expiredProfile=nativeString(input.expiredProfile);
      if(typeof input.redirect!=="boolean")return failure("Invalid expiry redirect setting.",400);
      const redirect=input.redirect?1:0;
      if((enabled&&(!server||!routerIdentity))||(redirect&&(!pool||!expiredProfile)))
        return failure("Enter the configured Hotspot server and router identity, or both expiry draft names.",400);
      if([input.server,input.routerIdentity,input.pool,input.expiredProfile].some(x=>typeof x!=="string"||(x.trim()!==""&&!nativeString(x))))
        return failure("Router or expiry name is invalid.",400);
      // Never rebind managed users to a different server from a settings change.
      if(row.server&&((server&&row.server!==server)||(routerIdentity&&row.routerIdentity!==routerIdentity))&&await db.prepare("SELECT 1 FROM hotspot_customer_access WHERE tenant_id=? AND router_id=? AND managed_server_name=? LIMIT 1").bind(tenantId,rowId,row.server).first())
        return failure("Existing managed Hotspot users are bound to this server.",409);
      const serverName=server||row.server, expectedIdentity=routerIdentity||row.routerIdentity;
      mutation=db.prepare(`INSERT INTO hotspot_router_policies(tenant_id,router_id,allow_local_hotspot,hotspot_server_name,hotspot_router_identity,expired_pool_name,expired_profile_name,enable_auto_bill_redirect)
        SELECT ?,?,?,?,?,?,?,? WHERE ${identity} AND EXISTS(SELECT 1 FROM erp_mikrotik_routers WHERE id=? AND is_active=1)
        AND COALESCE((SELECT revision FROM hotspot_router_policies WHERE tenant_id=? AND router_id=?),0)=?
        ON CONFLICT(tenant_id,router_id) DO UPDATE SET allow_local_hotspot=excluded.allow_local_hotspot,
        hotspot_server_name=excluded.hotspot_server_name,hotspot_router_identity=excluded.hotspot_router_identity,expired_pool_name=excluded.expired_pool_name,
        expired_profile_name=excluded.expired_profile_name,enable_auto_bill_redirect=excluded.enable_auto_bill_redirect,
        revision=hotspot_router_policies.revision+1`)
        .bind(tenantId,rowId,enabled,serverName,expectedIdentity,pool,expiredProfile,redirect,tenantId,rowId,tenantId,rowId,rev);
      values={enabled,server:serverName,routerIdentity:expectedIdentity,expiredPool:pool,expiredProfile,redirectDraft:redirect};
    }else{
      const row=await customer(db,tenantId,rowId);
      if(!row)return failure("Customer unavailable.",404);
      const link=enabled?await linkedCustomerRouter(db,rowId):null;
      if(enabled&&(!row.packageEnabled||!link||!(await router(db,tenantId,link.router_id))?.enabled))
        return failure("Enable Hotspot for the customer's package and mapped router first.",409);
      mutation=db.prepare(`INSERT INTO hotspot_customer_access(tenant_id,customer_id,hotspot_enabled,ownership_key)
        SELECT ?,?,?,? WHERE ${identity} AND EXISTS(SELECT 1 FROM customers c WHERE c.id=? AND c.archived_at IS NULL
            AND (?=0 OR EXISTS(SELECT 1 FROM hotspot_package_policies p WHERE p.tenant_id=? AND p.package_id=c.package_id AND p.allow_free_hotspot=1)))
        AND COALESCE((SELECT revision FROM hotspot_customer_access WHERE tenant_id=? AND customer_id=?),0)=?
        AND NOT EXISTS(SELECT 1 FROM hotspot_customer_access WHERE tenant_id=? AND customer_id=? AND lease_until>=unixepoch())
        ON CONFLICT(tenant_id,customer_id) DO UPDATE SET hotspot_enabled=excluded.hotspot_enabled,
          revision=hotspot_customer_access.revision+1,next_check_at=unixepoch()`)
        .bind(tenantId,rowId,enabled,crypto.randomUUID(),tenantId,rowId,enabled,tenantId,tenantId,rowId,rev,tenantId,rowId);
      values={enabled};
    }
    const result=await db.batch([mutation,audit(db,actor.staffId,tenantId,policy.target,rowId,rev+1,values)]);
    if(result[0]?.meta?.changes!==1)return failure("Settings or sync changed. Reload and try again.",409);
    const state=await (policy.target==="package" ? pack(db,tenantId,rowId) : policy.target==="customer" ? customer(db,tenantId,rowId) : router(db,tenantId,rowId));
    return data({ok:true,state,message:policy.target==="router"&&values.redirectDraft ? "Expiry redirect saved as a draft. No portal or firewall rules were applied." : "Settings saved. Router verification is separate."});
  } catch { return failure("Hotspot settings or router read unavailable. No live operation was requested.",503); }
}

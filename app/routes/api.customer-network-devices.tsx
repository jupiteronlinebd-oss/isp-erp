import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";

function deviceScope(session: { role: string; staffId: number }) {
  const all = session.role === "admin" || session.role === "super_admin";
  return { all, sql: all ? "1=1" : STAFF_CUSTOMER_SCOPE_SQL, args: all ? [] : [session.staffId] };
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}
function can(session: any, permission: string) {
  return session.role === "admin" || session.role === "super_admin" || hasPermission(session, permission);
}
function clean(value: unknown, max = 120): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}
function validMac(value: string): boolean {
  return /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(value);
}
function validIpv4(value: string): boolean {
  const p = value.split(".");
  return p.length === 4 && p.every(x => /^\d{1,3}$/.test(x) && Number(x) >= 0 && Number(x) <= 255);
}
export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return json({ success: false, error: "Authentication required" }, 401);
  if (!can(session, "network.view")) return json({ success: false, error: "Network view permission required" }, 403);
  const url = new URL(request.url);
  const customerId = Number(url.searchParams.get("customer_id"));
  if (!Number.isSafeInteger(customerId) || customerId <= 0) return json({ success: false, error: "Valid customer_id is required" }, 400);
  const scope = deviceScope(session);
  if (!await env.DB.prepare(`SELECT 1 FROM customers c WHERE c.id=? AND ${scope.sql}`).bind(customerId,...scope.args).first()) return json({ success:false,error:"Customer not found" },404);
  const { results } = await env.DB.prepare(
    "SELECT id,customer_id,device_type,ownership,mac_address,ip_address,hostname,brand,model,serial_number,firmware_version,pppoe_username,router_id,olt_name,pon_port,connection_source,status,last_seen_at,notes,created_at,updated_at FROM customer_network_devices WHERE customer_id=? AND EXISTS(SELECT 1 FROM customers c WHERE c.id=customer_network_devices.customer_id AND "+scope.sql+") ORDER BY CASE status WHEN 'online' THEN 0 WHEN 'unknown' THEN 1 WHEN 'offline' THEN 2 ELSE 3 END, id DESC LIMIT 100"
  ).bind(customerId,...scope.args).all();
  return json({ success: true, data: results || [] });
}
export async function action({ request, context }: ActionFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return json({ success: false, error: "Authentication required" }, 401);
  if (!can(session, "network.manage")) return json({ success: false, error: "Network manage permission required" }, 403);
  if (!isSameOrigin(request)) return json({ success: false, error: "Cross-origin request blocked" }, 403);
  const scope = deviceScope(session);
  if (request.method === "DELETE") {
    const id = Number(new URL(request.url).searchParams.get("id"));
    if (!Number.isSafeInteger(id) || id <= 0) return json({ success: false, error: "Invalid device ID" }, 400);
    const result = await env.DB.prepare(`UPDATE customer_network_devices SET status='retired',updated_at=datetime('now') WHERE id=? AND status!='retired' AND EXISTS(SELECT 1 FROM customers c WHERE c.id=customer_network_devices.customer_id AND ${scope.sql})`).bind(id,...scope.args).run();
    return result.meta?.changes ? json({ success: true }) : json({ success: false, error: "Device not found" }, 404);
  }
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return json({ success: false, error: "JSON body required" }, 415);
  let body: any;
  try { body = await request.json(); } catch { return json({ success: false, error: "Malformed JSON" }, 400); }
  const customerId = Number(body?.customer_id);
  const type = clean(body?.device_type, 30) || "other";
  const ownership = clean(body?.ownership, 30) || "customer_owned";
  const source = clean(body?.connection_source, 30) || "manual";
  const mac = clean(body?.mac_address, 17)?.toUpperCase() || null;
  const ip = clean(body?.ip_address, 45);
  if (!Number.isSafeInteger(customerId) || customerId <= 0) return json({ success: false, error: "Valid customer_id is required" }, 400);
  if (!["router","onu_ont","wifi_router","switch","access_point","other"].includes(type)) return json({ success: false, error: "Invalid device type" }, 400);
  if (!["company_owned","customer_owned","leased"].includes(ownership)) return json({ success: false, error: "Invalid ownership" }, 400);
  if (source !== "manual") return json({ success: false, error: "Live source records can only be written by a verified network connector" }, 400);
  if (mac && !validMac(mac)) return json({ success: false, error: "Invalid MAC address" }, 400);
  if (ip && ip.includes(".") && !validIpv4(ip)) return json({ success: false, error: "Invalid IPv4 address" }, 400);
  const routerId = body?.router_id == null || body.router_id === "" ? null : Number(body.router_id);
  if (routerId !== null && (!Number.isSafeInteger(routerId) || routerId <= 0)) return json({ success: false, error: "Invalid router ID" }, 400);
  const routerGuard = routerId === null ? "1=1" : `EXISTS(SELECT 1 FROM erp_mikrotik_routers r WHERE r.id=? AND r.is_active=1${scope.all ? "" : ` AND r.id=COALESCE(NULLIF(c.mikrotik_router_id,0),(SELECT NULLIF(p.mikrotik_router_id,0) FROM packages p WHERE p.id=c.package_id),(SELECT d.router_id FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired' LIMIT 1))`})`;
  const routerArgs = routerId === null ? [] : [routerId];
  const customer = await env.DB.prepare(`SELECT c.id FROM customers c WHERE c.id=? AND ${scope.sql} AND ${routerGuard}`).bind(customerId,...scope.args,...routerArgs).first();
  if (!customer) return json({ success: false, error: "Customer not found" }, 404);
  if (mac) {
    const duplicate = await env.DB.prepare("SELECT id FROM customer_network_devices WHERE lower(mac_address)=lower(?) AND status!='retired' LIMIT 1").bind(mac).first();
    if (duplicate) return json({ success: false, error: "This MAC address is already registered to an active device" }, 409);
  }
  try {
    const result = await env.DB.prepare(
      `INSERT INTO customer_network_devices(customer_id,device_type,ownership,mac_address,ip_address,hostname,brand,model,serial_number,firmware_version,pppoe_username,router_id,olt_name,pon_port,connection_source,status,last_seen_at,notes) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? FROM customers c WHERE c.id=? AND ${scope.sql} AND ${routerGuard}`
    ).bind(customerId,type,ownership,mac,ip,clean(body?.hostname),clean(body?.brand,80),clean(body?.model,100),clean(body?.serial_number),clean(body?.firmware_version,80),clean(body?.pppoe_username,100),routerId,clean(body?.olt_name,100),clean(body?.pon_port,60),source,"unknown",null,clean(body?.notes,1000),customerId,...scope.args,...routerArgs).run();
    if (!result.meta?.changes) return json({ success:false,error:"Customer or router not found" },404);
    return json({ success: true, id: result.meta?.last_row_id || null }, 201);
  } catch {
    return json({ success: false, error: "Could not save device record" }, 500);
  }
}

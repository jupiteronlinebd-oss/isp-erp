import {inventoryScope,scopeArgs,unrestricted} from "../lib/ipam.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin } from "../lib/auth.server";

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}
function validIpv4(value: string): boolean {
  const parts = value.split(".");
  return parts.length === 4 && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255);
}
function ipNumber(value: string): number {
  return value.split(".").reduce((n, part) => ((n << 8) | Number(part)) >>> 0, 0);
}
function rangeFor(cidr: string): { start: number; end: number; prefix: number } | null {
  const parts = cidr.split("/");
  if (parts.length !== 2 || !validIpv4(parts[0]) || !/^\d{1,2}$/.test(parts[1])) return null;
  const prefix = Number(parts[1]);
  if (prefix < 0 || prefix > 32) return null;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const start = (ipNumber(parts[0]) & mask) >>> 0;
  return { start, end: (start | (~mask >>> 0)) >>> 0, prefix };
}
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env, request);
  if (!session) return json({ success: false, error: "Unauthorized" }, 401);
  if (!hasPermission(session, "network.view")) return json({ success: false, error: "Forbidden" }, 403);
  const networkId = Number(new URL(request.url).searchParams.get("network_id"));
  if (!Number.isSafeInteger(networkId) || networkId <= 0) return json({ success: false, error: "Valid network_id is required" }, 400);
  if(!await env.DB.prepare("SELECT 1 FROM ip_networks n WHERE n.id=? AND "+inventoryScope("n.router_id")).bind(networkId,...scopeArgs(session)).first())return json({error:"Subnet unavailable in your Branch/POP."},404);
  const customerFilter=unrestricted(session)?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL;
  const result = await env.DB.prepare(
    "SELECT a.id,a.network_id,a.ip_address,c.id AS customer_id,c.name AS customer_name,a.allocation_type,a.label,a.status,a.created_at FROM ip_address_allocations a JOIN ip_networks n ON n.id=a.network_id LEFT JOIN customers c ON c.id=a.customer_id"+customerFilter+" WHERE a.network_id=? AND "+inventoryScope("n.router_id")+" ORDER BY a.ip_address LIMIT 1000"
  ).bind(...(unrestricted(session)?[]:[session.staffId]),networkId,...scopeArgs(session)).all();
  return json({ success: true, data: result.results || [] });
}
export async function action({ context, request }: ActionFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env, request);
  if (!session) return json({ success: false, error: "Unauthorized" }, 401);
  if (!hasPermission(session, "network.manage")) return json({ success: false, error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ success: false, error: "Cross-origin request blocked" }, 403);
  if (request.method === "DELETE") {
    const id = Number(new URL(request.url).searchParams.get("id"));
    if (!Number.isSafeInteger(id) || id <= 0) return json({ success: false, error: "Invalid allocation ID" }, 400);
    const result = await env.DB.prepare("UPDATE ip_address_allocations SET status='released' WHERE id=? AND status!='released' AND EXISTS(SELECT 1 FROM ip_networks n WHERE n.id=ip_address_allocations.network_id AND "+inventoryScope("n.router_id")+")").bind(id,...scopeArgs(session)).run();
    if (!result.meta?.changes) return json({ success: false, error: "Active allocation not found" }, 404);
    return json({ success: true });
  }
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return json({ success: false, error: "JSON body required" }, 415);
  let body: any;
  try { body = await request.json(); } catch { return json({ success: false, error: "Malformed JSON" }, 400); }
  const networkId = Number(body?.network_id);
  const ip = typeof body?.ip_address === "string" ? body.ip_address.trim() : "";
  const customerId = body?.customer_id === "" || body?.customer_id == null ? null : Number(body.customer_id);
  const type = typeof body?.allocation_type === "string" ? body.allocation_type : "reserved";
  const label = typeof body?.label === "string" ? body.label.trim().slice(0, 120) : null;
  if (!Number.isSafeInteger(networkId) || networkId <= 0 || !validIpv4(ip)) return json({ success: false, error: "Valid network and IPv4 address are required" }, 400);
  if (customerId !== null && (!Number.isSafeInteger(customerId) || customerId <= 0)) return json({ success: false, error: "Invalid customer ID" }, 400);
  if (!["gateway","reserved","static","dhcp_lease","pppoe","management"].includes(type)) return json({ success: false, error: "Invalid allocation type" }, 400);
  const network = await env.DB.prepare("SELECT network_cidr,gateway_ip,status,router_id FROM ip_networks n WHERE id=? AND "+inventoryScope("n.router_id")).bind(networkId,...scopeArgs(session)).first<{network_cidr:string;gateway_ip:string|null;status:string;router_id:number|null}>();
  if (!network) return json({ success: false, error: "IP network not found" }, 404);
  if (network.status !== "active") return json({ success: false, error: "Only active IP networks can receive allocations" }, 409);
  const range = rangeFor(network.network_cidr);
  const value = ipNumber(ip);
  if (!range || value < range.start || value > range.end) return json({ success: false, error: "IP address is outside the selected subnet" }, 400);
  if (range.prefix <= 30 && (value === range.start || value === range.end)) return json({ success: false, error: "Network and broadcast addresses cannot be allocated" }, 400);
  if (network.gateway_ip === ip && type !== "gateway") return json({ success: false, error: "This address is reserved as the subnet gateway" }, 409);
  const customerFilter=unrestricted(session)?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL;
  const customerOk="EXISTS(SELECT 1 FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=? AND c.archived_at IS NULL AND (? IS NULL OR COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)=?)"+customerFilter+")";
  const customerArgs=[customerId,network.router_id,network.router_id,...(unrestricted(session)?[]:[session.staffId])];
  if (customerId !== null) {
    const customer = await env.DB.prepare("SELECT 1 WHERE "+customerOk).bind(...customerArgs).first();
    if (!customer) return json({ success: false, error: "Customer not found" }, 404);
  }
  const duplicate = await env.DB.prepare("SELECT id FROM ip_address_allocations WHERE ip_address=? AND status IN ('reserved','allocated') LIMIT 1").bind(ip).first();
  if (duplicate) return json({ success: false, error: "This IP address is already reserved or allocated" }, 409);
  try {
    const result = await env.DB.prepare("INSERT INTO ip_address_allocations (network_id,ip_address,customer_id,allocation_type,label,status) SELECT ?,?,?,?,?,? FROM ip_networks n WHERE n.id=? AND status='active' AND "+inventoryScope("n.router_id")+" AND (? IS NULL OR "+customerOk+") ON CONFLICT(network_id,ip_address) DO UPDATE SET customer_id=excluded.customer_id,allocation_type=excluded.allocation_type,label=excluded.label,status=excluded.status WHERE ip_address_allocations.status='released'").bind(networkId,ip,customerId,type,label || null,type === "reserved" ? "reserved" : "allocated",networkId,...scopeArgs(session),customerId,...customerArgs).run();
    if(!result.meta?.changes)return json({error:"Allocation or scope changed. Refresh and try again."},409);
    const saved=await env.DB.prepare("SELECT id FROM ip_address_allocations WHERE network_id=? AND ip_address=?").bind(networkId,ip).first<{id:number}>();
    return json({ success: true, id: saved?.id }, 201);
  } catch {
    return json({ success: false, error: "Could not save IP allocation" }, 500);
  }
}

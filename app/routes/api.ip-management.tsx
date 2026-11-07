import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission } from "../lib/auth.server";

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}
function validIpv4(value: string): boolean {
  const parts = value.split(".");
  return parts.length === 4 && parts.every(part => /^\\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255);
}
function validCidr(value: string): boolean {
  const parts = value.trim().split("/");
  return parts.length === 2 && validIpv4(parts[0]) && /^\\d{1,2}$/.test(parts[1]) && Number(parts[1]) >= 0 && Number(parts[1]) <= 32;
}
function clean(value: unknown, max = 120): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env, request);
  if (!session) return json({ success: false, error: "Unauthorized" }, 401);
  if (!hasPermission(session, "network.view")) return json({ success: false, error: "Forbidden" }, 403);
  const { results } = await env.DB.prepare(
    "SELECT n.*, (SELECT COUNT(*) FROM ip_address_allocations a WHERE a.network_id=n.id AND a.status='allocated') AS allocated_count FROM ip_networks n ORDER BY n.created_at DESC, n.id DESC LIMIT 500"
  ).all();
  return json({ success: true, data: results });
}
export async function action({ context, request }: ActionFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env, request);
  if (!session) return json({ success: false, error: "Unauthorized" }, 401);
  if (!hasPermission(session, "network.manage")) return json({ success: false, error: "Forbidden" }, 403);
  if (request.method === "DELETE") {
    const id = Number(new URL(request.url).searchParams.get("id"));
    if (!Number.isSafeInteger(id) || id <= 0) return json({ success: false, error: "Invalid network ID" }, 400);
    const existing = await env.DB.prepare("SELECT id FROM ip_networks WHERE id=?").bind(id).first();
    if (!existing) return json({ success: false, error: "IP network not found" }, 404);
    await env.DB.prepare("DELETE FROM ip_networks WHERE id=?").bind(id).run();
    return json({ success: true });
  }
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return json({ success: false, error: "JSON body required" }, 415);
  let input: Record<string, unknown>;
  try { const body = await request.json(); if (!body || typeof body !== "object" || Array.isArray(body)) return json({ success: false, error: "Invalid body" }, 400); input = body as Record<string, unknown>; }
  catch { return json({ success: false, error: "Malformed JSON" }, 400); }
  const name = clean(input.name, 120), cidr = clean(input.network_cidr, 43);
  const networkType = clean(input.network_type, 20) || "private";
  const status = clean(input.status, 20) || "planned";
  const allowedTypes = ["private","public","pppoe","static","dhcp","management","transit"];
  if (!name || !cidr || !validCidr(cidr)) return json({ success: false, error: "Network name and valid IPv4 CIDR are required" }, 400);
  if (!allowedTypes.includes(networkType) || !["planned","active","inactive"].includes(status)) return json({ success: false, error: "Invalid network type or status" }, 400);
  const gateway = clean(input.gateway_ip, 45), poolStart = clean(input.pool_start, 45), poolEnd = clean(input.pool_end, 45);
  if ([gateway,poolStart,poolEnd].some(x => x !== null && !validIpv4(x))) return json({ success: false, error: "Gateway and pool values must be valid IPv4 addresses" }, 400);
  const vlanRaw = input.vlan_id === "" || input.vlan_id == null ? null : Number(input.vlan_id);
  if (vlanRaw !== null && (!Number.isInteger(vlanRaw) || vlanRaw < 1 || vlanRaw > 4094)) return json({ success: false, error: "VLAN ID must be between 1 and 4094" }, 400);
  try {
    const result = await env.DB.prepare(
      "INSERT INTO ip_networks (name,network_cidr,ip_version,network_type,gateway_ip,dns_servers,vlan_id,pool_start,pool_end,zone_name,sub_zone_name,box_name,description,status,source) VALUES (?,?,4,?,?,?,?,?,?,?,?,?,?,?,'manual')"
    ).bind(name,cidr,networkType,gateway,clean(input.dns_servers,160),vlanRaw,poolStart,poolEnd,clean(input.zone_name,100),clean(input.sub_zone_name,100),clean(input.box_name,100),clean(input.description,1000),status).run();
    return json({ success: true, id: result.meta?.last_row_id || null }, 201);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.toLowerCase().includes("unique")) return json({ success: false, error: "This subnet CIDR is already registered" }, 409);
    return json({ success: false, error: "Could not save IP network" }, 500);
  }
}

import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin } from "../lib/auth.server";

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}
function validIpv4(value: string): boolean {
  const parts = value.split(".");
  return parts.length === 4 && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255);
}
function ipv4Number(value: string): number {
  return value.split(".").reduce((n, part) => ((n << 8) | Number(part)) >>> 0, 0);
}
function cidrRange(value: string): { start: number; end: number; prefix: number } | null {
  if (!validCidr(value)) return null;
  const [ip, bitsText] = value.split("/");
  const prefix = Number(bitsText);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const start = (ipv4Number(ip) & mask) >>> 0;
  const end = (start | (~mask >>> 0)) >>> 0;
  return { start, end, prefix };
}
function validCidr(value: string): boolean {
  const parts = value.trim().split("/");
  return parts.length === 2 && validIpv4(parts[0]) && /^\d{1,2}$/.test(parts[1]) && Number(parts[1]) >= 0 && Number(parts[1]) <= 32;
}
function inRange(ip: string, range: { start: number; end: number }): boolean {
  const value = ipv4Number(ip);
  return value >= range.start && value <= range.end;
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
    "SELECT n.*, (SELECT COUNT(*) FROM ip_address_allocations a WHERE a.network_id=n.id AND a.status IN ('allocated','reserved')) AS allocated_count FROM ip_networks n ORDER BY n.created_at DESC, n.id DESC LIMIT 500"
  ).all();
  return json({ success: true, data: results });
}
export async function action({ context, request }: ActionFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env, request);
  if (!session) return json({ success: false, error: "Unauthorized" }, 401);
  if (!hasPermission(session, "network.manage")) return json({ success: false, error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ success: false, error: "Cross-origin request blocked" }, 403);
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
  const range = cidrRange(cidr);
  if (!range) return json({ success: false, error: "Invalid IPv4 subnet" }, 400);
  if (ipv4Number(cidr.split("/")[0]) !== range.start) return json({ success: false, error: "CIDR must use the subnet network address, e.g. 10.10.0.0/24" }, 400);
  if (gateway && !inRange(gateway, range)) return json({ success: false, error: "Gateway must belong to the selected subnet" }, 400);
  if (poolStart && !inRange(poolStart, range)) return json({ success: false, error: "Pool start IP must belong to the selected subnet" }, 400);
  if (poolEnd && !inRange(poolEnd, range)) return json({ success: false, error: "Pool end IP must belong to the selected subnet" }, 400);
  if (poolStart && poolEnd && ipv4Number(poolStart) > ipv4Number(poolEnd)) return json({ success: false, error: "Pool start IP cannot be greater than pool end IP" }, 400);
  if (range.prefix <= 30) {
    if (gateway && (ipv4Number(gateway) === range.start || ipv4Number(gateway) === range.end)) return json({ success: false, error: "Gateway cannot be the network or broadcast address" }, 400);
    if (poolStart && (ipv4Number(poolStart) === range.start || ipv4Number(poolStart) === range.end)) return json({ success: false, error: "Pool start cannot be the network or broadcast address" }, 400);
    if (poolEnd && (ipv4Number(poolEnd) === range.start || ipv4Number(poolEnd) === range.end)) return json({ success: false, error: "Pool end cannot be the network or broadcast address" }, 400);
  }
  const vlanRaw = input.vlan_id === "" || input.vlan_id == null ? null : Number(input.vlan_id);
  if (vlanRaw !== null && (!Number.isInteger(vlanRaw) || vlanRaw < 1 || vlanRaw > 4094)) return json({ success: false, error: "VLAN ID must be between 1 and 4094" }, 400);
  try {
    const existingNetworks = await env.DB.prepare("SELECT id,network_cidr FROM ip_networks").all<{id:number;network_cidr:string}>();
    for (const existing of existingNetworks.results || []) {
      const other = cidrRange(existing.network_cidr);
      if (other && range.start <= other.end && other.start <= range.end) {
        return json({ success: false, error: "IP subnet conflict: this range overlaps an existing network (" + existing.network_cidr + ")" }, 409);
      }
    }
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

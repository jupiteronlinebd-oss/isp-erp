import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import {hardwareAccess,hardwareDeviceAllowed} from "../lib/hardware-permissions.server";
import { parseUniversalOltOpticalPower } from "../lib/universal-olt-optical-parser";

const respond = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST") return respond({ success: false, error: "POST required" }, 405);
  if (!isSameOrigin(request)) return respond({ success: false, error: "Cross-origin request blocked" }, 403);
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return respond({ success: false, error: "JSON required" }, 415);
  }
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return respond({ success: false, error: "Sign in required" }, 401);
  const admin = session.role === "admin" || session.role === "super_admin";
  if (!admin && !hasPermission(session, "network.olt.view") && !hasPermission(session, "network.olt.manage")) {
    return respond({ success: false, error: "OLT view permission required" }, 403);
  }
  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > 210_000) return respond({ success: false, error: "Payload too large" }, 413);
  let body: unknown;
  try {
    if (!request.body) return respond({ success: false, error: "JSON body required" }, 400);
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 210_000) { await reader.cancel(); return respond({ success: false, error: "Payload too large" }, 413); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch { return respond({ success: false, error: "Invalid JSON" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return respond({ success: false, error: "JSON object required" }, 400);
  const input = body as Record<string, unknown>;
  const action = new URL(request.url).searchParams.get("action");
  if (action !== "parse_olt_power") return respond({ success: false, error: "Unsupported action" }, 400);
  try {
    const readings = parseUniversalOltOpticalPower(input.raw_output);
    let updated=0;
    if(input.apply===true){
      if(!admin&&!hasPermission(session,"network.olt.manage"))return respond({success:false,error:"OLT manage permission required"},403);
      const id=Number(input.olt_device_id);
      if(!Number.isSafeInteger(id)||id<1||!readings.length||readings.length>100)
        return respond({success:false,error:"Select an OLT and provide 1–100 readings per import"},400);
      const access=await hardwareAccess(env.DB,session);
      if(!await hardwareDeviceAllowed(env.DB,access,id,"olt.optical")||!await hardwareDeviceAllowed(env.DB,access,id,"olt.view"))return respond({success:false,error:"OLT unavailable"},404);
      const scope="d.id=? AND d.device_type='olt' AND lower(coalesce(d.status,''))!='archived' AND (?=1 OR EXISTS(SELECT 1 FROM enterprise_staff_scopes s WHERE s.staff_id=? AND s.branch_id IS d.branch_id AND (s.pop_id IS NULL OR s.pop_id=d.pop_id)))";
      const params=[id,Number(access.head),session.staffId];
      if(!await env.DB.prepare("SELECT d.id FROM network_devices d WHERE "+scope).bind(...params).first())
        return respond({success:false,error:"OLT unavailable in your scope"},404);
      const normalized=readings.map(r=>({mac:r.mac_address,power:r.rx_power_dbm}));
      const changed=await env.DB.prepare(`WITH incoming AS (
          SELECT json_extract(value,'$.mac') AS mac, json_extract(value,'$.power') AS power FROM json_each(?)
        ), samples AS (
          SELECT mac,MIN(power) AS power FROM incoming GROUP BY mac HAVING MIN(power)=MAX(power)
        ), candidates AS (
          SELECT MIN(o.id) AS id, MIN(s.power) AS power FROM nms_olt_onus o
          JOIN network_devices d ON d.id=o.olt_device_id JOIN samples s ON s.mac=upper(replace(replace(replace(trim(o.learned_mac),':',''),'-',''),'.',''))
          WHERE ${scope} GROUP BY s.mac HAVING COUNT(*)=1
        )
        UPDATE nms_olt_onus SET rx_power_dbm=c.power FROM candidates c
        WHERE nms_olt_onus.id=c.id AND nms_olt_onus.rx_power_dbm IS NOT c.power`)
        .bind(JSON.stringify(normalized),...params).run();
      updated=changed.meta.changes;
    }
    return respond({ success: true, readings, updated, count: readings.length, thresholds_dbm: { high_loss_below: -27, fiber_los_at_or_below: -30 } });
  } catch (error) {
    const message=error instanceof Error?error.message:"";
    if(message.startsWith("Provide "))return respond({success:false,error:message},400);
    return respond({success:false,error:"Could not save optical readings"},503);
  }
}

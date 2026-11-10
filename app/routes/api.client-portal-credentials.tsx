import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { setClientPassword } from "../lib/client-auth.server";

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST" || !isSameOrigin(request)) return Response.json({ success: false, error: "Invalid request" }, { status: 403 });
  const env = context.cloudflare.env as AuthEnv;
  const staff = await getStaffSession(env, request);
  if (!staff || !hasPermission(staff, "customers.portal.manage")) return Response.json({ success: false, error: "Permission denied" }, { status: 403 });
  let body: unknown;
  try { body = await request.json(); } catch { return Response.json({ success: false, error: "Invalid request body" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ success: false, error: "Invalid request body" }, { status: 400 });
  }
  const input = body as { customerId?: unknown; password?: unknown; intent?: unknown };
  const customerId = Number(input.customerId);
  const intent = typeof input.intent === "string" ? input.intent : "set-password";
  if (!Number.isSafeInteger(customerId) || customerId <= 0) {
    return Response.json({ success: false, error: "A valid customer is required" }, { status: 400 });
  }
  if (intent === "enable" || intent === "disable") {
    if (intent === "enable") {
      const customer = await env.DB.prepare("SELECT id FROM customers WHERE id=? AND status='active'").bind(customerId).first();
      if (!customer) return Response.json({ success: false, error: "Active customer not found" }, { status: 404 });
    }
    const result = await env.DB.prepare("UPDATE customer_portal_auth SET is_enabled=?,updated_at=datetime('now') WHERE customer_id=?")
      .bind(intent === "enable" ? 1 : 0, customerId).run();
    if (!result.meta.changes) return Response.json({ success: false, error: "Portal credentials have not been set" }, { status: 404 });
    await env.DB.prepare("INSERT INTO customer_audit_logs (customer_id,actor_staff_id,action,changes_json) VALUES (?,?,?,?)")
      .bind(customerId, staff.staffId, intent === "enable" ? "portal_access_enabled" : "portal_access_disabled", JSON.stringify({ enabled: intent === "enable", by: staff.staffId })).run();
    return Response.json({ success: true, message: intent === "enable" ? "Portal access enabled" : "Portal access disabled" }, { headers: { "Cache-Control": "no-store" } });
  }
  if (intent !== "set-password") return Response.json({ success: false, error: "Unsupported action" }, { status: 400 });
  const password = typeof input.password === "string" ? input.password : "";
  if (!Number.isSafeInteger(customerId) || customerId <= 0 || password.length < 12 || password.length > 256) {
    return Response.json({ success: false, error: "A valid customer and password of at least 12 characters are required" }, { status: 400 });
  }
  const customer = await env.DB.prepare("SELECT id FROM customers WHERE id=? AND status='active'").bind(customerId).first();
  if (!customer) return Response.json({ success: false, error: "Active customer not found" }, { status: 404 });
  await setClientPassword(env, customerId, password);
  await env.DB.prepare(
    "INSERT INTO customer_audit_logs (customer_id,actor_staff_id,action,changes_json) VALUES (?,?,?,?)"
  ).bind(customerId, staff.staffId, "portal_credentials_set", JSON.stringify({ password: "updated", by: staff.staffId })).run();
  return Response.json({ success: true, message: "Customer Portal credentials updated" }, { headers: { "Cache-Control": "no-store" } });
}

import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed" }, { status: 405 });
  if (!isSameOrigin(request)) return Response.json({ success: false, error: "Invalid request origin" }, { status: 403 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, error: "JSON request body required" }, { status: 415 });
  }
  let input: unknown;
  try { input = await request.json(); }
  catch { return Response.json({ success: false, error: "Malformed JSON" }, { status: 400 }); }
  if (!input || typeof input !== "object" || Array.isArray(input)) return Response.json({ success: false, error: "Invalid settings" }, { status: 400 });

  const body = input as Record<string, unknown>;
  const billingDay = Number(body.billing_day);
  const billingHour = Number(body.billing_hour);
  const billingMinute = Number(body.billing_minute);
  const dueDay = Number(body.due_day);
  if (![billingDay, dueDay].every(value => Number.isSafeInteger(value) && value >= 1 && value <= 28) || dueDay < billingDay ||
      !Number.isSafeInteger(billingHour) || billingHour < 0 || billingHour > 23 ||
      !Number.isSafeInteger(billingMinute) || billingMinute < 0 || billingMinute > 55 || billingMinute % 5 !== 0 ||
      typeof body.enabled !== "boolean" || typeof body.notify_sms !== "boolean" || typeof body.notify_email !== "boolean") {
    return Response.json({ success: false, error: "Choose a due day on or after the billing day, days from 1-28, a valid hour/minute, and explicit notification options" }, { status: 400 });
  }

  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env as AuthEnv, request);
  if (!session) return Response.json({ success: false, error: "Authentication required" }, { status: 401 });
  if (!hasPermission(session, "billing.create_invoice")) return Response.json({ success: false, error: "Billing schedule permission required" }, { status: 403 });
  await env.DB.prepare(`
    UPDATE monthly_billing_settings
    SET enabled=?,billing_day=?,billing_hour=?,billing_minute=?,due_day=?,notify_sms=?,notify_email=?,updated_by=?,updated_by_name=?,updated_at=datetime('now')
    WHERE id=1
  `).bind(body.enabled ? 1 : 0, billingDay, billingHour, billingMinute, dueDay, body.notify_sms ? 1 : 0,
    body.notify_email ? 1 : 0, session.staffId, session.name).run();
  return Response.json({ success: true, message: "Automatic monthly billing settings saved" }, { headers: { "Cache-Control": "no-store" } });
}


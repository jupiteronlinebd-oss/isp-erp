import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

export async function action({ context, request }: ActionFunctionArgs) {
  if (!isSameOrigin(request)) return Response.json({ success: false, error: "Same-origin request required" }, { status: 403 });
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed" }, { status: 405 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, error: "JSON request body required" }, { status: 415 });
  }
  let input: unknown;
  try { input = await request.json(); }
  catch { return Response.json({ success: false, error: "Malformed JSON" }, { status: 400 }); }
  if (!input || typeof input !== "object" || Array.isArray(input)) return Response.json({ success: false, error: "Invalid settings" }, { status: 400 });

  const body = input as Record<string, unknown>;
  const mode = body.invoice_generation_mode;
  if (mode !== "monthly_fixed_date" && mode !== "client_billing_date") return Response.json({success:false,error:"Invalid invoice generation mode"},{status:400});
  const billingDay = Number(body.billing_day);
  const billingHour = Number(body.billing_hour);
  const billingMinute = Number(body.billing_minute);
  const dueDay = Number(body.due_day);
  if (![billingDay, dueDay].every(value => Number.isSafeInteger(value) && value >= 1 && value <= 31) || dueDay < billingDay ||
      !Number.isSafeInteger(billingHour) || billingHour < 0 || billingHour > 23 ||
      !Number.isSafeInteger(billingMinute) || billingMinute < 0 || billingMinute > 55 || billingMinute % 5 !== 0 ||
      typeof body.enabled !== "boolean" || typeof body.notify_sms !== "boolean" || typeof body.notify_email !== "boolean") {
    return Response.json({ success: false, error: "Choose a due day on or after the billing day, days from 1-31, a valid hour/minute, and explicit notification options" }, { status: 400 });
  }

  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env as AuthEnv, request);
  if (!session) return Response.json({ success: false, error: "Authentication required" }, { status: 401 });
  if (!hasPermission(session,"billing.manage")) return Response.json({success:false,error:"Billing management permission required"},{status:403});
  const previous = await env.DB.prepare("SELECT invoice_generation_mode,billing_day FROM monthly_billing_settings WHERE id=1").first();
  await env.DB.batch([
    env.DB.prepare(`
    UPDATE monthly_billing_settings
    SET enabled=?,billing_day=?,billing_hour=?,billing_minute=?,due_day=?,notify_sms=?,notify_email=?,invoice_generation_mode=?,updated_by=?,updated_by_name=?,updated_at=datetime('now')
    WHERE id=1
  `).bind(body.enabled ? 1 : 0, billingDay, billingHour, billingMinute, dueDay, body.notify_sms ? 1 : 0,
    body.notify_email ? 1 : 0, mode, session.staffId, session.name),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,?,?,?,?,?,?)").bind(session.staffId,"invoice.generation.settings.update","billing","monthly_billing_settings","1",JSON.stringify(previous),JSON.stringify({mode,billingDay,billingHour,billingMinute,dueDay,enabled:body.enabled}))
  ]);
  return Response.json({ success: true, message: "Automatic monthly billing settings saved" }, { headers: { "Cache-Control": "no-store" } });
}


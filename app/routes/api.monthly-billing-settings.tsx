import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed" }, { status: 405 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, error: "JSON request body required" }, { status: 415 });
  }
  if (!isSameOrigin(request)) return Response.json({ success:false, error:"Cross-origin request blocked" }, { status:403 });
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
  if (!hasPermission(session, "billing.create_invoice")) return Response.json({success:false,error:"Billing settings permission required"},{status:403});
  const grace = body.grace_period_days;
  if (grace !== undefined && (!Number.isSafeInteger(grace) || Number(grace)<0 || Number(grace)>90)) return Response.json({success:false,error:"Grace period must be an integer from 0 to 90"},{status:400});
  if (grace !== undefined && !hasPermission(session,"billing.grace_period.manage")) return Response.json({success:false,error:"Grace period management permission required"},{status:403});
  const previous = grace === undefined ? null : await env.DB.prepare("SELECT grace_period_days FROM monthly_billing_settings WHERE id=1").first<{grace_period_days:number}>();
  await env.DB.prepare(`
    UPDATE monthly_billing_settings
    SET enabled=?,billing_day=?,billing_hour=?,billing_minute=?,due_day=?,notify_sms=?,notify_email=?,updated_by=?,updated_by_name=?,updated_at=datetime('now')
    WHERE id=1
  `).bind(body.enabled ? 1 : 0, billingDay, billingHour, billingMinute, dueDay, body.notify_sms ? 1 : 0,
    body.notify_email ? 1 : 0, session.staffId, session.name).run();
  if (grace !== undefined && previous && Number(previous.grace_period_days) !== grace) {
    await env.DB.batch([
      env.DB.prepare("UPDATE monthly_billing_settings SET grace_period_days=?,updated_by=?,updated_by_name=?,updated_at=datetime('now') WHERE id=1 AND grace_period_days=?").bind(grace,session.staffId,session.name,previous.grace_period_days),
      env.DB.prepare("INSERT INTO billing_grace_period_audit(scope,previous_days,new_days,changed_by,changed_by_name) VALUES ('global',?,?,?,?)").bind(previous.grace_period_days,grace,session.staffId,session.name)
    ]);
  }
  return Response.json({ success: true, message: "Automatic monthly billing settings saved" }, { headers: { "Cache-Control": "no-store" } });
}


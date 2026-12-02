import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

import {installationTenant} from "../lib/installation-identity.server";
import {prorationSetting} from "../lib/billing-proration.server";
import { headquarters } from "../lib/package-network.server";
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
  const generationMode = body.generation_mode;
  if (![billingDay, dueDay].every(value => Number.isSafeInteger(value) && value >= 1 && value <= 31) ||
      !["monthly_fixed_date", "client_billing_date"].includes(String(generationMode)) ||
      !Number.isSafeInteger(billingHour) || billingHour < 0 || billingHour > 23 ||
      !Number.isSafeInteger(billingMinute) || billingMinute < 0 || billingMinute > 55 || billingMinute % 5 !== 0 ||
      typeof body.enabled !== "boolean" || typeof body.notify_sms !== "boolean" || typeof body.notify_email !== "boolean") {
    return Response.json({ success: false, error: "Choose a billing mode, billing and due days from 1-31, a valid hour/minute, and explicit notification options" }, { status: 400 });
  }

  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env as AuthEnv, request);
  if (!session) return Response.json({ success: false, error: "Authentication required" }, { status: 401 });
  if (!hasPermission(session, "billing.create_invoice")) return Response.json({ success: false, error: "Billing schedule permission required" }, { status: 403 });
  if (!await headquarters(env.DB, session)) return Response.json({success:false,error:"Installation billing administrator required"},{status:403});
  const extra:D1PreparedStatement[]=[];
  const noAssignedScope = "NOT EXISTS (SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?)";
  if(body.prorate_activation!==undefined){
    await installationTenant(env);
    if(typeof body.prorate_activation!=="boolean")return Response.json({success:false,error:"Invalid proration setting"},{status:400});
    extra.push(env.DB.prepare(`INSERT INTO settings(key,value) SELECT ?,? WHERE ${noAssignedScope} ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind(prorationSetting,body.prorate_activation?"1":"0",session.staffId));
  }
  const before = await env.DB.prepare(`
    SELECT generation_mode,fixed_billing_day,invoice_due_day,enabled,billing_hour,billing_minute,notify_sms,notify_email
    FROM monthly_billing_settings WHERE id=1
  `).first();
  if (!before) return Response.json({ success: false, error: "Billing schedule settings are unavailable" }, { status: 503 });
  const after = {
    ...(extra.length?{prorate_activation:body.prorate_activation}:{}),
    generation_mode: generationMode,
    fixed_billing_day: billingDay,
    invoice_due_day: dueDay,
    enabled: body.enabled,
    billing_hour: billingHour,
    billing_minute: billingMinute,
    notify_sms: body.notify_sms,
    notify_email: body.notify_email
  };
  const [updated] = await env.DB.batch([
    env.DB.prepare(`
    UPDATE monthly_billing_settings
    SET enabled=?,billing_day=?,billing_hour=?,billing_minute=?,due_day=?,notify_sms=?,notify_email=?,
      generation_mode=?,fixed_billing_day=?,invoice_due_day=?,updated_by=?,updated_by_name=?,updated_at=datetime('now')
    WHERE id=1 AND ${noAssignedScope}
  `).bind(body.enabled ? 1 : 0, Math.min(billingDay,28), billingHour, billingMinute, Math.min(dueDay,28), body.notify_sms ? 1 : 0,
      body.notify_email ? 1 : 0, generationMode, billingDay, dueDay, session.staffId, session.name, session.staffId),
    ...extra,
    env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
      SELECT ?,?,?,?,?,?,? WHERE ${noAssignedScope}`).bind(session.staffId,"monthly_billing_settings.updated","billing","billing_schedule","1",JSON.stringify(before),JSON.stringify(after),session.staffId)
  ]);
  if (!updated.meta.changes) return Response.json({success:false,error:"Billing schedule could not be updated"},{status:409});
  return Response.json({ success: true, message: "Automatic monthly billing settings saved" }, { headers: { "Cache-Control": "no-store" } });
}


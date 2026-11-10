import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { generateMonthlyInvoices } from "../lib/monthly-billing.server";

function validPeriod(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= 2000 && year <= 2100;
}

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed" }, { status: 405 });
  if (!isSameOrigin(request)) return Response.json({ success: false, error: "Invalid request origin" }, { status: 403 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, error: "JSON request body required" }, { status: 415 });
  }

  let input: unknown;
  try { input = await request.json(); }
  catch { return Response.json({ success: false, error: "Malformed JSON" }, { status: 400 }); }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return Response.json({ success: false, error: "Invalid request body" }, { status: 400 });
  }

  const body = input as Record<string, unknown>;
  if (!validPeriod(body.period)) return Response.json({ success: false, error: "Choose a valid billing month" }, { status: 400 });
  if (!validDate(body.due_date) || body.due_date < `${body.period}-01`) {
    return Response.json({ success: false, error: "Due date must be a valid date on or after the billing month starts" }, { status: 400 });
  }
  if ((body.notify_sms != null && typeof body.notify_sms !== "boolean") ||
      (body.notify_email != null && typeof body.notify_email !== "boolean")) {
    return Response.json({ success: false, error: "Notification options must be true or false" }, { status: 400 });
  }

  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env as AuthEnv, request);
  if (!session) return Response.json({ success: false, error: "Authentication required" }, { status: 401 });
  if (!hasPermission(session, "billing.create_invoice")) return Response.json({ success: false, error: "Invoice generation permission required" }, { status: 403 });

  try {
    const result = await generateMonthlyInvoices(env.DB, {
      period: body.period,
      dueDate: body.due_date,
      initiatedBy: session.staffId,
      initiatedByName: session.name,
      initiatedByEmail: session.email,
      source: "manual",
      notifySms: body.notify_sms === true,
      notifyEmail: body.notify_email === true
    });
    return Response.json({
      success: true,
      message: result.created ? "Monthly invoices generated" : "No eligible customers remained to bill for this month",
      period: result.period,
      created: result.created,
      total_amount: result.totalAmount,
      sms_queued: result.smsQueued,
      email_queued: result.emailQueued
    }, { status: result.created ? 201 : 200, headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ success: false, error: "Monthly bill run failed. No partial run was committed; retry after checking the billing period." }, { status: 500 });
  }
}


import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({ success: false, message: "Method not allowed" }, { status: 405 });
  if (!isSameOrigin(request)) return Response.json({ success: false, message: "Invalid request origin" }, { status: 403 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return Response.json({ success: false, message: "JSON request body required" }, { status: 415 });
  const env = context.cloudflare.env as AuthEnv;
  const staff = await getStaffSession(env, request);
  if (!staff || !hasPermission(staff, "support.create")) return Response.json({ success: false, message: "Support ticket creation permission required" }, { status: 403 });
  let input: unknown;
  try { input = await request.json(); } catch { return Response.json({ success: false, message: "Malformed JSON" }, { status: 400 }); }
  if (!input || typeof input !== "object" || Array.isArray(input)) return Response.json({ success: false, message: "Invalid request body" }, { status: 400 });
  const body = input as Record<string, unknown>;
  const customerId = Number(body.customer_id);
  const subject = typeof body.subject === "string" ? body.subject.trim().slice(0, 200) : "";
  const description = typeof body.description === "string" ? body.description.trim().slice(0, 5000) : "";
  const priority = ["low", "medium", "high", "urgent"].includes(String(body.priority)) ? String(body.priority) : "medium";
  if (!Number.isSafeInteger(customerId) || customerId <= 0 || !subject || !description) return Response.json({ success: false, message: "Valid customer, subject and description are required" }, { status: 400 });
  const customer = await env.DB.prepare("SELECT id FROM customers WHERE id=? AND status!='left'").bind(customerId).first();
  if (!customer) return Response.json({ success: false, message: "Customer not found" }, { status: 404 });
  const ticketNumber = "JBD-TKT-" + new Date().getFullYear() + "-" + crypto.randomUUID().slice(0, 8).toUpperCase();
  try {
    const result = await env.DB.prepare("INSERT INTO tickets(ticket_number,customer_id,subject,description,priority,status,created_at,updated_at) VALUES(?,?,?,?,?,'open',datetime('now'),datetime('now'))").bind(ticketNumber, customerId, subject, description, priority).run();
    const ticketId = Number(result.meta?.last_row_id || 0);
    if (ticketId) await env.DB.prepare("INSERT INTO support_ticket_audit(ticket_id,actor_staff_id,action,after_value) VALUES(?,?,'created',?)").bind(ticketId, staff.staffId, JSON.stringify({customer_id:customerId,priority})).run();
    return Response.json({ success: true, message: "Ticket created", meta: result.meta }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ success: false, message: "Ticket could not be created" }, { status: 500 });
  }
}

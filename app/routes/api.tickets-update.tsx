import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

const statuses = ["open", "in_progress", "pending", "resolved", "closed"];
const priorities = ["low", "medium", "high", "urgent"];

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({ success: false, message: "Method not allowed" }, { status: 405 });
  if (!isSameOrigin(request)) return Response.json({ success: false, message: "Invalid request origin" }, { status: 403 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return Response.json({ success: false, message: "JSON request body required" }, { status: 415 });
  const env = context.cloudflare.env as AuthEnv;
  const staff = await getStaffSession(env, request);
  if (!staff) return Response.json({ success: false, message: "Staff authentication required" }, { status: 401 });
  let body: unknown;
  try { body = await request.json(); } catch { return Response.json({ success: false, message: "Malformed JSON" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ success: false, message: "Invalid request body" }, { status: 400 });
  const input = body as Record<string, unknown>;
  const id = Number(input.ticket_id);
  if (!Number.isSafeInteger(id) || id <= 0) return Response.json({ success: false, message: "Valid ticket_id is required" }, { status: 400 });
  const hasStatus = Object.prototype.hasOwnProperty.call(input, "status");
  const hasPriority = Object.prototype.hasOwnProperty.call(input, "priority");
  const hasAssignee = Object.prototype.hasOwnProperty.call(input, "assigned_to");
  if (!hasStatus && !hasPriority && !hasAssignee) return Response.json({ success: false, message: "No supported changes supplied" }, { status: 400 });
  if ((hasStatus || hasPriority) && !hasPermission(staff, "support.update")) return Response.json({ success: false, message: "Ticket update permission required" }, { status: 403 });
  if (hasAssignee && !hasPermission(staff, "support.assign")) return Response.json({ success: false, message: "Ticket assignment permission required" }, { status: 403 });
  const current = await env.DB.prepare("SELECT id,status,priority,assigned_to FROM tickets WHERE id=?").bind(id).first<{id:number;status:string;priority:string;assigned_to:number|null}>();
  if (!current) return Response.json({ success: false, message: "Ticket not found" }, { status: 404 });
  const sets: string[] = [], values: (string|number|null)[] = [], audits: D1PreparedStatement[] = [];
  if (hasStatus) {
    const next = String(input.status || "");
    if (!statuses.includes(next)) return Response.json({ success: false, message: "Invalid ticket status" }, { status: 400 });
    if (next !== current.status) {
      sets.push("status=?","resolved_at="+(next === "resolved" || next === "closed" ? "datetime('now')" : "NULL"));
      values.push(next);
      audits.push(env.DB.prepare("INSERT INTO support_ticket_audit(ticket_id,actor_staff_id,action,before_value,after_value) VALUES(?,?,'status_changed',?,?)").bind(id,staff.staffId,current.status,next));
    }
  }
  if (hasPriority) {
    const next = String(input.priority || "");
    if (!priorities.includes(next)) return Response.json({ success: false, message: "Invalid ticket priority" }, { status: 400 });
    if (next !== current.priority) {
      sets.push("priority=?"); values.push(next);
      audits.push(env.DB.prepare("INSERT INTO support_ticket_audit(ticket_id,actor_staff_id,action,before_value,after_value) VALUES(?,?,'priority_changed',?,?)").bind(id,staff.staffId,current.priority,next));
    }
  }
  if (hasAssignee) {
    const raw = input.assigned_to, next = raw == null || raw === "" ? null : Number(raw);
    if (next !== null && (!Number.isSafeInteger(next) || next <= 0)) return Response.json({ success: false, message: "Invalid staff assignment" }, { status: 400 });
    if (next !== null && !await env.DB.prepare("SELECT id FROM staff WHERE id=? AND is_active=1").bind(next).first()) return Response.json({ success: false, message: "Active staff member not found" }, { status: 400 });
    const previous = current.assigned_to == null ? null : Number(current.assigned_to);
    if (next !== previous) {
      sets.push("assigned_to=?"); values.push(next);
      audits.push(env.DB.prepare("INSERT INTO support_ticket_audit(ticket_id,actor_staff_id,action,before_value,after_value) VALUES(?,?,'assigned',?,?)").bind(id,staff.staffId,previous == null ? null : String(previous),next == null ? null : String(next)));
    }
  }
  if (!sets.length) return Response.json({ success: true, message: "No changes were necessary" }, { headers: { "Cache-Control": "no-store" } });
  sets.push("updated_at=datetime('now')");
  try {
    await env.DB.batch([env.DB.prepare("UPDATE tickets SET "+sets.join(", ")+" WHERE id=?").bind(...values,id),...audits]);
    return Response.json({ success: true, message: "Ticket updated" }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ success: false, message: "Ticket could not be updated" }, { status: 500 });
  }
}

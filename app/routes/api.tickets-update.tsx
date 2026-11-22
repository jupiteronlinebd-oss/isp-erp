import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";

const statuses = new Set(["open", "in_progress", "pending", "resolved", "closed"]);

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({ success: false, message: "Method not allowed" }, { status: 405 });
  if (!isSameOrigin(request)) return Response.json({success:false,message:"Invalid request origin"},{status:403});
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({success:false,message:"Authentication required"},{status:401});
  // Preserve the existing Support module's administrator-only write policy.
  if (session.role !== "admin" && session.role !== "super_admin") return Response.json({success:false,message:"Administrator access required"},{status:403});
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return Response.json({ success: false, message: "JSON request body required" }, { status: 415 });
  let body: unknown;
  try { body = await request.json(); } catch { return Response.json({ success: false, message: "Malformed JSON" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ success: false, message: "Invalid request body" }, { status: 400 });
  const input = body as Record<string, unknown>;
  const id = Number(input.ticket_id);
  if (!Number.isSafeInteger(id) || id <= 0) return Response.json({ success: false, message: "Valid ticket is required" }, { status: 400 });
  const db = env.DB;
  const ticket = await db.prepare("SELECT id FROM tickets WHERE id = ?").bind(id).first();
  if (!ticket) return Response.json({ success: false, message: "Ticket not found" }, { status: 404 });
  const updates: string[] = [];
  const values: (string | number | null)[] = [];
  if (Object.prototype.hasOwnProperty.call(input, "assigned_to")) {
    const raw = input.assigned_to;
    if (raw === null || raw === "") { updates.push("assigned_to = ?"); values.push(null); }
    else {
      const staffId = Number(raw);
      if (!Number.isSafeInteger(staffId) || staffId <= 0) return Response.json({ success: false, message: "Invalid staff member" }, { status: 400 });
      const staff = await db.prepare("SELECT id FROM staff WHERE id = ? AND is_active = 1").bind(staffId).first();
      if (!staff) return Response.json({ success: false, message: "Active staff member not found" }, { status: 404 });
      updates.push("assigned_to = ?"); values.push(staffId);
    }
  }
  if (Object.prototype.hasOwnProperty.call(input, "status")) {
    const status = String(input.status);
    if (!statuses.has(status)) return Response.json({ success: false, message: "Invalid ticket status" }, { status: 400 });
    updates.push("status = ?"); values.push(status);
    updates.push("resolved_at = CASE WHEN ? IN ('resolved','closed') THEN datetime('now') WHEN ? IN ('open','in_progress','pending') THEN NULL ELSE resolved_at END");
    values.push(status, status);
  }
  if (!updates.length) return Response.json({ success: false, message: "No valid changes supplied" }, { status: 400 });
  updates.push("updated_at = datetime('now')");
  await db.batch([
    db.prepare("UPDATE tickets SET " + updates.join(", ") + " WHERE id = ?").bind(...values, id),
    db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?, 'support.ticket.update', 'support', 'ticket', ?, ?)")
      .bind(session.staffId, String(id), JSON.stringify({
        ...(Object.prototype.hasOwnProperty.call(input, "assigned_to") ? {assigned_to:input.assigned_to} : {}),
        ...(Object.prototype.hasOwnProperty.call(input, "status") ? {status:input.status} : {})
      }))
  ]);
  return Response.json({ success: true, message: "Ticket updated" }, { headers: { "Cache-Control": "no-store" } });
}

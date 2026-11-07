import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({ success: false, error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  if (session.role !== "super_admin") return Response.json({ success: false, error: "Jos AI audit logs are restricted to Super Admin." }, { status: 403, headers: { "Cache-Control": "no-store" } });

  const url = new URL(request.url);
  const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 200)));
  const eventType = (url.searchParams.get("event_type") || "").trim();
  const actorType = (url.searchParams.get("actor_type") || "").trim();
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  if (eventType) { conditions.push("event_type = ?"); values.push(eventType); }
  if (actorType) { conditions.push("actor_type = ?"); values.push(actorType); }
  const where = conditions.length ? " WHERE " + conditions.join(" AND ") : "";
  const { results } = await env.DB.prepare(
    "SELECT id,interaction_id,event_type,actor_type,actor_id,actor_role,actor_label,session_id,prompt_text,response_text,task_name,tool_name,permission_scope_json,input_json,output_json,status,error_text,ip_address,user_agent,created_at FROM jos_ai_audit_logs" +
    where + " ORDER BY id DESC LIMIT ?"
  ).bind(...values, limit).all();
  return Response.json({ success: true, data: results, limit }, { headers: { "Cache-Control": "no-store" } });
}

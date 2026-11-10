import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

const respond = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const allowed = (session: any, permission: string) =>
  session.role === "admin" || session.role === "super_admin" || hasPermission(session, permission);

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return respond({ success: false, error: "Authentication required" }, 401);
  if (!allowed(session, "network.view")) return respond({ success: false, error: "Network view permission required" }, 403);
  const customerId = Number(new URL(request.url).searchParams.get("customer_id"));
  if (!Number.isSafeInteger(customerId) || customerId <= 0) return respond({ success: false, error: "Valid customer_id required" }, 400);
  const customer = await env.DB.prepare("SELECT id FROM customers WHERE id=?").bind(customerId).first();
  if (!customer) return respond({ success: false, error: "Customer not found" }, 404);
  const control = await env.DB.prepare("SELECT customer_id,desired_state,sync_state,last_synced_state,requested_at,last_attempt_at,last_synced_at,last_error,version FROM customer_connection_control WHERE customer_id=?").bind(customerId).first();
  return respond({ success: true, data: control || null });
}

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST") return respond({ success: false, error: "Method not allowed" }, 405);
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return respond({ success: false, error: "Authentication required" }, 401);
  if (!allowed(session, "network.manage")) return respond({ success: false, error: "Network manage permission required" }, 403);
  if (!isSameOrigin(request)) return respond({ success: false, error: "Cross-origin request blocked" }, 403);
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return respond({ success: false, error: "JSON body required" }, 415);
  let input: any;
  try { input = await request.json(); } catch { return respond({ success: false, error: "Malformed JSON" }, 400); }
  const customerId = Number(input?.customer_id);
  const desiredState = input?.desired_state;
  const expectedVersion = input?.expected_version;
  if (!Number.isSafeInteger(customerId) || customerId <= 0 || !["on", "off"].includes(desiredState))
    return respond({ success: false, error: "Valid customer_id and desired_state (on/off) required" }, 400);
  if (expectedVersion !== null && expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0))
    return respond({ success: false, error: "Invalid expected_version" }, 400);
  const customer = await env.DB.prepare("SELECT id FROM customers WHERE id=?").bind(customerId).first();
  if (!customer) return respond({ success: false, error: "Customer not found" }, 404);
  const current = await env.DB.prepare("SELECT desired_state,version FROM customer_connection_control WHERE customer_id=?").bind(customerId).first<{desired_state:string;version:number}>();
  if (expectedVersion !== undefined && expectedVersion !== null && expectedVersion !== (current?.version ?? 0))
    return respond({ success: false, error: "Connection state changed; refresh before retrying" }, 409);
  if (current?.desired_state === desiredState)
    return respond({ success: true, desired_state: desiredState, sync_state: "unchanged", version: current.version });
  try {
    const statements = [
      current
        ? env.DB.prepare("UPDATE customer_connection_control SET desired_state=?,sync_state='pending',requested_by_staff_id=?,requested_at=datetime('now'),last_error=NULL,version=version+1 WHERE customer_id=? AND version=?").bind(desiredState,session.staffId,customerId,current.version)
        : env.DB.prepare("INSERT OR IGNORE INTO customer_connection_control(customer_id,desired_state,sync_state,requested_by_staff_id) VALUES(?,?,'pending',?)").bind(customerId,desiredState,session.staffId),
      env.DB.prepare("INSERT INTO customer_connection_control_audit(customer_id,actor_staff_id,previous_desired_state,desired_state,action) SELECT ?,?,?,?,'connection.requested' WHERE (SELECT desired_state FROM customer_connection_control WHERE customer_id=?)=?").bind(customerId,session.staffId,current?.desired_state ?? null,desiredState,customerId,desiredState)
    ];
    const results = await env.DB.batch(statements);
    if (!results[0]?.meta?.changes) return respond({ success: false, error: "Concurrent update; refresh and retry" }, 409);
    return respond({ success: true, desired_state: desiredState, sync_state: "pending", version: (current?.version ?? 0)+1 });
  } catch {
    return respond({ success: false, error: "Could not queue connection request" }, 500);
  }
}

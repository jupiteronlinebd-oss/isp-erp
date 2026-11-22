import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { createTicket } from "../lib/db";

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({ success: false, message: "Method not allowed" }, { status: 405 });
  if (!isSameOrigin(request)) return Response.json({success:false,message:"Invalid request origin"},{status:403});
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({success:false,message:"Authentication required"},{status:401});
  // Preserve the existing Support module's administrator-only write policy.
  if (session.role !== "admin" && session.role !== "super_admin") return Response.json({success:false,message:"Administrator access required"},{status:403});
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return Response.json({ success: false, message: "JSON request body required" }, { status: 415 });
  let input: unknown;
  try { input = await request.json(); } catch { return Response.json({ success: false, message: "Malformed JSON" }, { status: 400 }); }
  if (!input || typeof input !== "object" || Array.isArray(input)) return Response.json({ success: false, message: "Invalid request body" }, { status: 400 });
  try {
    const result = await createTicket(env.DB, input as Record<string, unknown>);
    return Response.json({ success: true, message: "Ticket created", meta: result.meta }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Ticket creation failed";
    const status = message === "Valid customer is required" || message === "Ticket subject and description are required" ? 400 : message === "Customer not found" ? 404 : 500;
    return Response.json({ success: false, message: status === 500 ? "Ticket could not be created" : message }, { status });
  }
}

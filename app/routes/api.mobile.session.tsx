import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  let session: Awaited<ReturnType<typeof getStaffSession>>;
  try {
    session = await getStaffSession(env, request, false, { throwOnError: true });
  } catch {
    return Response.json({ success: false, error: "Session verification temporarily unavailable; retry shortly", retryable: true }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  if (!session) return Response.json({ success: false, error: "Authentication required" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  return Response.json({
    success: true,
    user: { staffId: session.staffId, name: session.name, email: session.email, role: session.role },
    permissions: session.permissions
  }, { headers: { "Cache-Control": "no-store", "Vary": "Cookie" } });
}

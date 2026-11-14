import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({ success: false, error: "Authentication required" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  return Response.json({
    success: true,
    user: { staffId: session.staffId, name: session.name, email: session.email, role: session.role },
    permissions: session.permissions
  }, { headers: { "Cache-Control": "no-store", "Vary": "Cookie" } });
}

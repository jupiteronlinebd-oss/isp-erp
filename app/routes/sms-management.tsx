import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";

// Compatibility URL only. Never render a separate SMS composer or fabricate
// balance and delivery receipts. The canonical module owns the current
// master-switch, installation and role checks on every destination request.
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const headers = { "Cache-Control": "no-store" };
  if (!await getStaffSession(env, request)) {
    throw new Response("Unauthorized", { status: 401, headers });
  }
  return redirect("/modules/sms", { status: 302, headers });
}

export default function SmsManagementPage() {
  return null;
}

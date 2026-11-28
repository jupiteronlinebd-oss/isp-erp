import type { LoaderFunctionArgs } from "react-router";
import { type AuthEnv } from "../lib/auth.server";
import { getClientSession } from "../lib/client-auth.server";

export async function loader({ request, context }: LoaderFunctionArgs) {
  let session: Awaited<ReturnType<typeof getClientSession>>;
  try {
    session = await getClientSession(context.cloudflare.env as AuthEnv, request, { throwOnError: true });
  } catch {
    return Response.json({ success: false, error: "Session verification temporarily unavailable; retry shortly", retryable: true }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  if (!session) return Response.json({ success: false, error: "Client login required" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  return Response.json({ success: true, customer: { name: session.name, customerCode: session.clientCode } }, { headers: { "Cache-Control": "no-store" } });
}

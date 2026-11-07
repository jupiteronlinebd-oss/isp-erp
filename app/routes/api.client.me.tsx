import type { LoaderFunctionArgs } from "react-router";
import { type AuthEnv } from "../lib/auth.server";
import { getClientSession } from "../lib/client-auth.server";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const session = await getClientSession(context.cloudflare.env as AuthEnv, request);
  if (!session) return Response.json({ success: false, error: "Client login required" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  return Response.json({ success: true, customer: { name: session.name, customerCode: session.clientCode } }, { headers: { "Cache-Control": "no-store" } });
}

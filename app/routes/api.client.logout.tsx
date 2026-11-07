import type { ActionFunctionArgs } from "react-router";
import { isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { destroyClientSession, expiredClientSessionCookie } from "../lib/client-auth.server";

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST" || !isSameOrigin(request)) {
    return Response.json({ success: false, error: "Invalid request" }, { status: 403 });
  }
  await destroyClientSession(context.cloudflare.env as AuthEnv, request);
  return Response.json({ success: true }, {
    headers: { "Set-Cookie": expiredClientSessionCookie(), "Cache-Control": "no-store" }
  });
}

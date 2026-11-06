import type { ActionFunctionArgs } from "react-router";
import { destroyAdminSession, expiredSessionCookie, type AuthEnv } from "../lib/auth.server";

export async function action({ request, context }: ActionFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  await destroyAdminSession(env, request);
  return new Response(null, {
    status: 303,
    headers: {
      Location: new URL("/login", request.url).toString(),
      "Set-Cookie": expiredSessionCookie(),
      "Cache-Control": "no-store",
    },
  });
}

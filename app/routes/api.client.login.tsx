import type { ActionFunctionArgs } from "react-router";
import { digestHex, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { clientSessionCookie, createClientSession, verifyClientCredentials } from "../lib/client-auth.server";

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST" || !isSameOrigin(request)) {
    return Response.json({ success: false, error: "Invalid request" }, { status: 403 });
  }
  const env = context.cloudflare.env as AuthEnv;
  let body: unknown;
  try { body = await request.json(); } catch {
    return Response.json({ success: false, error: "Invalid request body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ success: false, error: "Invalid request body" }, { status: 400 });
  }
  const input = body as { customerCode?: unknown; password?: unknown };
  const customerCode = typeof input.customerCode === "string" ? input.customerCode.trim().slice(0, 40) : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (!customerCode || !password || password.length > 256) {
    return Response.json({ success: false, error: "Customer Code and password are required" }, { status: 400 });
  }
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const key = "client-auth:attempt:" + await digestHex(ip + "|" + customerCode.toUpperCase());
  const attempts = Number(await env.CACHE.get(key) || 0);
  if (attempts >= 8) {
    return Response.json({ success: false, error: "Too many attempts. Try again in 15 minutes." }, { status: 429, headers: { "Retry-After": "900" } });
  }
  const customerId = await verifyClientCredentials(env, customerCode, password);
  if (!customerId) {
    await env.CACHE.put(key, String(attempts + 1), { expirationTtl: 900 });
    return Response.json({ success: false, error: "Customer Code or password is incorrect" }, { status: 401 });
  }
  await env.CACHE.delete(key);
  const token = await createClientSession(env, customerId);
  return Response.json({ success: true }, {
    headers: { "Set-Cookie": clientSessionCookie(token), "Cache-Control": "no-store" }
  });
}

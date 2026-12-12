import {loginFix,loginLocationRequired} from "../lib/login-location.server";
import type { ActionFunctionArgs } from "react-router";
import { digestHex, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { clientSessionCookie, createClientSession, verifyClientCredentials } from "../lib/client-auth.server";

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST" || !isSameOrigin(request)) return Response.json({ success: false, error: "Invalid request" }, { status: 403 });
  const env = context.cloudflare.env as AuthEnv;
  let body: unknown;
  try { body = await request.json(); } catch { return Response.json({ success: false, error: "Invalid request body" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ success: false, error: "Invalid request body" }, { status: 400 });
  const input = body as { customerCode?: unknown; password?: unknown; latitude?: unknown; longitude?: unknown; accuracy?: unknown };
  const customerCode = typeof input.customerCode === "string" ? input.customerCode.trim().slice(0, 40) : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (!customerCode || !password || password.length > 256) return Response.json({ success: false, error: "Customer Code and password are required" }, { status: 400 });
  const required = await loginLocationRequired(env).catch(()=>true);
  const fix = required ? loginFix(input) : null;
  if (required && !fix) {
    return Response.json({ success: false, locationRequired: true, error: "Location permission and a valid location fix are required to sign in." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const lat=fix?.lat??null, lon=fix?.lon??null, accuracy=fix?.accuracy??null;
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const ua = (request.headers.get("User-Agent") || "").slice(0, 512);
  const key = "client-auth:attempt:" + await digestHex(ip + "|" + customerCode.toUpperCase());
  const attempts = Number(await env.CACHE.get(key) || 0);
  if (attempts >= 8) return Response.json({ success: false, error: "Too many attempts. Try again in 15 minutes." }, { status: 429, headers: { "Retry-After": "900", "Cache-Control": "no-store" } });
  const customerId = await verifyClientCredentials(env, customerCode, password);
  if (!customerId) {
    await env.CACHE.put(key, String(attempts + 1), { expirationTtl: 900 });
    await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy,actor_type,actor_identifier) VALUES(NULL,'login_failed',?,?,?,?,?,'customer',?)").bind(ip, ua, lat, lon, accuracy, customerCode).run();
    return Response.json({ success: false, error: "Customer Code or password is incorrect" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  await env.CACHE.delete(key);
  const customer = await env.DB.prepare("SELECT name FROM customers WHERE id=? LIMIT 1").bind(customerId).first<{name:string}>();
  const token = await createClientSession(env, customerId);
  await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy,actor_type,actor_id,actor_label,actor_identifier) VALUES(NULL,'login',?,?,?,?,?,'customer',?,?,?)").bind(ip, ua, lat, lon, accuracy, String(customerId), customer?.name || "Customer", customerCode).run();
  return Response.json({ success: true, ...(request.headers.get("X-Jupiter-Mobile") === "1" ? { mobileToken: token } : {}) }, { headers: { "Set-Cookie": clientSessionCookie(token), "Cache-Control": "no-store" } });
}

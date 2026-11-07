import type { ActionFunctionArgs } from "react-router";
import {
  createAdminSession,
  digestHex,
  isSameOrigin,
  sessionCookie,
  verifyPassword,
  type AuthEnv,
} from "../lib/auth.server";

const LOGIN_WINDOW_SECONDS = 900;
const MAX_EMAIL_IP_ATTEMPTS = 8;
const MAX_IP_ATTEMPTS = 40;

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST") {
    return Response.json({ success: false, error: "Method not allowed" }, { status: 405 });
  }
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, error: "JSON request body required" }, { status: 415 });
  }
  if (!isSameOrigin(request)) {
    return Response.json({ success: false, error: "Invalid request origin" }, { status: 403 });
  }

  const env = context.cloudflare.env as AuthEnv;
  let body: { email?: unknown; password?: unknown; rememberMe?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ success: false, error: "Invalid request body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ success: false, error: "Invalid request body" }, { status: 400 });
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase().slice(0, 254) : "";
  const password = typeof body.password === "string" ? body.password : "";
  const rememberMe = body.rememberMe === true;
  if (!email || !password || password.length > 256) {
    return Response.json({ success: false, error: "Email and password are required" }, { status: 400 });
  }

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const [emailIpDigest, ipDigest] = await Promise.all([
    digestHex(ip + "|" + email),
    digestHex(ip),
  ]);
  const throttleKey = "auth:login-attempt:" + emailIpDigest;
  const ipThrottleKey = "auth:login-ip:" + ipDigest;
  const [attemptsRaw, ipAttemptsRaw] = await Promise.all([
    env.CACHE.get(throttleKey),
    env.CACHE.get(ipThrottleKey),
  ]);
  const attempts = Number(attemptsRaw || 0);
  const ipAttempts = Number(ipAttemptsRaw || 0);

  if (attempts >= MAX_EMAIL_IP_ATTEMPTS || ipAttempts >= MAX_IP_ATTEMPTS) {
    return Response.json(
      { success: false, error: "Too many login attempts. Try again in 15 minutes." },
      { status: 429, headers: { "Retry-After": String(LOGIN_WINDOW_SECONDS), "Cache-Control": "no-store" } }
    );
  }

  const staff = await env.DB.prepare(
    "SELECT s.id, s.name, s.email, s.role, a.password_hash, a.password_salt, a.iterations " +
    "FROM staff s JOIN staff_auth a ON a.staff_id = s.id " +
    "WHERE lower(s.email) = ? AND s.is_active = 1 LIMIT 1"
  ).bind(email).first<{
    id: number;
    name: string;
    email: string;
    role: string;
    password_hash: string;
    password_salt: string;
    iterations: number;
  }>();

  const valid = !!staff && await verifyPassword(
    password,
    staff.password_hash,
    staff.password_salt,
    staff.iterations
  );

  if (!valid || !staff) {
    await Promise.all([
      env.CACHE.put(throttleKey, String(attempts + 1), { expirationTtl: LOGIN_WINDOW_SECONDS }),
      env.CACHE.put(ipThrottleKey, String(ipAttempts + 1), { expirationTtl: LOGIN_WINDOW_SECONDS }),
    ]);
    return Response.json(
      { success: false, error: "Email or password is incorrect" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  await env.CACHE.delete(throttleKey);
  const token = await createAdminSession(env, Number(staff.id), rememberMe);
  return Response.json(
    { success: true, user: { name: staff.name, email: staff.email, role: staff.role } },
    { headers: { "Set-Cookie": sessionCookie(token, rememberMe), "Cache-Control": "no-store" } }
  );
}

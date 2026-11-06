import type { ActionFunctionArgs } from "react-router";
import {
  createAdminSession,
  digestHex,
  isSameOrigin,
  sessionCookie,
  verifyPassword,
  type AuthEnv,
} from "../lib/auth.server";

export async function action({ request, context }: ActionFunctionArgs) {
  if (!isSameOrigin(request)) {
    return Response.json({ success: false, error: "Invalid request origin" }, { status: 403 });
  }

  const env = context.cloudflare.env as AuthEnv;
  let body: { email?: unknown; password?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ success: false, error: "Invalid request body" }, { status: 400 });
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase().slice(0, 254) : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password || password.length > 256) {
    return Response.json({ success: false, error: "Email and password are required" }, { status: 400 });
  }

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const throttleKey = "auth:login-attempt:" + await digestHex(ip + "|" + email);
  const attempts = Number(await env.CACHE.get(throttleKey) || 0);
  if (attempts >= 8) {
    return Response.json(
      { success: false, error: "Too many login attempts. Try again in 15 minutes." },
      { status: 429, headers: { "Retry-After": "900" } }
    );
  }

  const staff = await env.DB.prepare(
    "SELECT s.id, s.name, s.email, s.role, a.password_hash, a.password_salt, a.iterations " +
    "FROM staff s JOIN staff_auth a ON a.staff_id = s.id " +
    "WHERE lower(s.email) = ? AND s.is_active = 1 AND s.role = 'admin' LIMIT 1"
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
    await env.CACHE.put(throttleKey, String(attempts + 1), { expirationTtl: 900 });
    return Response.json({ success: false, error: "Email or password is incorrect" }, { status: 401 });
  }

  await env.CACHE.delete(throttleKey);
  const token = await createAdminSession(env, Number(staff.id));
  return Response.json(
    { success: true, user: { name: staff.name, email: staff.email, role: "admin" } },
    { headers: { "Set-Cookie": sessionCookie(token), "Cache-Control": "no-store" } }
  );
}

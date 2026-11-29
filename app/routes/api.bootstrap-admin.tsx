import type { ActionFunctionArgs } from "react-router";
import {completeTenantInstallation,type InstallationEnv} from "../lib/tenant-installation.server";
import {
  createAdminSession,
  hashPassword,
  isSameOrigin,
  safeSecretEqual,
  sessionCookie,
} from "../lib/auth.server";

export async function action({ request, context }: ActionFunctionArgs) {
  if (!isSameOrigin(request)) {
    return Response.json({ success: false, error: "Invalid request origin" }, { status: 403 });
  }

  const env = context.cloudflare.env as InstallationEnv;
  // Explicit installer mode cannot bypass signed-license validation by posting
  // directly to this existing bootstrap endpoint. Legacy deployments unchanged.
  if (env.ERP_INSTALL_MODE) return completeTenantInstallation(env,request);
  if (!env.ADMIN_SETUP_TOKEN || env.ADMIN_SETUP_TOKEN.length < 32) {
    return Response.json(
      { success: false, error: "Administrator setup is not configured. Set the ADMIN_SETUP_TOKEN Worker secret first." },
      { status: 503 }
    );
  }

  let body: { setupToken?: unknown; name?: unknown; email?: unknown; phone?: unknown; password?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ success: false, error: "Invalid request body" }, { status: 400 });
  }

  const setupToken = typeof body.setupToken === "string" ? body.setupToken : "";
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 150) : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase().slice(0, 254) : "";
  const phone = typeof body.phone === "string" ? body.phone.trim().slice(0, 30) : null;
  const password = typeof body.password === "string" ? body.password : "";

  if (!safeSecretEqual(setupToken, env.ADMIN_SETUP_TOKEN)) {
    return Response.json({ success: false, error: "Invalid setup token" }, { status: 403 });
  }
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 10 || password.length > 256) {
    return Response.json(
      { success: false, error: "Provide a name, valid email, and a password of at least 10 characters." },
      { status: 400 }
    );
  }

  const existing = await env.DB.prepare("SELECT COUNT(*) AS total FROM staff_auth")
    .first<{ total: number }>();
  if (Number(existing?.total || 0) > 0) {
    return Response.json({ success: false, error: "Initial administrator has already been created." }, { status: 409 });
  }

  const claim = await env.DB.prepare(
    "INSERT OR IGNORE INTO auth_bootstrap (id, completed_at) VALUES (1, datetime('now'))"
  ).run();
  if (Number(claim.meta?.changes || 0) !== 1) {
    return Response.json({ success: false, error: "Administrator setup has already been claimed." }, { status: 409 });
  }

  let failureStage = "password-hash";
  try {
    const hashed = await hashPassword(password);
    failureStage = "database-write";
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO staff (name, email, phone, role, is_active) VALUES (?, ?, ?, 'admin', 1) " +
        "ON CONFLICT(email) DO UPDATE SET name = excluded.name, phone = excluded.phone, role = 'admin', is_active = 1"
      ).bind(name, email, phone || null),
      env.DB.prepare(
        "INSERT INTO staff_auth (staff_id, password_hash, password_salt, iterations) " +
        "SELECT id, ?, ?, ? FROM staff WHERE lower(email) = lower(?) AND NOT EXISTS (SELECT 1 FROM staff_auth)"
      ).bind(hashed.passwordHash, hashed.passwordSalt, hashed.iterations, email),
    ]);

    failureStage = "verify-account";
    const staff = await env.DB.prepare(
      "SELECT id, name, email FROM staff WHERE lower(email) = lower(?) AND role = 'admin' AND is_active = 1"
    ).bind(email).first<{ id: number; name: string; email: string }>();
    const auth = await env.DB.prepare("SELECT staff_id FROM staff_auth WHERE staff_id = ?")
      .bind(staff?.id || 0).first();
    if (!staff || !auth) throw new Error("Administrator account could not be created");

    failureStage = "session-cache";
    const token = await createAdminSession(env, Number(staff.id));
    return Response.json(
      { success: true, message: "Administrator created. Save your credentials securely." },
      { headers: { "Set-Cookie": sessionCookie(token), "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("Administrator bootstrap failed at stage:", failureStage, error);
    try {
      await env.DB.prepare("DELETE FROM auth_bootstrap WHERE id = 1").run();
    } catch (cleanupError) {
      console.error("Administrator bootstrap cleanup failed:", cleanupError);
    }
    const errorType = error instanceof Error ? error.name : "UnknownError";
    return Response.json({ success: false, error: "Administrator setup failed at stage: " + failureStage + " (" + errorType + "). Do not retry until this is fixed." }, { status: 500 });
  }
}

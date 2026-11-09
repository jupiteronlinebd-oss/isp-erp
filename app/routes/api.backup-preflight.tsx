import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

/**
 * Read-only preflight. This endpoint never starts a backup, writes an object,
 * or returns the encryption secret. It only confirms that required bindings
 * are present and can be queried.
 */
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & {
    BACKUPS?: R2Bucket;
    BACKUP_ENCRYPTION_KEY?: string;
  };
  const session = await getStaffSession(env as AuthEnv, request);
  if (!session) return Response.json({ success: false, error: "Authentication required" }, { status: 401 });
  if (!(session.role === "admin" || session.role === "super_admin" || hasPermission(session, "backup.view"))) {
    return Response.json({ success: false, error: "Backup permission required" }, { status: 403 });
  }

  const checks: Record<string, { status: "ready" | "missing" | "error"; detail: string }> = {
    database: { status: "error", detail: "Database check not completed" },
    backup_bucket: { status: "missing", detail: "BACKUPS binding is not configured" },
    encryption_key: { status: "missing", detail: "Backup encryption secret is not configured" },
    backup_schema: { status: "missing", detail: "Backup tables are not available" },
    backup_runner: { status: "missing", detail: "Encrypted archive, integrity verification and isolated restore are not implemented or certified" },
  };

  try {
    await env.DB.prepare("SELECT 1 AS ok").first();
    checks.database = { status: "ready", detail: "D1 connection is responding" };
  } catch {
    checks.database = { status: "error", detail: "D1 connection check failed" };
  }

  if (env.BACKUPS) {
    try {
      await env.BACKUPS.list({ limit: 1 });
      checks.backup_bucket = { status: "ready", detail: "R2 binding is responding; bucket contents were not changed" };
    } catch {
      checks.backup_bucket = { status: "error", detail: "R2 binding exists but could not be queried" };
    }
  }

  if (typeof env.BACKUP_ENCRYPTION_KEY === "string" && /^[0-9a-f]{64}$/i.test(env.BACKUP_ENCRYPTION_KEY)) {
    checks.encryption_key = { status: "ready", detail: "A 256-bit hexadecimal secret is configured; its value is never returned" };
  }

  try {
    const rows = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('erp_backup_settings','erp_backup_runs','erp_backup_audit')"
    ).all<{ name: string }>();
    const found = new Set((rows.results || []).map((row) => row.name));
    const required = ["erp_backup_settings", "erp_backup_runs", "erp_backup_audit"];
    const missing = required.filter((name) => !found.has(name));
    checks.backup_schema = missing.length
      ? { status: "missing", detail: "Missing migration tables: " + missing.join(", ") }
      : { status: "ready", detail: "Backup settings, run history, and audit tables are present" };
  } catch {
    checks.backup_schema = { status: "error", detail: "Could not inspect backup schema" };
  }

  // Never advertise operational readiness solely because storage and secrets exist.
  // A verified backup runner and isolated restore test are mandatory before activation.
  const ready = Object.values(checks).every((check) => check.status === "ready");
  return Response.json(
    { success: true, ready, checks, backup_started: false },
    { headers: { "Cache-Control": "no-store" } }
  );
}

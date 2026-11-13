import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { digestHex, getStaffSession, hasPermission, isSameOrigin, verifyPassword, type AuthEnv, type StaffSession } from "../lib/auth.server";

/**
 * Issue #398: independently gated deletion controller.
 * First adapter: private HR staff photos/CVs ONLY. It must never be used for
 * accounting, statutory records, identity documents, or arbitrary R2 keys.
 * Every destructive invocation must run its own four confirmation requests.
 */
type Env = AuthEnv & { CUSTOMER_DOCUMENTS?: R2Bucket };
type Doc = {
 id: number; staff_id: number; document_type: string; title: string;
 r2_key: string; sha256: string; created_at: string;
 archived_at: string | null; purge_state: "active" | "purging";
 purge_challenge_id: string | null;
};
type Challenge = {
 id: string; actor_staff_id: number; entity_id: number; snapshot_hash: string;
 stage: number; reason: string; failed_password_attempts: number;
 expires_at: string; consumed_at: string | null;
};
const ALLOWED_PURGE_TYPES = new Set(["photo", "cv"]);
const ACKS = ["REVIEWED IMPACT", "ACCEPT IRREVERSIBLE LOSS", "UNDERSTAND BACKUP RETENTION"] as const;
const json = (body: unknown, status = 200) => Response.json(body, {
 status, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }
});
const isAdmin = (s: StaffSession | null, permission: string): s is StaffSession =>
 !!s && (s.role === "admin" || s.role === "super_admin") && hasPermission(s, permission);
const asId = (v: unknown) => {
 if (typeof v !== "string" && typeof v !== "number") return null;
 const n = Number(v);
 return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const validKey = (d: Doc) =>
 d.r2_key.startsWith("hrm/staff-private/" + d.staff_id + "/") &&
 /^hrm\/staff-private\/\d+\/[0-9a-f-]{36}\.(jpg|png|webp|pdf|docx)$/i.test(d.r2_key);
const docSnapshot = (d: Doc) =>
 digestHex([d.id, d.staff_id, d.document_type, d.r2_key, d.sha256, d.created_at, d.archived_at].join("|"));
async function docById(db: D1Database, id: number): Promise<Doc | null> {
 return db.prepare("SELECT id,staff_id,document_type,title,r2_key,sha256,created_at,archived_at,purge_state,purge_challenge_id FROM hrm_staff_documents WHERE id=?")
  .bind(id).first<Doc>();
}
async function challengeById(db: D1Database, id: string, actorId: number): Promise<Challenge | null> {
 return db.prepare("SELECT id,actor_staff_id,entity_id,snapshot_hash,stage,reason,failed_password_attempts,expires_at,consumed_at FROM erp_permanent_delete_challenges WHERE id=? AND actor_staff_id=? AND entity_type='hrm_staff_document' AND consumed_at IS NULL AND expires_at>datetime('now')")
  .bind(id, actorId).first<Challenge>();
}
export async function loader({ context, request }: LoaderFunctionArgs) {
 const env = context.cloudflare.env as Env;
 const s = await getStaffSession(env, request);
 if (!isAdmin(s, "records.permanent_delete")) return json({ success: false, error: "Administrator permanent-delete permission required" }, 403);
 const id = asId(new URL(request.url).searchParams.get("document_id"));
 if (!id) return json({ success: false, error: "Valid document ID required" }, 400);
 const d = await docById(env.DB, id);
 if (!d) return json({ success: false, error: "Document not found" }, 404);
 return json({
  success: true, document: { id: d.id, staff_id: d.staff_id, document_type: d.document_type,
   title: d.title, archived: Boolean(d.archived_at), state: d.purge_state },
  eligible_for_permanent_delete: ALLOWED_PURGE_TYPES.has(d.document_type) && Boolean(d.archived_at),
  blockers: [
   ...(!ALLOWED_PURGE_TYPES.has(d.document_type) ? ["Retention review required: only archived photos and CVs may be purged by this adapter"] : []),
   ...(!d.archived_at ? ["Archive document before permanent deletion"] : []),
   ...(!validKey(d) ? ["Unexpected private object key; manual review required"] : [])
  ],
  scope: "The selected private HR document metadata and current R2 object only. Historical backups are NOT instantly erased.",
  next: "Archive, then complete three warnings and a fourth password-verified typed confirmation."
 });
}
export async function action({ context, request }: ActionFunctionArgs) {
 if (request.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);
 if (!isSameOrigin(request)) return json({ success: false, error: "Same-origin request required" }, 403);
 if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json"))
  return json({ success: false, error: "JSON required" }, 415);
 const size = Number(request.headers.get("Content-Length") || "0");
 if (size > 4096) return json({ success: false, error: "Request too large" }, 413);
 const env = context.cloudflare.env as Env;
 const s = await getStaffSession(env, request);
 if (!isAdmin(s, "records.permanent_delete")) return json({ success: false, error: "Administrator permanent-delete permission required" }, 403);
 let body: Record<string, unknown>;
 try {
  const raw: unknown = await request.json();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error();
  body = raw as Record<string, unknown>;
 } catch { return json({ success: false, error: "Invalid request body" }, 400); }
 const operation = body.operation;
 const id = asId(body.document_id);
 if (!id) return json({ success: false, error: "Valid document ID required" }, 400);
 const d = await docById(env.DB, id);
 if (!d) return json({ success: false, error: "Document not found" }, 404);
 if (!validKey(d)) return json({ success: false, error: "Document object key requires administrator review" }, 409);
 if (operation === "archive" || operation === "restore") {
  if (!hasPermission(s, "records.archive")) return json({ success: false, error: "Archive permission required" }, 403);
  if (d.purge_state !== "active") return json({ success: false, error: "Document is being purged; it cannot be restored" }, 409);
  const archive = operation === "archive";
  if (archive === Boolean(d.archived_at)) return json({ success: false, error: "Archive state already matches the request" }, 409);
  // D1 batch is a single rollback-capable transaction. The audit must never
  // be written separately from the archive state change: a failed audit must
  // leave the document unchanged, and a stale/no-op request must not be logged.
  let changed = false;
  try {
   const rs = await env.DB.batch([
    env.DB.prepare(
     archive
      ? "UPDATE hrm_staff_documents SET archived_at=datetime('now') WHERE id=? AND archived_at IS NULL AND purge_state='active' AND r2_key=? AND sha256=?"
      : "UPDATE hrm_staff_documents SET archived_at=NULL WHERE id=? AND archived_at IS NOT NULL AND purge_state='active' AND r2_key=? AND sha256=?"
    ).bind(id, d.r2_key, d.sha256),
    // changes() reads the immediately preceding UPDATE on the same SQLite
    // connection, so a concurrent/stale no-op cannot create a phantom audit.
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,'hrm','staff_document',?,? WHERE changes()=1")
     .bind(s.staffId, archive ? "record.archive" : "record.restore", String(id),
      JSON.stringify({document_type: d.document_type}))
   ]);
   changed = Number(rs[0]?.meta?.changes || 0) === 1 &&
    Number(rs[1]?.meta?.changes || 0) === 1;
  } catch {
   return json({ success: false, error: "Archive and audit transaction failed; no document status change was committed" }, 503);
  }
  if (!changed) return json({ success: false, error: "Document changed; refresh before proceeding" }, 409);
  return json({ success: true, message: archive ? "Document archived (recoverable)" : "Document restored" });
 }
 if (operation === "begin") {
  if (!d.archived_at) return json({ success: false, error: "Archive before permanent deletion" }, 409);
  if (!ALLOWED_PURGE_TYPES.has(d.document_type))
   return json({ success: false, error: "This document category is retention-locked; no permanent delete adapter is enabled" }, 423);
  if (!env.CUSTOMER_DOCUMENTS) return json({ success: false, error: "Private R2 bucket unavailable" }, 503);
  if (d.purge_state === "purging") {
   const old = await env.DB.prepare("SELECT id FROM erp_permanent_delete_challenges WHERE id=? AND expires_at>datetime('now') AND consumed_at IS NULL")
    .bind(d.purge_challenge_id).first();
   if (old) return json({ success: false, error: "Existing deletion operation still active" }, 409);
  } else {
   const object = await env.CUSTOMER_DOCUMENTS.head(d.r2_key);
   if (!object) return json({ success: false, error: "Source file missing: reconcile storage before purging metadata" }, 409);
  }
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 10 || reason.length > 500) return json({ success: false, error: "Provide an explanation of 10–500 characters" }, 400);
  const quota = await env.DB.prepare("SELECT COUNT(*) AS n FROM erp_permanent_delete_challenges WHERE actor_staff_id=? AND created_at>datetime('now','-1 hour')")
   .bind(s.staffId).first<{ n: number }>();
  if (Number(quota?.n || 0) >= 10) return json({ success: false, error: "Hourly deletion challenge limit reached" }, 429);
  const challengeId = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO erp_permanent_delete_challenges(id,actor_staff_id,entity_type,entity_id,snapshot_hash,reason,expires_at) VALUES(?,?,'hrm_staff_document',?,?,?,datetime('now','+15 minutes'))")
   .bind(challengeId, s.staffId, id, await docSnapshot(d), reason).run();
  return json({ success: true, challenge_id: challengeId, stage: 0,
   message: "Warning 1/4: Review file and dependent references. The remaining warnings require separate requests.",
   expires_in_seconds: 900 });
 }
 const challengeId = typeof body.challenge_id === "string" && /^[0-9a-f-]{36}$/i.test(body.challenge_id) ? body.challenge_id : "";
 if (!challengeId) return json({ success: false, error: "Deletion challenge required" }, 400);
 const ch = await challengeById(env.DB, challengeId, s.staffId);
 if (!ch || ch.entity_id !== id) return json({ success: false, error: "Challenge missing, consumed, or expired" }, 409);
 if (!d.archived_at || !ALLOWED_PURGE_TYPES.has(d.document_type) || ch.snapshot_hash !== await docSnapshot(d))
  return json({ success: false, error: "Record changed or is no longer eligible; restart confirmation" }, 409);
 if (operation === "advance") {
  if (ch.stage < 0 || ch.stage >= ACKS.length) return json({ success: false, error: "Final confirmation required" }, 409);
  if (body.acknowledgement !== ACKS[ch.stage])
   return json({ success: false, error: "A separate, explicit warning acknowledgement is required" }, 400);
  const r = await env.DB.prepare("UPDATE erp_permanent_delete_challenges SET stage=stage+1 WHERE id=? AND actor_staff_id=? AND stage=? AND consumed_at IS NULL AND expires_at>datetime('now')")
   .bind(ch.id, s.staffId, ch.stage).run();
  if (Number(r.meta.changes || 0) !== 1) return json({ success: false, error: "Confirmation changed; restart" }, 409);
  return json({ success: true, stage: ch.stage + 1, message: "Warning acknowledged; continue only after reading the next warning" });
 }
 if (operation !== "commit") return json({ success: false, error: "Unsupported operation" }, 400);
 if (ch.stage !== 3 || ch.failed_password_attempts >= 3)
  return json({ success: false, error: "All three warnings must be acknowledged; retry with a new challenge" }, 403);
 if (body.typed_confirmation !== "DELETE DOCUMENT " + id)
  return json({ success: false, error: "Type DELETE DOCUMENT " + id + " to confirm the fourth warning" }, 400);
 const password = typeof body.password === "string" ? body.password : "";
 if (!password || password.length > 256) return json({ success: false, error: "Administrator password required" }, 400);
 // Reserve each password attempt atomically BEFORE computing PBKDF2. The challenge
 // can handle at most 3 attempts even when many final requests arrive concurrently.
 const reservation = await env.DB.prepare(
  "UPDATE erp_permanent_delete_challenges SET failed_password_attempts=failed_password_attempts+1 WHERE id=? AND actor_staff_id=? AND entity_id=? AND stage=3 AND consumed_at IS NULL AND expires_at>datetime('now') AND failed_password_attempts<3"
 ).bind(ch.id, s.staffId, id).run();
 if (Number(reservation.meta.changes || 0) !== 1)
  return json({ success: false, error: "Deletion confirmation expired or password attempt limit reached" }, 429);
 const credentials = await env.DB.prepare("SELECT password_hash,password_salt,iterations FROM staff_auth WHERE staff_id=?")
  .bind(s.staffId).first<{password_hash:string;password_salt:string;iterations:number}>();
 const verified = !!credentials && await verifyPassword(password, credentials.password_hash, credentials.password_salt, credentials.iterations);
 if (!verified) return json({ success: false, error: "Password verification failed" }, 403);
 if (!env.CUSTOMER_DOCUMENTS) return json({ success: false, error: "Private R2 bucket unavailable" }, 503);
 const current = await docById(env.DB, id);
 if (!current || ch.snapshot_hash !== await docSnapshot(current))
  return json({ success: false, error: "Document changed during confirmation" }, 409);
 // Acquiring a single-row purge lease prevents concurrent challenges executing on one file.
 // An expired lease can be reclaimed, but only through a NEW four-warning reauthentication.
 const guarded = await env.DB.prepare(`UPDATE hrm_staff_documents
 SET purge_state='purging',purge_challenge_id=?,purge_started_at=datetime('now')
 WHERE id=? AND archived_at=? AND sha256=? AND r2_key=? AND
 ( (purge_state='active' AND purge_challenge_id IS NULL)
   OR (purge_state='purging' AND purge_challenge_id=?)
   OR (purge_state='purging' AND EXISTS (
       SELECT 1 FROM erp_permanent_delete_challenges previous
       WHERE previous.id=hrm_staff_documents.purge_challenge_id
       AND (previous.expires_at<=datetime('now') OR previous.consumed_at IS NOT NULL)
   ))
 )`)
  .bind(ch.id, id, current.archived_at, current.sha256, current.r2_key, ch.id).run();
 if (Number(guarded.meta.changes || 0) !== 1)
  return json({ success: false, error: "Another deletion is active or the document changed" }, 409);
 // R2 is not transactional with D1. Leave the archived metadata in a 'purging'
 // state after a storage fault; the same challenge can retry, or a later challenge
 // may recover an expired purge. No download route may serve 'purging' rows.
 try {
  await env.CUSTOMER_DOCUMENTS.delete(current.r2_key);
  if (await env.CUSTOMER_DOCUMENTS.head(current.r2_key))
   return json({ success: false, error: "R2 object remains; purge pending. Retry with valid challenge" }, 503);
 } catch {
  return json({ success: false, error: "R2 purge could not be verified; archived record remains locked for safe retry" }, 503);
 }
 try {
  const rs = await env.DB.batch([
   env.DB.prepare("DELETE FROM hrm_staff_documents WHERE id=? AND archived_at IS NOT NULL AND purge_state='purging' AND purge_challenge_id=? AND sha256=? AND r2_key=?")
    .bind(id, ch.id, current.sha256, current.r2_key),
   env.DB.prepare("UPDATE erp_permanent_delete_challenges SET consumed_at=datetime('now') WHERE id=? AND actor_staff_id=? AND stage=3 AND consumed_at IS NULL AND expires_at>datetime('now')")
    .bind(ch.id, s.staffId)
  ]);
  if (Number(rs[0]?.meta?.changes || 0) !== 1 || Number(rs[1]?.meta?.changes || 0) !== 1)
   return json({ success: false, error: "Metadata purge awaiting reconciliation" }, 409);
 } catch {
  return json({ success: false, error: "R2 was purged; metadata cleanup awaits retry with validated confirmation" }, 503);
 }
 return json({ success: true, message: "Selected archived HR document and its current private R2 object permanently deleted; database audit retained. Historical backups may persist under retention policy." });
}

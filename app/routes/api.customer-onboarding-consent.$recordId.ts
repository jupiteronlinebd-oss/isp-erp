import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

// Private, read-only access to an append-only signed onboarding record.
export async function loader({ context, params, request }: LoaderFunctionArgs) {
  if (request.method !== "GET") throw new Response("Method not allowed", { status: 405 });
  const recordId = Number(params.recordId);
  if (!Number.isSafeInteger(recordId) || recordId <= 0) throw new Response("Record not found", { status: 404 });
  const env = context.cloudflare.env as Env & AuthEnv & { CUSTOMER_DOCUMENTS?: R2Bucket };
  const actor = await getStaffSession(env, request);
  if (!actor) throw new Response("Authentication required", { status: 401 });
  if (!hasPermission(actor, "customers.nid.view")) throw new Response("KYC view permission required", { status: 403 });

  let record: { id: number; customer_id: number; signature_object_key: string; signature_content_type: string } | null;
  try {
    record = await env.DB.prepare("SELECT id,customer_id,signature_object_key,signature_content_type FROM customer_onboarding_consents WHERE id=?")
      .bind(recordId).first<{ id: number; customer_id: number; signature_object_key: string; signature_content_type: string }>();
  } catch {
    throw new Response("Onboarding consent storage is not installed", { status: 503 });
  }
  if (!record || record.signature_content_type !== "image/webp" || !record.signature_object_key.startsWith("customers/consent/")) {
    throw new Response("Signature not found", { status: 404 });
  }
  if (!env.CUSTOMER_DOCUMENTS) throw new Response("Private document storage unavailable", { status: 503 });
  const object = await env.CUSTOMER_DOCUMENTS.get(record.signature_object_key);
  if (!object) throw new Response("Signature not found in private storage", { status: 404 });

  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
    .bind(actor.staffId, "customer.kyc.consent.signature.view", "customers", "customer", String(record.customer_id),
      JSON.stringify({ consent_id: record.id })).run();

  return new Response(object.body, {
    headers: {
      "Content-Type": "image/webp",
      "Content-Disposition": "inline; filename=\"customer-consent-signature-" + record.id + ".webp\"",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer"
    }
  });
}

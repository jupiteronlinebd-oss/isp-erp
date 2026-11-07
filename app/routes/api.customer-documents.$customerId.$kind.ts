import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({ context, params, request }: LoaderFunctionArgs) {
  const customerId = Number(params.customerId);
  const kind = params.kind;
  if (!Number.isSafeInteger(customerId) || customerId <= 0 || !["photo", "nid"].includes(String(kind))) {
    throw new Response("Document not found", { status: 404 });
  }
  const authEnv = context.cloudflare.env as AuthEnv;
  if (kind === "nid") {
    const staff = await getStaffSession(authEnv, request);
    if (!staff || !hasPermission(staff, "customers.nid.view")) throw new Response("Forbidden", { status: 403 });
    await authEnv.DB.prepare("INSERT INTO customer_nid_staff_access_logs(customer_id,staff_id,access_type) VALUES(?,?,'staff_document')").bind(customerId,staff.staffId).run();
  }
  const env = context.cloudflare.env as Env & { CUSTOMER_DOCUMENTS?: R2Bucket };
  if (!env.CUSTOMER_DOCUMENTS) throw new Response("Document storage is not configured", { status: 503 });
  const column = kind === "photo" ? "customer_photo_key" : "nid_photo_key";
  const row = await env.DB.prepare("SELECT " + column + " AS object_key FROM customers WHERE id=?").bind(customerId).first<{ object_key: string | null }>();
  if (!row?.object_key || !row.object_key.startsWith("customers/")) throw new Response("Document not found", { status: 404 });
  const object = await env.CUSTOMER_DOCUMENTS.get(row.object_key);
  if (!object) throw new Response("Document not found", { status: 404 });
  const headers = new Headers();
  headers.set("Content-Type", object.httpMetadata?.contentType || "application/octet-stream");
  headers.set("Content-Disposition", "inline; filename=\"" + (kind === "photo" ? "customer-photo" : "nid-photo") + "\"");
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(object.body, { headers });
}
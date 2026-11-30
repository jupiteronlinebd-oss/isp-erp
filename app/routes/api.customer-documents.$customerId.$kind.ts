import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { CONTACT_CARD_ID, getSavedContactCard, getLatestNidBackDocument } from "../lib/customer-documents.server";

export async function loader({ context, params, request }: LoaderFunctionArgs) {
  if (!["GET", "HEAD"].includes(request.method)) throw new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  const customerId = Number(params.customerId);
  const kind = String(params.kind);
  const cardId=kind==="contact-card"?new URL(request.url).searchParams.get("card")??"":null;
  if (!Number.isSafeInteger(customerId) || customerId <= 0 || (!["photo", "nid", "nid-back", "registration", "contact-card"].includes(kind) || (cardId!==null&&!CONTACT_CARD_ID.test(cardId)))) {
    throw new Response("Document not found", { status: 404 });
  }
  const env = context.cloudflare.env as Env & AuthEnv & { CUSTOMER_DOCUMENTS?: R2Bucket };
  const staff = await getStaffSession(env, request);
  if (!staff) throw new Response("Authentication required", { status: 401 });
  if (!hasPermission(staff, "customers.view")) throw new Response("Customer view permission required", { status: 403 });
  const sensitive = kind !== "photo";
  if (sensitive && !hasPermission(staff, "customers.nid.view")) throw new Response("NID view permission required", { status: 403 });
  const admin = staff.role === "admin" || staff.role === "super_admin";
  const columns: Record<string, string> = {
    photo: "customer_photo_key",
    nid: "nid_photo_key",
    registration: "registration_form_photo_key",
  };
  // Scope the customer before looking up a history pointer, writing an audit,
  // or fetching any private R2 bytes. The column is from this fixed allowlist.
  const selected = kind === "nid-back" || cardId!==null ? "c.id" : "c." + columns[kind] + " AS object_key";
  const query = env.DB.prepare("SELECT " + selected + " FROM customers c WHERE c.id=?" + (cardId!==null?" AND c.archived_at IS NULL":"") + (admin ? "" : " AND " + STAFF_CUSTOMER_SCOPE_SQL));
  const row = await (admin ? query.bind(customerId) : query.bind(customerId, staff.staffId)).first<{ id?: number; object_key?: string | null }>();
  if (!row) throw new Response("Document not found", { status: 404 });
  let objectKey = row.object_key;
  if (kind === "nid-back") {
    try { objectKey = (await getLatestNidBackDocument(env.DB, customerId))?.object_key; }
    catch { throw new Response("NID back document history is unavailable", { status: 503 }); }
  }
  if(cardId!==null){
    try{objectKey=(await getSavedContactCard(env.DB,customerId,cardId))?.object_key;}
    catch{throw new Response("Contact card storage unavailable",{status:503});}
    if(objectKey!=="customers/contact-cards/"+cardId+".webp")throw new Response("Document not found",{status:404});
  }
  if (!objectKey || !objectKey.startsWith("customers/")) throw new Response("Document not found", { status: 404 });
  if (!env.CUSTOMER_DOCUMENTS) throw new Response("Document storage is not configured", { status: 503 });
  if (sensitive) {
    // If auditing is unavailable, do not read or reveal the sensitive object.
    try {
      const audit=cardId!==null
        ?await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'customer.contact_card.view','customers','customer',?,?)").bind(staff.staffId,String(customerId),JSON.stringify({card_id:cardId})).run()
        :await env.DB.prepare("INSERT INTO customer_nid_staff_access_logs(customer_id,staff_id,access_type) VALUES(?,?,'staff_document')").bind(customerId,staff.staffId).run();
      if (!audit.success) throw new Error("Document access was not audited.");
    } catch { throw new Response("Document access audit is unavailable", { status: 503 }); }
  }
  const object = await env.CUSTOMER_DOCUMENTS.get(objectKey);
  if (!object) throw new Response("Document not found", { status: 404 });
  const headers = new Headers();
  headers.set("Content-Type", object.httpMetadata?.contentType || "application/octet-stream");
  const filenames: Record<string, string> = { photo: "customer-photo", nid: "nid-photo", "nid-back": "nid-back-photo", registration: "registration-form", "contact-card":"contact-card.webp" };
  headers.set("Content-Disposition", "inline; filename=\"" + filenames[kind] + "\"");
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(request.method === "HEAD" ? null : object.body, { headers });
}


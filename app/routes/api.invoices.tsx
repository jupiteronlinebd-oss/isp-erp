import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getInvoices } from "../lib/db";
import { sendSms } from "../lib/sms";
import { sendInvoiceEmail } from "../lib/email";
import {captureFields,fieldWrites} from "../lib/ui-fields.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";

/**
 * Permission-checked invoice list/create API.
 * Payment confirmation remains separate and disabled until provider verification
 * and reconciliation are implemented.
 */
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session || !hasPermission(session, "billing.view")) return Response.json({ success: false, message: "Billing view permission required" }, { status: session ? 403 : 401 });
  const customerParam = new URL(request.url).searchParams.get("receive_customer_id");
  if (customerParam !== null) {
    if (!hasPermission(session, "payments.create")) return Response.json({ success: false, error: "Receive Bill permission required." }, { status: 403, headers: { "Cache-Control": "no-store" } });
    const customerId = Number(customerParam);
    if (!/^[1-9][0-9]*$/.test(customerParam) || !Number.isSafeInteger(customerId)) return Response.json({ success: false, error: "Invalid customer." }, { status: 400, headers: { "Cache-Control": "no-store" } });
    const admin = session.role === "admin" || session.role === "super_admin";
    const scope = admin ? "1=1" : STAFF_CUSTOMER_SCOPE_SQL;
    const rows = await env.DB.prepare(`
      SELECT i.id, i.invoice_number, i.customer_id, c.client_code, i.status,
        MAX(0, ROUND((i.amount-COALESCE((SELECT SUM(p.amount+p.discount_amount)
          FROM payments p WHERE p.invoice_id=i.id AND p.payment_status IN ('completed','pending')),0))*100)) AS remaining_paisa
      FROM invoices i JOIN customers c ON c.id=i.customer_id
      WHERE c.id=? AND c.archived_at IS NULL AND i.archived_at IS NULL AND i.status <> 'cancelled' AND ${scope}
      ORDER BY i.created_at DESC, i.id DESC LIMIT 50
    `).bind(customerId, ...(admin ? [] : [session.staffId])).all();
    if (!rows.success) return Response.json({success:false,error:"Invoice choices temporarily unavailable."}, {status:503,headers:{"Cache-Control":"no-store"}});
    return Response.json({success:true,data:rows.results || []}, {headers:{"Cache-Control":"no-store"}});
  }
  const data = await getInvoices(env.DB, session);
  return Response.json(
    { success: true, data },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") {
    return Response.json({ success: false, message: "Method not allowed" }, { status: 405 });
  }
  if (!isSameOrigin(request)) return Response.json({ success: false, message: "Invalid request origin" }, { status: 403 });
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({ success: false, message: "Authentication required" }, { status: 401 });
  if (!hasPermission(session, "billing.create_invoice")) return Response.json({ success: false, message: "Invoice creation permission required" }, { status: 403 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, message: "JSON request body required" }, { status: 415 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ success: false, message: "Malformed JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ success: false, message: "Invalid request body" }, { status: 400 });
  }

  const input = body as Record<string, unknown>;
  const customerId = Number(input.customer_id);
  const amount = Number(input.amount);
  const packageId = input.package_id == null || input.package_id === "" ? null : Number(input.package_id);
  const dueDate = typeof input.due_date === "string" ? input.due_date.trim() : "";
  const notes = typeof input.notes === "string" ? input.notes.trim().slice(0, 1000) : null;

  if (!Number.isSafeInteger(customerId) || customerId <= 0) {
    return Response.json({ success: false, message: "Valid customer is required" }, { status: 400 });
  }
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
    return Response.json({ success: false, message: "Invalid invoice amount" }, { status: 400 });
  }
  if (packageId !== null && (!Number.isSafeInteger(packageId) || packageId <= 0)) {
    return Response.json({ success: false, message: "Invalid package" }, { status: 400 });
  }
  if (dueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) ||
    !Number.isFinite(Date.parse(`${dueDate}T00:00:00.000Z`)) ||
    new Date(`${dueDate}T00:00:00.000Z`).toISOString().slice(0, 10) !== dueDate)) {
    return Response.json({ success: false, message: "Due date must use YYYY-MM-DD" }, { status: 400 });
  }

  const adminScope = session.role === "admin" || session.role === "super_admin";
  const scopeSql = adminScope ? "" : " AND " + STAFF_CUSTOMER_SCOPE_SQL;
  const scopeArgs = adminScope ? [] : [session.staffId];
  const customer = await env.DB.prepare("SELECT c.id,c.name,c.phone,c.email,c.status,c.archived_at FROM customers c WHERE c.id = ?" + scopeSql)
    .bind(customerId, ...scopeArgs).first<{id:number;name:string;phone:string;email:string|null;status:string;archived_at:string|null}>();
  if (!customer) {
    return Response.json({ success: false, message: "Customer not found" }, { status: 404 });
  }
  // Lifecycle status controls new invoice eligibility. Internet ON/OFF remains independent.
  if (customer.archived_at || String(customer.status || "").trim().toLowerCase() !== "active") {
    return Response.json({ success: false, message: "Inactive or archived customers cannot receive new invoices; reactivate the customer first" }, { status: 409 });
  }
  if (packageId !== null) {
    const pkg = await env.DB.prepare(adminScope ? "SELECT id FROM packages WHERE id = ?" : `
      SELECT p.id FROM packages p JOIN erp_mikrotik_routers r ON r.id=p.mikrotik_router_id AND r.is_active=1
      WHERE p.id=? AND p.is_active=1 AND EXISTS(SELECT 1 FROM staff_branch_scopes sc
        WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))
    `).bind(packageId, ...scopeArgs).first();
    if (!pkg) return Response.json({ success: false, message: "Package not found" }, { status: 404 });
  }

  let extra;try{extra=await captureFields(env.DB,"billing",input.custom_fields);}catch(e){return Response.json({success:false,message:(e as Error).message},{status:400});}
  const invoiceNumber = `JBD-${new Date().getFullYear()}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  // Recheck lifecycle inside the transaction to close the preflight race.
  // Invoice and audit commit together; existing invoice/payment history is untouched.
  const auditDetails = JSON.stringify({
    source: "manual", customer_id: customerId, invoice_number: invoiceNumber,
    amount, package_id: packageId, due_date: dueDate || null
  });
  let result: D1Result;
  try {
    const statements = await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO invoices (invoice_number, customer_id, package_id, amount, status, due_date, notes)
        SELECT ?, c.id, ?, ?, 'unpaid', ?, ?
        FROM customers c
        WHERE c.id=? AND c.archived_at IS NULL AND lower(trim(c.status))='active' ${scopeSql}
      `).bind(invoiceNumber, packageId, amount, dueDate || null, notes || null, customerId, ...scopeArgs),
      ...fieldWrites(env.DB,"billing",session.staffId,extra),
      env.DB.prepare(`
        INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
        SELECT ?, 'invoice.manual.create', 'billing', 'invoice', CAST(i.id AS TEXT), ?
        FROM invoices i WHERE i.invoice_number=?
      `).bind(session.staffId, auditDetails, invoiceNumber)
    ]);
    result = statements[0];
    if (Number(result.meta?.changes || 0) !== 1 || Number(statements.at(-1)?.meta?.changes || 0) !== 1) {
      return Response.json({ success: false, message: "Customer became inactive or invoice was not created; refresh and retry" }, { status: 409 });
    }
  } catch (error) {
    console.error("Manual invoice transaction failed", error);
    return Response.json({ success: false, message: "Invoice and audit could not be saved; no invoice was issued" }, { status: 503 });
  }
  const invoiceId = Number(result.meta?.last_row_id || 0);
  // The invoice and audit are already committed. A failure issuing the private
  // view token must not report creation as failed or encourage a duplicate retry.
  // Never send an email/SMS with a missing or unpersisted access token.
  let invoiceUrl: string | null = null;
  try {
    if (!Number.isSafeInteger(invoiceId) || invoiceId <= 0) throw new Error("Invoice ID unavailable");
    const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
    const accessToken = Array.from(tokenBytes, b => b.toString(16).padStart(2, "0")).join("");
    const tokenDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(accessToken));
    const tokenHash = Array.from(new Uint8Array(tokenDigest), b => b.toString(16).padStart(2, "0")).join("");
    const updated = await env.DB.prepare("UPDATE invoices SET access_token_hash=?, access_expires_at=datetime('now','+90 days') WHERE id=?")
      .bind(tokenHash, invoiceId).run();
    if (Number(updated.meta?.changes || 0) !== 1) throw new Error("Invoice link was not saved");
    invoiceUrl = new URL("/invoice/view/" + accessToken, request.url).toString();
  } catch {
    console.error("Manual invoice link unavailable after commit", { invoiceId });
  }
  const smsMessage = invoiceUrl
    ? `JupiterBD: Invoice ${invoiceNumber} for BDT ${amount.toFixed(2)} is generated. Due: ${dueDate || "Please check invoice"}. View/download: ${invoiceUrl}`
    : "";
  // Invoice creation has already committed. Notification/provider failures must
  // not turn the successful creation into a 500 (and prompt duplicate retries).
  const recordNotification = async (channel: string, recipient: string, status: string, detail: string | null) => {
    try {
      await env.DB.prepare("INSERT INTO invoice_notifications(invoice_id,channel,recipient,status,detail) VALUES(?,?,?,?,?)")
        .bind(invoiceId, channel, recipient, status, detail).run();
    } catch {
      console.error("Invoice notification audit persistence failed", { invoiceId, channel });
    }
  };
  let smsResult: {success:boolean;error?:string} = {success:false,error:"Customer phone missing"};
  if (!invoiceUrl) smsResult = {success:false,error:"Invoice link unavailable; SMS not sent"};
  if (customer.phone && invoiceUrl) {
    try { smsResult = await sendSms(env.DB, customer.phone, smsMessage); }
    catch { smsResult = {success:false,error:"SMS delivery unavailable"}; }
  }
  await recordNotification("sms", customer.phone || "missing",
    smsResult.success ? "sent" : (smsResult.error === "SMS gateway not configured" ? "not_configured" : "failed"),
    smsResult.error || null);
  let emailResult: {success:boolean;error?:string} = {success:false,error:"Customer email missing"};
  if (!invoiceUrl) emailResult = {success:false,error:"Invoice link unavailable; email not sent"};
  if (customer.email && invoiceUrl) {
    try {
      emailResult = await sendInvoiceEmail(env as Env & { RESEND_API_KEY?: string; INVOICE_FROM_EMAIL?: string; INVOICE_FROM_NAME?: string }, {
        to: customer.email, customerName: customer.name, invoiceNumber, amount,
        dueDate: dueDate || null, invoiceUrl
      });
    } catch { emailResult = {success:false,error:"Email delivery unavailable"}; }
  }
  await recordNotification("email", customer.email || "missing",
    emailResult.success ? "sent" : (emailResult.error?.startsWith("Email provider not configured") ? "not_configured" : "failed"),
    emailResult.error || null);

  return Response.json(
    { success: true, message: "Invoice created", invoice_number: invoiceNumber, invoice_url: invoiceUrl, invoice_link_ready: !!invoiceUrl, sms_sent: smsResult.success, email_sent: emailResult.success, email_status: emailResult.success ? "sent" : (emailResult.error?.startsWith("Email provider not configured") ? "not_configured" : "failed"), meta: result.meta },
    { status: 201, headers: { "Cache-Control": "no-store" } }
  );
}

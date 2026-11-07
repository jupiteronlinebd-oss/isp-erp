import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getInvoices } from "../lib/db";
import { sendSms } from "../lib/sms";

/**
 * Admin-only invoice list/create API.
 * Payment confirmation remains separate and disabled until provider verification
 * and reconciliation are implemented.
 */
export async function loader({ context }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const data = await getInvoices(env.DB);
  return Response.json(
    { success: true, data },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") {
    return Response.json({ success: false, message: "Method not allowed" }, { status: 405 });
  }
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
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return Response.json({ success: false, message: "Due date must use YYYY-MM-DD" }, { status: 400 });
  }

  const env = context.cloudflare.env as Env;
  const customer = await env.DB.prepare("SELECT id,name,phone,email FROM customers WHERE id = ?")
    .bind(customerId).first<{id:number;name:string;phone:string;email:string|null}>();
  if (!customer) {
    return Response.json({ success: false, message: "Customer not found" }, { status: 404 });
  }
  if (packageId !== null) {
    const pkg = await env.DB.prepare("SELECT id FROM packages WHERE id = ?")
      .bind(packageId).first();
    if (!pkg) return Response.json({ success: false, message: "Package not found" }, { status: 404 });
  }

  const invoiceNumber = `JBD-${new Date().getFullYear()}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const result = await env.DB.prepare(`
    INSERT INTO invoices (invoice_number, customer_id, package_id, amount, status, due_date, notes)
    VALUES (?, ?, ?, ?, 'unpaid', ?, ?)
  `).bind(invoiceNumber, customerId, packageId, amount, dueDate || null, notes || null).run();

  const invoiceId = Number(result.meta?.last_row_id || 0);
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const accessToken = Array.from(tokenBytes, b => b.toString(16).padStart(2, "0")).join("");
  const tokenDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(accessToken));
  const tokenHash = Array.from(new Uint8Array(tokenDigest), b => b.toString(16).padStart(2, "0")).join("");
  await env.DB.prepare("UPDATE invoices SET access_token_hash=?, access_expires_at=datetime('now','+90 days') WHERE id=?")
    .bind(tokenHash, invoiceId).run();

  const invoiceUrl = new URL("/invoice/view/" + accessToken, request.url).toString();
  const smsMessage = `JupiterBD: Invoice ${invoiceNumber} for BDT ${amount.toFixed(2)} is generated. Due: ${dueDate || "Please check invoice"}. View/download: ${invoiceUrl}`;
  const smsResult = customer.phone ? await sendSms(env.DB, customer.phone, smsMessage) : {success:false,error:"Customer phone missing"};
  await env.DB.prepare("INSERT INTO invoice_notifications(invoice_id,channel,recipient,status,detail) VALUES(?,?,?,?,?)")
    .bind(invoiceId,"sms",customer.phone||"missing",smsResult.success?"sent":(smsResult.error==="SMS gateway not configured"?"not_configured":"failed"),smsResult.error||null).run();
  if(customer.email) {
    await env.DB.prepare("INSERT INTO invoice_notifications(invoice_id,channel,recipient,status,detail) VALUES(?,?,?,?,?)")
      .bind(invoiceId,"email",customer.email,"not_configured","Email provider is not configured; invoice email was not sent.").run();
  }

  return Response.json(
    { success: true, message: "Invoice created", invoice_number: invoiceNumber, invoice_url: invoiceUrl, sms_sent: smsResult.success, email_status: customer.email ? "not_configured" : "no_customer_email", meta: result.meta },
    { status: 201, headers: { "Cache-Control": "no-store" } }
  );
}

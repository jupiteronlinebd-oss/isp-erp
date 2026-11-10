import { calculateDiscountPaisa } from "../lib/billing-discount";
import { isValidBillingDate } from "../lib/billing-calendar";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getInvoices } from "../lib/db";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { sendSms } from "../lib/sms";
import { sendInvoiceEmail } from "../lib/email";

/**
 * Admin-only invoice list/create API.
 * Payment confirmation remains separate and disabled until provider verification
 * and reconciliation are implemented.
 */
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  const staff = await getStaffSession(env, request);
  if (!staff || !hasPermission(staff, "invoices.view")) return Response.json({success:false,message:"Invoice view permission required"},{status:403});
  const data = await getInvoices(env.DB);
  return Response.json(
    { success: true, data },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  const staff = await getStaffSession(env, request);
  if (!staff || !hasPermission(staff, "invoices.create")) return Response.json({success:false,message:"Invoice creation permission required"},{status:403});
  if (!isSameOrigin(request)) return Response.json({success:false,message:"Same-origin request required"},{status:403});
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
  // Reject implicit JS coercions such as true -> 1 or whitespace -> 0.
  const validNumericInput = (value: unknown) =>
    typeof value === "number" || (typeof value === "string" && value.trim() !== "" && /^\d+(?:\.\d+)?$/.test(value.trim()));
  if (!validNumericInput(input.customer_id) || !validNumericInput(input.amount) ||
      (input.package_id != null && input.package_id !== "" && !validNumericInput(input.package_id))) {
    return Response.json({ success: false, message: "Customer, package and amount must be numeric values" }, { status: 400 });
  }
  const customerId = Number(input.customer_id);
  const grossAmount = Number(input.amount);
  const packageId = input.package_id == null || input.package_id === "" ? null : Number(input.package_id);
  const dueDate = typeof input.due_date === "string" ? input.due_date.trim() : "";
  const userNotes = typeof input.notes === "string" ? input.notes.trim().slice(0, 950) : "";
  // Explicitly classify one-off invoices so they never consume a recurring billing period.
  const discountType = input.discount_type == null || input.discount_type === "" ? null : input.discount_type;
  const discountValue = input.discount_value == null || input.discount_value === "" ? 0 : Number(input.discount_value);
  if (discountType !== null && discountType !== "fixed" && discountType !== "percent") {
    return Response.json({success:false,message:"Invalid discount type"},{status:400});
  }
  if ((discountType === null && discountValue !== 0) ||
      (discountType !== null && (!validNumericInput(input.discount_value) || !Number.isFinite(discountValue) || discountValue < 0))) {
    return Response.json({success:false,message:"Invalid discount value"},{status:400});
  }
  if (!Number.isFinite(grossAmount) || grossAmount <= 0 || grossAmount > 100000000 ||
      Math.abs(grossAmount * 100 - Math.round(grossAmount * 100)) > 0.000001) {
    return Response.json({success:false,message:"Invoice amount must be positive and have at most two decimal places"},{status:400});
  }
  let discountPaisa = 0;
  let amount = grossAmount;
  if (discountType !== null) {
    try {
      const value = discountType === "fixed" ? Math.round(discountValue * 100) : discountValue;
      if (discountType === "fixed" && Math.abs(discountValue * 100 - value) > 0.000001) throw new RangeError("Invalid fixed discount precision");
      const result = calculateDiscountPaisa(Math.round(grossAmount * 100), {type:discountType,value}, new Date().toISOString().slice(0,10));
      discountPaisa = result.discountPaisa;
      amount = result.payablePaisa / 100;
    } catch {
      return Response.json({success:false,message:"Invalid discount amount or percentage"},{status:400});
    }
  }
  const discountNote = discountPaisa > 0 ? ` | Discount: ${(discountPaisa/100).toFixed(2)} BDT (${discountType} ${discountValue}) | Gross: ${grossAmount.toFixed(2)} BDT` : "";
  const discountReason = typeof input.discount_reason === "string" ? input.discount_reason.trim() : "";
  if (discountPaisa > 0 && (discountReason.length < 3 || discountReason.length > 200)) {
    return Response.json({success:false,message:"Discount reason (3–200 characters) is required"},{status:400});
  }
  const notes = ("Manual invoice |" + (userNotes ? " " + userNotes : "") +
    (discountPaisa > 0 ? discountNote + " | Reason: " + discountReason : "")).slice(0, 1200);

  if (!Number.isSafeInteger(customerId) || customerId <= 0) {
    return Response.json({ success: false, message: "Valid customer is required" }, { status: 400 });
  }
  if (!Number.isFinite(grossAmount) || grossAmount <= 0 || grossAmount > 100000000 || Math.abs(grossAmount * 100 - Math.round(grossAmount * 100)) > 0.000001 || amount <= 0) {
    return Response.json({ success: false, message: "Invoice amount must be positive and have at most two decimal places" }, { status: 400 });
  }
  if (packageId !== null && (!Number.isSafeInteger(packageId) || packageId <= 0)) {
    return Response.json({ success: false, message: "Invalid package" }, { status: 400 });
  }
  if (dueDate && !isValidBillingDate(dueDate)) {
    return Response.json({ success: false, message: "Due date must use YYYY-MM-DD" }, { status: 400 });
  }

  const customer = await env.DB.prepare("SELECT id,name,phone,email FROM customers WHERE id = ? AND archived_at IS NULL AND lower(status) = 'active'")
    .bind(customerId).first<{id:number;name:string;phone:string;email:string|null}>();
  if (!customer) {
    return Response.json({ success: false, message: "Active customer not found" }, { status: 404 });
  }
  if (packageId !== null) {
    const pkg = await env.DB.prepare("SELECT id FROM packages WHERE id = ?")
      .bind(packageId).first();
    if (!pkg) return Response.json({ success: false, message: "Package not found" }, { status: 404 });
  }

  const invoiceNumber = `JBD-${new Date().getFullYear()}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  // Prepare the secure access token before inserting the invoice, so a failed
  // token operation cannot leave an inaccessible invoice that invites retries.
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const accessToken = Array.from(tokenBytes, b => b.toString(16).padStart(2, "0")).join("");
  const tokenDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(accessToken));
  const tokenHash = Array.from(new Uint8Array(tokenDigest), b => b.toString(16).padStart(2, "0")).join("");
  const result = await env.DB.prepare(`
    INSERT INTO invoices (invoice_number, customer_id, package_id, amount, status, due_date, notes, access_token_hash, access_expires_at)
    VALUES (?, ?, ?, ?, 'unpaid', ?, ?, ?, datetime('now','+90 days'))
  `).bind(invoiceNumber, customerId, packageId, amount, dueDate || null, notes, tokenHash).run();
  const invoiceId = Number(result.meta?.last_row_id || 0);

  const invoiceUrl = new URL("/invoice/view/" + accessToken, request.url).toString();
  const smsMessage = `JupiterBD: Invoice ${invoiceNumber} for BDT ${amount.toFixed(2)} is generated. Due: ${dueDate || "Please check invoice"}. View/download: ${invoiceUrl}`;
  // Delivery is best-effort: a provider outage must not make an already-created
  // invoice look like a failed creation (which could trigger duplicate retries).
  let smsResult: { success: boolean; error?: string } = { success: false, error: "Customer phone missing" };
  try {
    if (customer.phone) smsResult = await sendSms(env.DB, customer.phone, smsMessage);
  } catch (error) {
    smsResult = { success: false, error: "SMS delivery failed" };
    console.error("Invoice SMS delivery failed", invoiceId, error);
  }
  try {
    await env.DB.prepare("INSERT INTO invoice_notifications(invoice_id,channel,recipient,status,detail) VALUES(?,?,?,?,?)")
      .bind(invoiceId,"sms",customer.phone||"missing",smsResult.success?"sent":(smsResult.error==="SMS gateway not configured"?"not_configured":"failed"),smsResult.error||null).run();
  } catch (error) { console.error("Invoice SMS audit insert failed", invoiceId, error); }

  let emailResult: { success: boolean; error?: string } = { success: false, error: "Customer email missing" };
  try {
    if (customer.email) emailResult = await sendInvoiceEmail(env as Env & { RESEND_API_KEY?: string; INVOICE_FROM_EMAIL?: string; INVOICE_FROM_NAME?: string }, {
      to: customer.email, customerName: customer.name, invoiceNumber, amount,
      dueDate: dueDate || null, invoiceUrl
    });
  } catch (error) {
    emailResult = { success: false, error: "Email delivery failed" };
    console.error("Invoice email delivery failed", invoiceId, error);
  }
  try {
    await env.DB.prepare("INSERT INTO invoice_notifications(invoice_id,channel,recipient,status,detail) VALUES(?,?,?,?,?)")
      .bind(invoiceId,"email",customer.email||"missing",emailResult.success?"sent":(emailResult.error?.startsWith("Email provider not configured")?"not_configured":"failed"),emailResult.error||null).run();
  } catch (error) { console.error("Invoice email audit insert failed", invoiceId, error); }

  return Response.json(
    { success: true, message: "Invoice created", invoice_number: invoiceNumber, invoice_url: invoiceUrl, sms_sent: smsResult.success, email_sent: emailResult.success, email_status: emailResult.success ? "sent" : (emailResult.error?.startsWith("Email provider not configured") ? "not_configured" : "failed"), meta: result.meta },
    { status: 201, headers: { "Cache-Control": "no-store" } }
  );
}

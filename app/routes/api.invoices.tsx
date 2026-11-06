import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getInvoices } from "../lib/db";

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
  if (dueDate && !/^\\d{4}-\\d{2}-\\d{2}$/.test(dueDate)) {
    return Response.json({ success: false, message: "Due date must use YYYY-MM-DD" }, { status: 400 });
  }

  const env = context.cloudflare.env as Env;
  const customer = await env.DB.prepare("SELECT id FROM customers WHERE id = ?")
    .bind(customerId).first();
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

  return Response.json(
    { success: true, message: "Invoice created", invoice_number: invoiceNumber, meta: result.meta },
    { status: 201, headers: { "Cache-Control": "no-store" } }
  );
}

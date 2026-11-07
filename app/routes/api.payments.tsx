import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

const PAGE_SIZE = 25;
const METHODS = new Set(["cash", "bank", "bkash", "nagad", "other"]);

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session || !hasPermission(session, "payments.view")) return Response.json({success:false,error:"Payment view permission required"},{status:403});
  const db = env.DB;
  const url = new URL(request.url);
  const rawPage = url.searchParams.get("page") || "1";
  const page = Math.max(1, Number.parseInt(rawPage, 10) || 1);
  const from = (url.searchParams.get("from") || "").slice(0, 10);
  const to = (url.searchParams.get("to") || "").slice(0, 10);
  const method = (url.searchParams.get("method") || "").toLowerCase();
  const q = (url.searchParams.get("q") || "").trim().slice(0, 80);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) { where.push("date(p.payment_date) >= date(?)"); args.push(from); }
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) { where.push("date(p.payment_date) <= date(?)"); args.push(to); }
  if (METHODS.has(method)) { where.push("lower(p.payment_method) = ?"); args.push(method); }
  if (q) {
    where.push("(c.name LIKE ? OR c.phone LIKE ? OR i.invoice_number LIKE ? OR p.reference LIKE ? OR p.transaction_id LIKE ?)");
    args.push(...Array(5).fill("%" + q + "%"));
  }
  const clause = where.length ? "WHERE " + where.join(" AND ") : "";
  const count = await db.prepare(`SELECT COUNT(*) AS total FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id ${clause}`).bind(...args).first<{total:number}>();
  const total = Number(count?.total || 0);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(page, pages);
  const { results } = await db.prepare(`
    SELECT p.id,p.invoice_id,p.customer_id,p.amount,p.payment_method,p.transaction_id,p.reference,
      p.payment_date,p.payment_status,p.notes,c.name AS customer_name,c.phone AS customer_phone,
      i.invoice_number
    FROM payments p
    LEFT JOIN customers c ON c.id=p.customer_id
    LEFT JOIN invoices i ON i.id=p.invoice_id
    ${clause}
    ORDER BY p.payment_date DESC,p.id DESC LIMIT ? OFFSET ?
  `).bind(...args, PAGE_SIZE, (current - 1) * PAGE_SIZE).all();
  const summary = await db.prepare(`
    SELECT COUNT(*) AS transactions, COALESCE(SUM(amount),0) AS collected
    FROM payments WHERE payment_status='completed' AND date(payment_date)=date('now')
  `).first();
  const { results: invoices } = await db.prepare(`
    SELECT i.id,i.invoice_number,i.amount,i.status,c.name AS customer_name,c.phone AS customer_phone,
      COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='completed'),0) AS received
    FROM invoices i JOIN customers c ON c.id=i.customer_id
    WHERE i.status IN ('unpaid','partial','overdue')
    ORDER BY i.due_date ASC,i.id DESC LIMIT 500
  `).all();
  return { payments: results, invoices, summary, total, page: current, pages, from, to, method, q };
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({ success:false,error:"Method not allowed" }, { status:405 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success:false,error:"JSON request body required" }, { status:415 });
  }
  let body: unknown;
  try { body = await request.json(); } catch { return Response.json({success:false,error:"Malformed JSON"},{status:400}); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input = body as Record<string,unknown>;
  const invoiceId = Number(input.invoice_id);
  const amount = Number(input.amount);
  const method = typeof input.payment_method === "string" ? input.payment_method.trim().toLowerCase() : "";
  const reference = typeof input.reference === "string" ? input.reference.trim().slice(0,100) : "";
  const notes = typeof input.notes === "string" ? input.notes.trim().slice(0,500) : "";
  const customerCode = typeof input.customer_code === "string" ? input.customer_code.trim().slice(0,80) : "";
  const payerName = typeof input.payer_name === "string" ? input.payer_name.trim().slice(0,120) : "";
  const payerPhone = typeof input.payer_phone === "string" ? input.payer_phone.trim().slice(0,30) : "";
  if (!customerCode) return Response.json({success:false,error:"Customer Code is required. PPPoE Username is not accepted as a substitute."},{status:400});
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) return Response.json({success:false,error:"Enter a valid payment amount"},{status:400});
  if (!METHODS.has(method)) return Response.json({success:false,error:"Select a valid payment method"},{status:400});
  if (reference && !/^[A-Za-z0-9._/-]{3,100}$/.test(reference)) return Response.json({success:false,error:"Reference must be 3-100 letters, numbers or . _ / -"},{status:400});

  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session || !hasPermission(session, "payments.create")) return Response.json({success:false,error:"Payment entry permission required"},{status:403});
  const db = env.DB;
  const customer = await db.prepare("SELECT id,client_code FROM customers WHERE lower(trim(client_code))=lower(trim(?)) AND archived_at IS NULL LIMIT 1").bind(customerCode)
    .first<{id:number;client_code:string}>();
  if (!customer) {
    if (reference) {
      const exists = await db.prepare("SELECT id FROM payment_reference_registry WHERE normalized_reference=lower(trim(?))").bind(reference).first();
      if (exists) return Response.json({success:false,error:"This transaction reference has already been recorded"},{status:409});
    }
    const receipt = "UNM-"+crypto.randomUUID().slice(0,12).toUpperCase();
    try {
      await db.batch([
        db.prepare("INSERT INTO unmatched_payments(receipt_number,entered_customer_code,payer_name,payer_phone,amount,payment_method,transaction_reference,notes,created_by) VALUES(?,?,?,?,?,?,?,?,?)")
          .bind(receipt,customerCode,payerName||null,payerPhone||null,amount,method,reference||null,notes||null,session.staffId),
        ...(reference?[db.prepare("INSERT INTO payment_reference_registry(normalized_reference,source_type,source_id) VALUES(lower(trim(?)),'unmatched_payment',?)").bind(reference,receipt)]:[]),
        db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
          .bind(session.staffId,"payment.unmatched.created","payments","unmatched_payment",receipt,JSON.stringify({customer_code:customerCode,amount,method,reference,payer_name:payerName,payer_phone:payerPhone}))
      ]);
    } catch(error) {
      const message=error instanceof Error?error.message:"";
      return Response.json({success:false,error:/unique|constraint/i.test(message)?"This transaction reference has already been recorded":"Unmatched payment could not be saved"},{status:/unique|constraint/i.test(message)?409:500});
    }
    return Response.json({success:true,unmatched:true,message:"Customer Code not found. Payment safely saved as Unmatched; no invoice was settled.",receipt_id:receipt,remaining:null},{status:201,headers:{"Cache-Control":"no-store"}});
  }

  if (!Number.isSafeInteger(invoiceId) || invoiceId <= 0) return Response.json({success:false,error:"Select an invoice belonging to the Customer Code"},{status:400});
  const invoice = await db.prepare("SELECT id,customer_id,amount,status FROM invoices WHERE id=? AND archived_at IS NULL").bind(invoiceId)
    .first<{id:number;customer_id:number;amount:number;status:string}>();
  if (!invoice) return Response.json({success:false,error:"Invoice not found"},{status:404});
  if (Number(invoice.customer_id)!==Number(customer.id)) return Response.json({success:false,error:"Selected invoice does not belong to the entered Customer Code"},{status:409});
  if (invoice.status === "cancelled") return Response.json({success:false,error:"Cancelled invoices cannot receive payments"},{status:409});
  if (reference) {
    const exists = await db.prepare("SELECT id FROM payment_reference_registry WHERE normalized_reference=lower(trim(?))").bind(reference).first();
    if (exists) return Response.json({success:false,error:"This transaction reference has already been recorded"},{status:409});
  }
  const paid = await db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE invoice_id=? AND payment_status IN ('completed','pending')").bind(invoiceId).first<{total:number}>();
  const remaining = Math.max(0, Number(invoice.amount) - Number(paid?.total || 0));
  if (amount > remaining + 0.00001) return Response.json({success:false,error:"Payment exceeds outstanding invoice balance",remaining},{status:409});

  const paymentId = crypto.randomUUID();
  try {
    await db.batch([
      db.prepare("INSERT INTO payments (invoice_id,customer_id,amount,payment_method,transaction_id,reference,notes,payment_status,received_by,entered_customer_code,payer_name,payer_phone) VALUES (?,?,?,?,?,?,?,'pending',?,?,?,?)")
        .bind(invoiceId,customer.id,amount,method,paymentId,reference||null,notes||null,session.staffId,customerCode,payerName||null,payerPhone||null),
      ...(reference?[db.prepare("INSERT INTO payment_reference_registry(normalized_reference,source_type,source_id) VALUES(lower(trim(?)),'payment',?)").bind(reference,paymentId)]:[]),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(session.staffId,"payment.created","payments","payment",paymentId,JSON.stringify({customer_id:customer.id,customer_code:customerCode,invoice_id:invoiceId,amount,method,reference,payer_name:payerName,payer_phone:payerPhone}))
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Payment could not be recorded";
    const duplicate = /unique|constraint/i.test(message);
    return Response.json({success:false,error:duplicate ? "This payment reference has already been recorded" : "Payment could not be recorded"},{status:duplicate?409:500});
  }
  return Response.json({success:true,message:"Payment submitted for approval",receipt_id:paymentId,remaining},{status:201,headers:{"Cache-Control":"no-store"}});
}

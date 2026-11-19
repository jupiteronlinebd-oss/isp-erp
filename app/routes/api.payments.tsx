import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getPaymentSettlementScope, adminSession } from "../lib/payment-settlement.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

const PAGE_SIZE = 25;
const METHODS = new Set(["cash", "bank", "bank_transfer", "bkash", "nagad", "rocket", "sslcommerz", "manual_send_money", "other"]);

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
  // Fail closed: customer router and active device binding must agree, and staff scope must match.
  // Unmapped/ambiguous customers are excluded for non-admin staff.
  const scopeSql = `EXISTS (SELECT 1 FROM customers sc
    LEFT JOIN packages sp ON sp.id=sc.package_id
    JOIN erp_mikrotik_routers sr ON sr.id=COALESCE(sc.mikrotik_router_id,sp.mikrotik_router_id,
      (SELECT MIN(nd.router_id) FROM customer_network_devices nd WHERE nd.customer_id=sc.id AND nd.router_id IS NOT NULL AND nd.status!='retired')) AND sr.is_active=1
    JOIN staff_branch_scopes ss ON ss.staff_id=? AND ss.branch_id=sr.branch_id AND (ss.pop_id IS NULL OR ss.pop_id=sr.pop_id)
    WHERE sc.id=p.customer_id AND sc.archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM customer_network_devices nd WHERE nd.customer_id=sc.id AND nd.router_id IS NOT NULL AND nd.status!='retired'
        AND nd.router_id<>sr.id)
      AND (SELECT COUNT(DISTINCT nd.router_id) FROM customer_network_devices nd WHERE nd.customer_id=sc.id AND nd.router_id IS NOT NULL AND nd.status!='retired')<=1)`;
  if (!adminSession(session)) { where.push(scopeSql); args.push(session.staffId); }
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
      p.payment_date,p.payment_status,p.notes,p.discount_amount,p.created_at,
      c.name AS customer_name,c.phone AS customer_phone,i.invoice_number,
      eb.name AS entry_by_name,rb.name AS received_by_name,ab.name AS approved_by_name
    FROM payments p
    LEFT JOIN customers c ON c.id=p.customer_id
    LEFT JOIN invoices i ON i.id=p.invoice_id
    LEFT JOIN staff eb ON eb.id=p.entry_by
    LEFT JOIN staff rb ON rb.id=p.received_by
    LEFT JOIN staff ab ON ab.id=p.approved_by
    ${clause}
    ORDER BY p.payment_date DESC,p.id DESC LIMIT ? OFFSET ?
  `).bind(...args, PAGE_SIZE, (current - 1) * PAGE_SIZE).all();
  const summary = await db.prepare(`
    SELECT COUNT(*) AS transactions, COALESCE(SUM(p.amount),0) AS collected
    FROM payments p WHERE p.payment_status='completed' AND date(p.payment_date)=date('now')
    ${adminSession(session)?"":"AND "+scopeSql}
  `).bind(...(adminSession(session)?[]:[session.staffId])).first();
  const { results: invoices } = await db.prepare(`
    SELECT i.id,i.invoice_number,i.amount,i.status,c.name AS customer_name,c.phone AS customer_phone,
      COALESCE((SELECT SUM(p.amount+p.discount_amount) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status IN ('completed','pending')),0) AS received
    FROM invoices i JOIN customers c ON c.id=i.customer_id
    WHERE i.status IN ('unpaid','partial','overdue')\n    ${adminSession(session)?'':'AND '+scopeSql.replaceAll('p.customer_id','i.customer_id')}
    ORDER BY i.due_date ASC,i.id DESC LIMIT 500
  `).bind(...(adminSession(session)?[]:[session.staffId])).all();
  const {results:staff}=await db.prepare(adminSession(session)?"SELECT id,name FROM staff WHERE is_active=1 ORDER BY name LIMIT 300":"SELECT id,name FROM staff WHERE is_active=1 AND (id=? OR EXISTS(SELECT 1 FROM staff_branch_scopes x JOIN staff_branch_scopes y ON y.branch_id=x.branch_id AND (x.pop_id IS NULL OR y.pop_id IS NULL OR x.pop_id=y.pop_id) WHERE x.staff_id=? AND y.staff_id=staff.id)) ORDER BY name LIMIT 300").bind(...(adminSession(session)?[]:[session.staffId,session.staffId])).all();
  return { payments: results, invoices, staff, summary, total, page: current, pages, from, to, method, q };
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({ success:false,error:"Method not allowed" }, { status:405 });
  if (!isSameOrigin(request)) return Response.json({success:false,error:"Same-origin request required"},{status:403});
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success:false,error:"JSON request body required" }, { status:415 });
  }
  let body: unknown;
  try { body = await request.json(); } catch { return Response.json({success:false,error:"Malformed JSON"},{status:400}); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input = body as Record<string,unknown>;
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({success:false,error:"Staff login required"},{status:401});
  if(input.intent==="update"){
    const paymentId=Number(input.payment_id);
    if(!Number.isSafeInteger(paymentId)||paymentId<=0)return Response.json({success:false,error:"Invalid payment"},{status:400});
    const old=await env.DB.prepare("SELECT id,invoice_id,amount,discount_amount,payment_method,reference,notes,payment_date,received_by,payment_status FROM payments WHERE id=?").bind(paymentId).first<any>();
    if(!old)return Response.json({success:false,error:"Payment not found"},{status:404});
    if(!(await getPaymentSettlementScope(env.DB,Number((await env.DB.prepare("SELECT customer_id FROM payments WHERE id=?").bind(paymentId).first<{customer_id:number}>())?.customer_id),session)).allowed)return Response.json({success:false,error:"Payment outside assigned Branch/POP"},{status:403});
    const updates:Array<[string,unknown,unknown]>=[];
    if(typeof input.notes==="string"&&input.notes.trim().slice(0,500)!==(old.notes||"")){if(!hasPermission(session,"payments.remarks.edit"))return Response.json({success:false,error:"Remarks edit permission required"},{status:403});updates.push(["notes",old.notes||null,input.notes.trim().slice(0,500)||null]);}
    if(input.received_by!==undefined){const next=input.received_by===""||input.received_by===null?null:Number(input.received_by);if(!hasPermission(session,"payments.assign_receiver"))return Response.json({success:false,error:"Receiver edit permission required"},{status:403});if(next!==null&&(!Number.isSafeInteger(next)||next<=0))return Response.json({success:false,error:"Invalid receiver"},{status:400});if(next!==Number(old.received_by))updates.push(["received_by",old.received_by,next]);}
    for(const key of ["amount","discount_amount","payment_method","reference","payment_date"] as const){if(input[key]===undefined)continue;if(old.payment_status!=="pending"&&!(["reference"] as string[]).includes(key))return Response.json({success:false,error:"Only pending payments can have financial details edited"},{status:409});if(!hasPermission(session,"payments.entry.edit"))return Response.json({success:false,error:"Payment edit permission required"},{status:403});let next:unknown=input[key];if(key==="amount"||key==="discount_amount"){next=Number(next);if(!Number.isFinite(next)||Number(next)<0||(key==="amount"&&Number(next)===0))return Response.json({success:false,error:"Invalid payment amount or discount"},{status:400});if(key==="discount_amount"&&Number(next)>0&&!hasPermission(session,"payments.discount.apply"))return Response.json({success:false,error:"Discount permission required"},{status:403});}if(key==="payment_method"){next=String(next).toLowerCase();if(!METHODS.has(String(next)))return Response.json({success:false,error:"Invalid payment method"},{status:400});}if(key==="reference")next=String(next||"").trim().slice(0,100)||null;if(key==="payment_date"){next=String(next);if(!/^\d{4}-\d{2}-\d{2}$/.test(String(next))||Number.isNaN(Date.parse(String(next)+"T00:00:00Z")))return Response.json({success:false,error:"Invalid payment date"},{status:400});const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka"}).format(new Date());if(String(next)<today&&!hasPermission(session,"payments.date.backdate"))return Response.json({success:false,error:"Backdated payments require special permission"},{status:403});}if(String(next??"")!==String(old[key]??""))updates.push([key,old[key]??null,next]);}
    if(!updates.length)return Response.json({success:true,message:"No changes to save"});
    const nextAmount=Number(updates.find(([k])=>k==="amount")?.[2]??old.amount),nextDiscount=Number(updates.find(([k])=>k==="discount_amount")?.[2]??old.discount_amount);
    if(updates.some(([k])=>k==="amount"||k==="discount_amount")){const balance=await env.DB.prepare("SELECT i.amount-COALESCE((SELECT SUM(p.amount+p.discount_amount) FROM payments p WHERE p.invoice_id=i.id AND p.id<>? AND p.payment_status IN ('completed','pending')),0) AS remaining FROM invoices i WHERE i.id=?").bind(paymentId,old.invoice_id).first<{remaining:number}>();if(!balance||nextAmount+nextDiscount>Number(balance.remaining)+0.00001)return Response.json({success:false,error:"Edited payment and discount exceed the invoice balance",remaining:Math.max(0,Number(balance?.remaining||0))},{status:409});}
    const statements=[env.DB.prepare("UPDATE payments SET "+updates.map(([key])=>key+"=?").join(",")+" WHERE id=?").bind(...updates.map(([, ,value])=>value),paymentId),...updates.map(([key,previous,next])=>env.DB.prepare("INSERT INTO payment_change_history(payment_id,field_name,old_value,new_value,changed_by) VALUES(?,?,?,?,?)").bind(paymentId,key,previous===null?null:String(previous),next===null?null:String(next),session.staffId)),env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,?,?,?,?,?,?)").bind(session.staffId,"payment.updated","payments","payment",String(paymentId),JSON.stringify(Object.fromEntries(updates.map(([k,v])=>[k,v]))),JSON.stringify(Object.fromEntries(updates.map(([k,,v])=>[k,v]))))];
    try{await env.DB.batch(statements);return Response.json({success:true,message:"Payment details updated"},{headers:{"Cache-Control":"no-store"}});}catch{return Response.json({success:false,error:"Payment update or audit history could not be saved"},{status:500});}
  }
  const invoiceId = Number(input.invoice_id);
  const amount = Number(input.amount);
  const method = typeof input.payment_method === "string" ? input.payment_method.trim().toLowerCase() : "";
  const reference = typeof input.reference === "string" ? input.reference.trim().slice(0,100) : "";
  const notes = typeof input.notes === "string" ? input.notes.trim().slice(0,500) : "";
  const customerCode = typeof input.customer_code === "string" ? input.customer_code.trim().slice(0,80) : "";
  const payerName = typeof input.payer_name === "string" ? input.payer_name.trim().slice(0,120) : "";
  const payerPhone = typeof input.payer_phone === "string" ? input.payer_phone.trim().slice(0,30) : "";
  const paymentDate=typeof input.payment_date==="string"?input.payment_date.trim():new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka"}).format(new Date());
  const receiverRaw=input.received_by;
  const receiverId=receiverRaw===undefined||receiverRaw===""?null:Number(receiverRaw);
  const discount=Number(input.discount_amount||0);
  if (!customerCode) return Response.json({success:false,error:"Customer Code is required. PPPoE Username is not accepted as a substitute."},{status:400});
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) return Response.json({success:false,error:"Enter a valid payment amount"},{status:400});
  if (!METHODS.has(method)) return Response.json({success:false,error:"Select a valid payment method"},{status:400});
  if(!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)||Number.isNaN(Date.parse(paymentDate+"T00:00:00Z"))||new Date(paymentDate+"T00:00:00Z").toISOString().slice(0,10)!==paymentDate)return Response.json({success:false,error:"Enter a valid payment date"},{status:400});
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka"}).format(new Date());
  if(paymentDate>today)return Response.json({success:false,error:"Future payment dates are not allowed"},{status:400});
  if(paymentDate<today&&!hasPermission(session,"payments.date.backdate"))return Response.json({success:false,error:"Backdated payments require special permission"},{status:403});
  if(!Number.isFinite(discount)||discount<0||discount>100000000)return Response.json({success:false,error:"Enter a valid discount"},{status:400});
  if (reference && !/^[A-Za-z0-9._/-]{3,100}$/.test(reference)) return Response.json({success:false,error:"Reference must be 3-100 letters, numbers or . _ / -"},{status:400});

  if (!hasPermission(session, "payments.create")) return Response.json({success:false,error:"Payment entry permission required"},{status:403});
  const db = env.DB;
  if(receiverId!==null&&(!Number.isSafeInteger(receiverId)||receiverId<=0))return Response.json({success:false,error:"Select a valid receiving staff member"},{status:400});
  if(receiverId!==null&&Number(receiverId)!==session.staffId&&!hasPermission(session,"payments.assign_receiver"))return Response.json({success:false,error:"You do not have permission to assign another receiver"},{status:403});
  if(discount>0&&!hasPermission(session,"payments.discount.apply"))return Response.json({success:false,error:"Discount permission required"},{status:403});
  const customer = await db.prepare("SELECT id,client_code FROM customers WHERE lower(trim(client_code))=lower(trim(?)) AND archived_at IS NULL LIMIT 1").bind(customerCode)
    .first<{id:number;client_code:string}>();
  if (!customer) {
    // Unmatched receipts have no provable branch ownership; reserve them for administrators.
    if (!adminSession(session)) return Response.json({success:false,error:"Unmatched payment requires administrator review"},{status:403});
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

  if (!(await getPaymentSettlementScope(db,customer.id,session)).allowed) return Response.json({success:false,error:"Customer outside assigned Branch/POP"},{status:403});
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
  const paid = await db.prepare("SELECT COALESCE(SUM(amount+discount_amount),0) AS total FROM payments WHERE invoice_id=? AND payment_status IN ('completed','pending')").bind(invoiceId).first<{total:number}>();
  const remaining = Math.max(0, Number(invoice.amount) - Number(paid?.total || 0));
  if (amount+discount > remaining + 0.00001) return Response.json({success:false,error:"Payment and discount exceed outstanding invoice balance",remaining},{status:409});

  const paymentId = crypto.randomUUID();
  try {
    await db.batch([
      db.prepare("INSERT INTO payments (invoice_id,customer_id,amount,discount_amount,payment_method,transaction_id,reference,notes,payment_status,payment_date,entry_by,received_by,entered_customer_code,payer_name,payer_phone) VALUES (?,?,?,?,?,?,?,?,'pending',?,?,?,?,?,?)")
        .bind(invoiceId,customer.id,amount,discount,method,paymentId,reference||null,notes||null,paymentDate,session.staffId,receiverId,customerCode,payerName||null,payerPhone||null),
      ...(reference?[db.prepare("INSERT INTO payment_reference_registry(normalized_reference,source_type,source_id) VALUES(lower(trim(?)),'payment',?)").bind(reference,paymentId)]:[]),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(session.staffId,"payment.created","payments","payment",paymentId,JSON.stringify({customer_id:customer.id,customer_code:customerCode,invoice_id:invoiceId,amount,discount_amount:discount,method,reference,payment_date:paymentDate,entry_by:session.staffId,received_by:receiverId,payer_name:payerName,payer_phone:payerPhone}))
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Payment could not be recorded";
    const duplicate = /unique|constraint/i.test(message);
    return Response.json({success:false,error:duplicate ? "This payment reference has already been recorded" : "Payment could not be recorded"},{status:duplicate?409:500});
  }
  return Response.json({success:true,message:"Payment submitted for approval",receipt_id:paymentId,remaining},{status:201,headers:{"Cache-Control":"no-store"}});
}

import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

const PAGE_SIZE = 25;
const METHODS = new Set(["cash", "bank", "bkash", "nagad", "other"]);

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.view")) return Response.json({success:false,error:"Payment view permission required"},{status:403});
  const url=new URL(request.url);
  const page=Math.max(1,Number.parseInt(url.searchParams.get("page")||"1",10)||1);
  const from=(url.searchParams.get("from")||"").slice(0,10);
  const to=(url.searchParams.get("to")||"").slice(0,10);
  const method=(url.searchParams.get("method")||"").toLowerCase();
  const q=(url.searchParams.get("q")||"").trim().slice(0,80);
  const where:string[]=[]; const args:(string|number)[]=[];
  if(from && /^\\d{4}-\\d{2}-\\d{2}$/.test(from)){where.push("date(p.payment_date)>=date(?)");args.push(from);}
  if(to && /^\\d{4}-\\d{2}-\\d{2}$/.test(to)){where.push("date(p.payment_date)<=date(?)");args.push(to);}
  if(METHODS.has(method)){where.push("lower(p.payment_method)=?");args.push(method);}
  if(q){where.push("(c.name LIKE ? OR c.phone LIKE ? OR i.invoice_number LIKE ? OR p.reference LIKE ? OR p.transaction_id LIKE ? OR p.entered_customer_code LIKE ? OR p.payer_name LIKE ? OR p.payer_phone LIKE ?)");args.push(...Array(8).fill("%"+q+"%"));}
  const clause=where.length?"WHERE "+where.join(" AND "):"";
  const count=await env.DB.prepare(`SELECT COUNT(*) total FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id ${clause}`).bind(...args).first<{total:number}>();
  const total=Number(count?.total||0),pages=Math.max(1,Math.ceil(total/PAGE_SIZE)),current=Math.min(page,pages);
  const {results}=await env.DB.prepare(`SELECT p.id,p.invoice_id,p.customer_id,p.amount,p.payment_method,p.transaction_id,p.reference,p.payment_date,p.payment_status,p.notes,p.entered_customer_code,p.payer_name,p.payer_phone,c.name customer_name,c.phone customer_phone,i.invoice_number FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id ${clause} ORDER BY p.payment_date DESC,p.id DESC LIMIT ? OFFSET ?`).bind(...args,PAGE_SIZE,(current-1)*PAGE_SIZE).all();
  const {results:unmatched}=await env.DB.prepare("SELECT u.id,u.receipt_number,u.entered_customer_code,u.payer_name,u.payer_phone,u.amount,u.payment_method,u.reference,u.payment_status,u.created_at,s.name received_by_name FROM unmatched_payments u LEFT JOIN staff s ON s.id=u.received_by ORDER BY u.created_at DESC LIMIT 100").all();
  return Response.json({success:true,payments:results,unmatched,total,page:current,pages},{headers:{"Cache-Control":"no-store"}});
}

export async function action({ context, request }: ActionFunctionArgs) {
  if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) return Response.json({success:false,error:"JSON request body required"},{status:415});
  let body:unknown; try{body=await request.json();}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400});}
  if(!body||typeof body!=="object"||Array.isArray(body))return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input=body as Record<string,unknown>;
  const customerCode=typeof input.customer_code==="string"?input.customer_code.trim().slice(0,80):"";
  const invoiceId=Number(input.invoice_id);
  const amount=Number(input.amount);
  const method=typeof input.payment_method==="string"?input.payment_method.trim().toLowerCase():"";
  const reference=typeof input.reference==="string"?input.reference.trim().slice(0,100):"";
  const notes=typeof input.notes==="string"?input.notes.trim().slice(0,500):"";
  const payerName=typeof input.payer_name==="string"?input.payer_name.trim().slice(0,120):"";
  const payerPhone=typeof input.payer_phone==="string"?input.payer_phone.trim().slice(0,30):"";
  if(!customerCode)return Response.json({success:false,error:"Customer Code is required"},{status:400});
  if(!Number.isFinite(amount)||amount<=0||amount>100000000)return Response.json({success:false,error:"Enter a valid payment amount"},{status:400});
  if(!METHODS.has(method))return Response.json({success:false,error:"Select a valid payment method"},{status:400});
  if(reference&&!/^[A-Za-z0-9._/-]{3,100}$/.test(reference))return Response.json({success:false,error:"Reference must be 3-100 letters, numbers or . _ / -"},{status:400});
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session||!hasPermission(session,"payments.create"))return Response.json({success:false,error:"Payment entry permission required"},{status:403});
  const db=env.DB;
  const customer=await db.prepare("SELECT id,client_code FROM customers WHERE client_code=? COLLATE NOCASE AND archived_at IS NULL").bind(customerCode).first<{id:number;client_code:string}>();
  const receiptId=crypto.randomUUID();
  const receiptNumber="UP-"+new Date().getFullYear()+"-"+receiptId.slice(0,12).toUpperCase();
  if(reference){
    const duplicate=await db.prepare("SELECT reference FROM payment_reference_registry WHERE reference=? COLLATE NOCASE").bind(reference).first();
    if(duplicate)return Response.json({success:false,error:"This transaction/reference has already been recorded"},{status:409});
  }
  if(!customer){
    try{
      const statements=[
        db.prepare("INSERT INTO unmatched_payments(receipt_number,entered_customer_code,payer_name,payer_phone,amount,payment_method,transaction_id,reference,notes,received_by) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(receiptNumber,customerCode,payerName||null,payerPhone||null,amount,method,receiptId,reference||null,notes||null,session.staffId),
        ...(reference?[db.prepare("INSERT INTO payment_reference_registry(reference,payment_kind,payment_id) VALUES(?,'unmatched',(SELECT id FROM unmatched_payments WHERE receipt_number=?))").bind(reference,receiptNumber)]:[]),
        db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,"payment.unmatched.created","payments","unmatched_payment",receiptNumber,JSON.stringify({customer_code:customerCode,amount,method,reference,payer_name:payerName,payer_phone:payerPhone}))
      ];
      await db.batch(statements);
      return Response.json({success:true,status:"unmatched",message:"Customer Code not found. Payment safely stored as Unmatched Payment; no invoice was settled.",receipt_number:receiptNumber},{status:201,headers:{"Cache-Control":"no-store"}});
    }catch{return Response.json({success:false,error:"Unmatched payment could not be saved"},{status:500});}
  }
  if(!Number.isSafeInteger(invoiceId)||invoiceId<=0)return Response.json({success:false,error:"Select an invoice belonging to the entered Customer Code"},{status:400});
  const invoice=await db.prepare("SELECT id,customer_id,amount,status FROM invoices WHERE id=? AND customer_id=? AND archived_at IS NULL").bind(invoiceId,customer.id).first<{id:number;customer_id:number;amount:number;status:string}>();
  if(!invoice)return Response.json({success:false,error:"Selected invoice does not belong to the entered Customer Code"},{status:409});
  if(invoice.status==="cancelled")return Response.json({success:false,error:"Cancelled invoices cannot receive payments"},{status:409});
  const paid=await db.prepare("SELECT COALESCE(SUM(amount),0) total FROM payments WHERE invoice_id=? AND payment_status IN ('completed','pending')").bind(invoiceId).first<{total:number}>();
  const remaining=Math.max(0,Number(invoice.amount)-Number(paid?.total||0));
  if(amount>remaining+0.00001)return Response.json({success:false,error:"Payment exceeds outstanding invoice balance",remaining},{status:409});
  try{
    const statements=[
      db.prepare("INSERT INTO payments(invoice_id,customer_id,amount,payment_method,transaction_id,reference,notes,payment_status,received_by,payer_name,payer_phone,entered_customer_code) VALUES(?,?,?,?,?,?,?,'pending',?,?,?,?)").bind(invoiceId,customer.id,amount,method,receiptId,reference||null,notes||null,session.staffId,payerName||null,payerPhone||null,customerCode),
      ...(reference?[db.prepare("INSERT INTO payment_reference_registry(reference,payment_kind,payment_id) VALUES(?,'matched',(SELECT id FROM payments WHERE transaction_id=?))").bind(reference,receiptId)]:[]),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,"payment.created","payments","payment",receiptId,JSON.stringify({customer_id:customer.id,invoice_id:invoiceId,amount,method,reference,entered_customer_code:customerCode,payer_name:payerName,payer_phone:payerPhone}))
    ];
    await db.batch(statements);
    return Response.json({success:true,status:"pending",message:"Payment submitted for independent approval",receipt_id:receiptId,remaining:Math.max(0,remaining-amount)},{status:201,headers:{"Cache-Control":"no-store"}});
  }catch(error){
    const duplicate=error instanceof Error&&/unique|constraint/i.test(error.message);
    return Response.json({success:false,error:duplicate?"This transaction/reference has already been recorded":"Payment could not be recorded"},{status:duplicate?409:500});
  }
}

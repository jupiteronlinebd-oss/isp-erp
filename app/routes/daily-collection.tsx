import "../styles/bill-receive.css";
import { BillReceiveButton } from "../components/BillReceiveButton";
import { useUiLanguage } from "../lib/use-ui-language";
import { Form, Link, useNavigate, useLoaderData, useRevalidator } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { useEffect, useState } from "react";

const PAGE_SIZES = [10,25,50,100,250,500,1000];
const METHODS = ["cash", "bank", "bank_transfer", "bkash", "nagad", "rocket", "sslcommerz", "manual_send_money", "other"];
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const db=env.DB;
 const session=await getStaffSession(env,request);
 if(!session || !hasPermission(session,"payments.view")) throw new Response("Payment view permission required",{status:403});
 const canApprove=hasPermission(session,"payments.approve");
 const canCreate=hasPermission(session,"payments.create");
 const canCreateInvoice=hasPermission(session,"billing.view")&&hasPermission(session,"billing.create_invoice");
 const canAssignReceiver=hasPermission(session,"payments.assign_receiver");
 const canBackdate=hasPermission(session,"payments.date.backdate");
 const canDiscount=hasPermission(session,"payments.discount.apply");
 const canEditRemarks=hasPermission(session,"payments.remarks.edit");
 const url=new URL(request.url);
 const receiptLookup=url.searchParams.get("view")==="approved-receipt";
 const receiptPeriod=url.searchParams.get("billing_period");
 if(receiptLookup&&(!/^[1-9]\d*$/.test(url.searchParams.get("customer_id")||"")||!Number.isSafeInteger(Number(url.searchParams.get("customer_id")))))throw new Response("Valid customer id required",{status:400});
 if(receiptLookup&&receiptPeriod!==null&&!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(receiptPeriod))throw new Response("Valid billing month required",{status:400});
  const page=Math.max(1,Number.parseInt(url.searchParams.get("page")||"1",10)||1);
  const limitRaw=url.searchParams.get("limit")||"";
  const showAll=limitRaw.toLowerCase()==="all";
  const requestedLimit=Number(limitRaw)||25;
  const selectedLimit=PAGE_SIZES.includes(requestedLimit)?requestedLimit:25;
 const todayDhaka=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka"}).format(new Date());
 const periodRaw=url.searchParams.get("period");
 const period=["daily","monthly","yearly","custom"].includes(periodRaw||"")?(periodRaw||""):(url.searchParams.has("from")||url.searchParams.has("to")?"custom":"daily");
 const periodValue=(url.searchParams.get("period_value")||(!periodRaw?todayDhaka:"")).slice(0,10);
 let from=(url.searchParams.get("from")||"").slice(0,10);
 let to=(url.searchParams.get("to")||"").slice(0,10);
 if(period==="daily"){const day=/^\d{4}-\d{2}-\d{2}$/.test(periodValue)?periodValue:todayDhaka;from=day;to=day;}
 if(period==="monthly"&&/^\d{4}-\d{2}$/.test(periodValue)){const [y,m]=periodValue.split("-").map(Number);from=periodValue+"-01";to=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);}
 if(period==="yearly"&&/^\d{4}$/.test(periodValue)){from=periodValue+"-01-01";to=periodValue+"-12-31";}
 const method=(url.searchParams.get("method")||"").toLowerCase();
 const status=(url.searchParams.get("status")||"").toLowerCase();
 const receivedBy=(url.searchParams.get("received_by")||"").slice(0,20);
 const approvedBy=(url.searchParams.get("approved_by")||"").slice(0,20);
 const entryBy=(url.searchParams.get("entry_by")||"").slice(0,20);
 const username=(url.searchParams.get("username")||"").trim().slice(0,80);
 const q=(url.searchParams.get("q")||"").trim().slice(0,100);
 const zone=(url.searchParams.get("zone")||"").trim().slice(0,20);
 const where:string[]=[]; const args:(string|number)[]=[];
 if(from && /^\d{4}-\d{2}-\d{2}$/.test(from)){where.push("date(p.payment_date)>=date(?)");args.push(from);}
 if(to && /^\d{4}-\d{2}-\d{2}$/.test(to)){where.push("date(p.payment_date)<=date(?)");args.push(to);}
 if(METHODS.includes(method)){where.push("lower(p.payment_method)=?");args.push(method);}
 if(["completed","pending","failed","refunded","rejected"].includes(status)){where.push("lower(p.payment_status)=?");args.push(status);}
 if(/^\d+$/.test(zone)){where.push("z.id=?");args.push(Number(zone));}
 if(/^\d+$/.test(receivedBy)){where.push("p.received_by=?");args.push(Number(receivedBy));}
 if(/^\d+$/.test(approvedBy)){where.push("p.approved_by=?");args.push(Number(approvedBy));}
 if(/^\d+$/.test(entryBy)){where.push("p.entry_by=?");args.push(Number(entryBy));}
 if(username){where.push("(c.username LIKE ? OR c.client_code LIKE ?)");args.push("%"+username+"%","%"+username+"%");}
 if(q){where.push("(c.name LIKE ? OR c.phone LIKE ? OR c.client_code LIKE ? OR c.username LIKE ? OR i.invoice_number LIKE ? OR p.reference LIKE ? OR p.transaction_id LIKE ? OR p.notes LIKE ?)");args.push(...Array(8).fill("%"+q+"%"));}
 // Scope every collection row, count and monetary aggregate before pagination.
 // Use the existing router -> Branch/POP policy, and fail closed for unmapped clients.
 const adminScope=session.role==="admin"||session.role==="super_admin";
 const staffCustomerScopeSql=STAFF_CUSTOMER_SCOPE_SQL;
 const scopeArgs=adminScope?[]:[session.staffId];
 const initialCustomerId=Number(url.searchParams.get("customer_id"));
 const initialCustomer=Number.isSafeInteger(initialCustomerId)&&initialCustomerId>0?await db.prepare("SELECT c.id,c.client_code,c.username,c.name,c.phone,c.monthly_bill,c.expire_date,c.billing_status,COALESCE(NULLIF(c.present_address,''),c.address) AS address,z.name AS zone_name,p.name AS package_name FROM customers c LEFT JOIN packages p ON p.id=c.package_id LEFT JOIN config_options bx ON bx.id=c.box_id LEFT JOIN config_options sz ON sz.id=bx.parent_id LEFT JOIN config_options z ON z.id=sz.parent_id WHERE c.id=? AND c.archived_at IS NULL"+(adminScope?"":" AND "+staffCustomerScopeSql)).bind(initialCustomerId,...scopeArgs).first<any>():null;
 if(url.searchParams.has("customer_id")){
   if(!initialCustomer)throw new Response("Customer unavailable",{status:404});
 }
 // This disclosure returns only an existing approved receipt ID for the exact
 // authorized customer. The receipt page still enforces its print and scope checks.
 if(receiptLookup&&initialCustomer){
   const approvedReceipt=await db.prepare(`SELECT p.id FROM payments p
     JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id AND i.archived_at IS NULL
     JOIN customers c ON c.id=p.customer_id AND c.archived_at IS NULL
     WHERE p.customer_id=? AND lower(p.payment_status)='completed' AND p.approved_at IS NOT NULL
       ${receiptPeriod?" AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=?":""}
       ${adminScope?"":" AND "+staffCustomerScopeSql}
     ORDER BY datetime(p.approved_at) DESC,p.payment_date DESC,p.id DESC LIMIT 1
   `).bind(initialCustomerId,...(receiptPeriod?[receiptPeriod]:[]),...scopeArgs).first<{id:number}>();
   return Response.json({customer_id:initialCustomerId,billing_period:receiptPeriod,receipt_payment_id:approvedReceipt?.id??null},{headers:{"Cache-Control":"no-store"}});
 }
 const staffStatement=db.prepare(adminScope
   ?"SELECT id,name FROM staff WHERE is_active=1 ORDER BY name LIMIT 300"
   :`SELECT s.id,s.name FROM staff s WHERE s.is_active=1 AND EXISTS(
     SELECT 1 FROM staff_branch_scopes viewer JOIN staff_branch_scopes member
       ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id)
     WHERE viewer.staff_id=? AND member.staff_id=s.id
   ) ORDER BY s.name LIMIT 300`);
 const {results:staff}=await (adminScope?staffStatement:staffStatement.bind(...scopeArgs)).all();
 // Pay-linked customers must not be restricted by the general 500-invoice list.
 if(initialCustomer){
   const entryPeriod=receiptPeriod;
   if(entryPeriod!==null&&!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(entryPeriod))throw new Response("Valid billing month required",{status:400});
   const {results:customerInvoices}=await db.prepare(`
     SELECT i.id,i.invoice_number,i.customer_id,i.amount,i.status,c.name AS customer_name,c.phone AS customer_phone,c.client_code,c.username,
     COALESCE((SELECT SUM(p.amount+p.discount_amount) FROM payments p WHERE p.invoice_id=i.id AND lower(p.payment_status) IN ('completed','pending')),0) AS received,
     c.monthly_bill,pkg.name AS package_name,COALESCE(i.billing_period,substr(i.issue_date,1,7)) AS billing_period
     FROM invoices i JOIN customers c ON c.id=i.customer_id LEFT JOIN packages pkg ON pkg.id=i.package_id
     WHERE i.customer_id=? AND i.archived_at IS NULL AND c.archived_at IS NULL AND (i.status IN ('unpaid','partial','overdue') OR ${entryPeriod?
       "i.status='paid'" : "i.id=(SELECT MAX(last.id) FROM invoices last WHERE last.customer_id=c.id AND last.archived_at IS NULL AND last.status='paid')"})
       ${entryPeriod?" AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=?":""} ${adminScope?"":" AND "+staffCustomerScopeSql}
     ORDER BY i.due_date ASC,i.id DESC
   `).bind(initialCustomerId,...(entryPeriod?[entryPeriod]:[]),...scopeArgs).all();
   const entryRequest=url.searchParams.get("collection_request");
   return {initialCustomer,invoices:customerInvoices,entry_period:entryPeriod,
     entry_request:entryRequest!==null&&/^[1-9]\d{0,9}$/.test(entryRequest)?entryRequest:null,staff,staffId:session.staffId,entryByName:session.name,
     canCreate,canCreateInvoice,canAssignReceiver,canBackdate,canDiscount,canEditRemarks};
 }
 const scopedWhere=[...where,...(adminScope?[]:[staffCustomerScopeSql])];
 const clause=scopedWhere.length?"WHERE "+scopedWhere.join(" AND "):"";
 const scopedArgs=[...args,...scopeArgs];
 const count=await db.prepare(`SELECT COUNT(*) AS total FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' ${clause}`).bind(...scopedArgs).first<{total:number}>();
 const total=Number(count?.total||0); const limit=showAll?Math.max(total,1):selectedLimit; const pages=Math.max(1,Math.ceil(total/limit)); const current=Math.min(page,pages);
 const {results:payments}=await db.prepare(`
   SELECT p.id,p.invoice_id,p.customer_id,p.received_by,p.entry_by,p.approved_by,(p.amount+p.advance_amount) AS amount,p.advance_amount,p.discount_amount,p.payment_method,p.transaction_id,p.reference,p.payment_date,p.payment_status,p.approved_at,p.notes,p.created_at,
   c.name AS customer_name,c.phone AS customer_phone,c.client_code,c.username,c.monthly_bill,
   i.invoice_number,i.amount AS invoice_amount,i.billing_period,pkg.name AS package_name,z.name AS zone_name,
   CASE WHEN i.id IS NULL THEN NULL ELSE MAX(0,i.amount-COALESCE((SELECT SUM(px.amount+px.discount_amount) FROM payments px WHERE px.invoice_id=i.id AND lower(px.payment_status)='completed'),0)) END AS balance_due,
   se.name AS entry_by_name,sr.name AS received_by_name,sa.name AS approved_by_name
  FROM payments p
  LEFT JOIN customers c ON c.id=p.customer_id
  LEFT JOIN invoices i ON i.id=p.invoice_id LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'
  LEFT JOIN staff sr ON sr.id=p.received_by
  LEFT JOIN staff se ON se.id=p.entry_by
  LEFT JOIN staff sa ON sa.id=p.approved_by
  LEFT JOIN packages pkg ON pkg.id=i.package_id
  ${clause}
  ORDER BY p.payment_date DESC,p.id DESC LIMIT ? OFFSET ?
 `).bind(...scopedArgs,limit,(current-1)*limit).all();
  const paymentIds=(payments as any[]).map(p=>Number(p.id));
  const historyChunks: number[][]=[];
  for(let i=0;i<paymentIds.length;i+=200)historyChunks.push(paymentIds.slice(i,i+200));
  const histories=await Promise.all(historyChunks.map(ids=>db.prepare(`SELECT payment_id,id,field_name,old_value,new_value,created_at,changed_by_name FROM (SELECT h.payment_id,h.id,h.field_name,h.old_value,h.new_value,h.created_at,s.name AS changed_by_name,ROW_NUMBER() OVER (PARTITION BY h.payment_id ORDER BY h.created_at DESC,h.id DESC) AS row_number FROM payment_change_history h LEFT JOIN staff s ON s.id=h.changed_by WHERE h.payment_id IN (${ids.map(()=>"?").join(",")})) WHERE row_number<=30 ORDER BY created_at DESC,id DESC`).bind(...ids).all()));
  const historiesByPayment=new Map<number,any[]>();
  for(const batch of histories)for(const history of batch.results as any[]){const list=historiesByPayment.get(Number(history.payment_id))||[];if(list.length<30)list.push(history);historiesByPayment.set(Number(history.payment_id),list);}
  (payments as any[]).forEach((p:any)=>p.change_history=historiesByPayment.get(Number(p.id))||[]);
 const summary=await db.prepare(`SELECT COUNT(*) AS transactions,COUNT(CASE WHEN lower(p.payment_status)='completed' THEN 1 END) AS completed_transactions,COALESCE(SUM(CASE WHEN lower(p.payment_status)='completed' THEN p.amount+p.advance_amount ELSE 0 END),0) AS received,COALESCE(SUM(CASE WHEN lower(p.payment_status)='completed' THEN p.discount_amount ELSE 0 END),0) AS discount FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' ${clause}`).bind(...scopedArgs).first();
 const {results:methodTotals}=await db.prepare(`SELECT lower(p.payment_method) AS method,COUNT(CASE WHEN lower(p.payment_status)='completed' THEN 1 END) AS transactions,COALESCE(SUM(CASE WHEN lower(p.payment_status)='completed' THEN p.amount+p.advance_amount ELSE 0 END),0) AS received FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' ${clause} GROUP BY lower(p.payment_method) ORDER BY received DESC`).bind(...scopedArgs).all();
 const dueStatement=db.prepare(`SELECT COALESCE(SUM(MAX(0,i.amount-COALESCE((SELECT SUM(p.amount+p.discount_amount) FROM payments p WHERE p.invoice_id=i.id AND lower(p.payment_status)='completed'),0))),0) AS due FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') ${adminScope?"":" AND "+staffCustomerScopeSql}`);
 const due=await (adminScope?dueStatement:dueStatement.bind(...scopeArgs)).first();
 const invoicesStatement=db.prepare(`
  SELECT i.id,i.invoice_number,i.customer_id,i.amount,i.status,c.name AS customer_name,c.phone AS customer_phone,c.client_code,c.username,
   COALESCE((SELECT SUM(p.amount+p.discount_amount) FROM payments p WHERE p.invoice_id=i.id AND lower(p.payment_status) IN ('completed','pending')),0) AS received,
   c.monthly_bill,pkg.name AS package_name,COALESCE(i.billing_period,substr(i.issue_date,1,7)) AS billing_period
  FROM invoices i JOIN customers c ON c.id=i.customer_id LEFT JOIN packages pkg ON pkg.id=i.package_id WHERE i.archived_at IS NULL AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') ${adminScope?"":" AND "+staffCustomerScopeSql}
  ORDER BY i.due_date ASC,i.id DESC LIMIT 500
 `);
 const {results:invoices}=await (adminScope?invoicesStatement:invoicesStatement.bind(...scopeArgs)).all();
 const zonesStatement=db.prepare(adminScope
   ?"SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name"
   :`SELECT z.id,z.name FROM config_options z WHERE z.category='zone' AND z.status='active'
      AND EXISTS(SELECT 1 FROM customers c JOIN config_options box ON box.id=c.box_id AND box.category='box'
        JOIN config_options subzone ON subzone.id=box.parent_id AND subzone.category='sub-zone'
        WHERE subzone.parent_id=z.id AND ${staffCustomerScopeSql})
      ORDER BY z.name`);
 const {results:zones}=await (adminScope?zonesStatement:zonesStatement.bind(...scopeArgs)).all();
  return {payments,invoices,staff,zones,summary,methodTotals,due,total,page:current,pages,limit,showAll,from,to,period,periodValue,method,status,receivedBy,approvedBy,entryBy,username,q,zone,canApprove,canCreate,canAssignReceiver,canBackdate,canDiscount,canEditRemarks,entryByName:session.name,staffId:session.staffId,initialCustomer};
}
const money=(v:unknown)=>"৳"+Number(v||0).toLocaleString("en-BD",{minimumFractionDigits:2,maximumFractionDigits:2});
const csvCell=(v:unknown)=>'"'+String(v??"").replace(/"/g,'""')+'"';
export default function DailyCollection(){
 const data=useLoaderData<typeof loader>();
 const [submissionCopy,setSubmissionCopy]=useState<any>(null);
 return <CollectionView submissionCopy={submissionCopy} setSubmissionCopy={setSubmissionCopy} key={data.initialCustomer?.id??"ledger"} data={data}/>;
}
function CollectionView({data,submissionCopy,setSubmissionCopy}:{data:any;submissionCopy:any;setSubmissionCopy:(copy:any)=>void}){
 const {t,language}=useUiLanguage(),bn=language==="bn";
 const linked=data.initialCustomer;
 const pageTotals=(data.payments||[]).reduce((totals:any,p:any)=>({monthlyBill:totals.monthlyBill+Number(p.monthly_bill||0),received:totals.received+Number(p.amount||0),discount:totals.discount+Number(p.discount_amount||0)}),{monthlyBill:0,received:0,discount:0});
 const navigate=useNavigate(); const [saving,setSaving]=useState(false); const revalidator=useRevalidator();
 const linkedBills=linked?(data.invoices||[]).filter((i:any)=>Number(i.customer_id)===Number(linked.id)):[];
 const firstBill=linkedBills.find((i:any)=>Number(i.amount)>Number(i.received||0))??linkedBills[0];
 const [invoiceId,setInvoiceId]=useState(firstBill?String(firstBill.id):""); const [entryCustomerCode,setEntryCustomerCode]=useState(data.initialCustomer?.client_code||""); const [amount,setAmount]=useState(firstBill&&Number(firstBill.amount)>Number(firstBill.received||0)?(Number(firstBill.amount)-Number(firstBill.received||0)).toFixed(2):"");
 const [method,setMethod]=useState("cash"); const [reference,setReference]=useState("");
 const todayDhaka=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka"}).format(new Date());
 const [paymentDate,setPaymentDate]=useState(todayDhaka); const [receiverId,setReceiverId]=useState(String(data.staffId)); const [discount,setDiscount]=useState("");
 const [notes,setNotes]=useState(""); const [payerName,setPayerName]=useState(data.initialCustomer?.name||""); const [payerPhone,setPayerPhone]=useState(linked?.phone||""); const [notice,setNotice]=useState("");
 const [collectionTab,setCollectionTab]=useState<"collected"|"webhook"|"paybill">("collected");
 const [customerModal,setCustomerModal]=useState(Boolean(data.initialCustomer && data.canCreate)); const [customerQuery,setCustomerQuery]=useState("");
 const [customerResults,setCustomerResults]=useState<any[]>([]); const [customerLoading,setCustomerLoading]=useState(false);
 const [selectedCustomer,setSelectedCustomer]=useState<any>(data.initialCustomer||null);
 const [selectedPaymentIds,setSelectedPaymentIds]=useState<number[]>([]);
 const [showApprovalConfirm,setShowApprovalConfirm]=useState(false);
 const [showRejectConfirm,setShowRejectConfirm]=useState(false);
 const [rejectReason,setRejectReason]=useState("");
 const [bulkBusy,setBulkBusy]=useState(false);
 const [bulkNotice,setBulkNotice]=useState("");
 const customerInvoices=(data.invoices||[]).filter((x:any)=>selectedCustomer&&Number(x.customer_id)===Number(selectedCustomer.id));
 const selected=data.invoices?.find((x:any)=>String(x.id)===invoiceId);
 const invoiceDue=selected?Math.max(0,Math.round((Number(selected.amount)-Number(selected.received||0))*100)):0;
 const enteredCash=Math.round(Number(amount||0)*100),enteredDiscount=Math.round(Number(discount||0)*100);
 const appliedCash=Math.min(enteredCash,Math.max(0,invoiceDue-enteredDiscount));
 const advanceCash=(enteredCash-appliedCash)/100, remainingDue=Math.max(0,invoiceDue-enteredDiscount-appliedCash)/100;
 const pendingPageIds=(data.payments||[]).filter((p:any)=>p.payment_status==="pending").map((p:any)=>Number(p.id));
 const togglePayment=(id:number,checked:boolean)=>setSelectedPaymentIds(old=>checked?[...new Set([...old,id])]:old.filter(x=>x!==id));
 const togglePage=(checked:boolean)=>setSelectedPaymentIds(old=>checked?[...new Set([...old,...pendingPageIds])]:old.filter(id=>!pendingPageIds.includes(id)));
 const rejectSelected=async()=>{
  const reason=rejectReason.trim();
  if(!selectedPaymentIds.length||bulkBusy||!reason)return;
  setBulkBusy(true);setBulkNotice("");
  try{
   const response=await fetch("/api/payments/approvals",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({payment_ids:selectedPaymentIds,decision:"reject",reason})});
   const result=await response.json() as {success?:boolean;message?:string;error?:string};
   if(!response.ok||!result.success)throw new Error(result.error||"Rejection failed");
   setBulkNotice(result.message||"Selected payments rejected; audit history retained.");
   setSelectedPaymentIds([]);setShowRejectConfirm(false);setRejectReason("");revalidator.revalidate();
  }catch(error){setBulkNotice(error instanceof Error?error.message:"Rejection failed");}
  finally{setBulkBusy(false);}
 };
 const approveSelected=async()=>{
  if(!selectedPaymentIds.length||bulkBusy)return;
  setBulkBusy(true);setBulkNotice("");
  try{
   const response=await fetch("/api/payments/approvals",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({payment_ids:selectedPaymentIds,decision:"approve"})});
   const result=await response.json() as {success?:boolean;message?:string;error?:string};
   if(!response.ok||!result.success)throw new Error(result.error||"Approval failed");
   setBulkNotice(result.message||"Selected payments approved");
   setSelectedPaymentIds([]);setShowApprovalConfirm(false);revalidator.revalidate();
  }catch(error){setBulkNotice(error instanceof Error?error.message:"Approval failed");}
  finally{setBulkBusy(false);}
 };
 useEffect(()=>{if(!customerModal)return;const term=customerQuery.trim();if(term.length<2){setCustomerResults([]);setCustomerLoading(false);return;}const controller=new AbortController();setCustomerLoading(true);const timer=setTimeout(async()=>{try{const response=await fetch("/api/customers?q="+encodeURIComponent(term)+"&page=1&limit=12",{credentials:"same-origin",cache:"no-store",signal:controller.signal});const json=await response.json() as {success?:boolean;data?:any[]};setCustomerResults(response.ok&&json.success?json.data||[]:[]);}catch(e){if(!(e instanceof DOMException&&e.name==="AbortError"))setCustomerResults([]);}finally{if(!controller.signal.aborted)setCustomerLoading(false);}},250);return()=>{clearTimeout(timer);controller.abort();};},[customerModal,customerQuery]);
 const submit=async(e:React.FormEvent<HTMLFormElement>)=>{
   e.preventDefault();
   if(saving || (linked && (!selected || Number(selected.customer_id)!==Number(linked.id) || entryCustomerCode!==linked.client_code)))return;
   setSaving(true);
   setNotice("");
   try {
     const response=await fetch("/api/payments",{
       method:"POST", credentials:"same-origin", headers:{"Content-Type":"application/json"},
       body:JSON.stringify({...(linked?{linked_customer_id:linked.id}:{}),invoice_id:Number(invoiceId),
         customer_code:entryCustomerCode.trim()||selectedCustomer?.client_code||"",payer_name:payerName,payer_phone:payerPhone,
         amount:Number(amount),discount_amount:Number(discount||0),payment_method:method,reference,notes,payment_date:paymentDate,received_by:receiverId||null})
     });
     const result=await response.json() as {success?:boolean;error?:string;receipt_id?:string|number;unmatched?:boolean;applied?:number;advance?:number;due?:number};
     if(!response.ok || !result.success || !result.receipt_id){
       setNotice(result.error ? t(result.error) : (bn?"আদায়ের তথ্য যাচাই করুন।":"Check the payment details."));
       return;
     }
     setSubmissionCopy({
       receiptId:result.receipt_id,applied:result.applied,advance:result.advance,due:result.due,customerCode:entryCustomerCode.trim()||selectedCustomer?.client_code||"",
       customerName:payerName||selectedCustomer?.name||"—",payerPhone,username:selected?.username||selectedCustomer?.username||"—",
       packageName:selected?.package_name||selectedCustomer?.package_name||"—",monthlyBill:selected?.monthly_bill??selectedCustomer?.monthly_bill??null,
       invoiceNumber:selected?.invoice_number||"—",invoiceDue:selected?Math.max(0,Number(selected.amount)-Number(selected.received||0)):null,
       amount:Number(amount),discount:Number(discount||0),method,paymentDate,reference:reference.trim()||"—",
       status:result.unmatched?"Unmatched — not settled":"Pending approval"
     });
     setCustomerModal(false);
     if(linked){
       navigate("/billing/collections",{replace:true});
     }else{
       setInvoiceId("");setEntryCustomerCode("");setAmount("");setReference("");setNotes("");setDiscount("");
       setPayerName("");setPayerPhone("");setSelectedCustomer(null);setCustomerQuery("");
       revalidator.revalidate();
     }
   }catch{
     setNotice(bn?"আদায় নিশ্চিত করা যায়নি। আবার জমা দেওয়ার আগে আদায়ের তালিকা দেখুন।":"Could not confirm the payment. Check the ledger before submitting again.");
   }finally{
     setSaving(false);
   }
 };
 const updatePayment=async(paymentId:number,values:Record<string,unknown>)=>{const response=await fetch("/api/payments",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({intent:"update",payment_id:paymentId,...values})});const result=await response.json() as {success?:boolean;message?:string;error?:string};setNotice(result.message||result.error||"Update complete");if(response.ok&&result.success)revalidator.revalidate();};
   const pageUrl=(p:number)=>{const params=new URLSearchParams();params.set("page",String(p));params.set("limit",data.showAll?"all":String(data.limit));if(data.initialCustomer?.id)params.set("customer_id",String(data.initialCustomer.id));for(const [k,v] of [["from",data.from],["to",data.to],["period",data.period],["period_value",data.periodValue],["method",data.method],["status",data.status],["received_by",data.receivedBy],["approved_by",data.approvedBy],["entry_by",data.entryBy],["username",data.username],["q",data.q],["zone",data.zone]])if(v)params.set(k,v);return "/billing/collections?"+params.toString();};
  const pageItems=(()=>{if(data.pages<=7)return Array.from({length:data.pages},(_,i)=>i+1);const items=[1];const start=Math.max(2,data.page-1);const end=Math.min(data.pages-1,data.page+1);if(start>2)items.push(0);for(let page=start;page<=end;page++)items.push(page);if(end<data.pages-1)items.push(0);items.push(data.pages);return items;})();
 const exportCsv=()=>{const rows=[["Date","Customer Code","PPPoE Username","Customer Name","Mobile","Remarks","Monthly Bill","Received","Discount","Balance Due","Payment Method","Entry By","Received By","Approved By"],...data.payments.map((p:any)=>[p.payment_date,p.client_code,p.username,p.customer_name,p.customer_phone,p.notes,p.monthly_bill,p.amount,p.discount_amount,p.balance_due,p.payment_method,p.entry_by_name,p.received_by_name,p.approved_by_name])];const csv="\uFEFF"+rows.map((row:any[])=>row.map(csvCell).join(",")).join("\r\n");const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8;"}));const a=document.createElement("a");a.href=url;a.download="jupiterbd-daily-bill-collection.csv";a.click();URL.revokeObjectURL(url);};
 return <main className="collection">
 <style>{` .collection .receipt-copy-print{position:fixed;left:-10000px;top:0;width:700px;background:#fff;color:#111;padding:28px;font:14px/1.5 Arial,sans-serif}.collection .receipt-copy-print h1{font-size:22px;margin:0 0 8px}.collection .receipt-copy-print .pending-mark{padding:10px;border:2px solid #b45309;color:#92400e;font-weight:800;text-align:center;margin:14px 0}.collection .receipt-copy-print table{min-width:0;width:100%;font-size:13px}.collection .receipt-copy-print th,.collection .receipt-copy-print td{background:#fff;color:#111;border:1px solid #cbd5e1;padding:8px;text-align:left}.collection .receipt-copy-panel{padding:12px;background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;margin:12px 0}.collection .receipt-copy-panel button{margin-top:8px;background:#92400e}@media print{body *{visibility:hidden!important}.collection .receipt-copy-print,.collection .receipt-copy-print *{visibility:visible!important}.collection .receipt-copy-print{position:fixed;left:0;top:0;width:auto;min-width:0;right:0;padding:24px;z-index:999999}.collection .receipt-copy-print table{min-width:0}}`}</style>
 <style>{`
 .collection{color:#1e293b}.collection h1{font-size:24px;margin:0}.collection .muted{font-size:12px;color:#64748b}.collection .head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}.collection .tabs{display:flex;gap:8px;overflow:auto;margin:10px 0 16px}.collection .tabs .tab{cursor:pointer;min-height:unset;flex:0 0 auto}.collection .tabs .tab:focus-visible{outline:2px solid #941b81;outline-offset:2px}.collection .provider-panel{min-width:0}.collection .provider-panel .notice{margin:10px 0 14px}.collection .tab{white-space:nowrap;border:1px solid #d8e0e9;border-radius:8px;padding:9px 13px;background:#fff;color:#334155;font-size:12px;font-weight:700}.collection .tab.active{background:#1e3a5f;color:#fff;border-color:#1e3a5f}.collection .tab:disabled{opacity:.55}.collection .stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:14px 0}.collection .stat,.collection .panel{background:white;border:1px solid #e2e8f0;border-radius:10px;padding:15px}.collection .stat strong{display:block;font-size:22px;margin-top:5px}.collection .layout{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-items:start}.collection h2{font-size:16px;margin:0 0 12px}.collection label{display:block;font-size:12px;font-weight:700;margin:10px 0 5px}.collection input,.collection select,.collection textarea{box-sizing:border-box;width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#1e293b;font-size:12px}.collection button{border:0;border-radius:8px;padding:12px 16px;background:#1e3a5f;color:#fff;font-weight:800;font-size:14px;cursor:pointer;min-height:44px}.collection button:disabled{opacity:.5;cursor:not-allowed}.collection form button[type=submit]{width:100%;margin-top:16px;background:#941b81;min-height:50px;font-size:16px;font-weight:800;letter-spacing:.2px;box-shadow:0 3px 8px #941b8133}.collection .filters{display:grid;grid-template-columns:repeat(4,minmax(120px,1fr));gap:8px;margin-bottom:12px}.collection .actions{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:12px 0}.collection .actions .receive-cta{background:#941b81;padding:13px 20px;min-height:48px;font-size:15px;font-weight:900;box-shadow:0 3px 9px #941b8133}.collection .actions .export-action{font-size:13px;font-weight:800}.collection .tablewrap{overflow:auto}.collection table{border-collapse:collapse;width:100%;min-width:1040px;font-size:11px}.collection th{background:#173b55;color:white;text-align:left;padding:10px 8px;white-space:nowrap}.collection td{padding:9px 8px;border-bottom:1px solid #edf0f4;vertical-align:top}.collection .small{font-size:10px;color:#64748b;margin-top:3px}.collection .status{display:inline-block;border-radius:20px;padding:4px 7px;background:#dcfce7;color:#166534;font-size:10px}.collection .status.pending{background:#fef3c7;color:#92400e}.collection .status.rejected{background:#fee2e2;color:#991b1b}.collection .notice{background:#eff6ff;color:#1e40af;padding:10px;border-radius:7px;font-size:12px;margin-top:10px}.collection .customer-modal{position:fixed;inset:0;background:#0f172a99;z-index:10000;display:flex;align-items:center;justify-content:center;padding:14px}.collection .customer-dialog{background:#fff;border-radius:12px;width:min(560px,100%);max-height:85vh;overflow:auto;padding:18px;box-shadow:0 20px 60px #0005}.collection .customer-result{display:block;width:100%;text-align:left;background:#fff!important;color:#1e293b!important;border:1px solid #dbe3ed!important;margin-top:8px;padding:12px!important;min-height:unset!important}.collection .customer-result strong{font-size:14px}.collection .customer-result span{display:block;color:#64748b;font-size:12px;margin-top:4px}.collection .customer-selected{padding:12px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;margin:12px 0;font-size:13px}.collection .modal-head{display:flex;justify-content:space-between;align-items:center;gap:10px}.collection .pages{display:flex;justify-content:space-between;gap:10px;margin-top:12px;font-size:12px}.collection .pages a{padding:7px;border:1px solid #cbd5e1;border-radius:6px}.collection .unavailable{font-size:11px;color:#64748b;padding:9px 12px;border:1px dashed #cbd5e1;border-radius:8px}@media(max-width:1050px){.collection .filters{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:600px){.collection{font-size:13px}.collection h1{font-size:20px}.collection .head{gap:8px;margin-bottom:10px}.collection .head .muted{font-size:11px;line-height:1.35}.collection .stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:10px 0}.collection .stat{padding:10px;min-width:0}.collection .stat strong{font-size:17px;line-height:1.25;margin-top:4px}.collection .stat .muted{font-size:11px}.collection .panel{padding:10px}.collection .filters{grid-template-columns:minmax(0,1fr);gap:8px}.collection .filters input,.collection .filters select{min-height:38px;padding:8px 10px;font-size:13px}.collection .filters button{min-height:42px;font-size:14px;padding:9px 12px}.collection .head h1{font-size:20px}.collection .muted{font-size:11px}.collection h2{font-size:15px;margin-bottom:9px}.collection .tabs{gap:6px;margin:8px 0 10px;padding-bottom:3px}.collection .tab{font-size:12px;padding:8px 10px}.collection .unavailable{font-size:11px;padding:8px 9px;flex:0 0 145px;line-height:1.3}.collection .method-summary{grid-template-columns:repeat(2,minmax(0,1fr))!important}.collection .tablewrap{max-width:100%;overflow-x:auto;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch;border:1px solid #e2e8f0;border-radius:8px}.collection table{width:max-content;min-width:1100px;font-size:11px}.collection th{font-size:11px;padding:9px 8px}.collection td{font-size:11px;padding:9px 8px;white-space:nowrap}.collection .small{font-size:10px}.collection .pages{font-size:11px;flex-wrap:wrap;align-items:center}.collection .actions{display:grid;grid-template-columns:1fr 1fr;gap:7px;margin:9px 0}.collection .actions .receive-cta{grid-column:1/-1;width:100%;box-sizing:border-box;min-height:42px;font-size:14px;padding:10px 14px}.collection .actions button{min-height:38px;font-size:11px;padding:8px}.collection .customer-dialog{padding:12px}.collection .customer-dialog input,.collection .customer-dialog select,.collection .customer-dialog textarea{font-size:16px;min-height:42px}.collection .customer-dialog label{font-size:12px}.collection .customer-result{padding:10px!important}.collection .customer-result span{font-size:11px}}@media print{.collection .head a,.collection .tabs,.collection .layout>section:first-child,.collection .filters,.collection .actions,.collection .pages{display:none!important}.collection .layout{display:block}.collection .panel{border:0;padding:0}.collection table{min-width:0;font-size:8px}.collection th,.collection td{padding:5px}}
 `}</style>
  <style>{`
    .collection .breadcrumb{display:flex;align-items:center;gap:8px;margin:0 0 8px;color:#64748b;font-size:12px}.collection .breadcrumb strong{color:#334155}
    .collection .head{justify-content:flex-start;margin-bottom:10px}.collection .head h1{display:flex;align-items:center;gap:8px}.collection .total-badge{font-size:13px;font-weight:700;color:#64748b}
    .collection .stats{gap:10px;margin:12px 0}
    .collection .stats .stat{border:1px solid var(--jos-line);border-radius:10px;min-height:76px;padding:12px 15px;box-shadow:none}
    .collection .stats .stat[data-summary="received"]{background:var(--jos-mast);color:#fff;border-inline-start:4px solid var(--jos-cyan)}
    .collection .stats .stat[data-summary="discount"]{background:var(--jos-wash);color:var(--jos-action)}
    .collection .stats .stat[data-summary="due"]{background:var(--jos-due-wash);color:var(--jos-due)}
    .collection .stats .stat .muted{color:inherit}.collection .stats .stat strong{font-size:24px;color:inherit}
    .collection .panel{border:1px solid #e2e8f0;border-radius:5px;padding:12px}.collection h2{font-size:15px;margin:0 0 10px}.collection .filters{grid-template-columns:repeat(4,minmax(130px,1fr));gap:8px 10px;margin:0 0 10px}.collection .filter-field{display:block;min-width:0;margin:0;font-size:10px;color:#596579;font-weight:700}.collection .filter-field span{display:block;margin-bottom:4px}.collection .filter-field input,.collection .filter-field select{height:35px;padding:6px 8px;border-radius:4px;font-size:11px}.collection .filters .filter-submit{align-self:end;width:auto;min-width:112px;height:35px;min-height:35px;margin:0;padding:7px 12px;border-radius:4px;background:#941b81;font-size:12px;letter-spacing:0;box-shadow:none}
    .collection .actions{gap:7px;margin:10px 0}.collection .actions button{min-height:36px;padding:8px 12px;border-radius:4px;font-size:11px}.collection .actions .receive-cta{min-height:36px;padding:8px 14px;font-size:12px;box-shadow:none}.collection .actions .export-action{font-size:11px}.collection .table-toolbar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin:8px 0;font-size:11px}.collection .table-toolbar form,.collection .table-toolbar label{display:flex;align-items:center;gap:6px;margin:0}.collection .table-toolbar label{white-space:nowrap;font-size:11px}.collection .table-toolbar input,.collection .table-toolbar select{width:auto;height:32px;padding:5px 8px;border-radius:4px;font-size:11px}.collection .table-toolbar input[type=search]{width:min(260px,48vw)}
     .collection .tablewrap{max-width:100%;overflow:auto;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch;border:1px solid #e2e8f0;border-radius:4px}.collection table{width:max-content;min-width:1460px;border-collapse:collapse;font-size:11px}.collection th{background:#24465e;padding:9px 8px}.collection td{padding:8px;border-bottom:1px solid #e9edf1;white-space:nowrap}.collection tfoot td{background:#f3f6f9;font-weight:700;border-top:1px solid #dbe2ea}.collection .status{border-radius:3px}.collection .pages{font-size:11px;flex-wrap:wrap}.collection .pages>span:last-child{display:flex;align-items:center;gap:4px;flex-wrap:wrap}.collection .pages a{min-width:32px;text-align:center;text-decoration:none;color:#334155;background:#fff;border-radius:4px}.collection .pages a[aria-current="page"]{background:#24465e;border-color:#24465e;color:#fff;font-weight:700}.collection .pages a[aria-disabled="true"]{opacity:.5}.collection .page-ellipsis{padding:0 3px;color:#64748b}
    @media(max-width:1000px){.collection .filters{grid-template-columns:repeat(2,minmax(0,1fr))}}
    @media(max-width:600px){.collection .stats{grid-template-columns:repeat(2,minmax(0,1fr))}.collection .stats .stat:last-child{grid-column:1/-1}.collection .filters{grid-template-columns:1fr}.collection .table-toolbar{align-items:stretch}.collection .table-toolbar form{justify-content:space-between}.collection .table-toolbar input[type=search]{width:100%}}
  `}</style>
 {submissionCopy&&!customerModal&&!linked&&<><section className="receipt-copy-panel" role="status"><b>{bn?"বিল জমা হয়েছে":"Bill submitted"} · {submissionCopy.customerName} · {money(submissionCopy.amount)}</b><div>{submissionCopy.status.startsWith("Unmatched")?(bn?"গ্রাহক মেলেনি। জমাটি যাচাইয়ের অপেক্ষায়।":"Unmatched payment awaiting review."):t("This payment is pending approval. This copy is not proof of an approved or settled payment.")}</div>{submissionCopy.applied!=null&&<div>{bn?"বিলে জমা":"Applied to bill"} {money(submissionCopy.applied)} · {bn?"বাকি বকেয়া":"Remaining due"} {money(submissionCopy.due)} · {bn?"অগ্রিম":"Advance"} {money(submissionCopy.advance)}</div>}<button type="button" onClick={()=>window.print()}>{t("Print submission copy")}</button><button type="button" style={{marginLeft:8,background:"#64748b"}} onClick={()=>setSubmissionCopy(null)}>{t("Dismiss")}</button></section><section className="receipt-copy-print" aria-hidden="true"><h1>JupiterBD — Bill Receive Submission Copy</h1><div className="pending-mark">{submissionCopy.status.toUpperCase()}<br/>NOT A PAYMENT RECEIPT</div><table><tbody><tr><th>Submission ID</th><td>{submissionCopy.receiptId||"—"}</td><th>Received date</th><td>{submissionCopy.paymentDate}</td></tr><tr><th>Customer</th><td>{submissionCopy.customerName}</td><th>Customer code</th><td>{submissionCopy.customerCode||"—"}</td></tr><tr><th>PPPoE username</th><td>{submissionCopy.username}</td><th>Payer mobile</th><td>{submissionCopy.payerPhone||"—"}</td></tr><tr><th>Package</th><td>{submissionCopy.packageName}</td><th>Monthly bill</th><td>{submissionCopy.monthlyBill==null?"—":money(submissionCopy.monthlyBill)}</td></tr><tr><th>Invoice</th><td>{submissionCopy.invoiceNumber}</td><th>Payment method</th><td>{submissionCopy.method}</td></tr><tr><th>Amount submitted</th><td>{money(submissionCopy.amount)}</td><th>Discount requested</th><td>{money(submissionCopy.discount)}</td></tr>{submissionCopy.applied!=null&&<tr><th>Advance submitted</th><td>{money(submissionCopy.advance)}</td><th>Remaining due after approval</th><td>{money(submissionCopy.due)}</td></tr>}<tr><th>Invoice due before submission</th><td>{submissionCopy.invoiceDue==null?"—":money(submissionCopy.invoiceDue)}</td><th>Reference</th><td>{submissionCopy.reference}</td></tr></tbody></table><p>This document records a payment submission only. The invoice is not settled until an authorized approver completes approval.</p></section></>}
  {!linked&&<><div className="breadcrumb"><span>{t("Billing")}</span><span>›</span><strong>{t("Daily Bill Collection")}</strong></div>
  <header className="head"><div><h1>▤ {t("Daily Bill Collection")} <span className="total-badge">{data.total} {t("records")}</span></h1><div className="muted">{t("Collection Ledger")}</div></div></header>
 <nav className="tabs" aria-label={t("Payment collection type")}><button type="button" className={"tab "+(collectionTab==="collected"?"active":"")} aria-pressed={collectionTab==="collected"} onClick={()=>setCollectionTab("collected")}>{t("Collected Bills")}</button><button type="button" className={"tab "+(collectionTab==="webhook"?"active":"")} aria-pressed={collectionTab==="webhook"} onClick={()=>setCollectionTab("webhook")}>{t("Webhook Payments")}</button><button type="button" className={"tab "+(collectionTab==="paybill"?"active":"")} aria-pressed={collectionTab==="paybill"} onClick={()=>setCollectionTab("paybill")}>{t("Paybill Payments")}</button></nav>
  <section className="stats"><div className="stat" data-summary="received"><span className="muted">{t("Received")}</span><strong>{money(data.summary?.received)}</strong><span className="muted">{Number(data.summary?.completed_transactions||0)} {t("completed transactions")}</span></div><div className="stat" data-summary="discount"><span className="muted">{t("Discount")}</span><strong>{money(data.summary?.discount)}</strong><span className="muted">{t("Completed transaction discounts")}</span></div><div className="stat" data-summary="due"><span className="muted">{t("Due")}</span><strong>{money(data.due?.due)}</strong><span className="muted">{t("Across unpaid / partial invoices")}</span></div></section>
 {collectionTab==="collected"?<div className="layout">
  <section className="panel"><h2>{t("Collection Ledger")}</h2>
  <Form method="get" action="/billing/collections" className="filters">
    <input type="hidden" name="limit" value={data.showAll?"all":data.limit}/>{data.initialCustomer?.id&&<input type="hidden" name="customer_id" value={data.initialCustomer.id}/>}<input type="hidden" name="period" value="custom"/><input type="hidden" name="period_value" value={data.periodValue}/><input type="hidden" name="zone" value={data.zone}/><input type="hidden" name="q" value={data.q}/>
    <label className="filter-field"><span>{t("USERNAME")}</span><input name="username" defaultValue={data.username} placeholder={t("All User / Customer Code / PPPoE")}/></label>
    <label className="filter-field"><span>{t("FROM DATE")}</span><input type="date" name="from" defaultValue={data.from}/></label>
    <label className="filter-field"><span>{t("TO DATE")}</span><input type="date" name="to" defaultValue={data.to}/></label>
    <label className="filter-field"><span>{t("RECEIVED BY")}</span><select name="received_by" defaultValue={data.receivedBy}><option value="">{t("All Received By")}</option>{data.staff.map((s:any)=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
    <label className="filter-field"><span>{t("APPROVED BY")}</span><select name="approved_by" defaultValue={data.approvedBy}><option value="">{t("All Approved By")}</option>{data.staff.map((s:any)=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
    <label className="filter-field"><span>{t("ENTRY BY")}</span><select name="entry_by" defaultValue={data.entryBy}><option value="">{t("All Entry By")}</option>{data.staff.map((s:any)=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
    <label className="filter-field"><span>{t("TRANS. STATUS")}</span><select name="status" defaultValue={data.status}><option value="">{t("All Status")}</option><option value="completed">{t("Completed")}</option><option value="pending">{t("Pending")}</option><option value="failed">{t("Failed")}</option><option value="refunded">{t("Refunded")}</option><option value="rejected">{t("Rejected")}</option></select></label>
    <label className="filter-field"><span>{t("PAYMENT METHOD")}</span><select name="method" defaultValue={data.method}><option value="">{t("All Payment Methods")}</option><option value="cash">{t("Cash")}</option><option value="bank">{t("Bank")}</option><option value="bank_transfer">{t("Bank Transfer")}</option><option value="bkash">{t("bKash")}</option><option value="nagad">{t("Nagad")}</option><option value="rocket">{t("Rocket")}</option><option value="sslcommerz">{t("SSLCommerz")}</option><option value="manual_send_money">{t("Manual Send Money")}</option><option value="other">{t("Other")}</option></select></label>
    <button className="filter-submit" type="submit">{t("Apply Filters")}</button>
  </Form>
  <div className="actions"><button className="export-action" type="button" onClick={exportCsv}>{t("Generate CSV")}</button><button className="export-action" type="button" onClick={()=>window.print()}>{t("Generate PDF")}</button><button className="receive-cta" type="button" disabled={!data.canCreate} title={data.canCreate?undefined:"Payment entry permission required"} onClick={()=>{setCustomerQuery("");setCustomerModal(true);}}>{t("＋ Receive Bill")}</button>{data.canApprove&&<><button type="button" data-help-with-selection="" disabled={!selectedPaymentIds.length||bulkBusy} onClick={()=>setShowApprovalConfirm(true)}>✓ {t("Approve Selected Transaction")} ({selectedPaymentIds.length})</button><button type="button" style={{background:"#b91c1c"}} data-help-with-selection="" disabled={!selectedPaymentIds.length||bulkBusy} onClick={()=>{setRejectReason("");setShowRejectConfirm(true);}}>✕ {t("Reject Selected")} ({selectedPaymentIds.length})</button><button type="button" data-help-with-selection="" disabled={!selectedPaymentIds.length||bulkBusy} onClick={()=>setSelectedPaymentIds([])}>{t("Clear Selection")}</button></>}</div>{bulkNotice&&<div className="notice" role="status">{bulkNotice}</div>}
  <div className="table-toolbar">
    <Form method="get" action="/billing/collections"><input type="hidden" name="period" value={data.period}/><input type="hidden" name="period_value" value={data.periodValue}/><input type="hidden" name="zone" value={data.zone}/><input type="hidden" name="from" value={data.from}/><input type="hidden" name="to" value={data.to}/><input type="hidden" name="received_by" value={data.receivedBy}/><input type="hidden" name="approved_by" value={data.approvedBy}/><input type="hidden" name="entry_by" value={data.entryBy}/><input type="hidden" name="username" value={data.username}/><input type="hidden" name="status" value={data.status}/><input type="hidden" name="method" value={data.method}/><input type="hidden" name="q" value={data.q}/>{data.initialCustomer?.id&&<input type="hidden" name="customer_id" value={data.initialCustomer.id}/>}<label>{t("Show entries")} <select name="limit" defaultValue={data.showAll?"all":String(data.limit)} onChange={e=>e.currentTarget.form?.requestSubmit()}>{PAGE_SIZES.map(size=><option key={size} value={size}>{size.toLocaleString("en-BD")}</option>)}<option value="all">{t("All")}</option></select></label></Form>
    <Form method="get" action="/billing/collections" className="list-search" role="search" aria-label={t("Daily Bill Collection")} data-erp-style="item:collection-list-search"><input type="hidden" name="period" value={data.period}/><input type="hidden" name="period_value" value={data.periodValue}/><input type="hidden" name="zone" value={data.zone}/><input type="hidden" name="from" value={data.from}/><input type="hidden" name="to" value={data.to}/><input type="hidden" name="received_by" value={data.receivedBy}/><input type="hidden" name="approved_by" value={data.approvedBy}/><input type="hidden" name="entry_by" value={data.entryBy}/><input type="hidden" name="username" value={data.username}/><input type="hidden" name="status" value={data.status}/><input type="hidden" name="method" value={data.method}/><input type="hidden" name="limit" value={data.showAll?"all":data.limit}/>{data.initialCustomer?.id&&<input type="hidden" name="customer_id" value={data.initialCustomer.id}/>}<input type="search" name="q" aria-label={t("Search")} defaultValue={data.q} placeholder={t("Search...")}/><button type="submit">{t("Search")}</button></Form>
  </div>
  <div className="tablewrap"><table><thead><tr><th><input type="checkbox" aria-label={t("Select all pending on this page")} checked={pendingPageIds.length>0&&pendingPageIds.every((id:number)=>selectedPaymentIds.includes(id))} onChange={e=>togglePage(e.target.checked)}/></th><th>{t("Date")}</th><th>{t("C.Code")}</th><th>{t("UserName")}</th><th>{t("Cus. Name")}</th><th>{t("Mobile No.")}</th><th>{t("Note / Remarks")}</th><th>{t("M. Bill")}</th><th>{t("Received")}</th><th>{t("VAT")}</th><th>{t("Discount")}</th><th>{t("Balance Due")}</th><th>{t("Payment Method")}</th><th>{t("Received By")}</th><th>{t("Approved By")}</th><th>{t("Entry By")}</th><th>{t("Action")}</th></tr></thead><tbody>{data.payments?.map((p:any)=><tr key={p.id}><td>{p.payment_status==="pending"?<input type="checkbox" aria-label={"Select payment "+p.id} checked={selectedPaymentIds.includes(Number(p.id))} onChange={e=>togglePayment(Number(p.id),e.target.checked)}/>:<span>—</span>}</td><td>{p.payment_date}<div className="small">Entry: {p.created_at||"—"}</div></td><td><b>{p.client_code||"—"}</b></td><td>{p.username||"—"}</td><td>{p.customer_name||"—"}</td><td>{p.customer_phone||"—"}</td><td>{p.notes||"—"}{(data.canEditRemarks||data.canAssignReceiver)&&<details><summary>{t("Edit / history")}</summary><form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void updatePayment(Number(p.id),{notes:String(f.get("notes")),received_by:String(f.get("received_by")||"")});}}><label>{t("Remark")}</label><textarea name="notes" defaultValue={p.notes||""} maxLength={500} disabled={!data.canEditRemarks}/>{data.canAssignReceiver&&<><label>{t("Received By")}</label><select name="received_by" defaultValue={p.received_by||""}><option value="">{t("Not assigned")}</option>{data.staff.map((s:any)=><option key={s.id} value={s.id}>{s.name}</option>)}</select></>}<button type="submit">{t("Save")}</button></form><div>{(p.change_history||[]).map((h:any)=><div className="small" key={h.created_at+h.field_name}>{h.created_at} · {h.changed_by_name||t("Not recorded")} · {h.field_name}: {h.old_value||"—"} → {h.new_value||"—"}</div>)}</div></details>}</td><td>{money(p.monthly_bill)}<div className="small">{p.package_name||"—"} · {p.billing_period||"—"}</div></td><td>{money(p.amount)}</td><td title={t("VAT is not tracked in this ledger")}>—</td><td>{money(p.discount_amount)}</td><td>{p.balance_due==null?"—":money(p.balance_due)}</td><td>{p.payment_method||"—"}<div className="small">{p.transaction_id||p.reference||"—"}</div></td><td>{p.received_by_name||t("Not recorded")}</td><td>{p.approved_by_name||t("Not recorded")}</td><td>{p.entry_by_name||t("Not recorded")}</td><td><span className={"status "+(p.payment_status==="pending"?"pending":p.payment_status==="rejected"?"rejected":"")}>{p.payment_status||"completed"}</span>{data.canApprove&&p.payment_status==="pending"&&<><button type="button" aria-label={"Approve payment "+p.id} style={{display:"block",marginTop:4,padding:"5px 8px",fontSize:10,background:"#15803d"}} onClick={()=>{setSelectedPaymentIds([Number(p.id)]);setShowApprovalConfirm(true);}}>✓ {t("Approve")}</button><button type="button" aria-label={"Reject payment "+p.id} style={{display:"block",marginTop:4,padding:"5px 8px",fontSize:10,background:"#b91c1c"}} onClick={()=>{setSelectedPaymentIds([Number(p.id)]);setRejectReason("");setShowRejectConfirm(true);}}>✕ {t("Reject")}</button></>}{data.canCreate&&p.customer_id&&<BillReceiveButton id={p.customer_id} paid={p.balance_due!=null&&Number(p.balance_due)===0&&p.payment_status==="completed"}/>} {p.payment_status==="completed"&&p.approved_at&&p.invoice_id&&<a href={"/billing/payment-receipt?payment_id="+encodeURIComponent(String(p.id))} data-menu-key="print-receipt" target="_blank" rel="noopener noreferrer" style={{display:"block",marginTop:5,color:"#075985",fontWeight:700,fontSize:10}}>{t("Print Receipt")}</a>}</td></tr>)}</tbody><tfoot><tr><td colSpan={7}>{t("Current page totals")}</td><td>{money(pageTotals.monthlyBill)}</td><td>{money(pageTotals.received)}</td><td>—</td><td>{money(pageTotals.discount)}</td><td colSpan={5}></td></tr></tfoot></table>{!data.payments?.length&&<p className="muted" style={{textAlign:"center",padding:20}}>{t("No collection records found.")}</p>}</div>
  <div className="pages"><span>Showing {data.total?((data.page-1)*data.limit+1):0}–{Math.min(data.page*data.limit,data.total)} of {data.total} records · Page {data.page} of {data.pages}</span><span><a aria-disabled={data.page<=1} href={pageUrl(Math.max(1,data.page-1))}>{t("Previous")}</a>{pageItems.map((page,index)=>page===0?<span className="page-ellipsis" key={`page-ellipsis-${index}`}>…</span>:<a key={page} aria-current={page===data.page?"page":undefined} href={pageUrl(page)}>{page}</a>)}<a aria-disabled={data.page>=data.pages} href={pageUrl(Math.min(data.pages,data.page+1))}>{t("Next")}</a></span></div>
 </section></div>:<section className="panel provider-panel"><h2>{collectionTab==="webhook"?t("Webhook Payment History"):t("Paybill Payment History")}</h2><p className="muted">{collectionTab==="webhook"?"Gateway callback transactions from bKash, Nagad or SSLCommerz will appear here.":"Customer-initiated Paybill transactions from connected payment gateways will appear here."}</p><div className="notice"><b>{t("Provider integration pending.")}</b><br/>এই History tab প্রস্তুত। bKash, Nagad বা SSLCommerz API credentials, webhook URL ও signature verification configure হলে transaction এখানে দেখা যাবে। এখনো gateway সংযুক্ত নেই, তাই কোনো বাস্তব transaction দেখানো হচ্ছে না।</div><div className="tablewrap"><table><thead><tr><th>{t("Date / Time")}</th><th>{t("Gateway")}</th><th>{t("Transaction ID")}</th><th>{t("Customer Code")}</th><th>{t("Customer")}</th><th>{t("Amount")}</th><th>{t("Status")}</th></tr></thead><tbody><tr><td colSpan={7} style={{textAlign:"center",padding:22,color:"#64748b"}}>{t("No gateway transactions yet. History will appear here after API integration.")}</td></tr></tbody></table></div></section>}\n {showRejectConfirm&&<div className="customer-modal" role="dialog" aria-modal="true" aria-label={t("Confirm payment rejection")}><div className="customer-dialog" style={{maxWidth:460}}><div className="modal-head"><h2 style={{margin:0}}>{t("Reject Selected")}</h2><button type="button" onClick={()=>setShowRejectConfirm(false)} aria-label={t("Close")}>✕</button></div><p style={{fontSize:14,lineHeight:1.6}}>আপনি কি নির্বাচিত <b>{selectedPaymentIds.length}টি</b> Pending transaction reject করতে চান?</p><p className="muted">প্রতিটি rejection-এর কারণ audit history-তে থাকবে। Payment record মুছে যাবে না; পরে Rejected filter থেকে দেখা যাবে।</p><label htmlFor="payment-reject-reason">{t("Reason")}</label><textarea id="payment-reject-reason" rows={3} maxLength={500} required value={rejectReason} onChange={e=>setRejectReason(e.target.value)} placeholder={t("Reason for rejecting payment")}/><div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:18}}><button type="button" style={{background:"#64748b"}} disabled={bulkBusy} onClick={()=>setShowRejectConfirm(false)}>{t("Cancel")}</button><button type="button" style={{background:"#b91c1c"}} disabled={bulkBusy||!selectedPaymentIds.length||!rejectReason.trim()} onClick={()=>void rejectSelected()}>{bulkBusy?"Rejecting…":t("Reject")}</button></div></div></div>}
 {showApprovalConfirm&&<div className="customer-modal" role="dialog" aria-modal="true" aria-label={t("Confirm selected bill approval")}><div className="customer-dialog" style={{maxWidth:460}}><div className="modal-head"><h2 style={{margin:0}}>{t("Confirm Approval")}</h2><button type="button" onClick={()=>setShowApprovalConfirm(false)} aria-label={t("Close")}>✕</button></div><p style={{fontSize:14,lineHeight:1.6}}>আপনি কি নির্বাচিত <b>{selectedPaymentIds.length}টি</b> Pending transaction অনুমোদন করতে চান?</p><p className="muted">শুধু নির্বাচিত Pending বিলগুলোই approve হবে। আপনার নিজের জমা দেওয়া বিল অনুমোদন করা যাবে না।</p><div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:18}}><button type="button" style={{background:"#64748b"}} disabled={bulkBusy} onClick={()=>setShowApprovalConfirm(false)}>{t("Cancel")}</button><button type="button" style={{background:"#15803d"}} disabled={bulkBusy||!selectedPaymentIds.length} onClick={()=>void approveSelected()}>{bulkBusy?"Approving…":"Confirm Approval"}</button></div></div></div>}
 </>}
 {(linked||customerModal)&&<div data-bill-receive="" className={linked?"linked-collection":"customer-modal"} role={linked?"region":"dialog"} aria-modal={linked?undefined:true} aria-label={t("Bill Receive")} onClick={e=>{if(!linked&&e.target===e.currentTarget)setCustomerModal(false);}}><div className="customer-dialog receive-card"><div className="modal-head">{linked?<h1>{t("Bill Receive")}</h1>:<h2 style={{margin:0}}>{t("Bill Receive")}</h2>}{linked?<Link to="/billing/collections">{t("Daily Bill Collection")} ↗</Link>:<button type="button" onClick={()=>setCustomerModal(false)} aria-label={t("Close")}>✕</button>}</div>
 {!linked&&<><p className="muted">{t("Search by Customer Code, customer name or mobile number.")}</p>
 <label>{t("Search Customer")}</label><input autoFocus value={customerQuery} onChange={e=>{setCustomerQuery(e.target.value);setSelectedCustomer(null);setInvoiceId("");setAmount("");}} placeholder={t("Enter Customer Code / Name / Mobile")} aria-label={t("Search customer")}/>
 {customerLoading&&<p className="muted">{t("Searching customers…")}</p>}
 {!customerLoading&&customerQuery.trim().length>=2&&customerResults.length===0&&<p className="muted">{t("No customer found. Try another code, name or mobile.")}</p>}
 {customerResults.map((customer:any)=><button type="button" className="customer-result" key={customer.id} onClick={()=>{if(!data.invoices.some((i:any)=>Number(i.customer_id)===Number(customer.id))){navigate("/billing/collections?customer_id="+customer.id);return;}setSelectedCustomer(customer);setEntryCustomerCode(customer.client_code||"");setPayerName(customer.name||"");setPayerPhone(customer.phone||"");setCustomerQuery("");setInvoiceId("");setAmount("");}}><strong>{customer.name}</strong><span>Code: {customer.client_code||"—"} · ID: {customer.id} · Mobile: {customer.phone||"—"}</span><span>PPPoE: {customer.username||"—"} · Package: {customer.package_name||"—"} · Status: {customer.status||"—"}</span></button>)}
 {customerQuery.trim().length<2&&<p className="muted">{t("Enter at least 2 characters to search.")}</p>}</>}
 {selectedCustomer&&<section className="receive-account" data-erp-style="receive-customer" aria-label={t("Customer")}>
   <div className="receive-person"><span className="receive-avatar" aria-hidden="true">{String(selectedCustomer.name||"?").trim().slice(0,1)}</span>
     <div><strong>{selectedCustomer.name}</strong><small>{[selectedCustomer.client_code,selectedCustomer.username!==selectedCustomer.client_code&&selectedCustomer.username,selectedCustomer.phone].filter(Boolean).join(" · ")}</small></div>
   </div>
   {selected&&<div className="receive-due"><small>{bn?"ইনভয়েসের বকেয়া":"Invoice due"}</small><strong>{money(Math.max(0,Number(selected.amount)-Number(selected.received||0)))}</strong></div>}
   <div className="receive-account-links"><details><summary>{bn?"সংযোগের তথ্য":"Connection details"}</summary>
     <dl>{[[t("Package"),selectedCustomer.package_name],[t("Monthly Bill"),money(selectedCustomer.monthly_bill)],[t("Zone"),selectedCustomer.zone_name],[t("Address"),selectedCustomer.address],[t("Expire Date"),selectedCustomer.expire_date],[t("Billing Status"),selectedCustomer.billing_status]].filter(([,v])=>Boolean(v)).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
   </details>{linked&&<Link to={"/customers/"+linked.id+"?tab=payments"}>{bn?"আদায়ের ইতিহাস":"Payment history"} ↗</Link>}</div>
 </section>}
 {linked&&!customerInvoices.length&&<p className="receive-empty" role="status">{bn?"এই গ্রাহকের আদায়যোগ্য ইনভয়েস নেই।":"This customer has no outstanding invoice to collect."}</p>}
 {data.canCreate&&(!linked||customerInvoices.length>0)&&<form className="receive-form" onSubmit={submit}>
   {!linked&&<div className="receive-grid"><label>{t("Customer Code *")}<input required maxLength={80} value={entryCustomerCode} onChange={e=>setEntryCustomerCode(e.target.value)} placeholder={t("Enter exact Customer Code (not PPPoE Username)")}/></label>
     {selectedCustomer&&<button className="receive-change" type="button" onClick={()=>{setSelectedCustomer(null);setEntryCustomerCode("");setPayerName("");setPayerPhone("");setInvoiceId("");setAmount("");setCustomerQuery("");}}>{t("Change Customer")}</button>}</div>}
   <div className="receive-grid">
     <label>{t("Invoice *")}<select required disabled={!selectedCustomer||!customerInvoices.length} value={invoiceId} onChange={e=>{
       const id=e.target.value;setInvoiceId(id);const bill=customerInvoices.find((x:any)=>String(x.id)===id);
       setAmount(bill?Math.max(0,Number(bill.amount)-Number(bill.received||0)).toFixed(2):"");
     }}><option value="">{bn?"ইনভয়েস বেছে নিন":"Select invoice"}</option>{customerInvoices.map((i:any)=><option key={i.id} value={i.id}>{i.invoice_number} · {money(Math.max(0,Number(i.amount)-Number(i.received||0)))}</option>)}</select></label>
     <label>{t("Received amount (BDT) *")}<input type="number" min="0.01" max="100000000" step="0.01" required value={amount} onChange={e=>setAmount(e.target.value)}/></label>
     <div className="receive-method">
     <label>{t("Payment method *")}<select data-collection-method="" value={method} onChange={e=>setMethod(e.target.value)}>{[["cash","Cash"],["bank","Bank"],["bkash","bKash"],["nagad","Nagad"],["rocket","Rocket"],["sslcommerz","SSLCommerz"],["manual_send_money","Manual Send Money"],["other","Other"]].map(([id,label])=><option key={id} value={id}>{t(label)}</option>)}</select></label>
       <button type="button" data-collection-cash="" className="receive-cash" aria-pressed={method==="cash"} onClick={()=>setMethod("cash")}>{t("Cash")}</button>
     </div>
     <label>{t("Received Date")}<input type="date" required value={paymentDate} min={data.canBackdate?undefined:todayDhaka} max={todayDhaka} onChange={e=>setPaymentDate(e.target.value)}/></label>
   </div>
   {selected&&Number(amount)>0&&<div className="receive-allocation" aria-live="polite">
     <span>{bn?"বিলে জমা":"Applied to bill"} <b>{money(appliedCash/100)}</b></span>
     <span>{bn?"বাকি বকেয়া":"Remaining due"} <b>{money(remainingDue)}</b></span>
     <span>{bn?"অগ্রিম":"Advance"} <b>{money(advanceCash)}</b></span>
   </div>}
   <div className="receive-extras" role="group" aria-label={bn?"আদায়ের বিস্তারিত":"Collection details"}><strong>{bn?"আদায়ের বিস্তারিত":"Collection details"}</strong>
     <div className="receive-grid">
       <label>{t("Received By — actual collector")}{data.canAssignReceiver?<select value={receiverId} onChange={e=>setReceiverId(e.target.value)}><option value="">{t("Not assigned")}</option>{data.staff.map((s:any)=><option key={s.id} value={s.id}>{s.name}</option>)}</select>:<input readOnly value={data.entryByName}/>}</label>
       {data.canDiscount&&<label>{t("Discount (BDT)")}<input type="number" min="0" max="100000000" step="0.01" value={discount} onChange={e=>setDiscount(e.target.value)}/></label>}
       <label>{t("Receive From / Payer Name")}<input required value={payerName} onChange={e=>setPayerName(e.target.value)} maxLength={120}/></label>
       <label>{t("Payer Mobile (if different)")}<input type="tel" value={payerPhone} onChange={e=>setPayerPhone(e.target.value)} maxLength={30}/></label>
       <label>{t("Transaction / Reference")}<input value={reference} onChange={e=>setReference(e.target.value)} maxLength={100}/></label>
       <label>{t("Note / Remarks")}<textarea rows={1} maxLength={500} value={notes} onChange={e=>setNotes(e.target.value)}/></label>
     </div>
     {selected&&<small>{t("Bill Month")} {selected.billing_period||"—"} · {t("Invoice total")} {money(selected.amount)} · {t("Applied / pending")} {money(selected.received)} · {t("Entry By")} {data.entryByName}</small>}
   </div>
   <footer className="receive-submit"><button data-erp-style="receive-submit" type="submit" disabled={saving||!entryCustomerCode.trim()||!amount||(linked&&!selected)}>{saving?t("Saving…"):t("Receive Bill")}</button></footer>
 </form>}
 {notice&&<div className="notice" role="status">{notice}</div>}

 </div></div>}
 </main>;
}

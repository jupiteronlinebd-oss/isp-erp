import "../styles/bill-receive.css";
import { readReferencedMonths } from "../lib/payment-referenced-months";
import {requirePrint} from "../lib/ui-settings.server";
import { printedBrand } from "../lib/invoice-presentation";
import { QuickCollectDialog, type BillingStatusActionProps } from "../components/BillingStatusAction";
import { useUiLanguage } from "../lib/use-ui-language";
import { Form, Link, useLoaderData, useRevalidator } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import {canDeleteCollection,canReverseCollection,isScopedCollectionAdmin} from "../lib/daily-collection-permissions.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { useEffect, useRef, useState } from "react";

const PAGE_SIZES = [10,25,50,100,250,500,1000];
const METHODS = ["cash", "bank", "bank_transfer", "bkash", "nagad", "rocket", "sslcommerz", "manual_send_money", "other"];
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const db=env.DB;
 const session=await getStaffSession(env,request);
 if(!session || !hasPermission(session,"payments.view")) throw new Response("Payment view permission required",{status:403});
 const canApprove=hasPermission(session,"payments.approve");
 const canDelete=canDeleteCollection(session);
 const canReverse=canApprove&&canReverseCollection(session);
 const scopedCollectionAdmin=isScopedCollectionAdmin(session);
 const canEditEntry=hasPermission(session,"payments.entry.edit");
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
 function collectionStaffIds(values:readonly string[]):string[]{
  const result=new Set<string>();
  for(const raw of values.slice(0,300)){
   if(!/^\d{1,16}$/.test(raw))continue;
   const id=Number(raw);
   if(Number.isSafeInteger(id)&&id>0)result.add(String(id));
  }
  return [...result];
 }
 const receivedBy=collectionStaffIds(url.searchParams.getAll("received_by"));
 const approvedBy=collectionStaffIds(url.searchParams.getAll("approved_by"));
 const entryBy=collectionStaffIds(url.searchParams.getAll("entry_by"));
 const username=(url.searchParams.get("username")||"").trim().slice(0,80);
 const q=(url.searchParams.get("q")||"").trim().slice(0,100);
 const zone=(url.searchParams.get("zone")||"").trim().slice(0,20);
 const where:string[]=["(lower(p.payment_status)<>'rejected' OR NOT EXISTS(SELECT 1 FROM erp_audit_logs a WHERE a.entity_type='payment' AND a.entity_id=CAST(p.id AS TEXT) AND a.module='payments' AND a.action='payment.deleted'))"]; const args:(string|number)[]=[];
 const exactPaymentId=Number(url.searchParams.get("payment_id"));
 if(Number.isSafeInteger(exactPaymentId)&&exactPaymentId>0){where.push("p.id=?");args.push(exactPaymentId);}
 if(from && /^\d{4}-\d{2}-\d{2}$/.test(from)){where.push("date(p.payment_date)>=date(?)");args.push(from);}
 if(to && /^\d{4}-\d{2}-\d{2}$/.test(to)){where.push("date(p.payment_date)<=date(?)");args.push(to);}
 if(METHODS.includes(method)){where.push("lower(p.payment_method)=?");args.push(method);}
 if(["completed","pending","failed","refunded","rejected","reversed"].includes(status)){where.push("lower(p.payment_status)=?");args.push(status);}
 if(/^\d+$/.test(zone)){where.push("z.id=?");args.push(Number(zone));}
 if(receivedBy.length){where.push("p.received_by IN (SELECT CAST(value AS INTEGER) FROM json_each(?))");args.push(JSON.stringify(receivedBy));}
 if(approvedBy.length){where.push("p.approved_by IN (SELECT CAST(value AS INTEGER) FROM json_each(?))");args.push(JSON.stringify(approvedBy));}
 if(entryBy.length){where.push("p.entry_by IN (SELECT CAST(value AS INTEGER) FROM json_each(?))");args.push(JSON.stringify(entryBy));}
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
 const referencedMonthsAvailable=(await db.prepare("PRAGMA table_info(payments)").all<{name:string}>()).results.some(column=>column.name==="referenced_months_json");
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
   let canPrintInvoice=false;
   if(hasPermission(session,"billing.view")){
     try{await requirePrint(db,session,"invoice");canPrintInvoice=true;}catch{/* Unavailable print entitlement does not block collection. */}
   }
   const entryRequest=url.searchParams.get("collection_request");
   return {initialCustomer,invoices:customerInvoices,entry_period:entryPeriod,
     entry_request:entryRequest!==null&&/^[1-9]\d{0,9}$/.test(entryRequest)?entryRequest:null,staff,staffId:session.staffId,entryByName:session.name,
     canCreate,canCreateInvoice,canAssignReceiver,canBackdate,canDiscount,canEditRemarks,canPrintInvoice,referencedMonthsAvailable};
 }
 const scopedWhere=[...where,...(adminScope?[]:[staffCustomerScopeSql])];
 const clause=scopedWhere.length?"WHERE "+scopedWhere.join(" AND "):"";
 const scopedArgs=[...args,...scopeArgs];
 const count=await db.prepare(`SELECT COUNT(*) AS total FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' ${clause}`).bind(...scopedArgs).first<{total:number}>();
 const total=Number(count?.total||0); const limit=showAll?Math.max(total,1):selectedLimit; const pages=Math.max(1,Math.ceil(total/limit)); const current=Math.min(page,pages);
 const {results:payments}=await db.prepare(`
   SELECT p.id,p.invoice_id,p.customer_id,p.received_by,p.entry_by,p.approved_by,(p.amount+p.advance_amount) AS amount,p.amount AS applied_amount,p.advance_amount,p.discount_amount,p.payment_method,p.transaction_id,p.reference,p.payment_date,p.payment_status,p.approved_at,p.notes,p.created_at,
   CASE WHEN lower(p.payment_status)='rejected' THEN (SELECT CASE WHEN json_valid(a.after_json) THEN json_extract(a.after_json,'$.reason') END FROM erp_audit_logs a WHERE a.entity_type='payment' AND a.entity_id=CAST(p.id AS TEXT) AND a.module='payments' AND a.action='payment.rejected' ORDER BY a.id DESC LIMIT 1) END AS rejection_reason,
   CASE WHEN p.payment_status IN ('completed','reversed') THEN (SELECT CASE WHEN json_valid(a.after_json) THEN json_extract(a.after_json,'$.reason') END FROM erp_audit_logs a WHERE a.entity_type='payment' AND a.entity_id=CAST(p.id AS TEXT) AND a.module='payments' AND a.action=CASE WHEN p.payment_status='reversed' THEN 'payment.reversed' ELSE 'payment.completed' END ORDER BY a.id DESC LIMIT 1) END AS approval_reason,
   ${referencedMonthsAvailable?"p.referenced_months_json,":""}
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
  // Keep each bounded page-history batch below the D1 bind limit.
  const historyChunks: number[][]=[];
  for(let i=0;i<paymentIds.length;i+=200)historyChunks.push(paymentIds.slice(i,i+200));
  const histories=await Promise.all(historyChunks.map(ids=>db.prepare(`SELECT payment_id,id,field_name,old_value,new_value,created_at,changed_by_name FROM (SELECT h.payment_id,h.id,h.field_name,h.old_value,h.new_value,h.created_at,s.name AS changed_by_name,ROW_NUMBER() OVER (PARTITION BY h.payment_id ORDER BY h.created_at DESC,h.id DESC) AS row_number FROM payment_change_history h LEFT JOIN staff s ON s.id=h.changed_by WHERE h.payment_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))) WHERE row_number<=30 ORDER BY created_at DESC,id DESC`).bind(JSON.stringify(ids)).all()));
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
  const reportBrand=await printedBrand(db,"collection");
  return {reportBrand,payments:payments.map(({referenced_months_json,...p}:any)=>({...p,referenced_months:readReferencedMonths(referenced_months_json)})),referencedMonthsAvailable,invoices,staff,zones,summary,methodTotals,due,total,page:current,pages,limit,showAll,from,to,period,periodValue,method,status,receivedBy,approvedBy,entryBy,username,q,zone,canApprove,canDelete,canReverse,canEditEntry,scopedCollectionAdmin,canCreate,canAssignReceiver,canBackdate,canDiscount,canEditRemarks,entryByName:session.name,staffId:session.staffId,initialCustomer};
}
const ledgerDayFormat=new Intl.DateTimeFormat("en-GB",{day:"2-digit",month:"short",year:"numeric",timeZone:"Asia/Dhaka"});
const ledgerClockFormat=new Intl.DateTimeFormat("en-GB",{hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23",timeZone:"Asia/Dhaka"});
function ledgerTimestamp(value:unknown,entry=false){
 const raw=typeof value==="string"?value.trim():"";
 const match=raw.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/i);
 if(!match)return null;
 const [_,day,clock,seconds,fraction,zone]=match;
 const calendar=new Date(day+"T00:00:00Z");
 if(Number.isNaN(calendar.getTime())||calendar.toISOString().slice(0,10)!==day)return null;
 if(!clock)return {day:ledgerDayFormat.format(calendar),time:null,iso:day};
 const sourceIso=day+"T"+clock+(seconds||"")+(fraction||"")+(zone||"");
 const moment=new Date(sourceIso+(zone?"":"Z"));
 if(Number.isNaN(moment.getTime()))return null;
 if(!zone&&!entry)return {day:ledgerDayFormat.format(calendar),time:clock+(seconds||""),iso:sourceIso};
 return {day:ledgerDayFormat.format(moment),time:seconds?ledgerClockFormat.format(moment):ledgerClockFormat.format(moment).slice(0,5),iso:moment.toISOString()};
}
function CollectionDateTime({paid,entered,timeLabel}:{paid:unknown;entered:unknown;timeLabel:string}){
 const payment=ledgerTimestamp(paid),entry=ledgerTimestamp(entered,true);
 return <div className="collection-date-time">
   {payment?<time dateTime={payment.iso}><span>{payment.day}</span>{payment.time&&<strong>{payment.time}</strong>}</time>:<span>—</span>}
   {entry&&!payment?.time&&<div className="collection-recorded-time" title={timeLabel}><time aria-label={timeLabel+": "+entry.day+(entry.time?" "+entry.time:"")} dateTime={entry.iso}>{(entry.day!==payment?.day||!entry.time)&&entry.day}{entry.time&&<>{entry.day!==payment?.day?" · ":""}<strong>{entry.time}</strong></>}</time></div>}
 </div>;
}
const money=(v:unknown)=>"৳"+Number(v||0).toLocaleString("en-BD",{minimumFractionDigits:2,maximumFractionDigits:2});
const csvCell=(v:unknown)=>'"'+String(v??"").replace(/"/g,'""')+'"';

type StaffFilterName="received_by"|"approved_by"|"entry_by";
const selectedStaffIds=(value:string[]|string|undefined)=>Array.isArray(value)?value:value?[value]:[];
function CollectionStaffFilter({name,label,all,selected,staff,bn}:{name:StaffFilterName;label:string;all:string;selected:string[];staff:{id:number|string;name:string}[];bn:boolean}){
 const [ids,setIds]=useState(selected),[query,setQuery]=useState("");
 const control=useRef<HTMLDivElement>(null),picker=useRef<HTMLDetailsElement>(null),search=useRef<HTMLInputElement>(null);
 const options=[...staff,...selected.filter(id=>!staff.some(member=>String(member.id)===id)).map(id=>({id,name:"#"+id}))];
 const matches=options.filter(member=>member.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
 useEffect(()=>{
  const dismiss=(event:Event)=>{
   const current=control.current, details=picker.current;
   if(!current||!details?.open)return;
   const inside=event.composedPath().includes(current)||(event.target instanceof Node&&current.contains(event.target));
   if(!inside)details.open=false;
  };
  const types=["pointerdown","touchstart","click","focusin"];
  for(const type of types)document.addEventListener(type,dismiss,{capture:true,passive:true});
  return()=>{for(const type of types)document.removeEventListener(type,dismiss,true);};
 },[]);
 const toggle=(id:string)=>setIds(current=>current.includes(id)?current.filter(value=>value!==id):[...current,id]);
 return <div className="filter-field" ref={control}><span>{label}</span><div className="collection-staff-field">
   {ids.map(id=>{const title=options.find(member=>String(member.id)===id)?.name??"#"+id;return <button key={id} type="button" className="collection-staff-chip" aria-label={(bn?"বাদ দিন: ":"Remove ")+title} onClick={()=>toggle(id)}>× {title}</button>;})}
   <details ref={picker} className="collection-staff-filter" onToggle={()=>{if(picker.current?.open){setQuery("");search.current?.focus({preventScroll:true});}}}>
    <summary aria-label={label}>{ids.length===0?all:""}</summary>
    <div className="collection-staff-options" onKeyDown={e=>{if(e.key==="Escape"&&picker.current){e.preventDefault();picker.current.open=false;picker.current.querySelector("summary")?.focus();}}}>
     <input ref={search} className="collection-staff-search" type="text" role="searchbox" inputMode="search" aria-label={bn?"স্টাফ খুঁজুন":"Search staff"} placeholder={bn?"নাম খুঁজুন":"Search by name"} value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault();}}/>
     <div className="collection-staff-results" role="group" aria-label={label}>
      {matches.map(member=>{const id=String(member.id);return <button type="button" key={id} aria-pressed={ids.includes(id)} onClick={()=>toggle(id)}>{member.name}{ids.includes(id)&&<small aria-hidden="true">✓</small>}</button>;})}
      {!matches.length&&<small role="status">{bn?"কোনো নাম পাওয়া যায়নি":"No matching staff"}</small>}
     </div>
     {ids.length>0&&<button className="collection-staff-clear" type="button" onClick={()=>setIds([])}>{bn?"বাছাই মুছুন":"Clear selection"}</button>}
    </div>
   </details>
   {ids.map(id=><input key={id} type="hidden" name={name} value={id}/>)}
  </div></div>;
}
function CollectionStaffFilterFields({filters}:{filters:readonly (readonly [StaffFilterName,string[]])[]}){
 return <>{filters.flatMap(([name,ids])=>ids.map(id=><input key={name+":"+id} type="hidden" name={name} value={id}/>))}</>;
}

export default function DailyCollection(){
 const data=useLoaderData<typeof loader>();
 return <CollectionView key={data.initialCustomer?.id??"ledger"} data={data}/>;
}
function CollectionView({data}:{data:any}){
 const {t,language}=useUiLanguage(),bn=language==="bn";
 const linked=data.initialCustomer;
 const pageTotals=(data.payments||[]).reduce((totals:{monthlyBill:number;received:number;discount:number},p:any)=>{
  totals.monthlyBill+=Number(p.monthly_bill||0);
  if(p.payment_status==="completed"){totals.received+=Number(p.amount||0);totals.discount+=Number(p.discount_amount||0);}
  return totals;
 },{monthlyBill:0,received:0,discount:0});
 const pageDueByInvoice=new Map<number,number>();
 for(const p of data.payments||[])if(p.invoice_id&&p.balance_due!=null)pageDueByInvoice.set(Number(p.invoice_id),Number(p.balance_due));
 const pageDue=[...pageDueByInvoice.values()].reduce((total,due)=>total+due,0);
 const revalidator=useRevalidator();
 const ledgerSearchInput=useRef<HTMLInputElement>(null);
 const ledgerSearchTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
 const ledgerSearchComposing=useRef(false),lastLedgerSubmit=useRef<string|null>(null);
 const cancelLedgerSearch=()=>{if(ledgerSearchTimer.current!==null){clearTimeout(ledgerSearchTimer.current);ledgerSearchTimer.current=null;}};
 const queueLedgerSearch=(input:HTMLInputElement)=>{
   cancelLedgerSearch();
   const q=input.value.trim();
   if(ledgerSearchComposing.current||q.length===1||(q===data.q&&lastLedgerSubmit.current===null)||q===lastLedgerSubmit.current)return;
   ledgerSearchTimer.current=setTimeout(()=>{
    ledgerSearchTimer.current=null;
    if(input.isConnected&&!ledgerSearchComposing.current)input.form?.requestSubmit();
   },450);
 };
 const ledgerSearchScope=JSON.stringify([data.period,data.periodValue,data.from,data.to,data.zone,data.username,data.status,data.method,data.limit,data.showAll,data.receivedBy,data.approvedBy,data.entryBy]);
 useEffect(()=>()=>{cancelLedgerSearch();lastLedgerSubmit.current=null;},[ledgerSearchScope]);
 useEffect(()=>{
  if(data.q===lastLedgerSubmit.current){lastLedgerSubmit.current=null;return;}
  if(lastLedgerSubmit.current===null&&ledgerSearchTimer.current===null&&ledgerSearchInput.current)ledgerSearchInput.current.value=data.q||"";
 },[data.q]);
 const [phoneFilters,setPhoneFilters]=useState(false);
 const [collectionTab,setCollectionTab]=useState<"collected"|"webhook"|"paybill">("collected");
 const [customerModal,setCustomerModal]=useState(false);
 const [customerQuery,setCustomerQuery]=useState("");
 const [customerResults,setCustomerResults]=useState<any[]>([]); const [customerLoading,setCustomerLoading]=useState(false);
 const opener=useRef<HTMLElement|null>(null);
 const [collect,setCollect]=useState<BillingStatusActionProps|null>(()=>linked&&data.canCreate
   ?{customerId:Number(linked.id),customerName:linked.name,customerCode:linked.client_code,phone:linked.phone,period:data.entry_period||undefined,status:"unpaid",allowed:true,canViewPayments:true}:null);
 const openCollection=(customer:any, trigger?:HTMLElement, status:BillingStatusActionProps["status"]="unpaid")=>{
   const id=Number(customer.id);
   if(!data.canCreate||!Number.isSafeInteger(id)||id<=0)return;
   if(trigger)opener.current=trigger;
   setCustomerModal(false);setCustomerQuery("");setCustomerResults([]);
   setCollect({customerId:id,customerName:customer.name||"",customerCode:customer.client_code||"",phone:customer.phone,status,allowed:true,canViewPayments:true});
 };
 const restoreFocus=()=>{if(typeof window!=="undefined")window.requestAnimationFrame(()=>opener.current?.focus());};
 const closeCollection=()=>{setCollect(null);restoreFocus();};
 const closePicker=()=>{setCustomerModal(false);setCustomerQuery("");restoreFocus();};
 const [selectedPaymentIds,setSelectedPaymentIds]=useState<number[]>([]);
 const [rowDecisionId,setRowDecisionId]=useState<number|null>(null);
 const [showApprovalConfirm,setShowApprovalConfirm]=useState(false);
 const [approvalReason,setApprovalReason]=useState("");
 const approveInFlight=useRef(false);
 const [showRejectConfirm,setShowRejectConfirm]=useState(false);
 const [showDeleteConfirm,setShowDeleteConfirm]=useState(false);
 const [deleteReason,setDeleteReason]=useState("");
 const deleteInFlight=useRef(false);
 const deleteOpener=useRef<HTMLButtonElement|null>(null);
 const deleteDialog=useRef<HTMLDivElement|null>(null);
 useEffect(()=>{
   if(!showDeleteConfirm)return;
   deleteDialog.current?.querySelector("textarea")?.focus();
   const focusTarget=deleteOpener.current;
   return ()=>{if(focusTarget?.isConnected)focusTarget.focus();};
 },[showDeleteConfirm]);
 const [rejectReason,setRejectReason]=useState("");
 const rejectInFlight=useRef(false);
 const [bulkBusy,setBulkBusy]=useState(false);
 const [bulkNotice,setBulkNotice]=useState("");
 const [reverseId,setReverseId]=useState<number|null>(null);
 const [reverseReason,setReverseReason]=useState("");
 const [reverseError,setReverseError]=useState("");
 const reverseBusy=useRef(false);
 const reversePayment=async()=>{
   if(!data.canReverse||reverseId===null||!reverseReason.trim()||reverseBusy.current||bulkBusy)return;
   reverseBusy.current=true;setBulkBusy(true);setReverseError("");
   try{
     const r=await fetch("/api/payments/approvals",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
       body:JSON.stringify({decision:"reverse",payment_id:reverseId,reason:reverseReason.trim(),confirmed:true})});
     const j=await r.json() as {success?:boolean;error?:string};
     if(!r.ok||!j.success)throw new Error(j.error||"Accounting reversal could not be saved.");
     setReverseId(null);setReverseReason("");setBulkNotice(bn?"খাতায় রিভার্সাল হয়েছে। কোনো টাকা ফেরত পাঠানো হয়নি।":"Accounting reversal recorded. No money was sent or refunded.");revalidator.revalidate();
   }catch(e){setReverseError(e instanceof Error?e.message:"Accounting reversal could not be saved.");}
   finally{reverseBusy.current=false;setBulkBusy(false);}
 };

 const pendingPageIds:number[]=(data.payments||[]).filter((p:any)=>p.payment_status==="pending").map((p:any)=>Number(p.id));
 const togglePayment=(id:number,checked:boolean)=>setSelectedPaymentIds(old=>checked?[...new Set([...old,id])]:old.filter(x=>x!==id));
 const togglePage=(checked:boolean)=>setSelectedPaymentIds(old=>checked?[...new Set([...old,...pendingPageIds])]:old.filter(id=>!pendingPageIds.includes(id)));
 const decisionPaymentIds=(rowDecisionId===null?selectedPaymentIds:[rowDecisionId]).filter(id=>pendingPageIds.includes(id));
 const rejectSelected=async()=>{
  if(!data.canApprove||!showRejectConfirm||rejectInFlight.current)return;
  const reason=rejectReason.trim();
  if(!decisionPaymentIds.length||bulkBusy||!reason)return;
  rejectInFlight.current=true;setBulkBusy(true);setBulkNotice("");
  try{
   const response=await fetch("/api/payments/approvals",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({payment_ids:decisionPaymentIds,decision:"reject",reason})});
   const result=await response.json() as {success?:boolean;message?:string;error?:string};
   if(!response.ok||!result.success)throw new Error(result.error||"Rejection failed");
   setBulkNotice(result.message||"Selected payments rejected; audit history retained.");
   setSelectedPaymentIds([]);setShowRejectConfirm(false);setRejectReason("");revalidator.revalidate();
  }catch(error){setBulkNotice(error instanceof Error?error.message:"Rejection failed");}
  finally{rejectInFlight.current=false;setBulkBusy(false);}
 };
 const deleteSelected=async()=>{
  const ids=selectedPaymentIds.filter(id=>pendingPageIds.includes(id));
  const reason=deleteReason.trim();
  if(!data.canDelete||!showDeleteConfirm||deleteInFlight.current||bulkBusy||!reason||ids.length<1||ids.length>30)return;
  deleteInFlight.current=true;setBulkBusy(true);setBulkNotice("");
  try{
   const response=await fetch("/api/payments/approvals",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({payment_ids:ids,decision:"delete",reason,confirmed:true})});
   const result=await response.json() as {success?:boolean;message?:string;error?:string};
   if(!response.ok||!result.success)throw new Error(result.error||t("Delete failed"));
   setBulkNotice(result.message||t("Selected pending payments removed; audit history retained."));
   setSelectedPaymentIds([]);setShowDeleteConfirm(false);setDeleteReason("");revalidator.revalidate();
  }catch(error){setBulkNotice(error instanceof Error?error.message:t("Delete failed"));}
  finally{deleteInFlight.current=false;setBulkBusy(false);}
 };
 const approveSelected=async()=>{
  const ids=decisionPaymentIds;
  if(!data.canApprove||!showApprovalConfirm||approveInFlight.current||!ids.length||bulkBusy)return;
  const reason=approvalReason.trim();
  approveInFlight.current=true;setBulkBusy(true);setBulkNotice("");
  try{
   const response=await fetch("/api/payments/approvals",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({payment_ids:ids,decision:"approve",...(reason?{reason}:{})})});
   const result=await response.json() as {success?:boolean;message?:string;error?:string};
   if(!response.ok||!result.success)throw new Error(result.error||"Approval failed");
   setBulkNotice(result.message||"Selected payments approved");
   setSelectedPaymentIds([]);setShowApprovalConfirm(false);setApprovalReason("");revalidator.revalidate();
  }catch(error){setBulkNotice(error instanceof Error?error.message:"Approval failed");}
  finally{approveInFlight.current=false;setBulkBusy(false);}
 };
 useEffect(()=>{if(!customerModal)return;const term=customerQuery.trim();if(term.length<2){setCustomerResults([]);setCustomerLoading(false);return;}const controller=new AbortController();setCustomerLoading(true);const timer=setTimeout(async()=>{try{const response=await fetch("/api/customers?q="+encodeURIComponent(term)+"&page=1&limit=12",{credentials:"same-origin",cache:"no-store",signal:controller.signal});const json=await response.json() as {success?:boolean;data?:any[]};setCustomerResults(response.ok&&json.success?json.data||[]:[]);}catch(e){if(!(e instanceof DOMException&&e.name==="AbortError"))setCustomerResults([]);}finally{if(!controller.signal.aborted)setCustomerLoading(false);}},250);return()=>{clearTimeout(timer);controller.abort();};},[customerModal,customerQuery]);

 const updatePayment=async(paymentId:number,values:Record<string,unknown>)=>{
  setBulkNotice("");
  try{
   const response=await fetch("/api/payments",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({intent:"update",payment_id:paymentId,...values})});
   const body:unknown=await response.json();
   if(!body||typeof body!=="object"||Array.isArray(body))throw new Error("Unexpected response");
   const result=body as Record<string,unknown>;
   if(response.ok&&result.success===true){
    setBulkNotice(typeof result.message==="string"&&result.message?result.message:t("Update complete"));
    revalidator.revalidate();return;
   }
   if(result.success===false){
    setBulkNotice(typeof result.error==="string"&&result.error?result.error:typeof result.message==="string"&&result.message?result.message:t("Update failed"));return;
   }
   throw new Error("Unconfirmed response");
  }catch{setBulkNotice(t("Update could not be confirmed. Refresh the collection list before retrying."));}
 };
   const appliedStaffFilters=[["received_by",selectedStaffIds(data.receivedBy)],["approved_by",selectedStaffIds(data.approvedBy)],["entry_by",selectedStaffIds(data.entryBy)]] as const;
   const pageUrl=(p:number)=>{const params=new URLSearchParams();params.set("page",String(p));params.set("limit",data.showAll?"all":String(data.limit));if(data.initialCustomer?.id)params.set("customer_id",String(data.initialCustomer.id));for(const [k,v] of [["from",data.from],["to",data.to],["period",data.period],["period_value",data.periodValue],["method",data.method],["status",data.status],["username",data.username],["q",data.q],["zone",data.zone]])if(v)params.set(k,v);for(const [k,ids] of appliedStaffFilters)for(const id of ids)params.append(k,id);return "/billing/collections?"+params.toString();};
  const pageItems=(()=>{if(data.pages<=7)return Array.from({length:data.pages},(_,i)=>i+1);const items=[1];const start=Math.max(2,data.page-1);const end=Math.min(data.pages-1,data.page+1);if(start>2)items.push(0);for(let page=start;page<=end;page++)items.push(page);if(end<data.pages-1)items.push(0);items.push(data.pages);return items;})();
 const exportCsv=()=>{const rows=[["Date","Customer Code","PPPoE Username","Customer Name","Mobile","Remarks","Monthly Bill","Received","Discount","Balance Due","Payment Method","Entry By","Received By","Approved By"],...data.payments.map((p:any)=>[p.payment_date,p.client_code,p.username,p.customer_name,p.customer_phone,p.notes,p.monthly_bill,p.amount,p.discount_amount,p.balance_due,p.payment_method,p.entry_by_name,p.received_by_name,p.approved_by_name])];const csv="\uFEFF"+rows.map((row:any[])=>row.map(csvCell).join(",")).join("\r\n");const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8;"}));const a=document.createElement("a");a.href=url;a.download="jupiterbd-daily-bill-collection.csv";a.click();URL.revokeObjectURL(url);};
 return <main className="collection">
 {!linked&&collectionTab==="collected"&&<section className="collection-report-print" aria-label={t("Printable daily collection report")}>
  {data.reportBrand&&<header className="collection-report-brand">
    <img alt="" src={data.reportBrand.logo} width="66" height="52" loading="eager"/>
    <div><strong>{data.reportBrand.companyName}</strong>{data.reportBrand.address&&<address>{data.reportBrand.address}</address>}</div>
  </header>}
  <h1>{t("Daily Bill Collection")}</h1>
  <p>{data.from||"—"} {t("to")} {data.to||"—"} · {t("Page")} {data.page} / {data.pages} · {data.payments?.length||0} {t("records on this page")}</p>
  <table>
   <thead><tr>{["Date / Time","Customer / Code","Status","Payment Method","Monthly Bill","Received","Discount","Balance Due","Staff","Note / Remarks"].map(label=><th key={label}>{t(label)}</th>)}</tr></thead>
   <tbody>{data.payments?.map((p:any)=><tr key={p.id}>
    <td><CollectionDateTime paid={p.payment_date} entered={p.created_at} timeLabel={t("Recorded time, Asia/Dhaka")}/></td>
    <td>{p.customer_name||"—"}<br/>{p.client_code||"—"} · {p.username||"—"}</td>
    <td>{p.payment_status==="completed"?t(p.approved_at?"Approved":"Completed"):p.payment_status==="pending"?t("Pending"):p.payment_status==="rejected"?t("Rejected"):p.payment_status==="failed"?t("Failed"):p.payment_status==="refunded"?t("Refunded"):t("Unknown")}</td>
    <td>{p.payment_method||"—"}</td><td>{money(p.monthly_bill)}</td><td>{money(p.amount)}</td><td>{money(p.discount_amount)}</td>
    <td>{p.balance_due==null?"—":money(p.balance_due)}</td>
    <td>{t("Received By")}: {p.received_by_name||"—"}<br/>{t("Entry By")}: {p.entry_by_name||"—"}<br/>{t("Approved By")}: {p.approved_by_name||"—"}</td>
    <td>{p.notes||"—"}{p.rejection_reason&&<><br/>{t("Rejection reason")}: {p.rejection_reason}</>}{p.approval_reason&&<><br/>{p.payment_status==="reversed"?(bn?"রিভার্সের কারণ":"Reversal reason"):t("Approval reason")}: {p.approval_reason}</>}</td>
   </tr>)}</tbody>
   <tfoot><tr><td colSpan={4}>{t("Current page totals")} · {t("Received / Discount: Approved collections only")}</td><td>{money(pageTotals.monthlyBill)}</td><td>{money(pageTotals.received)}</td><td>{money(pageTotals.discount)}</td><td>{money(pageDue)}</td><td colSpan={2}></td></tr></tfoot>
  </table>
 </section>}
 <style>{`
 .collection{color:#1e293b}.collection h1:where(:not(.quick-collect-dialog *)){font-size:24px;margin:0}.collection .muted{font-size:12px;color:#64748b}.collection .head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}.collection .tabs{display:flex;gap:8px;overflow:auto;margin:10px 0 16px}.collection .tabs .tab{cursor:pointer;min-height:unset;flex:0 0 auto}.collection .tabs .tab:focus-visible{outline:2px solid #941b81;outline-offset:2px}.collection .provider-panel{min-width:0}.collection .provider-panel .notice{margin:10px 0 14px}.collection .tab{white-space:nowrap;border:1px solid #d8e0e9;border-radius:8px;padding:9px 13px;background:#fff;color:#334155;font-size:12px;font-weight:700}.collection .tab.active{background:#1e3a5f;color:#fff;border-color:#1e3a5f}.collection .tab:disabled{opacity:.55}.collection .stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:14px 0}.collection .stat,.collection .panel{background:white;border:1px solid #e2e8f0;border-radius:10px;padding:15px}.collection .stat strong{display:block;font-size:22px;margin-top:5px}.collection .layout{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-items:start}.collection h2:where(:not(.quick-collect-dialog *)){font-size:16px;margin:0 0 12px}.collection label:where(:not(.quick-collect-dialog *)){display:block;font-size:12px;font-weight:700;margin:10px 0 5px}.collection input:where(:not(.quick-collect-dialog *)),.collection select:where(:not(.quick-collect-dialog *)),.collection textarea:where(:not(.quick-collect-dialog *)){box-sizing:border-box;width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#1e293b;font-size:12px}.collection button:where(:not(.quick-collect-dialog *)){border:0;border-radius:8px;padding:12px 16px;background:#1e3a5f;color:#fff;font-weight:800;font-size:14px;cursor:pointer;min-height:44px}.collection button:where(:not(.quick-collect-dialog *)):disabled{opacity:.5;cursor:not-allowed}.collection form button[type=submit]:where(:not(.quick-collect-dialog *)){width:100%;margin-top:16px;background:#941b81;min-height:50px;font-size:16px;font-weight:800;letter-spacing:.2px;box-shadow:0 3px 8px #941b8133}.collection .filters{display:grid;grid-template-columns:repeat(4,minmax(120px,1fr));gap:8px;margin-bottom:12px}.collection .actions{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:12px 0}.collection .actions .receive-cta{background:#941b81;padding:13px 20px;min-height:48px;font-size:15px;font-weight:900;box-shadow:0 3px 9px #941b8133}.collection .actions .export-action{font-size:13px;font-weight:800}.collection .tablewrap{overflow:auto}.collection .tablewrap > table{border-collapse:collapse;width:100%;min-width:1040px;font-size:11px}.collection .tablewrap > table th{background:#173b55;color:white;text-align:left;padding:10px 8px;white-space:nowrap}.collection .tablewrap > table td{padding:9px 8px;border-bottom:1px solid #edf0f4;vertical-align:top}.collection .small{font-size:10px;color:#64748b;margin-top:3px}.collection .status{display:inline-block;border-radius:20px;padding:4px 7px;background:#dcfce7;color:#166534;font-size:10px}.collection .status.pending{background:#fef3c7;color:#92400e}.collection .status.rejected{background:#fee2e2;color:#991b1b}.collection .notice{background:#eff6ff;color:#1e40af;padding:10px;border-radius:7px;font-size:12px;margin-top:10px}.collection .customer-modal{position:fixed;inset:0;background:#0f172a99;z-index:10000;display:flex;align-items:center;justify-content:center;padding:14px}.collection .customer-dialog{background:#fff;border-radius:12px;width:min(560px,100%);max-height:85vh;overflow:auto;padding:18px;box-shadow:0 20px 60px #0005}.collection .customer-result{display:block;width:100%;text-align:left;background:#fff!important;color:#1e293b!important;border:1px solid #dbe3ed!important;margin-top:8px;padding:12px!important;min-height:unset!important}.collection .customer-result strong{font-size:14px}.collection .customer-result span{display:block;color:#64748b;font-size:12px;margin-top:4px}.collection .customer-selected{padding:12px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;margin:12px 0;font-size:13px}.collection .modal-head{display:flex;justify-content:space-between;align-items:center;gap:10px}.collection .pages{display:flex;justify-content:space-between;gap:10px;margin-top:12px;font-size:12px}.collection .pages a{padding:7px;border:1px solid #cbd5e1;border-radius:6px}.collection .unavailable{font-size:11px;color:#64748b;padding:9px 12px;border:1px dashed #cbd5e1;border-radius:8px}@media(max-width:1050px){.collection .filters{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:600px){.collection{font-size:13px}.collection h1:where(:not(.quick-collect-dialog *)){font-size:20px}.collection .head{gap:8px;margin-bottom:10px}.collection .head .muted{font-size:11px;line-height:1.35}.collection .stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:10px 0}.collection .stat{padding:10px;min-width:0}.collection .stat strong{font-size:17px;line-height:1.25;margin-top:4px}.collection .stat .muted{font-size:11px}.collection .panel{padding:10px}.collection .filters{grid-template-columns:minmax(0,1fr);gap:8px}.collection .filters input,.collection .filters select{min-height:38px;padding:8px 10px;font-size:13px}.collection .filters button{min-height:42px;font-size:14px;padding:9px 12px}.collection .head h1{font-size:20px}.collection .muted{font-size:11px}.collection h2:where(:not(.quick-collect-dialog *)){font-size:15px;margin-bottom:9px}.collection .tabs{gap:6px;margin:8px 0 10px;padding-bottom:3px}.collection .tab{font-size:12px;padding:8px 10px}.collection .unavailable{font-size:11px;padding:8px 9px;flex:0 0 145px;line-height:1.3}.collection .method-summary{grid-template-columns:repeat(2,minmax(0,1fr))!important}.collection .tablewrap{max-width:100%;overflow-x:auto;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch;border:1px solid #e2e8f0;border-radius:8px}.collection .tablewrap > table{width:max-content;min-width:1100px;font-size:11px}.collection .tablewrap > table th{font-size:11px;padding:9px 8px}.collection .tablewrap > table td{font-size:11px;padding:9px 8px;white-space:nowrap}.collection .small{font-size:10px}.collection .pages{font-size:11px;flex-wrap:wrap;align-items:center}.collection .actions{display:grid;grid-template-columns:1fr 1fr;gap:7px;margin:9px 0}.collection .actions .receive-cta{grid-column:1/-1;width:100%;box-sizing:border-box;min-height:42px;font-size:14px;padding:10px 14px}.collection .actions button{min-height:38px;font-size:11px;padding:8px}.collection .customer-dialog{padding:12px}.collection .customer-dialog input,.collection .customer-dialog select,.collection .customer-dialog textarea{font-size:16px;min-height:42px}.collection .customer-dialog label{font-size:12px}.collection .customer-result{padding:10px!important}.collection .customer-result span{font-size:11px}}.collection .collection-report-print{display:none}
@media print{
 @page{size:A4 landscape;margin:10mm}
 body:has(.collection-report-print) *{visibility:hidden!important}
 body:has(.collection-report-print) .collection-report-print,
 body:has(.collection-report-print) .collection-report-print *{visibility:visible!important}
 body:has(.collection-report-print) .collection > :not(.collection-report-print){display:none!important}
 body:has(.collection-report-print) .j-shell,
 body:has(.collection-report-print) .j-main,
 body:has(.collection-report-print) .j-content,
 body:has(.collection-report-print) .collection{
  display:block!important;position:static!important;transform:none!important;
  overflow:visible!important;height:auto!important;min-height:0!important;width:auto!important;margin:0!important;padding:0!important
 }
 .collection .collection-report-print{
  display:block!important;position:absolute;top:0;left:0;right:0;min-width:0;z-index:999999;background:white;
  color:#16121b!important;font:10px/1.3 system-ui,sans-serif
 }
 .collection .collection-report-brand{display:flex;align-items:center;gap:12px;margin:0 0 12px;padding:0 0 8px;border-bottom:1px solid #cbd5e1;break-inside:avoid}
 .collection .collection-report-brand img{object-fit:contain;flex:0 0 66px}
 .collection .collection-report-brand strong{display:block;font-size:20px;line-height:1.15;color:#172554}
 .collection .collection-report-brand address{display:block;margin-top:4px;white-space:pre-line;overflow-wrap:anywhere;font-size:10px;font-style:normal;color:#334155}
 .collection .collection-report-print h1{font-size:16px;margin:0 0 5px}
 .collection .collection-report-print p{margin:0 0 10px}
 .collection .collection-report-print table{width:100%;min-width:0;table-layout:auto;border-collapse:collapse}
 .collection .collection-report-print thead{display:table-header-group}
 .collection .collection-report-print tfoot{display:table-row-group}
 .collection .collection-report-print tr{break-inside:avoid}
 .collection .collection-report-print :is(th,td){padding:4px 5px;border:1px solid #beb8c4;color:#16121b!important;background:white;font-size:9px;white-space:normal;overflow-wrap:anywhere;text-align:start}
 .collection .collection-report-print th,.collection .collection-report-print tfoot td{font-weight:800;background:#eee9f1}
}
 `}</style>
  <style>{`
    .collection .breadcrumb{display:flex;align-items:center;gap:8px;margin:0 0 8px;color:#64748b;font-size:12px}.collection .breadcrumb strong{color:#334155}
    .collection .head{justify-content:flex-start;margin-bottom:8px}.collection .head h1{display:flex;align-items:center;gap:8px}.collection .total-badge{font-size:13px;font-weight:700;color:#64748b}
    .collection .stats{gap:10px;margin:12px 0}
    .collection .stats .stat{border:1px solid var(--jos-line);border-radius:10px;min-height:76px;padding:12px 15px;box-shadow:none}
    .collection .stats .stat[data-summary="received"]{background:var(--jos-mast);color:#fff;border-inline-start:4px solid var(--jos-cyan)}
    .collection .stats .stat[data-summary="discount"]{background:var(--jos-wash);color:var(--jos-action)}
    .collection .stats .stat[data-summary="due"]{background:var(--jos-due-wash);color:var(--jos-due)}
    .collection .stats .stat .muted{color:inherit}.collection .stats .stat strong{font-size:23px;color:inherit;font-variant-numeric:tabular-nums}
    .collection .panel{border:1px solid #e2e8f0;border-radius:5px;padding:12px}.collection h2:where(:not(.quick-collect-dialog *)){font-size:15px;margin:0 0 10px}.collection .filters{grid-template-columns:repeat(4,minmax(130px,1fr));gap:8px 10px;margin:0 0 10px}.collection .filter-field{display:block;min-width:0;margin:0;font-size:10px;color:#596579;font-weight:700}.collection .filter-field span{display:block;margin-bottom:4px}.collection .filter-field input,.collection .filter-field select{height:35px;padding:6px 8px;border-radius:4px;font-size:11px}.collection .filters .filter-submit{align-self:end;width:auto;min-width:112px;height:35px;min-height:35px;margin:0;padding:7px 12px;border-radius:4px;background:#941b81;font-size:12px;letter-spacing:0;box-shadow:none}
    .collection .actions{gap:7px;margin:10px 0}.collection .actions button{min-height:36px;padding:8px 12px;border-radius:4px;font-size:11px}.collection .actions .receive-cta{min-height:36px;padding:8px 14px;font-size:12px;box-shadow:none}.collection .actions .export-action{font-size:11px}.collection .table-toolbar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin:8px 0;font-size:11px}.collection .table-toolbar form,.collection .table-toolbar label{display:flex;align-items:center;gap:6px;margin:0}.collection .table-toolbar label{white-space:nowrap;font-size:11px}.collection .table-toolbar input,.collection .table-toolbar select{width:auto;height:32px;padding:5px 8px;border-radius:4px;font-size:11px}.collection .table-toolbar input[type=search]{width:min(260px,48vw)}
     .collection .tablewrap{max-width:100%;overflow:auto;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch;border:1px solid #e2e8f0;border-radius:4px}.collection .tablewrap > table{width:100%;min-width:1120px;border-collapse:collapse;font-size:11px}.collection .tablewrap > table th{background:#24465e;padding:9px 8px}.collection .tablewrap > table td{padding:8px;border-bottom:1px solid #e9edf1;white-space:nowrap}.collection .tablewrap > table tfoot td{background:#f3f6f9;font-weight:700;border-top:1px solid #dbe2ea}.collection .status{border-radius:3px}.collection .pages{font-size:11px;flex-wrap:wrap}.collection .pages>span:last-child{display:flex;align-items:center;gap:4px;flex-wrap:wrap}.collection .pages a{min-width:32px;text-align:center;text-decoration:none;color:#334155;background:#fff;border-radius:4px}.collection .pages a[aria-current="page"]{background:#24465e;border-color:#24465e;color:#fff;font-weight:700}.collection .pages a[aria-disabled="true"]{opacity:.5}.collection .page-ellipsis{padding:0 3px;color:#64748b}
    @media(max-width:1000px){.collection .filters{grid-template-columns:repeat(2,minmax(0,1fr))}}
    @media(max-width:600px){.collection .stats{grid-template-columns:repeat(2,minmax(0,1fr))}.collection .stats .stat:last-child{grid-column:1/-1}.collection .filters{grid-template-columns:1fr}.collection .table-toolbar{align-items:stretch}.collection .table-toolbar form{justify-content:space-between}.collection .table-toolbar input[type=search]{width:100%}}
    .collection .tab.active{background:var(--jos-action,#71328b);border-color:transparent}
    .collection .stats .stat[data-summary="received"]{background:linear-gradient(115deg,#132b4a,#164962 58%,#173853);color:#fff;border-color:#29506b}
    .collection .stats .stat[data-summary="discount"]{background:linear-gradient(115deg,#503521,#70462c 58%,#56361f);color:#fff;border-color:#79563a}
    .collection .stats .stat[data-summary="due"]{background:linear-gradient(115deg,#392147,#623873 58%,#472454);color:#fff;border-color:#74528a}
    .collection:has(.collection-ledger){max-width:1500px;margin-inline:auto}
    .collection .collection-ledger{border-radius:14px;border-color:var(--jos-line,#e4d9ed);min-width:0}
    .collection .collection-ledger .filters{padding:10px;background:var(--jos-wash,#fbf9fd);border:1px solid var(--jos-line,#eee6f3);border-radius:10px}
    .collection .collection-actions,.collection .collection-exports,.collection .collection-workflow,.collection .collection-confirm-buttons{display:flex;gap:6px;flex-wrap:wrap}
    .collection .collection-actions{justify-content:space-between;margin:0 0 12px}
    .collection .collection-actions button,.collection .collection-confirm-buttons button{border-radius:7px}
    .collection .collection-actions .collection-approve{background:#176043;color:#fff;border:1px solid #176043}
    .collection .collection-delete,.collection .collection-actions .collection-delete{background:#982237;color:#fff;border:1px solid #982237}
    .collection .collection-actions button:disabled{opacity:1;background:#eee9f3;color:#6b5c75;border-color:#ded5e8;cursor:not-allowed}
    .collection .collection-confirm-buttons{justify-content:flex-end;margin-top:12px}
    .collection .collection-ledger .tablewrap > table th{background:var(--jos-mast,#302047);color:#fff}
    .collection .collection-ledger .tablewrap > table td{border-inline-end:1px solid var(--jos-line,#e7dfef);padding:5px 5px}
    .collection .collection-ledger .tablewrap > table th{white-space:nowrap;word-break:normal;overflow-wrap:normal}
    .collection .collection-ledger .tablewrap > table td:is(:nth-child(2),:nth-child(3),:nth-child(4),:nth-child(5),:nth-child(6),:nth-child(12)){white-space:normal;overflow-wrap:anywhere}
    .collection .collection-ledger .tablewrap{width:fit-content;max-width:100%}
    .collection .collection-staff div{grid-template-columns:max-content minmax(0,1fr)}
    .collection .collection-staff dd{overflow-wrap:anywhere}
    .collection .collection-ledger .tablewrap > table td:is(:nth-child(4),:nth-child(6),:nth-child(12)){white-space:normal;overflow-wrap:break-word}
    .collection .collection-ledger .tablewrap > table td:nth-child(3){max-width:122px}
    .collection .collection-ledger .tablewrap > table td:nth-child(4){max-width:142px}
    .collection .collection-ledger .tablewrap > table td:nth-child(6){max-width:154px}
    .collection .collection-ledger .tablewrap > table td:nth-child(12){max-width:105px}
    .collection .collection-ledger .tablewrap > table td:nth-child(2){max-width:100px;overflow-wrap:anywhere}
    .collection .collection-ledger .tablewrap > table td:nth-child(7) .small{max-width:96px;white-space:normal;overflow-wrap:anywhere}
    .collection .collection-ledger .tablewrap > table td:nth-child(8) .small{max-width:118px;white-space:normal;overflow-wrap:anywhere}
    .collection .collection-ledger .tablewrap > table td:nth-child(13){max-width:158px}
    .collection .collection-ledger .tablewrap > table td:is(:nth-child(7),:nth-child(8),:nth-child(9),:nth-child(10),:nth-child(11)),.collection .collection-ledger .tablewrap > table tfoot td{white-space:nowrap;font-variant-numeric:tabular-nums}

    .collection .collection-ledger .tablewrap > table th{padding:7px 5px}
    .collection .collection-ledger .tablewrap > table tbody tr:nth-child(even) td{background:var(--jos-wash,#f6f1fa)}
    .collection .collection-actions .receive-cta{background:#71328b;color:#fff;font-weight:800;border:1px solid #71328b}
    .collection .collection-actions button:focus-visible,.collection .collection-ledger .collection-pick input:focus-visible,.collection .collection-row-action button:focus-visible{outline:2px solid #009dc7;outline-offset:2px}
    .collection .collection-state{display:inline-flex;align-items:center;gap:3px;border-radius:6px;padding:4px 4px;font-weight:800;color:#415167;background:#eef2f6}
    .collection .collection-state::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
    .collection .collection-state[data-state="completed"]{background:#e5f5e9;color:#146337}
    .collection .collection-state[data-state="pending"]{background:#fff3d8;color:#805100}
    .collection .collection-state[data-state="rejected"],.collection .collection-state[data-state="failed"]{background:#fff1f2;color:#9f1239}
    .collection .collection-ledger .tablewrap > table tbody tr[data-selected="true"] td{background:#eee2f7;color:#302047}
    .collection .collection-ledger .tablewrap > table tbody tr[data-selected="true"] td:last-child{box-shadow:inset 3px 0 #71328b}
    .collection .collection-date-time{font-variant-numeric:tabular-nums}
    .collection .collection-date-time > time{display:grid;gap:2px}
    .collection .collection-date-time > time strong{font-size:12px}
    .collection .collection-date-time > div{margin-top:3px}
    .collection .collection-staff{display:grid;gap:2px;margin:0;font-size:11px}
    .collection .collection-staff div{display:grid;grid-template-columns:max-content minmax(0,1fr);column-gap:5px}
    .collection .collection-staff dt{font-weight:700;color:inherit}.collection .collection-staff dd{margin:0;max-width:102px;white-space:normal;overflow-wrap:anywhere}
    .collection .collection-ledger .tablewrap > table .collection-pick{position:sticky;inset-inline-end:0;z-index:2;text-align:center;min-width:47px;background:#f7f2fb;color:#302047;box-shadow:inset 1px 0 #decee8}
    .collection .collection-ledger .tablewrap > table thead .collection-pick{background:#302047;color:#fff}
    .collection .collection-ledger .tablewrap > table tbody tr[data-selected="true"] .collection-pick{background:#eee2f7;color:#302047}
    .j-shell[data-theme="dark"] .collection .collection-ledger .tablewrap > table tbody .collection-pick{background:#221b30;color:#f1e7f7}
    .j-shell[data-theme="dark"] .collection .collection-ledger .tablewrap > table tbody tr[data-selected="true"] .collection-pick{background:#3b2850;color:#fff}
    .collection .collection-pick input:disabled{opacity:.45;cursor:not-allowed}
    .collection .collection-pick .collection-select-hit{display:flex;align-items:center;justify-content:center;min-height:35px;cursor:pointer;margin:0}
    .collection .collection-ledger .tablewrap > table th,.collection .collection-ledger .tablewrap > table td:is(:nth-child(2),:nth-child(7),:nth-child(8),:nth-child(10),:nth-child(11)){font-weight:800}
    .collection .collection-ledger .tablewrap > table{table-layout:auto;width:max-content;min-width:0;font-size:12px;line-height:1.35}
    .collection .collection-ledger .tablewrap > table th{font-size:11px;letter-spacing:.01em;color:#fff}
    .collection .collection-ledger .tablewrap > table tbody td{font-size:12px;color:#23192f;border-bottom:1px solid #ddd0e8}
    .j-shell[data-theme="dark"] .collection .collection-ledger .tablewrap > table tbody td{color:#f3ebf8;border-bottom-color:#4c3b5a}
    .collection .collection-ledger .tablewrap > table tbody td .small{color:#5b4b68}
    .j-shell[data-theme="dark"] .collection .collection-ledger .tablewrap > table tbody td .small{color:#d3c3de}
    .collection .collection-recorded-time{font-size:12px;color:#473256}
    .j-shell[data-theme="dark"] .collection .collection-recorded-time{color:#ebd9f8}
    .collection .collection-date-time > time{font-weight:700}
    .collection .collection-date-time strong{color:#35204b;font-weight:850}
    .j-shell[data-theme="dark"] .collection .collection-date-time strong{color:#f5eafa}
    .collection .collection-pick{text-align:center}
    .collection .collection-pick label{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;margin:0;color:inherit;min-width:34px}
    .collection .collection-pick input{width:19px;height:19px;cursor:pointer;vertical-align:middle;margin:0;accent-color:#71328b}
    .collection .collection-row-action button.bill-receive-button{white-space:nowrap;font-weight:800;color:#fff;background:#71328b;border-radius:6px}
    .j-shell[data-theme="dark"] .collection .collection-ledger .filter-field{color:#eadff3}
    .j-shell[data-theme="dark"] .collection .collection-ledger .filters{background:#20192d;border-color:#49395b}
    .j-shell[data-theme="dark"] .collection .collection-ledger .tablewrap > table tbody tr:nth-child(even) td{background:#221b30;color:#f1e7f7}
    .j-shell[data-theme="dark"] .collection .collection-ledger .tablewrap > table tbody tr[data-selected="true"] td{background:#3b2850;color:#fff}
    .collection .collection-inline-actions{display:flex;align-items:center;gap:4px}
    .collection .collection-inline-actions :is(button,a){display:inline-flex;align-items:center;justify-content:center;min-height:31px;width:auto;min-width:0;margin:0;padding:5px 6px;border:1px solid;border-radius:6px;font-size:11px;font-weight:800;white-space:nowrap;text-decoration:none;box-shadow:none}
    .collection .collection-inline-actions .collection-inline-approve{background:#edf8f1;color:#166045;border-color:#c8e6d6}
    .collection .collection-inline-actions .collection-inline-reject{background:#fff2f4;color:#9f1239;border-color:#f5d4dc}
    .collection .collection-inline-actions .collection-inline-receipt{background:#f5eefb;color:#572777;border-color:#e4d4ef}
    .collection .collection-ledger .table-toolbar .list-search button,.collection .collection-ledger .filter-submit{min-width:0;min-height:34px;width:auto;height:34px;padding:5px 12px;border-radius:7px;background:#71328b;box-shadow:none;font-size:12px}
    .collection .collection-ledger .table-toolbar .list-search{gap:6px}
    .collection .collection-ledger .table-toolbar .list-search input[type="search"]{box-sizing:border-box;width:100%}
    .collection .collection-filter-toggle,.collection .collection-swipe-hint{display:none}
    @media screen and (any-pointer:coarse){.collection .collection-ledger .tablewrap{overscroll-behavior:auto;touch-action:pan-x pan-y pinch-zoom}}
    @media screen and (max-width:600px), screen and (hover:none) and (pointer:coarse) and (max-width:1100px){
      .collection,.collection .layout,.collection .collection-ledger{min-width:0;max-width:100%;box-sizing:border-box}
      .collection .collection-ledger .tablewrap{display:block;width:100%;max-width:100%;overflow-x:auto;touch-action:pan-x pan-y pinch-zoom;scrollbar-width:auto;overscroll-behavior:auto}
      .collection .collection-ledger .tablewrap:focus-visible{outline:2px solid #0078b9;outline-offset:2px}
      .collection .collection-ledger .tablewrap > table{width:max-content;min-width:100%;table-layout:auto;line-height:1.45}
      .collection .collection-ledger .tablewrap > table :is(th,td){padding:7px 8px;white-space:normal;overflow-wrap:anywhere}
      .collection .collection-ledger .tablewrap > table tbody td{font-size:13px}
      .collection .collection-ledger .tablewrap > table :is(th,td):nth-child(1){min-width:105px}
      .collection .collection-ledger .tablewrap > table :is(th,td):is(:nth-child(3),:nth-child(4),:nth-child(6)){min-width:108px;max-width:145px}
      .collection .collection-ledger .tablewrap > table :is(th,td):nth-child(12){min-width:92px;max-width:115px}
      .collection .collection-ledger .tablewrap > table :is(th,td) :is(.small,.collection-staff){min-width:0;overflow-wrap:anywhere}
      .collection .collection-ledger .tablewrap > table .collection-pick{position:static}
      .collection .collection-ledger .tablewrap > table .collection-select-hit{min-height:44px}
      .collection .collection-filter-toggle{display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;min-height:44px;border-radius:7px;border:1px solid #ded0e8;background:#f7f2fb;color:#47245b;padding:7px 9px;font-size:12px;font-weight:750;text-align:left}
      .collection .collection-filter-toggle small{font-size:11px;font-weight:600}
      .collection .collection-ledger .filters[data-phone-expanded="false"]{display:none}
      .collection .collection-ledger .filters[data-phone-expanded="true"]{margin-top:6px}
      .collection .collection-swipe-hint{display:block;font-size:11px;margin:0 0 5px;color:#625471}
      .collection .stats .stat .muted:last-child{display:none}
      .collection .collection-ledger .table-toolbar{flex-wrap:wrap;align-items:center;gap:5px}
      .collection .collection-ledger .table-toolbar label{gap:3px}
      .collection .collection-ledger .table-toolbar .list-search{display:grid;grid-template-columns:minmax(0,1fr) auto;flex:1 1 190px;min-width:min(100%,190px)}
      .collection .collection-ledger .table-toolbar .list-search input[type="search"]{min-width:0;width:100%;min-height:44px}
      .collection .collection-ledger .table-toolbar .list-search button{min-height:40px;padding-inline:8px;flex:0 0 auto}
      .collection .collection-ledger .tablewrap > table th,.collection .collection-ledger .tablewrap > table td{vertical-align:middle}
      .collection .tabs .tab{flex:1;white-space:normal;min-height:44px;padding:4px;font-size:11px;line-height:1.25}
      .collection .stats{grid-template-columns:repeat(3,minmax(0,1fr));gap:5px}.collection .stats .stat:last-child{grid-column:auto}
      .collection .stats .stat{min-height:0;padding:8px 5px;overflow-wrap:anywhere}.collection .stats .stat strong{font-size:clamp(12px,4.1vw,18px)}
      .collection .stats .stat .muted{font-size:10px}
      .collection .collection-ledger{padding:8px}.collection .collection-ledger .filters{grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;padding:7px}
      .collection .collection-actions button,.collection .collection-row-action .bill-receive-button{min-height:44px;padding-inline:8px}.collection .collection-workflow{order:-1}.collection .collection-actions .receive-cta{width:auto}.collection .collection-inline-actions :is(button,a){min-height:36px}
    }
    .collection .collection-staff-field{position:relative;display:flex;align-items:center;flex-wrap:wrap;gap:4px;min-height:34px;padding:3px;min-width:0;border:1px solid var(--jos-line,#ccd8e5);border-radius:5px;background:var(--jos-paper,#fff);color:var(--jos-ink,#16253c)}
    .collection .collection-staff-field button.collection-staff-chip{min-height:28px;padding:3px 6px;border:1px solid var(--jos-line,#ccd8e5);border-radius:4px;background:var(--jos-wash,#edf4ff);color:var(--jos-ink,#16253c);font-size:12px;text-align:left;white-space:normal;overflow-wrap:anywhere;max-width:100%}
    .collection .collection-staff-filter{min-width:0;flex:1}
    .collection .collection-staff-filter>summary{cursor:pointer;padding:5px 6px;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .collection .collection-staff-options{position:absolute;top:100%;left:0;right:0;z-index:20;min-width:0;padding:5px;border:1px solid var(--jos-line,#ccd8e5);border-radius:5px;background:var(--jos-paper,#fff);box-shadow:0 6px 15px #091d4024}
    .collection .collection-staff-options .collection-staff-search{box-sizing:border-box;width:100%;min-width:0}
    .collection .collection-staff-results{max-height:190px;overflow:auto;margin-top:4px}
    .collection .collection-staff-results>button,.collection .collection-staff-options>button.collection-staff-clear{display:flex;justify-content:space-between;gap:4px;text-align:left;width:100%;min-height:38px;padding:5px 6px;border:0;border-radius:4px;background:transparent;color:var(--jos-ink,#16253c);font-size:12px;overflow-wrap:anywhere}
    .collection .collection-staff-results>button:is(:hover,:focus-visible,[aria-pressed="true"]){background:var(--jos-wash,#edf4ff)}
  `}</style>

  {!linked&&<><div className="breadcrumb"><span>{t("Billing")}</span><span>›</span><strong>{t("Daily Bill Collection")}</strong></div>
  <header className="head"><div><h1>{t("Daily Bill Collection")}</h1></div></header>
 <nav className="tabs" aria-label={t("Payment collection type")}><button type="button" className={"tab "+(collectionTab==="collected"?"active":"")} aria-pressed={collectionTab==="collected"} onClick={()=>setCollectionTab("collected")}>{t("Collected Bills")}</button><button type="button" className={"tab "+(collectionTab==="webhook"?"active":"")} aria-pressed={collectionTab==="webhook"} onClick={()=>setCollectionTab("webhook")}>{t("Webhook Payments")}</button><button type="button" className={"tab "+(collectionTab==="paybill"?"active":"")} aria-pressed={collectionTab==="paybill"} onClick={()=>setCollectionTab("paybill")}>{t("Paybill Payments")}</button></nav>
  <section className="stats"><div className="stat" data-summary="received"><span className="muted">{t("Total received")}</span><strong>{money(data.summary?.received)}</strong><span className="muted">{Number(data.summary?.completed_transactions||0)} {t("completed transactions")}</span></div><div className="stat" data-summary="discount"><span className="muted">{t("Discount")}</span><strong>{money(data.summary?.discount)}</strong><span className="muted">{t("Completed transaction discounts")}</span></div><div className="stat" data-summary="due"><span className="muted">{t("Balance due")}</span><strong>{money(data.due?.due)}</strong><span className="muted">{t("Across unpaid / partial invoices")}</span></div></section>
 {collectionTab==="collected"?<div className="layout">
  <section className="panel collection-ledger">
  <div className="actions collection-actions">
   <div className="collection-exports"><button className="export-action" type="button" onClick={exportCsv}>{t("Export CSV")}</button><button className="export-action" type="button" onClick={()=>window.print()}>{t("Print / PDF")}</button></div>
   <div className="collection-workflow"><button className="receive-cta" type="button" disabled={!data.canCreate} title={data.canCreate?undefined:t("Payment entry permission required")} onClick={e=>{opener.current=e.currentTarget;setCustomerQuery("");setCustomerModal(true);}}>{t("＋ Receive Bill")}</button>
   {data.canApprove&&<button type="button" className="collection-approve" disabled={!selectedPaymentIds.some(id=>pendingPageIds.includes(id))||bulkBusy} onClick={()=>{setRowDecisionId(null);setApprovalReason("");setBulkNotice("");setShowApprovalConfirm(true);}}>✓ {t("Approve")}</button>}
   {data.canDelete&&<button type="button" className="collection-delete" disabled={!selectedPaymentIds.some(id=>pendingPageIds.includes(id))||selectedPaymentIds.length>30||bulkBusy} title={t("Delete up to 30 pending entries")} onClick={e=>{deleteOpener.current=e.currentTarget;setDeleteReason("");setBulkNotice("");setShowDeleteConfirm(true);}}>{t("Delete")}</button>}</div>
  </div>{bulkNotice&&!showDeleteConfirm&&!showRejectConfirm&&!showApprovalConfirm&&<div className="notice" role="status">{bulkNotice}</div>}
  <button className="collection-filter-toggle" type="button" aria-controls="collection-filters" aria-expanded={phoneFilters} onClick={()=>setPhoneFilters(open=>!open)}>
    <span>{t("Filters")} {phoneFilters?"▴":"▾"}</span><small>{data.from&&data.to?(data.from===data.to?ledgerTimestamp(data.from)?.day:data.from+" – "+data.to):t("All dates")}</small>
  </button>
  <Form id="collection-filters" method="get" action="/billing/collections" className="filters" data-phone-expanded={phoneFilters}>
    <input type="hidden" name="limit" value={data.showAll?"all":data.limit}/>{data.initialCustomer?.id&&<input type="hidden" name="customer_id" value={data.initialCustomer.id}/>}<input type="hidden" name="period" value="custom"/><input type="hidden" name="period_value" value={data.periodValue}/><input type="hidden" name="zone" value={data.zone}/><input type="hidden" name="q" value={data.q}/>
    <label className="filter-field"><span>{t("USERNAME")}</span><input name="username" defaultValue={data.username} placeholder={t("All User / Customer Code / PPPoE")}/></label>
    <label className="filter-field"><span>{t("FROM DATE")}</span><input type="date" name="from" defaultValue={data.from}/></label>
    <label className="filter-field"><span>{t("TO DATE")}</span><input type="date" name="to" defaultValue={data.to}/></label>
    <CollectionStaffFilter key={"received_by:"+selectedStaffIds(data.receivedBy).join(",")} name="received_by" label={t("RECEIVED BY")} all={t("All Received By")} selected={selectedStaffIds(data.receivedBy)} staff={data.staff as {id:number;name:string}[]} bn={bn}/>
    <CollectionStaffFilter key={"approved_by:"+selectedStaffIds(data.approvedBy).join(",")} name="approved_by" label={t("APPROVED BY")} all={t("All Approved By")} selected={selectedStaffIds(data.approvedBy)} staff={data.staff as {id:number;name:string}[]} bn={bn}/>
    <CollectionStaffFilter key={"entry_by:"+selectedStaffIds(data.entryBy).join(",")} name="entry_by" label={t("ENTRY BY")} all={t("All Entry By")} selected={selectedStaffIds(data.entryBy)} staff={data.staff as {id:number;name:string}[]} bn={bn}/>
    <label className="filter-field"><span>{t("TRANS. STATUS")}</span><select name="status" defaultValue={data.status}><option value="">{t("All Status")}</option><option value="completed">{t("Completed")}</option><option value="pending">{t("Pending")}</option><option value="failed">{t("Failed")}</option><option value="refunded">{t("Refunded")}</option><option value="rejected">{t("Rejected")}</option><option value="reversed">{bn?"রিভার্স করা হয়েছে":"Reversed"}</option></select></label>
    <label className="filter-field"><span>{t("PAYMENT METHOD")}</span><select name="method" defaultValue={data.method}><option value="">{t("All Payment Methods")}</option><option value="cash">{t("Cash")}</option><option value="bank">{t("Bank")}</option><option value="bank_transfer">{t("Bank Transfer")}</option><option value="bkash">{t("bKash")}</option><option value="nagad">{t("Nagad")}</option><option value="rocket">{t("Rocket")}</option><option value="sslcommerz">{t("SSLCommerz")}</option><option value="manual_send_money">{t("Manual Send Money")}</option><option value="other">{t("Other")}</option></select></label>
    <button className="filter-submit" type="submit">{t("Apply Filters")}</button>
  </Form>

  <div className="table-toolbar">
    <Form method="get" action="/billing/collections"><input type="hidden" name="period" value={data.period}/><input type="hidden" name="period_value" value={data.periodValue}/><input type="hidden" name="zone" value={data.zone}/><input type="hidden" name="from" value={data.from}/><input type="hidden" name="to" value={data.to}/><CollectionStaffFilterFields filters={appliedStaffFilters}/><input type="hidden" name="username" value={data.username}/><input type="hidden" name="status" value={data.status}/><input type="hidden" name="method" value={data.method}/><input type="hidden" name="q" value={data.q}/>{data.initialCustomer?.id&&<input type="hidden" name="customer_id" value={data.initialCustomer.id}/>}<label>{t("Show entries")} <select name="limit" defaultValue={data.showAll?"all":String(data.limit)} onChange={e=>e.currentTarget.form?.requestSubmit()}>{PAGE_SIZES.map(size=><option key={size} value={size}>{size.toLocaleString("en-BD")}</option>)}<option value="all">{t("All")}</option></select></label></Form>
    <Form method="get" action="/billing/collections" className="list-search" role="search" aria-label={t("Daily Bill Collection")} data-erp-style="item:collection-list-search" replace preventScrollReset onSubmit={event=>{cancelLedgerSearch();if(ledgerSearchComposing.current){event.preventDefault();return;}lastLedgerSubmit.current=ledgerSearchInput.current?.value.trim()||"";}}><input type="hidden" name="period" value={data.period}/><input type="hidden" name="period_value" value={data.periodValue}/><input type="hidden" name="zone" value={data.zone}/><input type="hidden" name="from" value={data.from}/><input type="hidden" name="to" value={data.to}/><CollectionStaffFilterFields filters={appliedStaffFilters}/><input type="hidden" name="username" value={data.username}/><input type="hidden" name="status" value={data.status}/><input type="hidden" name="method" value={data.method}/><input type="hidden" name="limit" value={data.showAll?"all":data.limit}/>{data.initialCustomer?.id&&<input type="hidden" name="customer_id" value={data.initialCustomer.id}/>}<input ref={ledgerSearchInput} type="search" name="q" maxLength={100} enterKeyHint="search" aria-label={t("Search")} defaultValue={data.q} placeholder={t("Search...")} onChange={event=>queueLedgerSearch(event.currentTarget)} onCompositionStart={()=>{ledgerSearchComposing.current=true;cancelLedgerSearch();}} onCompositionEnd={event=>{ledgerSearchComposing.current=false;queueLedgerSearch(event.currentTarget);}}/><button type="submit">{t("Search")}</button></Form>
  </div>
  <p id="collection-scroll-hint" className="collection-swipe-hint">{bn?"সব কলাম দেখতে টেবিলটি ডানে-বাঁয়ে সোয়াইপ করুন।":"Swipe left or right to see all columns."} ↔</p>
  <div className="tablewrap" role="region" tabIndex={0} aria-label={t("Daily Bill Collection")} aria-describedby="collection-scroll-hint"><table><thead><tr><th>{t("Date / Time")}</th><th>{t("C.Code")}</th><th>{t("UserName")}</th><th>{t("Cus. Name")}</th><th>{t("Mobile No.")}</th><th>{t("Note / Remarks")}</th><th>{t("M. Bill")}</th><th>{bn?"মোট আদায়":"Total received"}</th><th>{t("VAT")}</th><th>{t("Discount")}</th><th>{bn?"বাকি (অনুমোদিত)":"Due after approvals"}</th><th>{t("Payment Method")}</th><th scope="col">{t("Staff")}</th><th scope="col">{t("Status")}</th><th scope="col">{t("Action")}</th><th scope="col" className="collection-pick"><label><span>{t("Select")}</span><input type="checkbox" disabled={!data.canApprove||!pendingPageIds.length} aria-label={t("Select all pending on this page")} checked={pendingPageIds.length>0&&pendingPageIds.every((id:number)=>selectedPaymentIds.includes(id))} onChange={e=>togglePage(e.target.checked)}/></label></th></tr></thead><tbody>{data.payments?.map((p:any)=><tr key={p.id} data-selected={selectedPaymentIds.includes(Number(p.id))?"true":undefined}><td><CollectionDateTime paid={p.payment_date} entered={p.created_at} timeLabel={t("Recorded time, Asia/Dhaka")}/></td><td><b>{p.client_code||"—"}</b></td><td>{p.username||"—"}</td><td>{p.customer_name||"—"}</td><td>{p.customer_phone||"—"}</td><td>{p.notes||"—"}{p.rejection_reason&&<div className="small"><b>{t("Rejection reason")}:</b> {p.rejection_reason}</div>}{p.approval_reason&&<div className="small"><b>{t("Approval reason")}:</b> {p.approval_reason}</div>}{p.referenced_months?.length>0&&<small>{bn?"উল্লেখিত মাস":"Referenced months"}: {p.referenced_months.join(", ")} · {bn?"অন্য ইনভয়েস পরিশোধ নয়":"Not separate invoice payments"}</small>}{(data.canEditRemarks||data.canAssignReceiver||data.canEditEntry)&&<details><summary>{t("Edit / history")}</summary>
 {(!data.scopedCollectionAdmin||(p.payment_status==="pending"&&p.entry_by!==null))&&<form onSubmit={e=>{
   e.preventDefault();const f=new FormData(e.currentTarget);const values:Record<string,unknown>={};
   if(f.has("notes")&&String(f.get("notes"))!==(p.notes||""))values.notes=String(f.get("notes"));
   if(f.has("received_by")&&String(f.get("received_by"))!==String(p.received_by||""))values.received_by=String(f.get("received_by"));
   if(f.has("amount")&&Number(f.get("amount"))!==Number(p.applied_amount))values.amount=Number(f.get("amount"));
   if(f.has("payment_method")&&String(f.get("payment_method"))!==p.payment_method)values.payment_method=String(f.get("payment_method"));
   if(Object.keys(values).length)void updatePayment(Number(p.id),values);
 }}>
 {data.canEditRemarks&&<label>{t("Remark")}<textarea name="notes" defaultValue={p.notes||""} maxLength={500}/></label>}
 {data.canAssignReceiver&&!data.scopedCollectionAdmin&&<label>{t("Received By")}<select name="received_by" defaultValue={p.received_by||""}><option value="">{t("Not assigned")}</option>{data.staff.map((member:any)=><option key={member.id} value={member.id}>{member.name}</option>)}</select></label>}
 {data.canEditEntry&&p.payment_status==="pending"&&p.entry_by!==null&&Number(p.advance_amount)===0&&<>
   <label>{bn?"বিলের জমা":"Payment amount"}<input name="amount" type="number" min="0.01" step="0.01" defaultValue={p.applied_amount} required/></label>
   <label>{t("Payment Method")}<select name="payment_method" defaultValue={p.payment_method}>{METHODS.map(method=><option key={method} value={method}>{method}</option>)}</select></label>
 </>}
 <button type="submit">{t("Save")}</button>
 </form>}<div>{(p.change_history||[]).map((h:any)=><div className="small" key={h.created_at+h.field_name}>{h.created_at} · {h.changed_by_name||t("Not recorded")} · {h.field_name}: {h.old_value||"—"} → {h.new_value||"—"}</div>)}</div></details>}</td><td>{money(p.monthly_bill)}<div className="small">{p.package_name||"—"} · {p.billing_period||"—"}</div></td><td>{money(p.amount)}{Number(p.advance_amount)>0&&<div className="small">{bn?"বিলে":"To invoice"}: {money(p.applied_amount)} · {t("Advance")}: {money(p.advance_amount)}</div>}</td><td title={t("VAT is not tracked in this ledger")}>—</td><td>{money(p.discount_amount)}</td><td>{p.balance_due==null?"—":money(p.balance_due)}</td><td>{p.payment_method||"—"}<div className="small">{p.transaction_id||p.reference||"—"}</div></td><td><dl className="collection-staff">
 <div><dt>{t("Received")}</dt><dd>{p.received_by_name||"—"}</dd></div>
 <div><dt>{t("Entered")}</dt><dd>{p.entry_by_name||"—"}</dd></div>
 <div><dt>{t("Approved")}</dt><dd>{p.approved_by_name||"—"}</dd></div>
 </dl></td><td><span className="collection-state" data-state={["completed","pending","rejected","failed","refunded","reversed"].includes(p.payment_status)?p.payment_status:"unknown"}>
   {p.payment_status==="completed"?(p.approved_at?t("Approved"):t("Completed")):p.payment_status==="pending"?t("Pending"):p.payment_status==="rejected"?t("Rejected"):p.payment_status==="refunded"?t("Refunded"):p.payment_status==="reversed"?(bn?"রিভার্স করা হয়েছে":"Reversed"):p.payment_status==="failed"?t("Failed"):t("Unknown")}
   </span></td><td className="collection-row-action">
 <div className="collection-inline-actions">
  {data.canApprove&&p.payment_status==="pending"&&<>
    <button type="button" className="collection-inline-approve" aria-label={"Approve payment "+p.id} disabled={bulkBusy} onClick={()=>{setRowDecisionId(Number(p.id));setApprovalReason("");setBulkNotice("");setShowApprovalConfirm(true);}}>{t("Approve")}</button>
    <button type="button" className="collection-inline-reject" aria-label={"Reject payment "+p.id} disabled={bulkBusy} onClick={()=>{setRowDecisionId(Number(p.id));setRejectReason("");setBulkNotice("");setShowRejectConfirm(true);}}>{t("Reject")}</button>
  </>}
  {data.canReverse&&p.payment_status==="completed"&&p.approved_at&&p.entry_by!==null&&Number(p.advance_amount)===0&&
    <button type="button" disabled={bulkBusy} onClick={()=>{setReverseId(Number(p.id));setReverseReason("");setReverseError("");}}>{bn?"রিভার্স":"Reverse"}</button>}
  {p.payment_status==="completed"&&p.approved_at&&p.invoice_id&&<a href={"/billing/payment-receipt?payment_id="+encodeURIComponent(String(p.id))} data-menu-key="print-receipt" target="_blank" rel="noopener noreferrer" style={{display:"block",marginTop:5,color:"#075985",fontWeight:700,fontSize:10}}>{t("Print Receipt")}</a>}
  {((p.payment_status!=="completed"||!p.approved_at||!p.invoice_id)&&(!data.canApprove||p.payment_status!=="pending"))&&<span aria-label={t("No actions available")}>—</span>}
 </div></td><td className="collection-pick">{p.payment_status==="pending"&&data.canApprove?<label className="collection-select-hit"><input type="checkbox" aria-label={"Select payment "+p.id} checked={selectedPaymentIds.includes(Number(p.id))} onChange={e=>togglePayment(Number(p.id),e.target.checked)}/></label>:<input type="checkbox" aria-label={t("Not selectable")} disabled/>}</td></tr>)}</tbody><tfoot><tr><td colSpan={6}>{t("Current page totals")}</td><td>{money(pageTotals.monthlyBill)}</td><td title={t("Approved collections only")} data-collection-total="received">{money(pageTotals.received)}</td><td>—</td><td title={t("Approved collections only")} data-collection-total="discount">{money(pageTotals.discount)}</td><td title={t("Current page due, counted once per invoice")}>{money(pageDue)}</td><td colSpan={5}></td></tr></tfoot></table>{!data.payments?.length&&<p className="muted" style={{textAlign:"center",padding:20}}>{data.q?(bn?"নির্বাচিত তারিখ ও ফিল্টারে মেলেনি।":"No matching collections in the selected dates and filters."):t("No collection records found.")}</p>}</div>
  <div className="pages"><span>Showing {data.total?((data.page-1)*data.limit+1):0}–{Math.min(data.page*data.limit,data.total)} of {data.total} records · Page {data.page} of {data.pages}</span><span><a aria-disabled={data.page<=1} href={pageUrl(Math.max(1,data.page-1))}>{t("Previous")}</a>{pageItems.map((page,index)=>page===0?<span className="page-ellipsis" key={`page-ellipsis-${index}`}>…</span>:<a key={page} aria-current={page===data.page?"page":undefined} href={pageUrl(page)}>{page}</a>)}<a aria-disabled={data.page>=data.pages} href={pageUrl(Math.min(data.pages,data.page+1))}>{t("Next")}</a></span></div>
 </section></div>:<section className="panel provider-panel"><h2>{collectionTab==="webhook"?t("Webhook Payment History"):t("Paybill Payment History")}</h2><p className="muted">{collectionTab==="webhook"?"Gateway callback transactions from bKash, Nagad or SSLCommerz will appear here.":"Customer-initiated Paybill transactions from connected payment gateways will appear here."}</p><div className="notice"><b>{t("Provider integration pending.")}</b><br/>এই History tab প্রস্তুত। bKash, Nagad বা SSLCommerz API credentials, webhook URL ও signature verification configure হলে transaction এখানে দেখা যাবে। এখনো gateway সংযুক্ত নেই, তাই কোনো বাস্তব transaction দেখানো হচ্ছে না।</div><div className="tablewrap"><table><thead><tr><th>{t("Date / Time")}</th><th>{t("Gateway")}</th><th>{t("Transaction ID")}</th><th>{t("Customer Code")}</th><th>{t("Customer")}</th><th>{t("Amount")}</th><th>{t("Status")}</th></tr></thead><tbody><tr><td colSpan={7} style={{textAlign:"center",padding:22,color:"#64748b"}}>{t("No gateway transactions yet. History will appear here after API integration.")}</td></tr></tbody></table></div></section>}
 {reverseId!==null&&data.canReverse&&<div className="customer-modal" role="dialog" aria-modal="true" aria-labelledby="collection-reversal-title"
   onKeyDown={e=>{if(e.key==="Escape"&&!bulkBusy)setReverseId(null);}}>
   <form className="customer-dialog" style={{maxWidth:460}} onSubmit={e=>{e.preventDefault();void reversePayment();}}>
     <div className="modal-head"><h2 id="collection-reversal-title">{bn?"বিল রিভার্স নিশ্চিত করুন":"Confirm bill reversal"}</h2></div>
     <p>{bn?"বিলটি খাতায় রিভার্স হবে এবং ইনভয়েসের বকেয়া আবার হিসাব হবে। কোনো টাকা ফেরত পাঠানো হবে না।":"This reverses the posting and recalculates the invoice balance. It does not send or refund money."}</p>
     <label>{bn?"কারণ":"Reason"}<textarea autoFocus required maxLength={500} value={reverseReason} onChange={e=>setReverseReason(e.target.value)}/></label>
     {reverseError&&<p role="alert">{reverseError}</p>}
     <button type="button" disabled={bulkBusy} onClick={()=>setReverseId(null)}>{t("Cancel")}</button>
     <button type="submit" disabled={bulkBusy||!reverseReason.trim()}>{bn?"রিভার্স নিশ্চিত করুন":"Confirm Reversal"}</button>
   </form>
 </div>}
 {showRejectConfirm&&data.canApprove&&<div className="customer-modal" role="dialog" aria-modal="true" aria-label={t("Confirm payment rejection")}><div className="customer-dialog" style={{maxWidth:460}}><div className="modal-head"><h2 style={{margin:0}}>{t("Reject Selected")}</h2><button type="button" disabled={bulkBusy} onClick={()=>{setShowRejectConfirm(false);setBulkNotice("");}} aria-label={t("Close")}>✕</button></div><p style={{fontSize:14,lineHeight:1.6}}>আপনি কি নির্বাচিত <b>{decisionPaymentIds.length}টি</b> Pending transaction reject করতে চান?</p><p className="muted">প্রতিটি rejection-এর কারণ audit history-তে থাকবে। Payment record মুছে যাবে না; পরে Rejected filter থেকে দেখা যাবে।</p><label htmlFor="payment-reject-reason">{t("Reason for rejection")} <span aria-hidden="true">*</span></label><textarea id="payment-reject-reason" rows={3} maxLength={500} required value={rejectReason} onChange={e=>setRejectReason(e.target.value)} placeholder={t("e.g. Duplicate entry or incorrect receipt")}/>{bulkNotice&&<p role="alert">{bulkNotice}</p>}<div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:18}}><button type="button" style={{background:"#64748b"}} disabled={bulkBusy} onClick={()=>{setShowRejectConfirm(false);setBulkNotice("");}}>{t("Cancel")}</button><button type="button" style={{background:"#b91c1c"}} disabled={bulkBusy||!decisionPaymentIds.length||!rejectReason.trim()} onClick={()=>void rejectSelected()}>{bulkBusy?"Rejecting…":t("Reject")}</button></div></div></div>}
 {showDeleteConfirm&&data.canDelete&&<div className="customer-modal" role="dialog" aria-modal="true" aria-label={t("Confirm deletion")} onKeyDown={e=>{
  if(e.key==="Escape"&&!bulkBusy){e.preventDefault();setShowDeleteConfirm(false);setBulkNotice("");}
  if(e.key==="Tab"){
   const nodes=Array.from(deleteDialog.current?.querySelectorAll<HTMLElement>("button:not(:disabled),textarea:not(:disabled)")??[]);
   const first=nodes[0],last=nodes.at(-1);
   if(e.shiftKey&&first&&document.activeElement===first){e.preventDefault();last?.focus();}
   else if(!e.shiftKey&&last&&document.activeElement===last){e.preventDefault();first?.focus();}
  }
 }}><div className="customer-dialog" ref={deleteDialog} style={{maxWidth:460}}>
  <div className="modal-head"><h2>{t("Delete pending entries")}</h2><button type="button" disabled={bulkBusy} aria-label={t("Close")} onClick={()=>{setShowDeleteConfirm(false);setBulkNotice("");}}>✕</button></div>
  <p>{selectedPaymentIds.filter(id=>pendingPageIds.includes(id)).length} {t("selected pending entries will be removed from this list. The audit history is kept. Approved payments will not change.")}</p>
  <form onSubmit={e=>{e.preventDefault();void deleteSelected();}}>
   <label htmlFor="collection-delete-reason">{t("Reason")}</label><textarea id="collection-delete-reason" required maxLength={500} rows={3} value={deleteReason} onChange={e=>setDeleteReason(e.currentTarget.value)}/>
   {bulkNotice&&<p role="alert">{bulkNotice}</p>}
   <div className="collection-confirm-buttons"><button type="button" disabled={bulkBusy} onClick={()=>{setShowDeleteConfirm(false);setBulkNotice("");}}>{t("Cancel")}</button><button type="submit" className="collection-delete" disabled={bulkBusy||!deleteReason.trim()}>{t("Confirm Delete")}</button></div>
  </form>
 </div></div>}
 {showApprovalConfirm&&data.canApprove&&<div className="customer-modal" role="dialog" aria-modal="true" aria-label={t("Confirm selected bill approval")}><div className="customer-dialog" style={{maxWidth:392}}><div className="modal-head"><h2 style={{margin:0}}>{t("Confirm Approval")}</h2><button type="button" onClick={()=>{setShowApprovalConfirm(false);setBulkNotice("");}} aria-label={t("Close")}>✕</button></div><p style={{fontSize:14,lineHeight:1.4,margin:"8px 0"}}>আপনি কি নির্বাচিত <b>{decisionPaymentIds.length}টি</b> Pending transaction অনুমোদন করতে চান?</p><p className="muted">কে এন্ট্রি ও কে অনুমোদন করেছেন, ইতিহাসে থাকবে।</p><label htmlFor="collection-approval-reason">{t("Approval reason (optional)")}</label><textarea id="collection-approval-reason" maxLength={500} rows={2} value={approvalReason} onChange={e=>setApprovalReason(e.currentTarget.value)} placeholder={t("Add a note if needed")}/>{bulkNotice&&<p role="alert">{bulkNotice}</p>}<div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:12}}><button type="button" style={{background:"#64748b"}} disabled={bulkBusy} onClick={()=>{setShowApprovalConfirm(false);setBulkNotice("");}}>{t("Cancel")}</button><button type="button" style={{background:"#15803d"}} disabled={bulkBusy||!decisionPaymentIds.length} onClick={()=>void approveSelected()}>{bulkBusy?"Approving…":"Confirm Approval"}</button></div></div></div>}
 </>}
 {linked&&<div className="linked-collection"><div className="customer-dialog receive-card">
    <div className="modal-head"><h1>{t("Bill Receive")}</h1><Link to="/billing/collections">{t("Daily Bill Collection")} ↗</Link></div>
    <strong>{linked.name} · {linked.client_code}</strong>
    <p><Link to={"/customers/"+linked.id+"?tab=payments"}>{t("Payment history")} ↗</Link></p>
    {data.canCreate&&<button type="button" onClick={e=>{opener.current=e.currentTarget;setCollect({customerId:Number(linked.id),customerName:linked.name,customerCode:linked.client_code,phone:linked.phone,
      period:data.entry_period||undefined,status:"unpaid",allowed:true,canViewPayments:true});}}>{t("Receive Bill")}</button>}
  </div></div>}
 {customerModal&&<div className="customer-modal" role="dialog" aria-modal="true" aria-label={t("Select customer for Receive Bill")}
   onClick={e=>{if(e.target===e.currentTarget)closePicker();}} onKeyDown={e=>{if(e.key==="Escape")closePicker();}}>
   <div className="customer-dialog receive-card"><div className="modal-head"><h2>{t("Select customer for Receive Bill")}</h2>
     <button type="button" onClick={closePicker} aria-label={t("Close")}>✕</button></div>
    <label>{t("Search Customer")}<input autoFocus value={customerQuery} onChange={e=>{setCustomerResults([]);setCustomerQuery(e.target.value);}}
      placeholder={t("Enter Customer Code / Name / Mobile")} /></label>
    {customerLoading&&<p className="muted">{t("Searching customers…")}</p>}
    {!customerLoading&&customerQuery.trim().length>=2&&customerResults.length===0&&<p className="muted">{t("No customer found. Try another code, name or mobile.")}</p>}
    {customerQuery.trim().length>=2&&customerResults.map(customer=><button data-collection-customer-result="" type="button" className="customer-result"
      key={customer.id} onClick={()=>openCollection(customer)}><strong>{customer.name}</strong><span>{customer.client_code||"—"} · {customer.phone||"—"}</span></button>)}
   </div>
 </div>}
 {collect&&data.canCreate&&<QuickCollectDialog key={collect.customerId+":"+(collect.period||"all")} {...collect}
    onClose={closeCollection} onSubmitted={()=>{revalidator.revalidate();}} />}
 </main>;
}


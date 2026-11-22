import { ConnectionDuration } from "../components/connection-duration";
import { CustomerConnectionControl } from "../components/customer-connection-control";
import { useUiLanguage } from "../lib/use-ui-language";
import { Form, Link, useLoaderData, useSearchParams, useRevalidator } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { useEffect, useState } from "react";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { getSmsConfig } from "../lib/sms";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";

const PAGE_SIZES = [10, 25, 50, 100, 250, 500, 1000];
const textParam = (v: string | null) => (v || "").trim().slice(0, 80);
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) throw new Response("Unauthorized", { status: 401 });
  if (!hasPermission(session, "billing.view")) throw new Response("Billing view permission required", { status: 403 });
  const db = env.DB;
  const adminScope = session.role === "admin" || session.role === "super_admin";
  const scopeArgs = adminScope ? [] : [session.staffId];
  // Reuse one authenticated customer scope for rows, ledger aggregates and menus.
  // A permission wildcard grants actions, never company-wide Branch/POP access.
  const scopeCte = adminScope ? "" : `WITH visible_billing_customers AS (
    SELECT c.id FROM customers c WHERE ${STAFF_CUSTOMER_SCOPE_SQL}
  ) `;
  const customerScope = adminScope ? "" : " AND c.id IN (SELECT id FROM visible_billing_customers)";
  const invoiceScope = adminScope ? "" : " AND i.customer_id IN (SELECT id FROM visible_billing_customers)";
  const paymentScope = adminScope ? "" : " AND customer_id IN (SELECT id FROM visible_billing_customers)";
  const u = new URL(request.url);
  const page = Math.max(1, Number(u.searchParams.get("page")) || 1);
  const limitRaw = u.searchParams.get("limit") || "";
  const showAll = limitRaw.toLowerCase() === "all";
  const limitRawNumber = Number(limitRaw) || 100;
  const selectedLimit = PAGE_SIZES.includes(limitRawNumber) ? limitRawNumber : 100;
  const sortOptions:Record<string,string>={username:"c.username",zone:"z.name",expire:"c.expire_date",due:"due"};
  const sortKey=Object.prototype.hasOwnProperty.call(sortOptions,u.searchParams.get("sort")||"")?u.searchParams.get("sort")!:"default";
  const sortDirection=u.searchParams.get("dir")==="asc"?"ASC":"DESC";
  const f = {
    q:textParam(u.searchParams.get("q")), server:textParam(u.searchParams.get("server")),
    protocol:textParam(u.searchParams.get("protocol")), zone:textParam(u.searchParams.get("zone")),
    sub:textParam(u.searchParams.get("sub_zone")), box:textParam(u.searchParams.get("box")),
    pkg:textParam(u.searchParams.get("package")), billing:textParam(u.searchParams.get("billing_status")),
    payment:textParam(u.searchParams.get("payment_status")), live:textParam(u.searchParams.get("connection_status")), connection:textParam(u.searchParams.get("connection_type")),
    client:textParam(u.searchParams.get("client_type")), status:textParam(u.searchParams.get("customer_status")),
    from:textParam(u.searchParams.get("expire_from")), to:textParam(u.searchParams.get("expire_to"))
  };
  const where:string[]=["c.archived_at IS NULL" + customerScope]; const args:(string|number)[]=[];
  if(f.q){const p="%"+f.q+"%";where.push("(c.client_code LIKE ? OR c.username LIKE ? OR c.name LIKE ? OR c.phone LIKE ? OR c.mobile_number LIKE ? OR c.email LIKE ? OR c.fiber_code LIKE ? OR c.device_serial LIKE ? OR c.server_name LIKE ? OR p.name LIKE ? OR b.name LIKE ? OR sz.name LIKE ? OR z.name LIKE ?)");args.push(...Array(13).fill(p));}
  for(const [col,val] of [["c.server_name",f.server],["c.protocol_type",f.protocol],["c.billing_status",f.billing],["c.connection_type",f.connection],["c.client_type",f.client],["c.status",f.status]] as Array<[string,string]>) if(val){where.push(col+" = ?");args.push(val);}
  for(const [col,val] of [["z.id",f.zone],["sz.id",f.sub],["b.id",f.box],["c.package_id",f.pkg]] as Array<[string,string]>) if(val){where.push(col+" = ?");args.push(Number(val));}
  if(f.from){where.push("date(c.expire_date)>=date(?)");args.push(f.from);}
  if(f.to){where.push("date(c.expire_date)<=date(?)");args.push(f.to);}
  if(f.payment==="paid")where.push("COALESCE(inv.due,0)=0 AND COALESCE(inv.paid_count,0)>0");
  if(f.payment==="due")where.push("COALESCE(inv.due,0)>0");
  if(f.payment==="partial")where.push("COALESCE(inv.due,0)>0 AND COALESCE(inv.partial_count,0)>0");
  if(f.payment==="unpaid")where.push("COALESCE(inv.due,0)>0 AND COALESCE(inv.paid_count,0)=0 AND COALESCE(inv.partial_count,0)=0");
  if(f.payment==="no-invoice")where.push("COALESCE(inv.invoice_count,0)=0");
  if(["online","offline","unknown"].includes(f.live)){
    where.push("CASE WHEN ccs.last_checked_at IS NOT NULL AND datetime(ccs.last_checked_at)>=datetime('now','-5 minutes') THEN ccs.connection_status ELSE 'unknown' END = ?");
    args.push(f.live);
  }
  const w=where.length?"WHERE "+where.join(" AND "):"";
  const joins=`FROM customers c
    LEFT JOIN packages p ON p.id=c.package_id
    LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box'
    LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone'
    LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'
    LEFT JOIN (SELECT i.customer_id,COUNT(*) invoice_count,
      SUM(CASE WHEN i.status='paid' THEN 1 ELSE 0 END) paid_count,
      SUM(CASE WHEN i.status='partial' THEN 1 ELSE 0 END) partial_count,
      SUM(CASE WHEN i.status IN ('unpaid','partial','overdue') THEN MAX(i.amount-COALESCE((SELECT SUM(py.amount+py.discount_amount) FROM payments py WHERE py.invoice_id=i.id AND lower(py.payment_status)='completed'),0),0) ELSE 0 END) due,
      SUM(CASE WHEN i.status='paid' THEN i.amount ELSE 0 END) paid
      FROM invoices i WHERE i.archived_at IS NULL ${invoiceScope} GROUP BY i.customer_id) inv ON inv.customer_id=c.id
    LEFT JOIN (SELECT customer_id,SUM(amount) received,MAX(payment_date) last_payment FROM payments WHERE payment_status='completed' ${paymentScope} GROUP BY customer_id) pay ON pay.customer_id=c.id
    LEFT JOIN customer_connection_state ccs ON ccs.customer_id=c.id`;
  const count=await db.prepare(scopeCte + `SELECT COUNT(*) total ${joins} ${w}`).bind(...scopeArgs,...args).first<{total:number}>();
  const total=Number(count?.total||0), limit=showAll?Math.max(total,1):selectedLimit, pages=Math.max(1,Math.ceil(total/limit)), current=Math.min(page,pages);
  const orderBy=sortKey==="default"?"c.created_at DESC,c.id DESC":`${sortOptions[sortKey]} ${sortDirection},c.created_at DESC,c.id DESC`;
   const rows=await db.prepare(scopeCte + `SELECT c.id,c.client_code,c.username,c.name,c.phone,c.mobile_number,c.address,c.status,c.billing_status,CASE WHEN ccs.last_checked_at IS NOT NULL AND datetime(ccs.last_checked_at)>=datetime('now','-5 minutes') THEN ccs.connection_status ELSE 'unknown' END connection_status,ccs.connection_status AS observed_connection_status,ccs.last_online_at,ccs.last_checked_at,ccs.offline_since,ccs.online_since,ccs.status_source,c.server_name,c.protocol_type,c.connection_type,c.client_type,c.client_profile,c.is_vip,c.assigned_to,c.expire_date,c.monthly_bill,p.name package_name,p.speed_mbps,b.name box_name,sz.name sub_zone_name,z.name zone_name,COALESCE(inv.due,0) due,COALESCE(pay.received,0) received,pay.last_payment
    ${joins} ${w} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).bind(...scopeArgs,...args,limit,(current-1)*limit).all();
  const billingPeriod=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit"}).format(new Date());
  const summary=await db.prepare(scopeCte + `SELECT
    (SELECT COUNT(DISTINCT i.customer_id) FROM invoices i WHERE i.archived_at IS NULL AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=? AND i.status='paid'
      AND NOT EXISTS(SELECT 1 FROM invoices oi WHERE oi.customer_id=i.customer_id AND oi.archived_at IS NULL AND COALESCE(oi.billing_period,substr(oi.issue_date,1,7))=? AND oi.status IN ('unpaid','partial','overdue')) ${invoiceScope}) paid_clients,
    (SELECT COUNT(DISTINCT i.customer_id) FROM invoices i WHERE i.archived_at IS NULL AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=? AND i.status IN ('unpaid','partial','overdue') ${invoiceScope}) unpaid_clients,
    (SELECT COALESCE(SUM(p.amount),0) FROM payments p WHERE lower(p.payment_status)='completed' AND substr(p.payment_date,1,7)=? ${paymentScope}) received,
    (SELECT COALESCE(SUM(MAX(i.amount-COALESCE((SELECT SUM(py.amount+py.discount_amount) FROM payments py WHERE py.invoice_id=i.id AND lower(py.payment_status)='completed'),0),0)),0) FROM invoices i WHERE i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') ${invoiceScope}) due,
    (SELECT COALESCE(SUM(i.amount),0) FROM invoices i WHERE i.archived_at IS NULL AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=? ${invoiceScope}) generated,
    (SELECT COALESCE(SUM(c.monthly_bill),0) FROM customers c WHERE c.archived_at IS NULL AND c.status='active' ${customerScope}) monthly`).bind(...scopeArgs,billingPeriod,billingPeriod,billingPeriod,billingPeriod,billingPeriod).first();
  // Legacy geography/package tables have no independent customer ownership.
  // Follow the customer-list policy: scoped menus use visible customer references.
  const boxScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c WHERE c.box_id=b.id ${customerScope})`;
  const zoneScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c
    JOIN config_options b ON b.id=c.box_id AND b.category='box'
    JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone'
    WHERE sz.parent_id=z.id ${customerScope})`;
  const subZoneScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c
    JOIN config_options b ON b.id=c.box_id AND b.category='box'
    WHERE b.parent_id=sz.id ${customerScope})`;
  const packageScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c WHERE c.package_id=p.id ${customerScope})`;
  const [servers,protocols,zones,subs,boxes,packages,billings,connections,clients,staff]=await Promise.all([
    db.prepare(scopeCte + "SELECT DISTINCT c.server_name value FROM customers c WHERE c.server_name IS NOT NULL AND trim(c.server_name)<>''" + customerScope + " ORDER BY value").bind(...scopeArgs).all(),
    db.prepare(scopeCte + "SELECT DISTINCT c.protocol_type value FROM customers c WHERE c.protocol_type IS NOT NULL AND trim(c.protocol_type)<>''" + customerScope + " ORDER BY value").bind(...scopeArgs).all(),
    db.prepare(scopeCte + "SELECT z.id,z.name FROM config_options z WHERE z.category='zone' AND z.status='active'" + zoneScope + " ORDER BY z.name").bind(...scopeArgs).all(),
    db.prepare(scopeCte + "SELECT sz.id,sz.name,sz.parent_id FROM config_options sz WHERE sz.category='sub-zone' AND sz.status='active'" + subZoneScope + " ORDER BY sz.name").bind(...scopeArgs).all(),
    db.prepare(scopeCte + "SELECT b.id,b.name,b.parent_id FROM config_options b WHERE b.category='box' AND b.status='active'" + boxScope + " ORDER BY b.name").bind(...scopeArgs).all(),
    db.prepare(scopeCte + "SELECT p.id,p.name FROM packages p WHERE p.is_active=1" + packageScope + " ORDER BY p.name").bind(...scopeArgs).all(),
    db.prepare("SELECT v.value, COALESCE(c.name,upper(substr(v.value,1,1))||substr(v.value,2)) AS label FROM (SELECT 'left' AS value UNION ALL SELECT 'free' UNION ALL SELECT 'personal' UNION ALL SELECT 'inactive' UNION ALL SELECT 'active') v LEFT JOIN config_options c ON c.id=(SELECT id FROM config_options WHERE category='billing-status' AND lower(coalesce(code,name))=v.value ORDER BY id LIMIT 1)").all(),
    db.prepare(scopeCte + "SELECT DISTINCT c.connection_type value FROM customers c WHERE c.connection_type IS NOT NULL AND trim(c.connection_type)<>''" + customerScope + " ORDER BY value").bind(...scopeArgs).all(),
    db.prepare(scopeCte + "SELECT DISTINCT c.client_type value FROM customers c WHERE c.client_type IS NOT NULL AND trim(c.client_type)<>''" + customerScope + " ORDER BY value").bind(...scopeArgs).all(),
    db.prepare(adminScope ? "SELECT id,name FROM staff WHERE is_active=1 ORDER BY name" : `SELECT s.id,s.name FROM staff s WHERE s.is_active=1 AND EXISTS(
      SELECT 1 FROM staff_branch_scopes viewer JOIN staff_branch_scopes member
        ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id)
      WHERE viewer.staff_id=? AND member.staff_id=s.id
    ) ORDER BY s.name`).bind(...scopeArgs).all()
  ]);
  // A bulk summary may contain several customers: disclose it only if every
  // recorded target remains visible. Empty, corrupt or legacy unknown targets
  // fail closed for scoped staff; no audit history is modified or removed.
  const safeTargets = "CASE WHEN json_valid(a.target_ids_json) THEN a.target_ids_json ELSE '[]' END";
  const auditScope = adminScope ? "" : ` WHERE json_type(${safeTargets})='array'
    AND json_array_length(${safeTargets})>0
    AND NOT EXISTS(SELECT 1 FROM json_each(${safeTargets}) target
      WHERE target.type!='integer' OR target.value NOT IN (SELECT id FROM visible_billing_customers))`;
  const auditRows=await db.prepare(scopeCte + "SELECT a.id,a.actor_name,a.action,a.summary,a.affected_count,a.created_at FROM customer_bulk_audit a" + auditScope + " ORDER BY a.id DESC LIMIT 25").bind(...scopeArgs).all();
  const canBulk=session.role==="admin"||session.role==="super_admin"||hasPermission(session,"customers.update");
  const canPay=hasPermission(session,"payments.create");
  const canNotify=hasPermission(session,"billing.create_invoice");
  const canSync=hasPermission(session,"network.mikrotik.manage");
  const smsConfig=canNotify?await getSmsConfig(db):null;
  const integrationEnv=env as Env & {RESEND_API_KEY?:string;INVOICE_FROM_EMAIL?:string};
  const smsConfigured=Boolean(smsConfig?.apiUrl);
  const emailConfigured=Boolean(integrationEnv.RESEND_API_KEY?.trim()&&integrationEnv.INVOICE_FROM_EMAIL?.trim());
  return {rows:rows.results,summary,total,pages,page:current,limit,showAll,f,billingPeriod,sortKey,sortDirection:sortDirection.toLowerCase(),servers:servers.results,protocols:protocols.results,zones:zones.results,subs:subs.results,boxes:boxes.results,packages:packages.results,billings:billings.results,connections:connections.results,clients:clients.results,staff:staff.results,auditRows:auditRows.results,canBulk,canPay,canNotify,canSync,smsConfigured,emailConfigured};
}
const money=(v:unknown)=>"৳"+Number(v||0).toLocaleString("en-BD",{maximumFractionDigits:2});
const dateText=(v:unknown)=>v?String(v).slice(0,10):"—";
export default function BillingListPage(){
  const { t } = useUiLanguage();

  const localizedKnownStatus = (value: unknown) => {
    const raw=String(value??"").trim(), key=raw.toLowerCase();
    const labels:Record<string,string>={active:"Active",inactive:"Inactive",blocked:"Blocked",left:"Left",online:"Online",offline:"Offline",unknown:"Unknown",pending:"Pending",paid:"Paid",due:"Due",unpaid:"Unpaid",partial:"Partially Paid",overdue:"Overdue",failed:"Failed",completed:"Completed"};
    return labels[key]?t(labels[key]):raw||t("Unknown");
  };
  const d=useLoaderData<typeof loader>(); const [params]=useSearchParams(); const [expanded,setExpanded]=useState(false); const [selected,setSelected]=useState<number[]>([]); const [selectionNotice,setSelectionNotice]=useState(""); const [bulkBusy,setBulkBusy]=useState(false); const [bulkBox,setBulkBox]=useState(""); const [bulkStaff,setBulkStaff]=useState(""); const [extendDays,setExtendDays]=useState("30"); const [bulkTargetStatus,setBulkTargetStatus]=useState(""); const [bulkProfile,setBulkProfile]=useState(""); const [bulkDistrict,setBulkDistrict]=useState(""); const [bulkUpazila,setBulkUpazila]=useState(""); const revalidator=useRevalidator();

  const urlFor=(p:number)=>{const x=new URLSearchParams(params);x.set("page",String(p));return "/billing/list?"+x.toString();};
  const pageItems=(()=>{if(d.pages<=7)return Array.from({length:d.pages},(_,i)=>i+1);const items=[1];const start=Math.max(2,d.page-1);const end=Math.min(d.pages-1,d.page+1);if(start>2)items.push(0);for(let p=start;p<=end;p++)items.push(p);if(end<d.pages-1)items.push(0);items.push(d.pages);return items;})();
  const sortUrl=(key:string)=>{const x=new URLSearchParams(params);const dir=params.get("sort")===key&&params.get("dir")==="asc"?"desc":"asc";x.set("sort",key);x.set("dir",dir);x.set("page","1");return "/billing/list?"+x.toString();};
  const sortLabel=(key:string,label:string)=><Link to={sortUrl(key)} style={{color:"inherit",textDecoration:"none"}}>{label} {d.sortKey===key?(d.sortDirection==="asc"?"↑":"↓"):"↕"}</Link>;
  const csv=()=>{const h=["Customer Code","PPPoE Username","Customer Name","Mobile","Zone","Sub Zone","Box","Package","Speed","Client Profile","VIP","Monthly Bill","Received","Due","Expire Date","Billing Status"];const rows=(d.rows as any[]).map(r=>[r.client_code,r.username,r.name,r.mobile_number||r.phone,r.zone_name,r.sub_zone_name,r.box_name,r.package_name,r.speed_mbps,r.client_profile,r.is_vip?"Yes":"No",r.monthly_bill,r.received,r.due,r.expire_date,r.billing_status]);const q=(v:unknown)=>'"'+String(v??"").replace(/"/g,'""')+'"';const blob=new Blob(["\uFEFF"+[h,...rows].map(a=>a.map(q).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"});const a=document.createElement("a");const u=URL.createObjectURL(blob);a.href=u;a.download="jupiterbd-billing-list.csv";a.click();URL.revokeObjectURL(u);};
  const excel=()=>{const h=["Customer Code","PPPoE Username","Customer Name","Mobile","Zone","Sub Zone","Box","Package","Speed","Client Profile","VIP","Monthly Bill","Received","Due","Expire Date","Billing Status"];const rows=(d.rows as any[]).map(r=>[r.client_code,r.username,r.name,r.mobile_number||r.phone,r.zone_name,r.sub_zone_name,r.box_name,r.package_name,r.speed_mbps,r.client_profile,r.is_vip?"Yes":"No",r.monthly_bill,r.received,r.due,r.expire_date,r.billing_status]);const x=(v:unknown)=>String(v??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");const row=(values:unknown[])=>"<Row>"+values.map(v=>"<Cell><Data ss:Type=\"String\">"+x(v)+"</Data></Cell>").join("")+"</Row>";const xml='<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Billing"><Table>'+row(h)+rows.map(row).join("")+'</Table></Worksheet></Workbook>';const blob=new Blob(["\uFEFF"+xml],{type:"application/vnd.ms-excel;charset=utf-8"});const a=document.createElement("a");const u=URL.createObjectURL(blob);a.href=u;a.download="jupiterbd-billing-list.xls";a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);};
    const downloadInvoices=()=>{if(!selected.length)return;const ids=selected.slice(0,100).join(",");window.open("/billing/invoices/print?customer_ids="+ids,"_blank","noopener,noreferrer");};
  const s:any=d.summary||{};
  const pageIds=(d.rows as any[]).map(r=>Number(r.id));
  const filterUrl=(values:Record<string,string>)=>{const x=new URLSearchParams(params);for(const [key,value] of Object.entries(values)){if(value)x.set(key,value);else x.delete(key);}x.set("page","1");return "/billing/list?"+x.toString();};
  const toggleAll=(checked:boolean)=>{if(!checked){setSelected([]);setSelectionNotice("");return;}setSelected(pageIds.slice(0,100));setSelectionNotice(pageIds.length>100?t("Bulk actions are limited to 100 clients at a time."):"");};
  const toggleOne=(id:number,checked:boolean)=>{if(checked&&selected.length>=100&&!selected.includes(id)){setSelectionNotice(t("Bulk actions are limited to 100 clients at a time."));return;}setSelectionNotice("");setSelected(old=>checked?[...new Set([...old,id])]:old.filter(x=>x!==id));};
  const bulkStatus=async(status:"active"|"inactive")=>{if(!selected.length||bulkBusy)return;const verb=status==="active"?"enable":"disable";setBulkBusy(true);try{const response=await fetch("/api/customers/bulk",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"set-status",ids:selected,status})});const result=await response.json() as {success?:boolean;message?:string;updated?:number};if(!response.ok||!result.success)throw new Error(result.message||"Bulk update failed");window.alert(t("{count} customer status updates completed.").replace("{count}",String(result.updated||0)));setSelected([]);revalidator.revalidate();}catch(error){window.alert(error instanceof Error?error.message:t("Bulk update failed"));}finally{setBulkBusy(false);}};
  const toggleCustomerStatus=async(id:number,current:string)=>{if(bulkBusy||!d.canBulk)return;const next=current==="active"?"inactive":"active";setBulkBusy(true);try{const response=await fetch("/api/customers/bulk",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"set-status",ids:[id],status:next})});const result=await response.json() as {success?:boolean;message?:string};if(!response.ok||!result.success)throw new Error(result.message||t("Status update failed"));revalidator.revalidate();}catch(error){window.alert(error instanceof Error?error.message:t("Status update failed"));}finally{setBulkBusy(false);}};
  const syncSelected=async()=>{if(!selected.length||bulkBusy||!d.canSync)return;if(!window.confirm(t("Read and sync live PPPoE status for {count} selected customers from MikroTik? Router configuration will not change.").replace("{count}",String(selected.length))))return;setBulkBusy(true);try{const response=await fetch("/api/mikrotik/sync-selected-clients",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ids:selected})});const result=await response.json() as {success?:boolean;error?:string;message?:string;synced?:number;online?:number;offline?:number;unmapped?:number;failed_routers?:number;errors?:Array<{router?:string;error?:string}>};if(!response.ok||!result.success)throw new Error(result.error||result.message||t("MikroTik status sync failed"));const details=(result.errors||[]).map(x=>(x.router?x.router+": ":"")+(x.error||"router unavailable")).join("\\n");window.alert((result.message||t("{count} client statuses synced").replace("{count}",String(result.synced||0)))+"\\n"+t("Online")+": "+(result.online||0)+" · "+t("Offline")+": "+(result.offline||0)+" · "+t("Unmapped")+": "+(result.unmapped||0)+(details?"\\n"+t("Router errors")+":\\n"+details:""));revalidator.revalidate();}catch(error){window.alert(error instanceof Error?error.message:t("MikroTik status sync failed"));}finally{setBulkBusy(false);}};
  const notifySelected=async(channel:"sms"|"email")=>{if(!selected.length||bulkBusy||!d.canNotify)return;const label=channel==="sms"?"SMS":"Email";if(!window.confirm(t("Queue a {channel} notice for the latest unpaid or partially paid invoices of {count} selected clients? A background worker will send the message. No invoice or payment will be created.").replace("{channel}",label).replace("{count}",String(selected.length))))return;setBulkBusy(true);try{const response=await fetch("/api/billing-notifications",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ids:selected,channel})});const result=await response.json() as {success?:boolean;message?:string;error?:string;queued?:number;already_queued?:number;already_sent?:number;no_invoice?:number;no_contact?:number;failed?:number};if(!response.ok||!result.success)throw new Error(result.error||result.message||t("{channel} request failed").replace("{channel}",label));window.alert((result.message||t("Notification request processed."))+"\\n"+t("Queued")+": "+(result.queued||0)+" · "+t("Already queued")+": "+(result.already_queued||0)+" · "+t("Already sent")+": "+(result.already_sent||0)+" · "+t("No due invoice")+": "+(result.no_invoice||0)+" · "+t("Missing contact")+": "+(result.no_contact||0)+(result.failed?" · "+t("Failed")+": "+result.failed:""));revalidator.revalidate();}catch(error){window.alert(error instanceof Error?error.message:t("Notification request failed"));}finally{setBulkBusy(false);}};

  const runBulk = async (action: string, extra: Record<string, unknown>, label: string) => {
    if (!selected.length || bulkBusy) return;
    if (!window.confirm(`${selected.length} selected customer(s): ${label}?`)) return;
    setBulkBusy(true);
    try {
      const response = await fetch("/api/customers/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ids: selected, ...extra })
      });
      const result = await response.json() as { success?: boolean; message?: string; updated?: number };
      if (!response.ok || !result.success) throw new Error(result.message || "Bulk update failed");
      window.alert(`${result.updated || 0} customer(s) updated.`);
      setSelected([]);
      revalidator.revalidate();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Bulk update failed");
    } finally { setBulkBusy(false); }
  };
  return <main className="bl-page"><style>{`
    /* Premium billing presentation: CSS-only, existing actions and data unchanged */
    .bl-page{background:#f8fafc;color:#0f172a;max-width:100%;overflow-x:clip;padding:12px;box-sizing:border-box}
    .bl-page *{box-sizing:border-box}
    .bl-card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;box-shadow:0 1px 3px rgba(15,23,42,.06);min-width:0}
    .bl-head h1{color:#0f172a;font-weight:800}
    .bl-btn{background:#4f46e5;color:#fff;border-radius:10px;white-space:nowrap}
    .bl-btn:hover:not(:disabled){background:#4338ca}
    .bl-actions{background:#fff;border:1px solid #e2e8f0;border-radius:14px;max-width:100%}
    .bl-actions>*{min-width:0}
    .bl-wrap{overflow-x:auto;max-width:100%;width:100%;border:1px solid #e2e8f0;border-radius:12px}
    .bl-table{table-layout:auto;min-width:1280px}
    .bl-table th{background:#f1f5f9;color:#334155;border-bottom:1px solid #e2e8f0;vertical-align:middle;white-space:nowrap}
    .bl-table td{vertical-align:middle}
    .bl-table td:nth-child(4),.bl-table td:nth-child(9){max-width:220px;overflow:hidden;text-overflow:ellipsis}
    .bl-row-actions{display:flex;align-items:center;gap:6px;flex-wrap:nowrap;white-space:nowrap}
    .bl-pill{white-space:nowrap;border-radius:999px;border:1px solid #e2e8f0}
    .bl-paid{background:#ecfdf5;color:#047857;border-color:#a7f3d0}
    .bl-due{background:#fff1f2;color:#be123c;border-color:#fecdd3}
    .bl-page button:focus-visible,.bl-page a:focus-visible,.bl-page select:focus-visible{outline:2px solid #4f46e5;outline-offset:2px}
    @media(max-width:767px){.bl-page{padding:8px}.bl-actions{position:static}.bl-head{align-items:flex-start}.bl-toolbar{align-items:stretch}}

    .bl-page{width:100%;min-width:0;color:#1e293b}.bl-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}.bl-head h1{font-size:23px;margin:0 0 4px}.bl-muted{font-size:11px;color:#718096}.bl-actions{position:sticky;top:70px;z-index:30;display:flex;gap:8px;flex-wrap:wrap;margin:14px 0;padding:8px 10px;background:#f1f5f9;border:1px solid #dce4ed;border-radius:10px;box-shadow:0 3px 10px #0f172a12}.bl-btn{border:0;border-radius:22px;background:#1e3a52;color:white;padding:9px 14px;font-size:11px;font-weight:700;cursor:pointer;display:inline-block}.bl-btn:disabled{opacity:.55;cursor:not-allowed}.bl-row-actions{display:flex;gap:5px;align-items:center}.bl-action-link{padding:5px 8px;border-radius:5px;background:#e7edf4;color:#1e3a52!important;text-decoration:none;font-weight:700;font-size:10px}.bl-action-link.bl-pay{background:#941b81;color:#fff!important}.bl-action-link.bl-view{background:#f1f5f9}.bl-blue{background:#941b81}.bl-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-bottom:16px}
.bl-stat{border-radius:14px;padding:14px 16px;color:#1e293b;min-height:82px;background:#fff;border:1px solid #e2e8f0;border-left:4px solid #3b82f6;box-shadow:0 5px 18px rgba(15,23,42,.06)}
.bl-stat small{font-size:11px;color:#475569}.bl-stat strong{display:block;font-size:21px;margin-top:5px;color:#0f172a;overflow-wrap:anywhere}
.bl-stat:nth-child(1){border-left-color:#3b82f6;background:linear-gradient(125deg,#eff6ff,#fff)}
.bl-stat:nth-child(2){border-left-color:#f59e0b;background:linear-gradient(125deg,#fffbeb,#fff)}
.bl-stat:nth-child(3){border-left-color:#10b981;background:linear-gradient(125deg,#ecfdf5,#fff)}
.bl-stat:nth-child(4){border-left-color:#f43f5e;background:linear-gradient(125deg,#fff1f2,#fff)}
.bl-stat:nth-child(5){border-left-color:#a855f7;background:linear-gradient(125deg,#faf5ff,#fff)}
.bl-stat:nth-child(6){border-left-color:#14b8a6;background:linear-gradient(125deg,#f0fdfa,#fff)}
.bl-stat:nth-child(7){border-left-color:#64748b;background:linear-gradient(125deg,#f8fafc,#fff)}
.bl-card{background:white;border:1px solid #e5eaf0;border-radius:8px;padding:13px;margin-bottom:14px}.bl-fields{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px 12px}.bl-field label{display:block;font-size:10px;color:#586579;margin-bottom:4px;text-transform:uppercase}.bl-field input,.bl-field select,.bl-search input,.bl-size select{width:100%;height:35px;border:1px solid #cbd5e1;border-radius:5px;padding:6px 8px;font-size:11px;background:white;color:#334155;min-width:0}.bl-search{margin-top:10px}.bl-filter-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:8px}.bl-toolbar{display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap;margin:8px 0}.bl-wrap{overflow-x:auto;max-width:100%;-webkit-overflow-scrolling:touch;border:1px solid #e5eaf0}.bl-table{border-collapse:collapse;width:100%;min-width:1280px;font-size:11px}.bl-table th{background:#24465e;color:white;text-align:left;padding:10px 8px;white-space:nowrap}.bl-table td{padding:9px 8px;border-bottom:1px solid #edf0f4;white-space:nowrap}.bl-table tr:hover td{background:#f8fbff}.bl-code{font-weight:700;color:#1e3a5f}.bl-pill{display:inline-block;padding:4px 7px;border-radius:4px;background:#e2e8f0;font-size:10px}.bl-paid{background:#dcfce7;color:#166534}.bl-online{background:#dcfce7;color:#166534}.bl-offline{background:#fee2e2;color:#b91c1c}.bl-unknown{background:#e2e8f0;color:#475569}.bl-due{background:#fee2e2;color:#b91c1c}.bl-menu{position:relative}.bl-menu summary{list-style:none;cursor:pointer;font-size:22px;font-weight:bold}.bl-menu summary::-webkit-details-marker{display:none}.bl-menu nav{position:absolute;right:0;top:22px;z-index:20;min-width:140px;background:white;border:1px solid #dbe2ea;border-radius:7px;box-shadow:0 8px 25px #0f172a22;padding:5px}.bl-menu a{display:block;padding:8px;font-size:11px}.bl-pages{display:flex;justify-content:space-between;gap:8px;align-items:center;margin-top:12px;font-size:11px;color:#64748b}.bl-pages a{padding:6px 10px;border:1px solid #cbd5e1;border-radius:6px;margin-left:4px}@media(max-width:700px){.bl-fields{grid-template-columns:repeat(2,minmax(0,1fr))}.bl-card{padding:10px}.bl-head h1{font-size:19px}}@media(max-width:390px){.bl-fields{grid-template-columns:1fr}.bl-stats{grid-template-columns:1fr 1fr}.bl-stat{padding:10px}.bl-stat strong{font-size:16px}}
.bl-status-toggle{border:1px solid #cbd5e1;border-radius:999px;padding:5px 9px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:800;font-size:11px;white-space:nowrap;background:#e2e8f0;color:#334155;min-height:30px}.bl-status-toggle.is-on{background:#dcfce7;color:#166534;border-color:#86efac}.bl-status-toggle.is-off{background:#fee2e2;color:#991b1b;border-color:#fecaca}.bl-toggle-dot{width:8px;height:8px;border-radius:50%;background:currentColor}.bl-status-toggle:disabled{opacity:.5;cursor:wait}.bl-title-note{display:block;font-size:.62em;font-weight:500;color:#64748b;margin-top:4px}@media(max-width:700px){.j-content:has(.bl-page){padding:12px 10px!important}.bl-actions{grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;padding:9px}.bl-actions .bl-btn{min-height:42px;font-size:12px}.bl-bulk-tools{grid-template-columns:repeat(2,minmax(0,1fr))}.bl-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.bl-head h1{font-size:21px}.bl-table{font-size:12px}.bl-table th,.bl-table td{padding:11px 9px}.bl-wrap{overflow-x:auto;overscroll-behavior-x:contain}.bl-row-actions{gap:7px}.bl-action-link{font-size:11px;min-height:28px;display:inline-flex;align-items:center}}
@media print{.bl-actions,.bl-filter,.bl-toolbar,.bl-pages,.bl-head a{display:none!important}.bl-table{min-width:0;font-size:8px}}
    .j-content:has(.bl-page){max-width:none!important;width:100%!important;margin:0!important;padding:16px 18px!important}.bl-actions{position:static;top:auto;z-index:auto;display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:8px;align-items:stretch;margin:12px 0;padding:10px 12px;background:#fff;border:1px solid #e2e8f0;border-radius:9px;box-shadow:none}.bl-actions .bl-btn{width:100%;min-height:36px;padding:8px 10px;border-radius:6px;line-height:1.25;white-space:normal}.bl-actions>.bl-muted{display:flex;align-items:center;justify-content:center;text-align:center;padding:6px}.bl-stats{grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:12px}.bl-stat{min-width:0;min-height:82px;padding:12px 14px}.bl-bulk-tools{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;align-items:stretch}.bl-bulk-tools>.bl-field{display:flex;flex-direction:column;gap:6px;min-width:0!important;padding:10px;border:1px solid #e2e8f0;border-radius:7px;background:#fbfcfe}.bl-bulk-tools>.bl-field>label{min-height:26px;margin:0;line-height:1.3}.bl-bulk-tools>.bl-field>input,.bl-bulk-tools>.bl-field>select{height:36px}.bl-bulk-tools>.bl-field>button{width:100%;min-height:36px;margin-top:auto;border-radius:6px;white-space:normal}.bl-bulk-tools>.bl-field>div{margin-top:auto;display:flex;align-items:stretch}.bl-bulk-tools>.bl-field>div button{flex:1;min-width:0;padding:7px 8px;border-radius:6px;white-space:normal}.bl-fields{grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 12px}.bl-filter-actions .bl-btn{min-width:130px}.bl-toolbar{display:grid;grid-template-columns:minmax(0,1fr) minmax(220px,320px);gap:12px;align-items:center;margin:0 0 12px}.bl-toolbar>form:first-child label{display:flex;align-items:center;gap:8px;white-space:nowrap}.bl-toolbar>form:first-child select{width:88px;height:35px;border:1px solid #cbd5e1;border-radius:5px;background:#fff;padding:5px 8px}.bl-toolbar>form:last-child input{width:100%;height:35px;border:1px solid #cbd5e1;border-radius:5px;padding:6px 9px;font-size:12px}.bl-pages{flex-wrap:wrap}.bl-pages>span:last-child{display:flex;flex-wrap:wrap;align-items:center;gap:4px}.bl-pages a{display:inline-flex;align-items:center;justify-content:center;min-width:34px;height:32px;padding:5px 9px;margin:0;text-decoration:none;color:#334155;background:#fff}.bl-pages a[aria-current="page"]{background:#24465e;border-color:#24465e;color:#fff;font-weight:700}.bl-page-ellipsis{padding:0 3px;color:#64748b}.bl-table{min-width:1560px}.bl-table th{padding:9px 8px}.bl-table td{padding:8px}@media(max-width:1200px){.bl-stats{grid-template-columns:repeat(3,minmax(0,1fr))}.bl-bulk-tools{grid-template-columns:repeat(3,minmax(0,1fr))}}@media(max-width:900px){.bl-fields{grid-template-columns:repeat(2,minmax(0,1fr))}.bl-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.bl-bulk-tools{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:600px){.j-content:has(.bl-page){padding:12px 10px!important}.bl-actions{grid-template-columns:repeat(2,minmax(0,1fr));padding:8px}.bl-fields{grid-template-columns:1fr}.bl-toolbar{grid-template-columns:1fr}.bl-toolbar>form:last-child{width:100%}.bl-bulk-tools{grid-template-columns:1fr}.bl-pages{justify-content:center;text-align:center}.bl-stat{padding:10px}.bl-stat strong{font-size:16px}}@media(max-width:360px){.bl-stats{grid-template-columns:1fr}.bl-actions{grid-template-columns:1fr}}
  `}</style>

  <header className="bl-topbar bl-no-print">
    <div className="bl-head">
      <div><div className="bl-breadcrumb"><span>{t("Billing")}</span><span>›</span><strong>{t("All Clients Bill")}</strong></div><h1>{t("Billing List & Collection")}</h1></div>
      <div className="bl-actions" role="toolbar" aria-label={t("Billing list actions")}>
        <details className="bl-dropdown"><summary className="bl-btn">▣ {t("Bulk Billing")} ▾</summary><div className="bl-dropdown-menu"><button type="button" onClick={excel}>{t("Generate Excel")}</button><button type="button" onClick={csv}>{t("Generate CSV")}</button><button type="button" onClick={()=>window.print()}>{t("Generate PDF")}</button>{d.canBulk&&<button type="button" disabled={!selected.length||bulkBusy} onClick={downloadInvoices}>{t("Download Invoice")}</button>}</div></details>
        <details className="bl-dropdown"><summary className="bl-btn">↻ {t("MikroTik Sync")} ▾</summary><div className="bl-dropdown-menu"><button type="button" disabled={revalidator.state!=="idle"} onClick={()=>revalidator.revalidate()}>{revalidator.state!=="idle"?"Refreshing…":"↻ Refresh List"}</button><button type="button" disabled={!selected.length||!d.canSync||bulkBusy} title={!d.canSync?t("MikroTik management permission required"):!selected.length?t("Select clients first"):t("Read-only PPPoE status sync from assigned MikroTik routers")} onClick={syncSelected}>{bulkBusy?t("Syncing…"):t("Sync Selected PPPoE Status")}</button>{d.canSync&&<button type="button" disabled title={t("Server migration requires validated source and destination router profiles and a controlled session cutover.")}>{t("Migrate one server to another")}</button>}</div></details>
        <details className="bl-dropdown"><summary className="bl-btn">⚙ {t("Bulk Update")} ▾</summary><div className="bl-dropdown-menu"><a href="#bulk-client-operations">{t("Bulk Client Operations")}</a>{d.canBulk&&<><button type="button" disabled={!selected.length||bulkBusy} onClick={()=>bulkStatus("inactive")}>⊘ {t("Disable Selected Clients")}</button><button type="button" disabled={!selected.length||bulkBusy} onClick={()=>bulkStatus("active")}>✓ {t("Enable Selected Clients")}</button></>}</div></details>
        {d.canNotify&&<details className="bl-dropdown"><summary className="bl-btn bl-sms">✉ {t("Bulk SMS")} ▾</summary><div className="bl-dropdown-menu"><button type="button" disabled={!selected.length||!d.smsConfigured||bulkBusy} title={!d.smsConfigured?t("SMS gateway is not configured"):!selected.length?t("Select clients first"):t("Queue SMS for the latest outstanding invoice")} onClick={()=>notifySelected("sms")}>{t("SMS Selected Clients")}</button><button type="button" disabled={!selected.length||!d.emailConfigured||bulkBusy} title={!d.emailConfigured?t("Email provider is not configured"):!selected.length?t("Select clients first"):t("Queue email for the latest outstanding invoice")} onClick={()=>notifySelected("email")}>{t("Email Selected Clients")}</button></div></details>}
      </div>
    </div>
  </header>
  {selectionNotice&&<p className="bl-muted" role="status" style={{color:"#92400e"}}>{selectionNotice}</p>}

  <div className="bl-actions bl-no-print" role="toolbar" aria-label="Billing list actions"><button className="bl-btn" onClick={excel}>▣ {t("Generate Excel")}</button><button className="bl-btn" onClick={csv}>▣ {t("Generate CSV")}</button><button className="bl-btn" onClick={()=>window.print()}>▣ {t("Generate PDF")}</button>{d.canBulk&&<button type="button" className="bl-btn" disabled={!selected.length||bulkBusy} onClick={downloadInvoices}>▣ {t("Download Invoice")}</button>}<button type="button" className="bl-btn" disabled={revalidator.state!=="idle"} onClick={()=>revalidator.revalidate()}>{revalidator.state!=="idle"?"Refreshing…":"↻ Refresh List"}</button><button type="button" className="bl-btn" disabled={!selected.length||!d.canSync||bulkBusy} title={!d.canSync?t("MikroTik management permission required"):!selected.length?t("Select clients first"):t("Read-only PPPoE status sync from assigned MikroTik routers")} onClick={syncSelected}>{bulkBusy?t("Syncing…"):t("Sync Selected PPPoE Status")}</button>{(d.canBulk||d.canNotify||d.canSync)&&<><span className="bl-muted">{selected.length} selected</span>{d.canNotify&&<><button type="button" className="bl-btn" disabled={!selected.length||!d.smsConfigured||bulkBusy} title={!d.smsConfigured?t("SMS gateway is not configured"):!selected.length?t("Select clients first"):t("Queue SMS for the latest outstanding invoice")} onClick={()=>notifySelected("sms")}>{t("SMS Selected Clients")}</button><button type="button" className="bl-btn" disabled={!selected.length||!d.emailConfigured||bulkBusy} title={!d.emailConfigured?t("Email provider is not configured"):!selected.length?t("Select clients first"):t("Queue email for the latest outstanding invoice")} onClick={()=>notifySelected("email")}>{t("Email Selected Clients")}</button></>}{d.canSync&&<button type="button" className="bl-btn" disabled title={t("Server migration requires validated source and destination router profiles and a controlled session cutover.")}>{t("Migrate one server to another")}</button>}{d.canBulk&&<><button className="bl-btn bl-blue" disabled={!selected.length||bulkBusy} onClick={()=>bulkStatus("inactive")}>⊘ Disable Selected Clients</button><button className="bl-btn" disabled={!selected.length||bulkBusy} onClick={()=>bulkStatus("active")}>✓ Enable Selected Clients</button><button type="button" className="bl-btn" disabled={!selected.length||bulkBusy} onClick={()=>setSelected([])}>{t("Clear Selection")}</button></>}</>}</div>{selectionNotice&&<p className="bl-muted" role="status" style={{color:"#92400e"}}>{selectionNotice}</p>}


  {d.canBulk&&<details id="bulk-client-operations" className="bl-card bl-bulk-operations"><summary>{t("Bulk Client Operations")}</summary><div className="bl-bulk-tools" style={{marginTop:12}}>
    <div className="bl-field" style={{minWidth:190,flex:"1 1 190px"}}>
      <label>{t("Bulk Zone / Box Change")}</label>
      <select value={bulkBox} onChange={e=>setBulkBox(e.currentTarget.value)}>
        <option value="">{t("Select destination Box")}</option>
        {(d.boxes as any[]).map((x:any)=>{const sub=(d.subs as any[]).find((row:any)=>Number(row.id)===Number(x.parent_id));const zone=(d.zones as any[]).find((row:any)=>Number(row.id)===Number(sub?.parent_id));return <option key={x.id} value={x.id}>{[zone?.name,sub?.name,x.name].filter(Boolean).join(" / ")}</option>;})}
      </select>
      <button className="bl-btn" disabled={!selected.length||!bulkBox||bulkBusy} onClick={()=>runBulk("set-box",{boxId:Number(bulkBox)},"move to selected Box")}>{t("Bulk Box Change")}</button>
    </div>
    <div className="bl-field" style={{minWidth:170,flex:"1 1 170px"}}>
      <label>{t("District")}</label>
      <input value={bulkDistrict} maxLength={120} onChange={e=>setBulkDistrict(e.currentTarget.value)} placeholder={t("District")}/>
      <button className="bl-btn" disabled={!selected.length||!bulkDistrict.trim()||bulkBusy} onClick={()=>runBulk("set-location",{field:"district",value:bulkDistrict.trim()},"change district to "+bulkDistrict.trim())}>{t("Bulk District Change")}</button>
    </div>
    <div className="bl-field" style={{minWidth:170,flex:"1 1 170px"}}>
      <label>{t("Upazila / Thana")}</label>
      <input value={bulkUpazila} maxLength={120} onChange={e=>setBulkUpazila(e.currentTarget.value)} placeholder={t("Upazila / Thana")}/>
      <button className="bl-btn" disabled={!selected.length||!bulkUpazila.trim()||bulkBusy} onClick={()=>runBulk("set-location",{field:"upazila",value:bulkUpazila.trim()},"change Upazila/Thana to "+bulkUpazila.trim())}>{t("Bulk Thana Change")}</button>
    </div>
    <div className="bl-field" style={{minWidth:190,flex:"1 1 190px"}}>
      <label>{t("Assign to Employee")}</label>
      <select value={bulkStaff} onChange={e=>setBulkStaff(e.currentTarget.value)}>
        <option value="">{t("Select Employee")}</option>
        {(d.staff as any[]).map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
      <button className="bl-btn" disabled={!selected.length||!bulkStaff||bulkBusy} onClick={()=>runBulk("assign-employee",{staffId:Number(bulkStaff)},"assign employee")}>{t("Assign to Employee")}</button>
    </div>
    <div className="bl-field" style={{minWidth:150,flex:"1 1 150px"}}>
      <label>{t("Extend Billing Date (Days)")}</label>
      <input type="number" min="1" max="365" value={extendDays} onChange={e=>setExtendDays(e.currentTarget.value)}/>
      <button className="bl-btn" disabled={!selected.length||!extendDays||Number(extendDays)<1||Number(extendDays)>365||bulkBusy} onClick={()=>runBulk("extend-expiry",{days:Number(extendDays)},`extend expiry by ${extendDays} days`)}>{t("Bulk Billing Date Extend")}</button>
    </div>
    <div className="bl-field" style={{minWidth:160,flex:"1 1 160px"}}>
      <label>{t("Bulk Status Change")}</label>
      <select value={bulkTargetStatus} onChange={e=>setBulkTargetStatus(e.currentTarget.value)}><option value="">{t("Select Status")}</option><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option></select>
      <button className="bl-btn" disabled={!selected.length||!bulkTargetStatus||bulkBusy} onClick={()=>runBulk("set-status",{status:bulkTargetStatus},"change status to "+bulkTargetStatus)}>{t("Bulk Status Change")}</button>
    </div>
    <div className="bl-field" style={{minWidth:170,flex:"1 1 170px"}}>
      <label>{t("Bulk Profile Change")}</label>
      <select value={bulkProfile} onChange={e=>setBulkProfile(e.currentTarget.value)}><option value="">{t("Select Profile")}</option>{["Home","Corporate","SME","Reseller"].map(profile=><option key={profile} value={profile}>{t(profile)}</option>)}</select>
      <button className="bl-btn" disabled={!selected.length||!bulkProfile||bulkBusy} onClick={()=>runBulk("set-profile",{profile:bulkProfile},"change client profile to "+bulkProfile)}>{t("Bulk Profile Change")}</button>
    </div>
    <div className="bl-field" style={{minWidth:220,flex:"1 1 220px"}}>
      <label>{t("VIP Client")}</label>
      <div style={{display:"flex",gap:6,flexWrap:"wrap"}}><button className="bl-btn" disabled={!selected.length||bulkBusy} onClick={()=>runBulk("set-vip",{vip:true},"mark selected clients as VIP")}>{t("Bulk Update to VIP Client")}</button><button className="bl-btn" disabled={!selected.length||bulkBusy} onClick={()=>runBulk("set-vip",{vip:false},"remove VIP status from selected clients")}>{t("Bulk Remove from VIP Client")}</button></div>
    </div>
  </div></details>}
  <section className="bl-stats">
    <div className="bl-stat"><small>{t("Paid Clients")}</small><strong>{Number(s.paid_clients||0).toLocaleString("en-BD")}</strong><small>{d.billingPeriod}</small></div><div className="bl-stat"><small>{t("Unpaid Clients")}</small><strong>{Number(s.unpaid_clients||0).toLocaleString("en-BD")}</strong><small>{d.billingPeriod}</small></div>
    <div className="bl-stat"><small>{t("Received This Month")}</small><strong>{money(s.received)}</strong><small>{d.billingPeriod}</small></div><div className="bl-stat"><small>{t("Outstanding Due")}</small><strong>{money(s.due)}</strong></div>
    <div className="bl-stat"><small>{t("Generated This Month")}</small><strong>{money(s.generated)}</strong><small>{d.billingPeriod}</small></div><div className="bl-stat"><small>{t("Advance Amount")}</small><strong>—</strong><small>{t("Advance ledger is not configured.")}</small></div><div className="bl-stat"><small>{t("Monthly Bill Total")}</small><strong>{money(s.monthly)}</strong></div>
  </section>
  <nav className="bl-quickbar" aria-label={t("Billing quick filters")}><div className="bl-quick-pills">
    <Link className={!params.has("payment_status")&&!params.has("billing_status")?"is-active":""} to={filterUrl({payment_status:"",billing_status:""})}>{t("All")} ({d.total.toLocaleString("en-BD")})</Link>
    <Link className={d.f.payment==="paid"?"is-active bl-paid-pill":"bl-paid-pill"} to={filterUrl({payment_status:"paid",billing_status:""})}>{t("Paid Clients")} ({Number(s.paid_clients||0).toLocaleString("en-BD")})</Link>
    <Link className={d.f.payment==="due"?"is-active bl-due-pill":"bl-due-pill"} to={filterUrl({payment_status:"due",billing_status:""})}>{t("Due Invoices")} ({Number(s.unpaid_clients||0).toLocaleString("en-BD")})</Link>
    <Link className={d.f.billing==="extended"?"is-active bl-extended-pill":"bl-extended-pill"} to={filterUrl({billing_status:"extended",payment_status:""})}>{t("Extended")}</Link>
  </div></nav>
  <section className="bl-card bl-filter">
    <div className="bl-filter-toggle"><div><strong>{t("Billing List")}</strong><div className="bl-muted">{t("Customer Billing Overview")}</div></div><button type="button" className="bl-btn" aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>{expanded?t("Hide Filters")+" ⌃":t("Advanced Filters")+" (15) ▾"}</button></div>
    {expanded&&<Form method="get" action="/billing/list" style={{marginTop:12}}>
      <input type="hidden" name="limit" value={d.showAll?"all":String(d.limit)}/>
      <div className="bl-fields">
        <div className="bl-field"><label>{t("Server")}</label><select name="server" defaultValue={d.f.server}><option value="">{t("All Servers")}</option>{(d.servers as any[]).map(x=><option key={x.value} value={x.value}>{x.label||x.value}</option>)}</select></div>
        <div className="bl-field"><label>{t("Protocol Type")}</label><select name="protocol" defaultValue={d.f.protocol}><option value="">{t("All Protocols")}</option>{(d.protocols as any[]).map(x=><option key={x.value} value={x.value}>{x.value}</option>)}</select></div>
        <div className="bl-field"><label>{t("Zone")}</label><select name="zone" defaultValue={d.f.zone}><option value="">{t("All Zones")}</option>{(d.zones as any[]).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="bl-field"><label>{t("Sub Zone")}</label><select name="sub_zone" defaultValue={d.f.sub}><option value="">{t("All Sub Zones")}</option>{(d.subs as any[]).filter((x:any)=>!d.f.zone||String(x.parent_id)===d.f.zone).map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="bl-field"><label>{t("Box")}</label><select name="box" defaultValue={d.f.box}><option value="">{t("All Boxes")}</option>{(d.boxes as any[]).filter((x:any)=>!d.f.sub||String(x.parent_id)===d.f.sub).map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="bl-field"><label>{t("Package")}</label><select name="package" defaultValue={d.f.pkg}><option value="">{t("All Packages")}</option>{(d.packages as any[]).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="bl-field"><label>{t("Billing Status")}</label><select name="billing_status" defaultValue={d.f.billing}><option value="">{t("All")}</option>{(d.billings as any[]).map(x=><option key={x.value} value={x.value}>{x.value}</option>)}</select></div>
        <div className="bl-field"><label>{t("Payment Status")}</label><select name="payment_status" defaultValue={d.f.payment}><option value="">{t("All")}</option><option value="paid">{t("Paid")}</option><option value="unpaid">{t("Unpaid")}</option><option value="partial">{t("Partially Paid")}</option><option value="due">{t("Due")}</option><option value="no-invoice">{t("No Invoice")}</option></select></div>
        <div className="bl-field"><label>{t("Connection Snapshot")}</label><select name="connection_status" defaultValue={d.f.live}><option value="">{t("All statuses")}</option><option value="online">{t("Online")}</option><option value="offline">{t("Offline")}</option><option value="unknown">{t("Unknown")}</option></select></div>
        <div className="bl-field"><label>{t("Connection Type")}</label><select name="connection_type" defaultValue={d.f.connection}><option value="">{t("All")}</option>{(d.connections as any[]).map(x=><option key={x.value} value={x.value}>{x.value}</option>)}</select></div>
        <div className="bl-field"><label>{t("Client Type")}</label><select name="client_type" defaultValue={d.f.client}><option value="">{t("All")}</option>{(d.clients as any[]).map(x=><option key={x.value} value={x.value}>{x.value}</option>)}</select></div>
        <div className="bl-field"><label>{t("Customer Status")}</label><select name="customer_status" defaultValue={d.f.status}><option value="">{t("All")}</option><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option><option value="blocked">{t("Blocked")}</option><option value="left">{t("Left")}</option></select></div>
        <div className="bl-field"><label>{t("Expire From")}</label><input type="date" name="expire_from" defaultValue={d.f.from}/></div>
        <div className="bl-field"><label>{t("Expire To")}</label><input type="date" name="expire_to" defaultValue={d.f.to}/></div>
      </div>
      <div className="bl-search"><input name="q" defaultValue={d.f.q} placeholder={t("Search Customer Code, PPPoE, name, mobile, package, server, fiber code...")}/></div>
      <div className="bl-filter-actions"><Link className="bl-btn" to="/billing/list">{t("Reset")}</Link><button className="bl-btn bl-blue" type="submit">{t("Apply Filters")}</button></div>
    </Form>}
  </section>

  <section className="bl-card">
    <div className="bl-toolbar"><Form method="get" action="/billing/list">{Array.from(params.entries()).filter(([key])=>key!=="limit"&&key!=="page").map(([key,value])=><input key={key} type="hidden" name={key} value={value}/>)}<label className="bl-muted">{t("Show")} <select name="limit" defaultValue={d.showAll?"all":String(d.limit)} onChange={e=>e.currentTarget.form?.requestSubmit()}>{PAGE_SIZES.map(n=><option key={n} value={n}>{n}</option>)}<option value="all">{t("All")}</option></select> {t("entries")}</label></Form><Form method="get" action="/billing/list"><input type="hidden" name="limit" value={d.showAll?"all":String(d.limit)}/>{Array.from(params.entries()).filter(([key])=>key!=="limit"&&key!=="page"&&key!=="q").map(([key,value])=><input key={key} type="hidden" name={key} value={value}/>)}<input name="q" defaultValue={d.f.q} placeholder={t("Search...")} /></Form></div>

    <div className="bl-wrap"><table className="bl-table">
      <thead><tr>
        <th><input aria-label={t("Select up to 100 customers on this page")} type="checkbox" checked={pageIds.length>0&&pageIds.slice(0,100).every(id=>selected.includes(id))} onChange={e=>toggleAll(e.currentTarget.checked)}/></th>
        <th>{t("Customer Code")}</th><th>{sortLabel("username","ID / PPPoE")}</th><th>{t("Customer Name")}</th><th>{t("Mobile Number")}</th>
        <th>{sortLabel("zone",t("Zone"))}</th><th>{t("Client Type")}</th><th>{t("Connection Type")}</th><th>{t("Registered Address")}</th>
        <th>{t("Package")}</th><th>{t("Speed")}</th><th>{sortLabel("expire",t("Expire Date"))}</th><th>{t("Monthly Bill")}</th><th>{t("Received")}</th>
        <th>{t("VAT")}</th><th>{sortLabel("due",t("Due"))}</th><th>{t("Advance")}</th><th>{t("Payment Date")}</th><th>{t("Server")}</th><th>{t("M.Status / Last Seen")}</th><th>{t("B.Status")}</th><th>{t("Action")}</th>
      </tr></thead><tbody>
        {(d.rows as any[]).map(r=><tr key={r.id}>
          <td><input aria-label={t("Select customer {name}").replace("{name}",String(r.name||""))} type="checkbox" checked={selected.includes(Number(r.id))} onChange={e=>toggleOne(Number(r.id),e.currentTarget.checked)}/></td>
          <td className="bl-code">{r.client_code||"—"}{Number(r.is_vip)===1&&<div className="bl-muted">{t("VIP Client")}</div>}</td><td>{r.username||"—"}</td><td><b>{r.name}</b><div className="bl-muted">#{r.id}</div></td>
          <td>{r.mobile_number||r.phone||"—"}</td><td>{r.zone_name||"—"}<div className="bl-muted">{[r.sub_zone_name,r.box_name].filter(Boolean).join(" · ")||"—"}</div></td>
          <td>{r.client_type||"—"}{r.client_profile&&<div className="bl-muted">{t(r.client_profile)}</div>}</td><td>{r.connection_type||"—"}</td><td>{r.address||"—"}</td><td>{r.package_name||"—"}</td><td>{r.speed_mbps?r.speed_mbps+" Mbps":"—"}</td>
          <td>{dateText(r.expire_date)}</td><td>{money(r.monthly_bill)}</td><td>{money(r.received)}</td><td title={t("VAT is not tracked in this ledger")}>—</td>
          <td><span className={"bl-pill "+(Number(r.due)>0?"bl-due":"bl-paid")}>{money(r.due)}</span></td><td title={t("Advance ledger is not configured")}>—</td><td>{dateText(r.last_payment)}</td><td>{r.server_name||"—"}</td>
          <td><CustomerConnectionControl customerId={Number(r.id)} observedStatus={r.connection_status} allowed={d.canBulk&&d.canSync} lazy compact/><ConnectionDuration status={r.observed_connection_status} since={r.observed_connection_status==="online"?r.online_since:r.offline_since}/></td>

          <td><div className="bl-row-actions"><span className={"bl-pill "+(r.billing_status==="paid"?"bl-paid":r.billing_status==="due"?"bl-due":"")}>{localizedKnownStatus(r.billing_status||"pending")}</span>{d.canPay&&Number(r.due)>0&&<Link className="bl-action-link bl-pay" to={"/billing/collections?customer_id="+r.id}>{t("Pay")}</Link>}</div></td>
          <td><div className="bl-row-actions">{!d.canPay&&(Number(r.due)>0?<span className="bl-pill bl-due">{t("Due")}</span>:<span className="bl-pill bl-paid">{t("Paid")}</span>)}{d.canBulk&&<Link className="bl-action-link" to={"/customers/"+r.id+"/edit"}>{t("Edit")}</Link>}{d.canBulk&&<button type="button" className={"bl-status-toggle "+(r.status==="active"?"is-on":"is-off")} disabled={bulkBusy} aria-label={t(r.status==="active"?"Set customer inactive (stops future invoices)":"Set customer active (resumes future billing)")} aria-pressed={r.status==="active"} title={t("Customer Status")+": "+t(r.status==="active"?"Active":"Inactive")} onClick={()=>toggleCustomerStatus(Number(r.id),String(r.status||"inactive"))}><span className="bl-toggle-dot"/>{localizedKnownStatus(r.status==="active"?"active":"inactive")}</button>}<Link className="bl-action-link bl-view" to={"/customers/"+r.id}>{t("View")}</Link><details className="bl-menu"><summary aria-label={t("More actions")} title={t("More actions")}>⋮</summary><nav><Link to={"/customers/"+r.id}>{t("View Profile")}</Link>{d.canBulk&&<><Link to={"/customers/"+r.id+"/edit"}>{t("Edit")}</Link><Link to={"/customers/"+r.id+"/edit#customer-kyc"}>{t("Edit KYC")}</Link></>}<Link to={"/customers/"+r.id+"?tab=monitoring"}>{t("Monitoring")}</Link><Link to={"/customers/"+r.id+"?tab=devices"}>{t("Connected Devices")}</Link><Link to={"/customers/"+r.id+"?tab=usage"}>{t("Usage & Sessions")}</Link>{d.canPay&&Number(r.due)>0&&<Link to={"/billing/collections?customer_id="+r.id}>{t("Pay Due")}</Link>}<Link to={"/customers/"+r.id+"?tab=payments"}>{t("Received Bill History")}</Link><Link to={"/customers/"+r.id+"?tab=invoices"}>{t("Invoices")}</Link><Link to={"/billing/list?q="+encodeURIComponent(r.client_code||r.username||r.name||"")}>{t("Billing List")}</Link><Link to={"/customers/"+r.id+"?tab=changelog"}>{t("Customer Change Log")}</Link><Link to={"/customers/"+r.id+"?tab=statuslog"}>{t("Customer Enable/Disable Log")}</Link></nav></details></div></td>

        </tr>)}
        {!d.rows.length&&<tr><td colSpan={22} style={{textAlign:"center",padding:25,color:"#94a3b8"}}>{t("No billing records found.")}</td></tr>}
      </tbody></table></div>
    <div className="bl-pages"><span>{t("Showing {start}–{end} of {total} customers · Page {page} of {pages}").replace("{start}",String(d.total?(d.page-1)*d.limit+1:0)).replace("{end}",String(Math.min(d.page*d.limit,d.total))).replace("{total}",String(d.total)).replace("{page}",String(d.page)).replace("{pages}",String(d.pages))}</span><span><Link aria-disabled={d.page<=1} to={urlFor(Math.max(1,d.page-1))}>{t("Previous")}</Link>{pageItems.map((page,index)=>page===0?<span className="bl-page-ellipsis" key={`ellipsis-${index}`}>…</span>:<Link key={page} aria-current={page===d.page?"page":undefined} to={urlFor(page)}>{page}</Link>)}<Link aria-disabled={d.page>=d.pages} to={urlFor(Math.min(d.pages,d.page+1))}>{t("Next")}</Link></span></div>
    <details className="bl-card" style={{marginTop:14}}>
      <summary style={{cursor:"pointer",fontSize:12,fontWeight:700}}>{t("Recent Bulk Operation Audit")}</summary>
      <div className="bl-wrap"><table className="bl-table" style={{minWidth:650}}><thead><tr><th>{t("Date / Time")}</th><th>{t("Performed By")}</th><th>{t("Action")}</th><th>{t("Details")}</th><th>{t("Customers Updated")}</th></tr></thead><tbody>
        {(d.auditRows as any[]).map((a:any)=><tr key={a.id}><td>{String(a.created_at||"").slice(0,19)}</td><td>{a.actor_name}</td><td>{a.action}</td><td>{a.summary}</td><td>{a.affected_count}</td></tr>)}
        {!(d.auditRows as any[]).length&&<tr><td colSpan={5} style={{textAlign:"center"}}>{t("No bulk operations recorded yet.")}</td></tr>}
      </tbody></table></div>
    </details>
  </section>
  {selected.length>0&&<div className="bl-bulk-bar bl-no-print is-visible" role="region" aria-label={t("Bulk actions for selected clients")}><div><strong>{selected.length}</strong> {t("selected")}</div><div className="bl-bulk-bar-actions">{d.canBulk&&<button type="button" className="bl-btn" disabled={bulkBusy} onClick={downloadInvoices}>{t("Download Invoice")}</button>}{d.canSync&&<button type="button" className="bl-btn" disabled={bulkBusy} onClick={syncSelected}>{t("Sync Selected PPPoE Status")}</button>}{d.canNotify&&<><button type="button" className="bl-btn" disabled={!d.smsConfigured||bulkBusy} onClick={()=>notifySelected("sms")}>{t("SMS Selected Clients")}</button><button type="button" className="bl-btn" disabled={!d.emailConfigured||bulkBusy} onClick={()=>notifySelected("email")}>{t("Email Selected Clients")}</button></>}{d.canBulk&&<><button type="button" className="bl-btn" disabled={bulkBusy} onClick={()=>bulkStatus("inactive")}>{t("Disable Selected Clients")}</button><button type="button" className="bl-btn" disabled={bulkBusy} onClick={()=>bulkStatus("active")}>{t("Enable Selected Clients")}</button></>}<button type="button" className="bl-btn" onClick={()=>{setSelected([]);setSelectionNotice("");}}>{t("Clear Selection")}</button></div></div>}
  </main>;
}

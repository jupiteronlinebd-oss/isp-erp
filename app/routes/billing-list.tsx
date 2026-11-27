import { useRosterPhoneTable } from "../lib/use-roster-phone-table";
import { manualInvoiceCreationDisabled } from "../lib/activation-billing-review.server";
import { CustomerBillingSettings } from "../components/CustomerBillingSettings";
import { bulkActions, columnNames } from "../lib/list-layout";
import { ListColumns, ListActions, ListActionDisclosure, GroupedListCells, RosterSyncToolbar, RosterRowSync, useRosterStatusSync, useScopedRosterSelection, RosterCustomerPhoto } from "../components/ListColumns";
import { getCustomerPresenceCounts } from "../lib/customer-presence-summary";
import {mergeTable,tableSettings} from "../lib/ui-table.server";
import { listForStaff,readListLayout } from "../lib/list-layout.server";
import { ConnectionDuration } from "../components/connection-duration";
import { CustomerConnectionControl, CustomerConnectionBulkControl } from "../components/customer-connection-control";
import { BillingStatusAction } from "../components/BillingStatusAction";
import { ClientNetworkDetails, ClientRemoteIpLink, ClientTrafficSparkline } from "../components/ClientNetworkDetails";
import { BrandIcon, PaymentMethodBadge } from "../components/BrandIcon";
import { loadClientNetworkObservations } from "../lib/online-client-monitoring.server";
import { VERIFIED_CUSTOMER_ONU_SQL } from "../lib/verified-customer-onu.server";
import { loadBillingRosterOnus } from "../lib/billing-roster-onu.server";
import { BillingRosterOnuCell } from "../components/BillingRosterOnuCell";
import { useUiLanguage } from "../lib/use-ui-language";
import { Form, Link, useLoaderData, useSearchParams, useRevalidator, useNavigation } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { useEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { getSmsConfig } from "../lib/sms";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";

const billingGroups = [
  {id:"identity",label:"Client / PPPoE / Code",columns:[2,1,0]},
  {id:"contact",label:"Contact & Location",columns:[3,4],secondary:[7]},
  {id:"package",label:"Package & Live Bandwidth",columns:[8,9],secondary:[5,6]},
  {id:"payment",label:"Payment & Expiry",columns:[14,16,10],secondary:[11,12,13,15],labels:[10]},
  {id:"network",label:"Router / OLT / ONU",columns:[17]},
  {id:"control",label:"ON / OFF",columns:[18]},
  {id:"status",label:"Status",columns:[19]},
];
const PAGE_SIZES = [10, 25, 50, 100, 250, 500, 1000];
const textParam = (v: string | null) => (v || "").trim().slice(0, 80);
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  // A transient failure in this second session read is not revocation.
  // Preserve real 401/403 decisions while making infrastructure failure retryable.
  const session = await getStaffSession(env, request, false, {throwOnError:true})
    .catch(() => { throw new Response("Session verification temporarily unavailable", {status:503}); });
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
  const currentPeriod = new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit"}).format(new Date());
  const requestedPeriod = u.searchParams.get("period") || currentPeriod;
  if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(requestedPeriod)||Number(requestedPeriod.slice(0,4))<2000||Number(requestedPeriod.slice(0,4))>2100) throw new Response("Invalid billing month",{status:400});
  const billingPeriod = requestedPeriod;
  const page = Math.max(1, Number(u.searchParams.get("page")) || 1);
  const uiTable=await tableSettings(db,"billing");
  const layout=await mergeTable(db,"billing",await readListLayout(db,"billing"),uiTable);
  const readable=(label:string)=>{const field=layout.items.find(item=>item.place==="column"&&columnNames.billing[Number(item.id.slice(1))]===label);return !field||[field.permission,field.resourcePermission].every(key=>!key||hasPermission(session,key));};
  const limitRaw = u.searchParams.get("limit") || String(uiTable?.pageSize||100);
  const showAll = limitRaw.toLowerCase() === "all";
  const limitRawNumber = Number(limitRaw) || 100;
  const selectedLimit = PAGE_SIZES.includes(limitRawNumber) ? limitRawNumber : 100;
  const sortOptions:Record<string,string>={username:"c.username",zone:"z.name",expire:"c.expire_date",due:"period_due"};
  const sortKey=Object.prototype.hasOwnProperty.call(sortOptions,u.searchParams.get("sort")||"")?u.searchParams.get("sort")!:"default";
  const sortDirection=u.searchParams.get("dir")==="asc"?"ASC":"DESC";
  const f = {
    q:textParam(u.searchParams.get("q")), method:textParam(u.searchParams.get("payment_method")).toLowerCase(), server:textParam(u.searchParams.get("server")),
    protocol:textParam(u.searchParams.get("protocol")), zone:textParam(u.searchParams.get("zone")),
    sub:textParam(u.searchParams.get("sub_zone")), box:textParam(u.searchParams.get("box")),
    pkg:textParam(u.searchParams.get("package")), billing:textParam(u.searchParams.get("billing_status")),
    payment:textParam(u.searchParams.get("payment_status")), live:textParam(u.searchParams.get("connection_status")), connection:textParam(u.searchParams.get("connection_type")),
    client:textParam(u.searchParams.get("client_type")), status:textParam(u.searchParams.get("customer_status")),
    from:textParam(u.searchParams.get("expire_from")), to:textParam(u.searchParams.get("expire_to"))
  };
  if(f.method && !["cash","bkash","nagad","bank"].includes(f.method.toLowerCase())) throw new Response("Invalid payment method",{status:400});
  if((f.method&&!readable("Payment Date"))||(f.payment&&(!readable("Due")||!readable("Received"))))throw new Response("Filter permission required",{status:403});
  if((f.server&&!readable("Server"))||(f.live&&!readable("M.Status / Last Seen")))throw new Response("Filter permission required",{status:403});
  if(sortKey==="due"&&!readable("Due"))throw new Response("Sort permission required",{status:403});
  // Rows and filters use the same bounded observation window. A future or
  // invalid timestamp is not evidence of an Online/Offline connection.
  const observedStatusSql="CASE WHEN ccs.connection_status IN ('online','offline') AND julianday(ccs.last_checked_at) BETWEEN julianday('now','-5 minutes') AND julianday('now') THEN ccs.connection_status ELSE 'unknown' END";
  const periodPaymentStatusSql="CASE WHEN COALESCE(period_inv.invoice_count,0)=0 THEN 'no-invoice' WHEN COALESCE(period_inv.due,0)=0 THEN 'paid' WHEN COALESCE(period_inv.partial_count,0)>0 OR COALESCE(period_inv.paid_count,0)>0 THEN 'partial' ELSE 'unpaid' END";
  const where:string[]=["c.archived_at IS NULL" + customerScope]; const args:(string|number)[]=[];
  const networkFieldVisible=(label:string)=>{const field=layout.items.find(item=>item.place==="column"&&columnNames.billing[Number(item.id.slice(1))]===label);return Boolean(field?.enabled&&field.showByDefault!==false&&readable(label));};
  const canSearchNetwork=hasPermission(session,"network.nms.view")&&(adminScope||hasPermission(session,"customers.view"))&&networkFieldVisible("Server")&&networkFieldVisible("M.Status / Last Seen");
  let networkSearchAvailable=false;
  if(f.q){
    const pattern="%"+f.q+"%",terms:string[]=[];
    for(const [label,columns] of [["Customer Code",["c.client_code"]],["ID / PPPoE",["c.username"]],["Customer Name",["c.name","c.email"]],["Mobile Number",["c.phone","c.mobile_number"]],["Package",["p.name"]],["Zone",["b.name","sz.name","z.name"]]] as Array<[string,string[]]>){
      if(!readable(label))continue;
      for(const column of columns){terms.push(column+" LIKE ?");args.push(pattern);}
    }
    if(canSearchNetwork){
      for(const column of ["c.fiber_code","c.device_serial","c.server_name"]){terms.push(column+" LIKE ?");args.push(pattern);}
      const normalized=f.q.replace(/[:\-\s]/g,"").toUpperCase();
      const macTerm=/^[0-9A-F]{4,12}$/.test(normalized)?"%"+normalized+"%":null;
      if(macTerm){terms.push("replace(replace(replace(upper(c.device_serial),':',''),'-',''),' ','') LIKE ?");args.push(macTerm);}
      const mappingFrom=`FROM nms_onu_pppoe_mappings m
        JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
        JOIN nms_olt_onus o ON o.id=m.onu_id JOIN network_devices d ON d.id=o.olt_device_id`;
      // Prepare a zero-row read first: optional/older NMS schemas must not break
      // normal customer search or silently weaken mapping checks.
      try{
        await db.prepare(`SELECT d.name,o.onu_key,o.pon_port_key,o.serial_number,o.learned_mac
          FROM customers c LEFT JOIN packages p ON p.id=c.package_id
          JOIN nms_onu_pppoe_mappings m ON m.customer_id=c.id
          JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
          JOIN nms_olt_onus o ON o.id=m.onu_id JOIN network_devices d ON d.id=o.olt_device_id
          WHERE ${VERIFIED_CUSTOMER_ONU_SQL} LIMIT 0`)
          .bind(adminScope?1:0,session.staffId).all();
        networkSearchAvailable=true;
      }catch{networkSearchAvailable=false;}
      if(networkSearchAvailable){
        terms.push(`EXISTS(SELECT 1 ${mappingFrom} WHERE ${VERIFIED_CUSTOMER_ONU_SQL}
          AND (d.name LIKE ? OR o.onu_key LIKE ? OR (o.pon_port_key||'/'||o.onu_key) LIKE ? OR o.serial_number LIKE ? OR o.learned_mac LIKE ?
            ${macTerm?"OR replace(replace(replace(upper(o.learned_mac),':',''),'-',''),' ','') LIKE ?":""}))`);
        args.push(adminScope?1:0,session.staffId,...Array(5).fill(pattern),...(macTerm?[macTerm]:[]));
      }
    }
    where.push(terms.length?"("+terms.join(" OR ")+")":"0");
  }
  for(const [col,val] of [["c.server_name",f.server],["c.protocol_type",f.protocol],["c.billing_status",f.billing],["c.connection_type",f.connection],["c.client_type",f.client],["c.status",f.status]] as Array<[string,string]>) if(val){where.push(col+" = ?");args.push(val);}
  for(const [col,val] of [["z.id",f.zone],["sz.id",f.sub],["b.id",f.box],["c.package_id",f.pkg]] as Array<[string,string]>) if(val){where.push(col+" = ?");args.push(Number(val));}
  if(f.from){where.push("date(c.expire_date)>=date(?)");args.push(f.from);}
  if(f.to){where.push("date(c.expire_date)<=date(?)");args.push(f.to);}
  if(["paid","partial","unpaid","no-invoice"].includes(f.payment)){where.push(periodPaymentStatusSql+"=?");args.push(f.payment);}
  if(f.payment==="due")where.push("COALESCE(period_inv.due,0)>0");
  if(f.payment==="billed")where.push("COALESCE(period_inv.invoice_count,0)>0");
  if(f.payment==="collected")where.push("COALESCE(period_inv.received,0)>0");
  if(f.method){where.push("EXISTS(SELECT 1 FROM payments method_pay JOIN invoices method_bill ON method_bill.id=method_pay.invoice_id AND method_bill.customer_id=method_pay.customer_id WHERE method_pay.customer_id=c.id AND lower(method_pay.payment_status)='completed' AND CASE WHEN lower(method_pay.payment_method)='bank_transfer' THEN 'bank' ELSE lower(method_pay.payment_method) END=? AND method_bill.archived_at IS NULL AND method_bill.status<>'cancelled' AND COALESCE(method_bill.billing_period,substr(method_bill.issue_date,1,7))=?)");args.push(f.method.toLowerCase(),billingPeriod);}
  if(["online","offline","unknown"].includes(f.live)){
    where.push(observedStatusSql+" = ?");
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
    LEFT JOIN (SELECT customer_id,SUM(amount+advance_amount) received,SUM(advance_amount) advance,MAX(payment_date) last_payment FROM payments WHERE payment_status='completed' ${paymentScope} GROUP BY customer_id) pay ON pay.customer_id=c.id
    LEFT JOIN customer_connection_state ccs ON ccs.customer_id=c.id
    LEFT JOIN (SELECT i.customer_id,COUNT(*) invoice_count,
      SUM(i.amount) amount,
      SUM(CASE WHEN i.status='paid' THEN 1 ELSE 0 END) paid_count,
      SUM(CASE WHEN i.status='partial' THEN 1 ELSE 0 END) partial_count,
      SUM(COALESCE((SELECT SUM(py.amount+py.advance_amount) FROM payments py WHERE py.invoice_id=i.id AND py.customer_id=i.customer_id AND lower(py.payment_status)='completed'),0)) received,
      SUM(CASE WHEN i.status IN ('unpaid','partial','overdue') THEN MAX(i.amount-COALESCE((SELECT SUM(py.amount+py.discount_amount) FROM payments py WHERE py.invoice_id=i.id AND py.customer_id=i.customer_id AND lower(py.payment_status)='completed'),0),0) ELSE 0 END) due
      FROM invoices i WHERE i.archived_at IS NULL AND i.status<>'cancelled' AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=? ${invoiceScope} GROUP BY i.customer_id) period_inv ON period_inv.customer_id=c.id`;
  const count=await db.prepare(scopeCte + `SELECT COUNT(*) total ${joins} ${w}`).bind(...scopeArgs,billingPeriod,...args).first<{total:number}>();
  const total=Number(count?.total||0), limit=showAll?Math.max(total,1):selectedLimit, pages=Math.max(1,Math.ceil(total/limit)), current=Math.min(page,pages);
  const mayReadRosterPhotos=hasPermission(session,"customers.view")&&readable("Customer Name");
  const mayReadReceiptCollector=readable("Payment Date")&&hasPermission(session,"payments.view");
  const rosterFields=mayReadRosterPhotos||mayReadReceiptCollector ? await db.prepare(
    "SELECT EXISTS(SELECT 1 FROM pragma_table_info('customers') WHERE name='customer_photo_key') AS photo, EXISTS(SELECT 1 FROM pragma_table_info('payments') WHERE name='received_by') AS receiver"
  ).first<{photo:number;receiver:number}>().catch(()=>null) : null;
  const canReadRosterPhotos=mayReadRosterPhotos&&rosterFields?.photo===1;
  const orderBy=sortKey==="default"?"c.created_at DESC,c.id DESC":`${sortOptions[sortKey]} ${sortDirection},c.created_at DESC,c.id DESC`;
   const rows=await db.prepare(scopeCte + `SELECT c.id,c.client_code,c.username,c.name,c.phone,c.mobile_number,c.address,c.status,c.billing_status,${observedStatusSql} connection_status,ccs.connection_status AS observed_connection_status,ccs.last_online_at,ccs.last_checked_at,ccs.offline_since,ccs.online_since,ccs.status_source,c.server_name,c.protocol_type,c.connection_type,c.client_type,c.client_profile,c.is_vip,c.assigned_to,c.expire_date,c.monthly_bill,p.name package_name,p.speed_mbps,${canReadRosterPhotos?"CASE WHEN c.customer_photo_key LIKE 'customers/%' THEN 1 ELSE 0 END":"0"} AS roster_has_photo,b.name box_name,sz.name sub_zone_name,z.name zone_name,COALESCE(pay.advance,0) advance,COALESCE(inv.due,0) due,COALESCE(pay.received,0) received,pay.last_payment,
      CASE WHEN inv.due>0 AND inv.partial_count>0 THEN 'partial' WHEN inv.due>0 THEN 'unpaid' WHEN inv.due=0 AND inv.paid_count>0 THEN 'paid' END AS list_payment_status
      ,COALESCE(period_inv.invoice_count,0) period_invoice_count,COALESCE(period_inv.amount,0) period_amount,COALESCE(period_inv.received,0) period_received,COALESCE(period_inv.due,0) period_due,
      ${periodPaymentStatusSql} AS period_payment_status
    ${joins} ${w} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).bind(...scopeArgs,billingPeriod,...args,limit,(current-1)*limit).all();
  const periodSummary=await db.prepare(scopeCte+`SELECT COUNT(*) total_clients,COALESCE(SUM(period_inv.invoice_count),0) total_bills,SUM(CASE WHEN period_inv.invoice_count>0 THEN 1 ELSE 0 END) billed_clients,
    SUM(CASE WHEN ${periodPaymentStatusSql}='paid' THEN 1 ELSE 0 END) paid_clients,
    SUM(CASE WHEN ${periodPaymentStatusSql}='unpaid' THEN 1 ELSE 0 END) unpaid_clients,
    SUM(CASE WHEN ${periodPaymentStatusSql}='partial' THEN 1 ELSE 0 END) partial_clients,
    SUM(CASE WHEN ${periodPaymentStatusSql}='no-invoice' THEN 1 ELSE 0 END) no_invoice_clients,
    SUM(CASE WHEN period_inv.due>0 THEN 1 ELSE 0 END) due_clients,
    COALESCE(SUM(period_inv.received),0) collected,COALESCE(SUM(period_inv.due),0) due
    ${joins} WHERE c.archived_at IS NULL ${customerScope}`).bind(...scopeArgs,billingPeriod).first();
  // Latest completed receipt for this invoice month; pending entries never look paid.
  const canReadReceiptCollector=mayReadReceiptCollector&&rosterFields?.receiver===1;
  type PeriodReceipt={customer_id:number;id:number;payment_method:string|null;payment_date:string|null;approved_at:string|null;collector_name:string|null};
  const periodRows=rows.results as any[];
  for(let offset=0;offset<periodRows.length;offset+=90){
    const ids=periodRows.slice(offset,offset+90).map(row=>Number(row.id));
    const receipts=await db.prepare(`SELECT customer_id,id,payment_method,payment_date,approved_at,collector_name FROM (
      SELECT p.customer_id,p.id,p.payment_method,p.payment_date,p.approved_at,${canReadReceiptCollector?"collector.name":"NULL"} AS collector_name,ROW_NUMBER() OVER(PARTITION BY p.customer_id ORDER BY p.payment_date DESC,p.id DESC) receipt_rank
      FROM payments p JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id
      ${canReadReceiptCollector?"LEFT JOIN staff collector ON collector.id=p.received_by":""}
      WHERE p.customer_id IN (${ids.map(()=>"?").join(",")}) AND lower(p.payment_status)='completed'
      AND i.archived_at IS NULL AND i.status<>'cancelled' AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=?
    ) WHERE receipt_rank=1`).bind(...ids,billingPeriod).all<PeriodReceipt>();
    const receiptRows=(receipts.results||[]) as PeriodReceipt[];
    const receiptMap=new Map<number,PeriodReceipt>(receiptRows.map((receipt:PeriodReceipt):[number,PeriodReceipt]=>[Number(receipt.customer_id),receipt]));
    for(const row of periodRows.slice(offset,offset+90)){const receipt=receiptMap.get(Number(row.id));row.period_payment_method=receipt?.payment_method||null;row.period_last_payment=receipt?.payment_date||null;row.period_receipt_payment_id=receipt?.approved_at?receipt.id:null;if(canReadReceiptCollector)row.period_receipt_collector=receipt?.collector_name?.trim()||null;}
  }
  const summary=await db.prepare(scopeCte + `SELECT
    (SELECT COUNT(DISTINCT i.customer_id) FROM invoices i WHERE i.archived_at IS NULL AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=? AND i.status='paid'
      AND NOT EXISTS(SELECT 1 FROM invoices oi WHERE oi.customer_id=i.customer_id AND oi.archived_at IS NULL AND COALESCE(oi.billing_period,substr(oi.issue_date,1,7))=? AND oi.status IN ('unpaid','partial','overdue')) ${invoiceScope}) paid_clients,
    (SELECT COUNT(DISTINCT i.customer_id) FROM invoices i WHERE i.archived_at IS NULL AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=? AND i.status IN ('unpaid','partial','overdue') ${invoiceScope}) unpaid_clients,
    (SELECT COALESCE(SUM(p.amount+p.advance_amount),0) FROM payments p WHERE lower(p.payment_status)='completed' AND substr(p.payment_date,1,7)=? ${paymentScope}) received,
    (SELECT COALESCE(SUM(MAX(i.amount-COALESCE((SELECT SUM(py.amount+py.discount_amount) FROM payments py WHERE py.invoice_id=i.id AND lower(py.payment_status)='completed'),0),0)),0) FROM invoices i WHERE i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') ${invoiceScope}) due,
    (SELECT COALESCE(SUM(i.amount),0) FROM invoices i WHERE i.archived_at IS NULL AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=? ${invoiceScope}) generated,
    (SELECT COALESCE(SUM(advance_amount),0) FROM payments WHERE payment_status='completed' ${paymentScope}) advance,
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
    readable("Server")?db.prepare(scopeCte + "SELECT DISTINCT c.server_name value FROM customers c WHERE c.server_name IS NOT NULL AND trim(c.server_name)<>''" + customerScope + " ORDER BY value").bind(...scopeArgs).all():Promise.resolve({results:[]}),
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
  const listView=await listForStaff(db,session,"billing",rows.results,layout);
  // New presentation aliases obey the original column's server-side permissions.
  const canNetworkDetails=(adminScope||(hasPermission(session,"customers.view")&&hasPermission(session,"network.nms.view")))&&readable("Server")&&readable("M.Status / Last Seen");
  if(canNetworkDetails&&rows.results.length){
    const observations=await loadClientNetworkObservations(db,(rows.results as any[]).map(row=>Number(row.id)),{staffId:session.staffId,allBranches:adminScope},false,Date.now(),true,true,true);
    for(const row of rows.results as any[]){const sample=observations.observations.get(Number(row.id));row.live_traffic=sample?{live_pppoe_ip:sample.ip_state==="live"?sample.live_pppoe_ip:null,ip_state:sample.ip_state,live_pppoe_ipv6:sample.live_pppoe_ipv6??null,live_pppoe_mac:sample.live_pppoe_mac??null,...(readable("Package")?{download_bps:sample.download_bps,upload_bps:sample.upload_bps,rate_sampled_at:sample.rate_sampled_at,rate_history:sample.rate_history||[]}:{})}:null;}
  }
  const canReadRosterOnus=canNetworkDetails&&(adminScope||hasPermission(session,"network.olt.view"))
    &&["c17","c18"].every(id=>listView.items.some(item=>item.id===id&&item.place==="column"));
  let rosterOnusAvailable=false;
  if(canReadRosterOnus){
    const optical=await loadBillingRosterOnus(db,(rows.results as any[]).map(row=>Number(row.id)),{staffId:session.staffId,allBranches:adminScope});
    rosterOnusAvailable=optical!==null;
    if(optical)for(const row of rows.results as any[]){const sample=optical.get(Number(row.id));if(sample)row.roster_onu=sample;}
  }
  const aliases:Record<string,string[]>= {"Monthly Bill":["period_amount","period_invoice_count"],"Due":["period_due","period_payment_status"],"Received":["period_received","period_payment_status"],"Payment Date":["period_last_payment","period_payment_method","period_receipt_payment_id","period_receipt_collector"],"M.Status / Last Seen":["last_online_at","status_source"]};
  for(const [label,keys] of Object.entries(aliases))if(!readable(label))for(const row of rows.results as any[])for(const key of keys)delete row[key];
  if(!hasPermission(session,"payments.view"))for(const row of rows.results as any[])delete row.period_receipt_payment_id;
  // Legacy response totals are still part of the loader payload. Redact them
  // along with the visible month totals, rather than only hiding their UI.
  const summaryFields:Record<string,string[]>={"Monthly Bill":["generated","monthly"],"Due":["due"],"Received":["received"],"Advance":["advance"]};
  for(const [label,keys] of Object.entries(summaryFields))if(!readable(label)&&summary)for(const key of keys)delete (summary as any)[key];
  if(periodSummary&&!readable("Due"))delete (periodSummary as any).due;
  if(periodSummary&&!readable("Received"))delete (periodSummary as any).collected;
  const canFilterPayment=readable("Due")&&readable("Received");
  if(!canFilterPayment){
    for(const key of ["paid_clients","unpaid_clients"])if(summary)delete (summary as any)[key];
    for(const key of ["paid_clients","unpaid_clients","partial_clients","due_clients","no_invoice_clients"])if(periodSummary)delete (periodSummary as any)[key];
  }
  const presence=readable("M.Status / Last Seen")?await getCustomerPresenceCounts(db,session):null;
  return {presence,manualDisabled:await manualInvoiceCreationDisabled(env),listView,rows:rows.results,summary,periodSummary,currentPeriod,canNetworkDetails,canReadRosterOnus,rosterOnusAvailable,canSearchNetwork,networkSearchAvailable,canFilterPayment,canFilterMethod:readable("Payment Date"),canFilterServer:readable("Server"),canFilterConnection:readable("M.Status / Last Seen"),canGenerate:adminScope&&hasPermission(session,"billing.create_invoice"),canDiscount:hasPermission(session,"payments.discount.apply"),canViewPayments:hasPermission(session,"payments.view"),canEditPayment:hasPermission(session,"payments.remarks.edit")||hasPermission(session,"payments.assign_receiver"),total,pages,page:current,limit,showAll,f,billingPeriod,sortKey,sortDirection:sortDirection.toLowerCase(),servers:servers.results,protocols:protocols.results,zones:zones.results,subs:subs.results,boxes:boxes.results,packages:packages.results,billings:billings.results,connections:connections.results,clients:clients.results,staff:staff.results,auditRows:auditRows.results,canBulk,canPay,canNotify,canSync,smsConfigured,emailConfigured};
}
const money=(v:unknown)=>"৳"+Number(v||0).toLocaleString("en-BD",{maximumFractionDigits:2});
function BillingMacLockMark({customerId,allowed,initial,state,t,bn}:{customerId:number;allowed:boolean;initial?:string|null;state?:unknown;t:(value:string)=>string;bn:boolean}){
  type State="locked"|"unlocked"|"unknown";
  type Fallback={mac:string;seen_at:string;expires:number;confirmation:string};
  const [verified,setVerified]=useState<State>("unknown"),[address,setAddress]=useState<string|null>(null);
  const [opened,setOpened]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[done,setDone]=useState(false),[fallback,setFallback]=useState<Fallback|null>(null);
  const [sampled,setSampled]=useState(false);
  const request=useRef(false),ref=useRef<HTMLDialogElement>(null),trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{if(opened&&ref.current&&!ref.current.open)ref.current.showModal();},[opened]);
  const known=allowed?verified:state==="locked"||state==="unlocked"?state:"unknown";
  const words=bn?(known==="locked"?"MAC লক করা আছে":known==="unlocked"?"MAC আনলক করা আছে":"MAC লকের অবস্থা যাচাই হয়নি"):known==="locked"?t("MAC locked"):known==="unlocked"?t("MAC unlocked"):t("MAC Lock / Unlock unavailable");
  const svg=<svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={known==="unlocked"?"M8 11V7a4 4 0 0 1 8 0":"M8 11V7a4 4 0 0 1 8 0v4"} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"/>
    <path fill="currentColor" fillRule="evenodd" d="M6 10h12a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Zm6 3.2a1.55 1.55 0 0 0-.65 2.95V18h1.3v-1.85A1.55 1.55 0 0 0 12 13.2Z"/>
  </svg>;
  if(!allowed)return initial?<div className="bl-router-mac"><span className="bl-mac-label">MAC <span className="bl-mac-lock-unavailable" data-mac-lock={known} role="img" aria-label={words} title={words}>{svg}</span></span><span className="bl-mac-address">{initial}</span></div>:null;
  const close=()=>{if(!request.current){setOpened(false);setFallback(null);trigger.current?.focus({preventScroll:true});}};
  const label=(bn?"MAC লক / আনলক":"MAC Lock / Unlock");
  const run=async(action:"mac-read"|"mac-lock"|"mac-unlock"|"mac-confirm-last-seen",approval?:Fallback)=>{
    if(request.current)return;
    request.current=true;
    setBusy(true);setFallback(null);setDone(false);
    setNotice(bn?"রাউটারের তথ্য যাচাই হচ্ছে…":"Checking router…");
    try{
      const response=await fetch("/api/customer-connection-control",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify({action,customer_id:customerId,expected_state:known,...(approval?{confirmation:approval.confirmation,expires:approval.expires}:{})})});
      const result=await response.json();
      if(response.ok&&result.success&&(result.state==="locked"||result.state==="unlocked")){
        setVerified(result.state);setAddress(result.live_mac||null);setSampled(true);setDone(action!=="mac-read");
        setNotice(action==="mac-read"?"":bn?"রাউটারে পরিবর্তন নিশ্চিত হয়েছে।":"Router confirmed the change.");
        return;
      }
      if(result.code==="CONFIRM_LAST_SEEN"&&typeof result.mac==="string"&&typeof result.seen_at==="string"&&typeof result.confirmation==="string"&&typeof result.expires==="number"){
        setFallback({mac:result.mac,seen_at:result.seen_at,confirmation:result.confirmation,expires:result.expires});setNotice("");setAddress(null);setSampled(true);return;
      }
      const reasons:Record<string,[string,string]>={
        MAC_AGENT_NOT_READY:["এই রাউটার Router Agent দিয়ে চলছে। MAC Lock/Unlock সাপোর্ট প্রস্তুত নয়। কোনো পরিবর্তন হয়নি।","This router is connected through Router Agent. MAC Lock/Unlock is not available yet. Nothing changed."],
        NO_API_SSL:["এই রাউটারে সরাসরি API-SSL সক্রিয় নেই।","Direct API-SSL is not available for this router."],
        NO_ROUTER:["ক্লায়েন্টের MikroTik ম্যাপিং যাচাই করা যায়নি।","The assigned MikroTik could not be verified."],
        NO_ACTIVE_MAC:["লাইভ বা নিরাপদ শেষবারের MAC পাওয়া যায়নি।","No live or verified last-seen MAC was found."],
        NO_PERMISSION:["এই কাজের অনুমতি নেই।","You do not have permission for this operation."],
        CONFIRMATION_EXPIRED:["নিশ্চিতকরণের সময় শেষ, অথবা MAC বদলেছে। আবার যাচাই করুন।","Confirmation expired or the observation changed. Check again."],
        ROUTER_STATE_CHANGED:["রাউটারের অবস্থা বদলেছে। আবার যাচাই করুন।","Router state changed. Check again."],
        LOCK_STATE_CHANGED:["লকের অবস্থা বদলেছে। আবার যাচাই করুন।","Lock state changed. Check again."],
        WRITE_UNCONFIRMED:["রাউটারের ফল নিশ্চিত নয়। আবার যাচাই করুন; একই পরিবর্তন আবার পাঠানো হয়নি।","Change unconfirmed. Check again; no write was retried."],
      };
      setVerified("unknown");setNotice(reasons[result.code]?.[bn?0:1]||(bn?"MAC বা রাউটারের অবস্থা যাচাই করা যায়নি।":"Could not verify the MAC or router state."));
    }catch{setVerified("unknown");setNotice(bn?"রাউটারের ফল নিশ্চিত নয়। আবার যাচাই করুন।":"Router result unconfirmed. Check again.");}
    finally{request.current=false;setBusy(false);}
  };
  const liveAddress=sampled?address:initial;
  const timeText=(raw:string)=>{const iso=raw.replace(" ","T"),date=new Date(/(?:Z|[+-]\d\d:\d\d)$/i.test(iso)?iso:iso+"Z");return Number.isFinite(date.getTime())?new Intl.DateTimeFormat(bn?"bn-BD":"en-GB",{timeZone:"Asia/Dhaka",dateStyle:"medium",timeStyle:"medium"}).format(date):"—";};
  return <div className="bl-router-mac">
    <span className="bl-mac-label">MAC <button ref={trigger} type="button" className="bl-mac-lock-unavailable bl-mac-action" data-mac-lock={known} data-menu-key="billing-mac-lock" aria-label={label+": "+words} title={label} onClick={()=>{setOpened(true);void run("mac-read");}}>{svg}</button></span>
    {liveAddress&&<span className="bl-mac-address">{liveAddress}</span>}
    {opened&&<dialog ref={ref} className="bl-mac-dialog" aria-label={label} onCancel={event=>{event.preventDefault();close();}}>
      <h2>{label}</h2>
      {notice&&<p role="status">{notice}</p>}
      {!busy&&!done&&verified!=="unknown"&&!fallback&&<p>{bn?"রাউটারের স্ট্যাটাস":"Router status"}: <strong>{words}</strong>{address&&<><br/>{bn?"লাইভ MAC":"Live MAC"}: <code>{address}</code></>}</p>}
      {fallback&&<p>{bn?"লাইভ MAC পাওয়া যায়নি। শেষবার দেখা MAC":"No live MAC found. Last seen MAC"}: <code>{fallback.mac}</code><br/>{bn?"শেষ দেখা":"Last seen"}: <time>{timeText(fallback.seen_at)}</time> ({bn?"ঢাকা সময়":"Dhaka time"})<br/>{bn?"পুরোনো MAC ভুল হলে পরের সংযোগ আটকে যেতে পারে।":"If this MAC has changed, the next connection may be blocked."}</p>}
      <div className="bl-mac-dialog-actions">
        {!busy&&!done&&(fallback?<button type="button" onClick={()=>void run("mac-confirm-last-seen",fallback)}>{bn?"শেষবারের MAC দিয়ে লক করো":"Lock with last-seen MAC"}</button>:verified==="unknown"?<button type="button" onClick={()=>void run("mac-read")}>{bn?"আবার যাচাই করো":"Check again"}</button>:<button type="button" onClick={()=>void run(verified==="locked"?"mac-unlock":"mac-lock")}>{verified==="locked"?(bn?"আনলক করো":"Unlock"):(bn?"MAC লক করো":"Lock MAC")}</button>)}
        <button type="button" disabled={busy} onClick={close}>{bn?"বন্ধ করো":"Close"}</button>
      </div>
    </dialog>}
  </div>;
}
const dateText=(v:unknown)=>v?String(v).slice(0,10):"—";
export default function BillingListPage(){
  const { t, language } = useUiLanguage();

  const localizedKnownStatus = (value: unknown) => {
    const raw=String(value??"").trim(), key=raw.toLowerCase();
    const labels:Record<string,string>={active:"Active",inactive:"Inactive",blocked:"Blocked",left:"Left",online:"Online",offline:"Offline",unknown:"Unknown",pending:"Pending",paid:"Paid",due:"Due",unpaid:"Unpaid",partial:"Partially Paid",overdue:"Overdue",failed:"Failed",completed:"Completed"};
    return labels[key]?t(labels[key]):raw||t("Unknown");
  };
  const d=useLoaderData<typeof loader>(); const [params]=useSearchParams(); const [expanded,setExpanded]=useState(false); const pageIds=(d.rows as any[]).map(r=>Number(r.id)); const selectionScope=JSON.stringify([d.billingPeriod,d.page,d.limit,d.f,d.sortKey,d.sortDirection]); const [selected,setSelected]=useScopedRosterSelection(selectionScope,pageIds); const [selectionNotice,setSelectionNotice]=useState(""); const [bulkActionBusy,setBulkBusy]=useState(false); const [bulkBox,setBulkBox]=useState(""); const [bulkStaff,setBulkStaff]=useState(""); const [extendDays,setExtendDays]=useState("30"); const [bulkTargetStatus,setBulkTargetStatus]=useState(""); const [bulkProfile,setBulkProfile]=useState(""); const [bulkDistrict,setBulkDistrict]=useState(""); const [bulkUpazila,setBulkUpazila]=useState(""); const revalidator=useRevalidator();
  const syncAllowed=d.canSync&&d.listView.items.some(item=>item.id==="sync");
  const rosterSync=useRosterStatusSync(syncAllowed,()=>revalidator.revalidate());
  const bulkBusy=bulkActionBusy||rosterSync.busy;
  const [bulkMode,setBulkMode]=useState("");
  const searchInput=useRef<HTMLInputElement>(null);
  const navigation=useNavigation();
  useEffect(()=>{
    let stopped=false,inFlight=false;
    const refresh=async()=>{if(stopped||document.visibilityState!=="visible"||navigation.state!=="idle"||revalidator.state!=="idle"||inFlight||bulkBusy)return;inFlight=true;try{await revalidator.revalidate();}finally{inFlight=false;}};
    const timer=window.setInterval(()=>{void refresh().catch(()=>{});},30_000);
    return()=>{stopped=true;window.clearInterval(timer);};
  },[navigation.state,revalidator,bulkBusy]);
  useEffect(()=>{const focus=(event:KeyboardEvent)=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="k"){event.preventDefault();searchInput.current?.focus();}};document.addEventListener("keydown",focus);return()=>document.removeEventListener("keydown",focus);},[]);

  const urlFor=(p:number)=>{const x=new URLSearchParams(params);x.set("page",String(p));return "/billing/list?"+x.toString();};
  const pageItems=(()=>{if(d.pages<=7)return Array.from({length:d.pages},(_,i)=>i+1);const items=[1];const start=Math.max(2,d.page-1);const end=Math.min(d.pages-1,d.page+1);if(start>2)items.push(0);for(let p=start;p<=end;p++)items.push(p);if(end<d.pages-1)items.push(0);items.push(d.pages);return items;})();
  const sortUrl=(key:string)=>{const x=new URLSearchParams(params);const dir=params.get("sort")===key&&params.get("dir")==="asc"?"desc":"asc";x.set("sort",key);x.set("dir",dir);x.set("page","1");return "/billing/list?"+x.toString();};
  const sortLabel=(key:string,label:string)=><Link to={sortUrl(key)} style={{color:"inherit",textDecoration:"none"}}>{label} {d.sortKey===key?(d.sortDirection==="asc"?"↑":"↓"):"↕"}</Link>;
  const csv=()=>{const h=["Customer Code","PPPoE Username","Customer Name","Mobile","Zone","Sub Zone","Box","Package","Speed","Client Profile","VIP","Invoice Month","Invoice Amount","Collected","Due","Payment Method","Payment Date","Expire Date","Payment Status"];const rows=(d.rows as any[]).map(r=>[r.client_code,r.username,r.name,r.mobile_number||r.phone,r.zone_name,r.sub_zone_name,r.box_name,r.package_name,r.speed_mbps,r.client_profile,r.is_vip?"Yes":"No",d.billingPeriod,r.period_amount,r.period_received,r.period_due,r.period_payment_method,r.period_last_payment,r.expire_date,r.period_payment_status]);const q=(v:unknown)=>'"'+String(v??"").replace(/"/g,'""')+'"';const blob=new Blob(["\uFEFF"+[h,...rows].map(a=>a.map(q).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"});const a=document.createElement("a");const u=URL.createObjectURL(blob);a.href=u;a.download="jupiterbd-billing-list.csv";a.click();URL.revokeObjectURL(u);};
  const excel=()=>{const h=["Customer Code","PPPoE Username","Customer Name","Mobile","Zone","Sub Zone","Box","Package","Speed","Client Profile","VIP","Invoice Month","Invoice Amount","Collected","Due","Payment Method","Payment Date","Expire Date","Payment Status"];const rows=(d.rows as any[]).map(r=>[r.client_code,r.username,r.name,r.mobile_number||r.phone,r.zone_name,r.sub_zone_name,r.box_name,r.package_name,r.speed_mbps,r.client_profile,r.is_vip?"Yes":"No",d.billingPeriod,r.period_amount,r.period_received,r.period_due,r.period_payment_method,r.period_last_payment,r.expire_date,r.period_payment_status]);const x=(v:unknown)=>String(v??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");const row=(values:unknown[])=>"<Row>"+values.map(v=>"<Cell><Data ss:Type=\"String\">"+x(v)+"</Data></Cell>").join("")+"</Row>";const xml='<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Billing"><Table>'+row(h)+rows.map(row).join("")+'</Table></Worksheet></Workbook>';const blob=new Blob(["\uFEFF"+xml],{type:"application/vnd.ms-excel;charset=utf-8"});const a=document.createElement("a");const u=URL.createObjectURL(blob);a.href=u;a.download="jupiterbd-billing-list.xls";a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);};
    const downloadInvoices=()=>{if(!selected.length)return;const ids=selected.slice(0,100).join(",");window.open("/billing/invoices/print?customer_ids="+ids,"_blank","noopener,noreferrer");};
  const s:any=d.summary||{};
  const ps:any=d.periodSummary||{};
  const periodLabel=new Date(d.billingPeriod+"-01T00:00:00Z").toLocaleDateString("en-GB",{month:"short",year:"numeric",timeZone:"UTC"});
  const allClientsLabel=language==="bn"?"সব গ্রাহক":"All clients";
  const billedMonthLabel=language==="bn"?"এই মাসে বিল হয়েছে":"Billed this month";
  const invoiceRecordsUrl=(id?:number)=>"/billing?"+new URLSearchParams({period:d.billingPeriod,...(id?{customer:String(id)}:{})});
  const noInvoiceLabel=language==="bn"?`${periodLabel} মাসে ইনভয়েস নেই`:`No invoice for ${periodLabel}`;
  const packageChargeLabel=language==="bn"?"মাসিক প্যাকেজ মূল্য":"Monthly package charge";
  const periodUrl=(step:number)=>{const [year,month]=d.billingPeriod.split("-").map(Number);return filterUrl({period:new Date(Date.UTC(year,month-1+step,1)).toISOString().slice(0,7)});};
  const phoneRoster=useRosterPhoneTable();
  const rowView={...d.listView,items:d.listView.items.filter(item=>item.id!=="receive")};
  const [copyNotice,setCopyNotice]=useState("");
  const copyValue=async(value:string)=>{try{await navigator.clipboard.writeText(value);setCopyNotice(t("Copied"));}catch{setCopyNotice(t("Copy unavailable"));}};
  const whatsapp=(value:unknown)=>{let number=String(value||"").replace(/\D/g,"");if(/^01\d{9}$/.test(number))number="88"+number;return /^\d{8,15}$/.test(number)?"https://wa.me/"+number:null;};
  const receiveAction=d.listView.items.find(item=>item.id==="receive");
  const mayCollect=Boolean(d.canPay&&d.canViewPayments&&receiveAction);
  const sourceFieldVisible=(id:string)=>d.listView.items.some(item=>item.id===id&&item.place==="column");
  const canShowPresence=sourceFieldVisible("c18");
  const canShowNetworkDetails=d.canNetworkDetails&&sourceFieldVisible("c17")&&canShowPresence;
  const observedPresence=(row:any):"online"|"offline"|"unknown"|null=>{
    if(!canShowPresence)return null;
    const raw=String(row.last_checked_at||"").trim().replace(" ","T");
    const checked=Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(raw)?raw:raw+"Z");
    const status=String(row.connection_status||"").toLowerCase(),now=Date.now();
    return Number.isFinite(checked)&&checked<=now&&checked>=now-300_000&&(status==="online"||status==="offline")?status:"unknown";
  };
  const expiryDays=(value:unknown)=>{const day=String(value||"").slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return null;const expires=Date.parse(day+"T00:00:00Z"),today=Date.parse(new Date(Date.now()+6*3600000).toISOString().slice(0,10)+"T00:00:00Z");return Number.isFinite(expires)?Math.round((expires-today)/86400000):null;};
  const expiryState=(value:unknown)=>{const days=expiryDays(value);return days===null?"unknown":days<0?"expired":"future";};
  const expiryLabel=(value:unknown)=>{if(!value)return t("Not set");const day=String(value).slice(0,10),remaining=expiryDays(value);return remaining===null?day:remaining<0?day+" · "+t("Expired"):day+" · "+remaining+"d";};
  const trafficRate=(value:unknown)=>typeof value==="number"&&Number.isFinite(value)?(value/1_000_000).toLocaleString("en-BD",{maximumFractionDigits:1})+" Mbps":"—";
  const filterUrl=(values:Record<string,string>)=>{const x=new URLSearchParams(params);for(const [key,value] of Object.entries(values)){if(value)x.set(key,value);else x.delete(key);}x.set("page","1");return "/billing/list?"+x.toString();};
  const toggleAll=(checked:boolean)=>{if(!checked){setSelected([]);setSelectionNotice("");return;}setSelected(pageIds.slice(0,100));setSelectionNotice(pageIds.length>100?t("Bulk actions are limited to 100 clients at a time."):"");};
  const toggleOne=(id:number,checked:boolean)=>{if(checked&&selected.length>=100&&!selected.includes(id)){setSelectionNotice(t("Bulk actions are limited to 100 clients at a time."));return;}setSelectionNotice("");setSelected(old=>checked?[...new Set([...old,id])]:old.filter(x=>x!==id));};
  const toggleCustomerStatus=async(id:number,current:string)=>{if(bulkBusy||!d.canBulk)return;const next=current==="active"?"inactive":"active";setBulkBusy(true);try{const response=await fetch("/api/customers/bulk",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"set-status",ids:[id],status:next})});const result=await response.json() as {success?:boolean;message?:string};if(!response.ok||!result.success)throw new Error(result.message||t("Status update failed"));revalidator.revalidate();}catch(error){window.alert(error instanceof Error?error.message:t("Status update failed"));}finally{setBulkBusy(false);}};
  const syncSelected=async(ids:number[]=selected)=>{if(!bulkBusy&&navigation.state==="idle")await rosterSync.run(ids);};
  const syncAll=async()=>{if(!bulkBusy&&navigation.state==="idle")await rosterSync.run();};
  const notifySelected=async(channel:"sms"|"email")=>{
    if(!selected.length||bulkBusy||!d.canNotify||navigation.state!=="idle"||
      (channel==="sms"?!d.smsConfigured:!d.emailConfigured))return;
    const ids=[...selected],period=d.billingPeriod,label=channel==="sms"?"SMS":"Email";
    const month=new Intl.DateTimeFormat(language==="bn"?"bn-BD":"en-GB",{month:"long",year:"numeric",timeZone:"UTC"}).format(new Date(period+"-01T00:00:00Z"));
    const confirmMessage=language==="bn"
      ? `${month} মাসের ইনভয়েস নির্বাচিত ${ids.length.toLocaleString("bn-BD")} জনকে ${label}-এ পাঠানোর অনুরোধ করবেন? অন্য মাসের বিল যাবে না। নতুন বিল বা পেমেন্ট তৈরি হবে না।`
      : `Queue ${label} for the ${month} invoices of ${ids.length} selected clients? No other month, new invoice or payment is included.`;
    if(!window.confirm(confirmMessage))return;
    setBulkBusy(true);
    try{
      const response=await fetch("/api/billing-notifications",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ids,channel,period})});
      const result=await response.json() as {success?:boolean;message?:string;error?:string;queued?:number;already_queued?:number;already_sent?:number;no_invoice?:number;no_contact?:number;failed?:number};
      if(!response.ok||!result.success)throw new Error(result.error||result.message||t("{channel} request failed").replace("{channel}",label));
      const noInvoice=language==="bn"?"এই মাসে পাঠানোর মতো ইনভয়েস নেই":"No eligible invoice in this month";
      window.alert(month+" · "+label+"\n"+t("Queued")+": "+(result.queued||0)+" · "+t("Already queued")+": "+(result.already_queued||0)+" · "+t("Already sent")+": "+(result.already_sent||0)+" · "+noInvoice+": "+(result.no_invoice||0)+" · "+t("Missing contact")+": "+(result.no_contact||0)+(result.failed?" · "+t("Failed")+": "+result.failed:""));
      revalidator.revalidate();
    }catch(error){window.alert(error instanceof Error?error.message:t("Notification request failed"));}
    finally{setBulkBusy(false);}
  };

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
  const pageCommands={
    excel:<button onClick={excel}/>,csv:<button onClick={csv}/>,print:<button onClick={()=>window.print()}/>,
    refresh:<button disabled={revalidator.state!=="idle"} onClick={()=>revalidator.revalidate()}/>,
    download:d.canBulk&&<button disabled={!selected.length||bulkBusy} onClick={downloadInvoices}/>,
    sms:d.canNotify&&<button disabled={!selected.length||!d.smsConfigured||bulkBusy} onClick={()=>notifySelected("sms")}/>,
    email:d.canNotify&&<button disabled={!selected.length||!d.emailConfigured||bulkBusy} onClick={()=>notifySelected("email")}/>,
    ...Object.fromEntries(Object.keys(bulkActions).map(key=>["bulk-"+key,d.canBulk&&<button disabled={!selected.length} onClick={()=>setBulkMode(key)}/>])),
    clear:<button disabled={!selected.length||bulkBusy} onClick={()=>{setSelected([]);setBulkMode("");}}/>
  };
  const exportItems=d.listView.items.filter(item=>item.id==="excel"||item.id==="csv");
  // Keep the shared action renderer, including original keys, permissions and
  // selected-client commands. Every saved layout uses the requested V4 header.
  const exportView={...d.listView,canManage:false,items:exportItems.map(item=>({...item,place:"toolbar" as const}))};
  const moreView={...d.listView,canManage:false,items:d.listView.items.filter(item=>item.id!=="sync"&&(item.place==="selected"||(["toolbar","menu"].includes(item.place)&&!["excel","csv"].includes(item.id)))).map(item=>item.place==="menu"?{...item,place:"toolbar" as const}:item)};
  return <main className="bl-page" data-roster-reference={phoneRoster?"billing":undefined} data-erp-style="item:billing-list"><style>{`
.bl-page{width:100%;min-width:0;max-width:100%;color:var(--jos-ink,#24334a);font-size:13px;line-height:1.4}
.bl-page *{box-sizing:border-box}.bl-page :is(h1,h2,p){margin:0}.bl-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px}.bl-head h1{font-size:22px;line-height:1.2;font-weight:800}.bl-breadcrumb{display:flex;gap:8px;font-size:11px;color:var(--jos-muted,#64748b);margin-bottom:7px}.bl-muted{font-size:11px;color:var(--jos-muted,#64748b)}
.bl-card{background:var(--jos-paper,#fff);border:1px solid var(--jos-line,#d7ddeb);border-radius:12px;padding:12px;margin-bottom:12px;min-width:0}.bl-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);padding:8px 12px;font:inherit;font-size:12px;font-weight:700;cursor:pointer;min-height:38px;text-decoration:none}.bl-blue{background:var(--jos-action,#006785);color:var(--jos-action-text,#fff)}.bl-btn:disabled{opacity:.55;cursor:not-allowed}.bl-page :is(button,a,select,input,summary):focus-visible{outline:2px solid var(--jos-cyan,#0098d2);outline-offset:3px}
.bl-stats{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px;margin-bottom:10px}.bl-stat{display:flex;gap:10px;align-items:center;text-decoration:none;color:var(--jos-ink,#24334a);border:1px solid var(--jos-line,#d7ddeb);border-radius:12px;padding:12px 14px;min-width:0;min-height:76px;background:var(--jos-paper,#fff);}.bl-stat[aria-disabled=true]{pointer-events:none}.bl-stat[aria-current=page]{outline:2px solid var(--jos-cyan,#0098d2);outline-offset:1px}.bl-stat-icon{display:grid;place-items:center;width:34px;height:34px;flex:none;border-radius:50%;background:var(--jos-wash,#edf4ff);color:var(--jos-action,#006785);font-size:20px;font-weight:800}.bl-stat[data-status=paid] .bl-stat-icon{color:#169b61;background:#e3f8ed}.bl-stat[data-status=due] .bl-stat-icon{color:#df3d62;background:#ffedf2}.bl-stat[data-status=partial] .bl-stat-icon{color:#c68a13;background:#fff5d9}.bl-stat small{font-size:11px;color:var(--jos-muted,#64748b)}.bl-stat strong{display:block;font-size:20px;line-height:1.2;margin:4px 0;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.bl-overview-more{margin:0 0 12px;font-size:12px;color:var(--jos-muted,#64748b)}.bl-overview-more>summary{cursor:pointer;padding:4px 0}.bl-overview-more .bl-stats{grid-template-columns:repeat(3,minmax(0,1fr));margin-top:8px}
.bl-quickbar{margin:0}.bl-quick-pills{display:flex;gap:7px;flex-wrap:wrap}.bl-quick-pills a{display:inline-flex;align-items:center;justify-content:center;min-height:36px;padding:6px 12px;border-radius:8px;border:1px solid var(--jos-line,#d7ddeb);background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);font-size:12px;font-weight:700;text-decoration:none}.bl-quick-pills a[aria-disabled=true]{pointer-events:none;opacity:.5}.bl-quick-pills a.is-active{background:var(--jos-action,#006785);color:var(--jos-action-text,#fff);border-color:transparent}.bl-filter-toggle{display:flex;align-items:center;justify-content:space-between;gap:8px}.bl-filter-toggle>div{min-width:0}.bl-filter-toggle .bl-btn{font-size:11px;flex:none}.bl-filter-toggle{flex-wrap:wrap}.bl-fields,.bl-bulk-tools{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 12px}.bl-field{min-width:0}.bl-field label{display:block;font-size:11px;color:var(--jos-muted,#64748b);margin-bottom:4px}.bl-field input,.bl-field select{width:100%;min-width:0;min-height:38px;border:1px solid var(--jos-line,#d7ddeb);border-radius:7px;padding:7px 9px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);font:inherit;font-size:12px}.bl-filter-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:10px}.bl-bulk-tools .bl-field{padding:10px;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px}.bl-bulk-tools button{margin-top:8px}
.bl-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 10px}.bl-toolbar>form:first-child label{display:flex;align-items:center;gap:6px;white-space:nowrap}.bl-toolbar select{min-height:36px;width:76px;border:1px solid var(--jos-line,#d7ddeb);border-radius:7px;padding:6px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a)}.bl-toolbar .list-search{margin-left:auto}.bl-toolbar .list-search input{width:100%;min-width:0}.bl-roster-card{padding:0}.bl-roster-card>.bl-toolbar{padding:10px 12px;margin:0}.bl-wrap{max-width:100%;overflow-x:auto}.bl-table:not(.client-roster-table){border-collapse:collapse;width:100%;font-size:12px}.bl-table:not(.client-roster-table) :is(td,th){padding:10px;text-align:left;border-bottom:1px solid var(--jos-line,#d7ddeb)}
.bl-code{font-weight:700}.bl-pill{display:inline-flex;align-items:center;padding:3px 7px;border-radius:6px;font-size:11px;font-weight:700;background:var(--jos-wash,#eef3f8);color:var(--jos-ink,#24334a)}.bl-due{color:#b42335;background:#ffedf0}.bl-paid{color:#166534;background:#e6f7ed}.j-shell[data-theme=dark] .bl-due{color:#ffb4c6;background:#482b3b}.j-shell[data-theme=dark] .bl-paid{color:#9ae7c1;background:#173f35}.bl-control-duration{display:block;font-size:10px;color:var(--jos-muted,#64748b)}.bl-row-actions{display:flex;gap:5px;align-items:center;flex-wrap:wrap}.bl-status-toggle{border:1px solid var(--jos-line,#d7ddeb);border-radius:999px;padding:5px 9px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:700;font-size:11px;white-space:nowrap;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);min-height:30px}.bl-status-toggle.is-on{color:#15803d}.bl-status-toggle.is-off{color:#b42335}.bl-toggle-dot{width:7px;height:7px;border-radius:50%;background:currentColor}.bl-status-toggle:disabled{opacity:.5;cursor:wait}
.bl-pages{display:flex;justify-content:space-between;gap:10px;align-items:center;padding:12px;flex-wrap:wrap;font-size:11px;color:var(--jos-muted,#64748b)}.bl-pages>span:last-child{display:flex;gap:4px;align-items:center;flex-wrap:wrap}.bl-pages a{display:inline-flex;align-items:center;justify-content:center;min-width:32px;min-height:34px;padding:5px 8px;border:1px solid var(--jos-line,#d7ddeb);border-radius:6px;text-decoration:none;color:var(--jos-ink,#24334a);background:var(--jos-paper,#fff)}.bl-pages a[aria-current=page]{background:var(--jos-action,#006785);color:var(--jos-action-text,#fff);border-color:transparent}.bl-pages a[aria-disabled=true]{opacity:.45;pointer-events:none}.bl-page-ellipsis{padding:0 3px}
@media(max-width:1250px){.bl-stats{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:900px){.bl-fields,.bl-bulk-tools{grid-template-columns:repeat(2,minmax(0,1fr))}.bl-head h1{font-size:23px}.bl-stats{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:600px){.bl-head{gap:10px;margin-bottom:12px}.bl-head h1{font-size:22px}.bl-stat{padding:10px;min-height:70px}.bl-stat strong{font-size:20px}.bl-stats{gap:8px}.bl-overview-more .bl-stats{grid-template-columns:1fr}.bl-quick-pills{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}.bl-quick-pills a{padding:6px;font-size:11px}.bl-card{padding:10px}.bl-roster-card{padding:0}.bl-filter-toggle .bl-muted{display:none}.bl-toolbar .list-search{flex-basis:100%;max-width:none;order:-1;margin:0}.bl-page input[type=search]{font-size:16px}.bl-pages{justify-content:center;text-align:center}.bl-fields{grid-template-columns:repeat(2,minmax(0,1fr))}.bl-bulk-tools{grid-template-columns:1fr}}
.bl-head h1{border-left:4px solid #2586f5;padding-left:10px}.bl-v4{font-size:1em}.bl-head-actions{display:flex;gap:8px;align-items:center;margin-left:auto}.bl-period{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:11px;color:var(--jos-muted,#64748b);margin-top:8px}.bl-period nav{display:flex;align-items:center;gap:10px}.bl-period nav a{display:grid;place-items:center;width:26px;height:26px;border:1px solid var(--jos-line,#d7ddeb);border-radius:6px;background:var(--jos-paper,#fff);font-size:20px;text-decoration:none;color:var(--jos-ink,#24334a)}.bl-period-note{font-size:10px;color:var(--jos-muted,#64748b);padding:0 0 8px}.bl-page .bl-main-filters{display:grid;grid-template-columns:minmax(160px,1fr) repeat(3,minmax(85px,.4fr)) 36px;gap:6px;min-width:0;margin:0}.bl-main-filters .bl-search-box{position:relative;min-width:0}.bl-main-filters input[type=search]{width:100%;height:36px;min-height:36px;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px;padding:8px 50px 8px 12px;font:inherit;font-size:12px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a)}.bl-main-filters kbd{position:absolute;right:8px;top:11px;font-size:9px;color:var(--jos-muted,#64748b);pointer-events:none}.bl-main-filters select{width:100%;min-width:0;height:36px;min-height:36px;padding:6px;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);font:inherit;font-size:11px}.bl-payment-line{font-size:12px;font-weight:800;white-space:nowrap}.bl-payment-line.is-paid{color:#198754}.bl-payment-line.is-due{color:#d22c4f}.bl-payment-line.is-partial{color:#b5790b}.bl-payment-meta{display:flex;gap:7px;align-items:center;flex-wrap:wrap;font-size:10px}.bl-expiry{display:inline-flex;font-size:10px;font-weight:700;padding:3px 7px;border:1px solid transparent;border-radius:999px}.bl-expiry.is-future{color:#166534;background:#e6f7ed;border-color:#bde6ce}.bl-expiry.is-expired{color:#b42335;background:#ffedf0;border-color:#f3c1ca}.bl-expiry.is-unknown{color:var(--jos-muted,#64748b);background:var(--jos-wash,#eef3f8)}.bl-observed-status{display:block;width:fit-content;margin-top:4px;padding:2px 9px;border-radius:999px;font-size:10px;font-weight:700;color:var(--jos-muted,#64748b);background:var(--jos-wash,#eef3f8)}.bl-observed-status.is-online{color:#166534;background:#e6f7ed}.bl-observed-status.is-offline{color:#b42335;background:#ffedf0}.bl-optical-link{display:inline-block;margin-top:3px;font-size:10px}.j-shell[data-theme=dark] .bl-expiry.is-future,.j-shell[data-theme=dark] .bl-observed-status.is-online{color:#9ae7c1;background:#173f35;border-color:#2b6352}.j-shell[data-theme=dark] .bl-expiry.is-expired,.j-shell[data-theme=dark] .bl-observed-status.is-offline{color:#ffb4c6;background:#482b3b;border-color:#794254}.bl-page-size{white-space:nowrap}.bl-page-size select{height:32px;min-width:58px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);border:1px solid var(--jos-line,#d7ddeb);border-radius:6px}

@media(max-width:600px){.bl-head-actions{margin:0}.bl-page .bl-stat{padding:10px 8px;gap:6px}.bl-stat-icon{width:27px;height:27px;font-size:17px}.bl-stat strong{font-size:18px}.bl-stat small{font-size:10px}.bl-page .bl-main-filters{flex-basis:100%}.bl-main-filters input[type=search]{font-size:16px;padding-right:8px}.bl-main-filters kbd{display:none}.bl-main-filters select{font-size:11px}.bl-period{font-size:10px;gap:8px}}
.bl-live-rates{font-size:10px;line-height:1.4;color:var(--jos-muted,#64748b);margin-top:4px}.bl-live-rates>span:first-child{color:var(--jos-action,#006785)}.bl-live-rates>span:last-of-type{color:#159457}.bl-no-traffic{font-size:9px;color:var(--jos-muted,#64748b)}.bl-phone{display:flex;align-items:center;gap:6px}.bl-whatsapp{color:#159457!important;font-size:17px;text-decoration:none}.bl-pppoe{font-size:10px;color:var(--jos-muted,#64748b)}.bl-copy{border:0;background:transparent;color:var(--jos-action,#006785);font-size:12px;margin-left:4px;padding:3px;cursor:pointer}.bl-copy-notice:empty{display:none}.bl-copy-notice{position:fixed;bottom:18px;right:18px;z-index:99;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);padding:8px 12px;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px}.j-shell[data-theme=dark] .bl-payment-line.is-paid{color:#8ee0b5}.j-shell[data-theme=dark] .bl-payment-line.is-due{color:#ff9cb5}.j-shell[data-theme=dark] .bl-payment-line.is-partial{color:#f7ce77}
.bl-page .bl-filter{border:0;border-radius:0;padding:0;margin:0 0 10px;min-width:0}.j-shell[data-theme] .bl-page .bl-filter{background:transparent!important}.bl-filterbar{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:8px;min-width:0}.bl-filterbar .bl-search-submit{width:36px;min-width:36px;height:36px;min-height:36px;padding:0}.bl-filterbar .bl-quick-pills{display:flex;flex-wrap:nowrap;gap:5px}.bl-filterbar .bl-quick-pills a{gap:5px;min-height:36px;padding:5px 9px;font-size:11px;white-space:nowrap}.bl-filter-tools{display:flex;align-items:center;gap:5px}.bl-filter-tools .bl-btn,.bl-page .bl-filter-tools .list-columns>summary{display:flex;align-items:center;justify-content:center;width:36px;min-width:36px;height:36px;min-height:36px;padding:0;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a)}.bl-filter-tools .bl-btn[aria-expanded=true]{border-color:var(--jos-action,#006785);color:var(--jos-action,#006785);background:var(--jos-wash,#edf4ff)}.bl-columns-control{display:block}.bl-page .bl-filter-tools .list-columns>summary{font-size:0;list-style:none}.bl-filter-tools .list-columns>summary::-webkit-details-marker{display:none}.bl-filter-tools .list-columns>summary::before{content:'⚙';font-size:17px;line-height:1}.bl-filter-tools .list-column-options{inset-inline-start:auto;inset-inline-end:0}.bl-advanced-filters{margin-top:10px;padding:12px;border:1px solid var(--jos-line,#d7ddeb);border-radius:10px;background:var(--jos-paper,#fff)}
.bl-reference-actions{flex-wrap:wrap;gap:6px}.bl-reference-actions>.bl-btn,.bl-reference-actions>.list-menu>summary{display:flex;align-items:center;min-height:34px;padding:7px 10px;font-size:11px;border-radius:7px;line-height:1.3}.bl-reference-actions .roster-menu-panel>.list-tools{display:grid;gap:2px;margin:0}.bl-reference-actions .roster-menu-panel>.list-tools>:is(a,button){display:block;width:100%;min-height:32px;padding:7px 9px;text-align:start;justify-content:flex-start;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:12px;line-height:1.3;text-decoration:none}.bl-reference-actions .roster-menu-panel>.list-tools>:is(a,button):hover{background:var(--jos-wash,#edf4ff)}
.bl-invoice-row-link{color:var(--jos-action,#075af2);text-decoration:underline}.bl-period-note{display:flex;align-items:center;justify-content:space-between;gap:6px 16px;flex-wrap:wrap}.bl-invoice-scope{display:flex;gap:12px;flex-wrap:wrap}.bl-invoice-scope a{color:var(--jos-action,#075af2);text-decoration:none}.bl-invoice-scope a[aria-current=page]{font-weight:750;text-decoration:underline}.bl-payment-line.is-unbilled{color:var(--jos-muted,#64748b);white-space:normal;font-weight:650}.bl-package-charge{display:block;font-size:10px;color:var(--jos-muted,#64748b);margin-top:3px}
@media(max-width:1100px){.bl-filterbar{grid-template-columns:minmax(0,1fr) auto}.bl-page .bl-main-filters{grid-column:1/-1}.bl-filterbar .bl-quick-pills{gap:6px}.bl-filter-tools{justify-self:end}}
@media(max-width:600px){.bl-page .bl-main-filters{grid-template-columns:repeat(3,minmax(0,1fr)) 36px}.bl-main-filters .bl-search-box{grid-column:1/4}.bl-main-filters .bl-search-submit{grid-column:4;grid-row:1}.bl-main-filters select{grid-row:2}.bl-main-filters select:last-of-type{grid-column:3/5}.bl-filterbar{gap:7px}.bl-filterbar .bl-quick-pills{gap:4px}.bl-filterbar .bl-quick-pills a{padding:5px 7px;font-size:10px}.bl-filter-tools{gap:4px}.bl-filter-tools .bl-btn,.bl-page .bl-filter-tools .list-columns>summary{width:32px;min-width:32px}.bl-advanced-filters{padding:10px}}
@media print{.bl-no-print,.bl-filter,.bl-toolbar,.bl-pages{display:none!important}}
  `}</style>

  <header className="bl-topbar bl-no-print">
    <div className="bl-head">
      <div><div className="bl-breadcrumb"><span>{t("Billing")}</span><span>›</span><strong>{t("Billing List")}</strong></div><h1>{t("Billing List")} <span className="bl-v4">(V4)</span></h1><div className="bl-period"><nav aria-label={t("Billing month")}><Link to={periodUrl(-1)} aria-label={t("Previous month")}>‹</Link><strong>{periodLabel}</strong><Link to={periodUrl(1)} aria-label={t("Next month")}>›</Link></nav><span>{t("Total Bills")}: <b>{Number(ps.total_bills||0).toLocaleString("en-BD")}</b> · {t("Paid Clients")}: <b>{ps.paid_clients??"—"}</b> · {t("Due Clients")}: <b>{ps.unpaid_clients??"—"}</b> · {t("Partial")}: <b>{ps.partial_clients??"—"}</b></span></div></div>
      <div className="bl-head-actions bl-reference-actions">
        <Link className="bl-btn" data-menu-key="billing-invoice-records" to={invoiceRecordsUrl(selected.length===1?selected[0]:undefined)} aria-describedby={selected.length===1?undefined:"billing-invoice-selection-hint"}>{t("Invoice Records")}</Link>
        {selected.length!==1&&<span hidden id="billing-invoice-selection-hint">{language==="bn"?"একজন ক্লায়েন্ট সিলেক্ট করুন":"Select one customer"}</span>}
        {d.canGenerate&&!d.manualDisabled&&<Link className="bl-btn bl-blue" data-menu-key="billing-generate-bill" to={"/billing/run?period="+d.billingPeriod}>＋ {t("Generate Bill")}</Link>}
        {d.canGenerate&&<button className="bl-btn" type="button" data-menu-key="billing-import" disabled title={t("Invoice import is not available yet")}>↧ {t("Import")}</button>}
          {exportItems.length>0&&<ListActionDisclosure className="list-menu roster-page-export" summary={t("Export")} summaryProps={{"data-menu-key":"billing-export"} as ComponentPropsWithoutRef<"summary">}><ListActions list="billing" mode="page" view={exportView} commands={pageCommands}/></ListActionDisclosure>}
          {(moreView.items.some(item=>item.place==="toolbar")||d.listView.canManage||selected.length>0)&&<ListActionDisclosure className="list-menu roster-page-more" summary="⋯" summaryProps={{"data-menu-key":"billing-tools","aria-label":t("Tools"),title:t("Tools")} as ComponentPropsWithoutRef<"summary">}>
            <ListActions list="billing" mode="page" view={moreView} selected={selected.length} commands={pageCommands}/>
            {d.listView.canManage&&<><Link data-menu-key="billing-settings" to="/settings/list-layout/billing">{t("Customize list")}</Link><Link data-menu-key="billing-action-settings" to="/settings/list-layout/billing?tab=row-actions">{t("Customize actions")}</Link></>}
          </ListActionDisclosure>}
      </div>
    </div>
  </header>
  <RosterSyncToolbar allowed={syncAllowed} selected={selected.length} target={rosterSync.target} blocked={bulkActionBusy||navigation.state!=="idle"} report={rosterSync.report} onAll={()=>void syncAll()} onSelected={()=>void syncSelected()}/>
  {d.canFilterConnection&&d.presence&&<nav className="roster-presence-nav" aria-label={t("Connection status")}>{([["Total Clients","total",""],["Online Clients","online","online"],["Offline Clients","offline","offline"],["Unknown / Stale Clients","unknown","unknown"]] as const).map(([label,key,status])=><Link key={key} data-status={key} aria-current={d.f.live===status?"page":undefined} to={filterUrl({connection_status:status,payment_status:""})}>{t(label)} <b>{d.presence?.available?d.presence[key].toLocaleString("en-BD"):"—"}</b></Link>)}</nav>}
  <span className="bl-copy-notice" role="status" aria-live="polite">{copyNotice}</span>
  {selectionNotice&&<p className="bl-muted" role="status" style={{color:"#92400e"}}>{selectionNotice}</p>}



  {d.canBulk && selected.length>0 && bulkMode && d.listView.items.some(i=>i.id==="bulk-"+bulkMode) && <section className="bl-card list-selected">
    <h2>{t(d.listView.items.find(i=>i.id==="bulk-"+bulkMode)?.label||"Bulk Client Operations")}</h2>
    <div className="bl-bulk-tools">
    {bulkMode==="set-box"&&<div className="bl-field" style={{minWidth:190,flex:"1 1 190px"}}>
      <label>{t("Bulk Zone / Box Change")}</label>
      <select value={bulkBox} onChange={e=>setBulkBox(e.currentTarget.value)}>
        <option value="">{t("Select destination Box")}</option>
        {(d.boxes as any[]).map((x:any)=>{const sub=(d.subs as any[]).find((row:any)=>Number(row.id)===Number(x.parent_id));const zone=(d.zones as any[]).find((row:any)=>Number(row.id)===Number(sub?.parent_id));return <option key={x.id} value={x.id}>{[zone?.name,sub?.name,x.name].filter(Boolean).join(" / ")}</option>;})}
      </select>
      <button className="bl-btn" disabled={!selected.length||!bulkBox||bulkBusy} onClick={()=>runBulk("set-box",{boxId:Number(bulkBox)},"move to selected Box")}>{t("Bulk Box Change")}</button>
    </div>}
    {bulkMode==="set-district"&&<div className="bl-field" style={{minWidth:170,flex:"1 1 170px"}}>
      <label>{t("District")}</label>
      <input value={bulkDistrict} maxLength={120} onChange={e=>setBulkDistrict(e.currentTarget.value)} placeholder={t("District")}/>
      <button className="bl-btn" disabled={!selected.length||!bulkDistrict.trim()||bulkBusy} onClick={()=>runBulk("set-location",{field:"district",value:bulkDistrict.trim()},"change district to "+bulkDistrict.trim())}>{t("Bulk District Change")}</button>
    </div>}
    {bulkMode==="set-thana"&&<div className="bl-field" style={{minWidth:170,flex:"1 1 170px"}}>
      <label>{t("Upazila / Thana")}</label>
      <input value={bulkUpazila} maxLength={120} onChange={e=>setBulkUpazila(e.currentTarget.value)} placeholder={t("Upazila / Thana")}/>
      <button className="bl-btn" disabled={!selected.length||!bulkUpazila.trim()||bulkBusy} onClick={()=>runBulk("set-location",{field:"upazila",value:bulkUpazila.trim()},"change Upazila/Thana to "+bulkUpazila.trim())}>{t("Bulk Thana Change")}</button>
    </div>}
    {bulkMode==="assign-employee"&&<div className="bl-field" style={{minWidth:190,flex:"1 1 190px"}}>
      <label>{t("Assign to Employee")}</label>
      <select value={bulkStaff} onChange={e=>setBulkStaff(e.currentTarget.value)}>
        <option value="">{t("Select Employee")}</option>
        {(d.staff as any[]).map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
      <button className="bl-btn" disabled={!selected.length||!bulkStaff||bulkBusy} onClick={()=>runBulk("assign-employee",{staffId:Number(bulkStaff)},"assign employee")}>{t("Assign to Employee")}</button>
    </div>}
    {bulkMode==="extend-expiry"&&<div className="bl-field" style={{minWidth:150,flex:"1 1 150px"}}>
      <label>{t("Extend Billing Date (Days)")}</label>
      <input type="number" min="1" max="365" value={extendDays} onChange={e=>setExtendDays(e.currentTarget.value)}/>
      <button className="bl-btn" disabled={!selected.length||!extendDays||Number(extendDays)<1||Number(extendDays)>365||bulkBusy} onClick={()=>runBulk("extend-expiry",{days:Number(extendDays)},`extend expiry by ${extendDays} days`)}>{t("Bulk Billing Date Extend")}</button>
    </div>}
    {bulkMode==="set-status"&&<div className="bl-field" style={{minWidth:160,flex:"1 1 160px"}}>
      <label>{t("Bulk Status Change")}</label>
      <select value={bulkTargetStatus} onChange={e=>setBulkTargetStatus(e.currentTarget.value)}><option value="">{t("Select Status")}</option><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option></select>
      <button className="bl-btn" disabled={!selected.length||!bulkTargetStatus||bulkBusy} onClick={()=>runBulk("set-status",{status:bulkTargetStatus},"change status to "+bulkTargetStatus)}>{t("Bulk Status Change")}</button>
    </div>}
    {bulkMode==="set-profile"&&<div className="bl-field" style={{minWidth:170,flex:"1 1 170px"}}>
      <label>{t("Bulk Profile Change")}</label>
      <select value={bulkProfile} onChange={e=>setBulkProfile(e.currentTarget.value)}><option value="">{t("Select Profile")}</option>{["Home","Corporate","SME","Reseller"].map(profile=><option key={profile} value={profile}>{t(profile)}</option>)}</select>
      <button className="bl-btn" disabled={!selected.length||!bulkProfile||bulkBusy} onClick={()=>runBulk("set-profile",{profile:bulkProfile},"change client profile to "+bulkProfile)}>{t("Bulk Profile Change")}</button>
    </div>}
    {bulkMode==="set-vip"&&<div className="bl-field" style={{minWidth:220,flex:"1 1 220px"}}>
      <label>{t("VIP Client")}</label>
      <div style={{display:"flex",gap:6,flexWrap:"wrap"}}><button className="bl-btn" disabled={!selected.length||bulkBusy} onClick={()=>runBulk("set-vip",{vip:true},"mark selected clients as VIP")}>{t("Bulk Update to VIP Client")}</button><button className="bl-btn" disabled={!selected.length||bulkBusy} onClick={()=>runBulk("set-vip",{vip:false},"remove VIP status from selected clients")}>{t("Bulk Remove from VIP Client")}</button></div>
    </div>}
    </div></section>}
  <nav className="bl-stats" aria-label={t("Billing summary")} data-erp-style="item:billing-list-summary">
    {[
      {label:"Total Bills",value:Number(ps.total_bills||0).toLocaleString("en-BD"),filter:"billed",kind:"all"},
      {label:"Paid Clients",value:ps.paid_clients==null?"—":Number(ps.paid_clients).toLocaleString("en-BD"),filter:"paid",kind:"paid",percent:ps.billed_clients&&ps.paid_clients!=null?Math.round(Number(ps.paid_clients)/Number(ps.billed_clients)*100):null},
      {label:"Unpaid / Due",value:ps.unpaid_clients==null?"—":Number(ps.unpaid_clients).toLocaleString("en-BD"),filter:"unpaid",kind:"due",percent:ps.billed_clients&&ps.unpaid_clients!=null?Math.round(Number(ps.unpaid_clients)/Number(ps.billed_clients)*100):null},
      {label:"Partial Paid",value:ps.partial_clients==null?"—":Number(ps.partial_clients).toLocaleString("en-BD"),filter:"partial",kind:"partial"},
      {label:"Collected Amount",value:ps.collected==null?"—":money(ps.collected),filter:"collected",kind:"collected"},
      {label:"Total Due Amount",value:ps.due==null?"—":money(ps.due),filter:"due",kind:"balance"},
    ].map(card=><Link className="bl-stat" key={card.label} data-status={card.kind} aria-disabled={card.value==="—"} tabIndex={card.value==="—"?-1:undefined} onClick={event=>{if(card.value==="—")event.preventDefault();}} aria-current={d.f.payment===card.filter?"page":undefined} to={filterUrl({payment_status:card.filter})}><span className="bl-stat-icon" aria-hidden="true">{card.kind==="paid"?"✓":card.kind==="due"?"!":card.kind==="partial"?"◐":card.kind==="collected"||card.kind==="balance"?"৳":"▤"}</span><span><strong>{card.value}</strong><small>{t(card.label)}{card.percent!=null?" ("+card.percent+"%)":""}</small></span></Link>)}
  </nav>
  <div className="bl-period-note"><span>{periodLabel} · {t("Collections and dues for this invoice month")}</span>{d.canFilterPayment&&<nav className="bl-invoice-scope" aria-label={language==="bn"?"মাসিক ইনভয়েসের পরিসর":"Monthly invoice coverage"}><Link data-menu-key="billing-billed-month" aria-current={d.f.payment==="billed"?"page":undefined} to={filterUrl({payment_status:"billed"})}>{billedMonthLabel} <b>{Number(ps.billed_clients||0).toLocaleString("en-BD")}</b></Link><Link data-menu-key="billing-no-invoice" aria-current={d.f.payment==="no-invoice"?"page":undefined} to={filterUrl({payment_status:"no-invoice"})}>{t("No Invoice")} <b>{Number(ps.no_invoice_clients??Math.max(0,Number(ps.total_clients||0)-Number(ps.billed_clients||0))).toLocaleString("en-BD")}</b></Link></nav>}</div>
  <section className="bl-filter">
    <div className="bl-filterbar">
      <Form reloadDocument method="get" action="/billing/list" className="bl-main-filters roster-top-filters" aria-label={t("Billing quick filters")} key={"filters:"+selectionScope}>
        <input type="hidden" name="limit" value={d.showAll?"all":String(d.limit)}/><input type="hidden" name="period" value={d.billingPeriod}/>
        {Array.from(params.entries()).filter(([key])=>!["limit","period","page","q","zone","package","payment_method"].includes(key)).map(([key,value])=><input key={key} type="hidden" name={key} value={value}/>)}
        <input type="hidden" name="q" value={d.f.q}/>
        <select aria-label={t("Zone")} name="zone" onChange={event=>event.currentTarget.form?.requestSubmit()} defaultValue={d.f.zone}><option value="">{t("All Zones")}</option>{(d.zones as any[]).map(zone=><option key={zone.id} value={zone.id}>{zone.name}</option>)}</select>
        <select aria-label={t("Package")} name="package" onChange={event=>event.currentTarget.form?.requestSubmit()} defaultValue={d.f.pkg}><option value="">{t("All Packages")}</option>{(d.packages as any[]).map(pkg=><option key={pkg.id} value={pkg.id}>{pkg.name}</option>)}</select>
        <select disabled={!d.canFilterMethod} aria-label={t("Payment Method")} name="payment_method" onChange={event=>event.currentTarget.form?.requestSubmit()} defaultValue={d.f.method}><option value="">{t("All Methods")}</option>{[["cash","Cash"],["bkash","bKash"],["nagad","Nagad"],["bank","Bank"]].map(([value,label])=><option key={value} value={value}>{t(label)}</option>)}</select>
      </Form>
      <nav className="bl-quickbar" aria-label={t("Billing quick filters")}><div className="bl-quick-pills">
    <Link className={!d.f.payment?"is-active":""} to={filterUrl({payment_status:""})}>{allClientsLabel} <b>{Number(ps.total_clients||0).toLocaleString("en-BD")}</b></Link>
    <Link aria-disabled={!d.canFilterPayment} tabIndex={!d.canFilterPayment?-1:undefined} onClick={event=>{if(!d.canFilterPayment)event.preventDefault();}} className={d.f.payment==="paid"?"is-active bl-paid-pill":"bl-paid-pill"} to={filterUrl({payment_status:"paid"})}>{t("Paid")} <b>{ps.paid_clients??"—"}</b></Link>
    <Link aria-disabled={!d.canFilterPayment} tabIndex={!d.canFilterPayment?-1:undefined} onClick={event=>{if(!d.canFilterPayment)event.preventDefault();}} className={d.f.payment==="unpaid"?"is-active bl-due-pill":"bl-due-pill"} to={filterUrl({payment_status:"unpaid"})}>{t("Due")} <b>{ps.unpaid_clients??"—"}</b></Link>
    <Link aria-disabled={!d.canFilterPayment} tabIndex={!d.canFilterPayment?-1:undefined} onClick={event=>{if(!d.canFilterPayment)event.preventDefault();}} className={d.f.payment==="partial"?"is-active bl-partial-pill":"bl-partial-pill"} to={filterUrl({payment_status:"partial"})}>{t("Partial")} <b>{ps.partial_clients??"—"}</b></Link>
      </div></nav>
      <div className="bl-filter-tools">
        <button type="button" className="bl-btn bl-advanced-toggle" aria-label={t("Advanced Filters")} title={t("Advanced Filters")} aria-expanded={expanded} aria-controls="billing-advanced-filters" onClick={()=>setExpanded(v=>!v)}><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.5" fill="var(--jos-paper,#fff)"/><circle cx="15" cy="17" r="2.5" fill="var(--jos-paper,#fff)"/></svg></button>
        {!phoneRoster&&<div className="bl-columns-control" title={t("Column Visibility")}><ListColumns list="billing" view={d.listView}/></div>}
      </div>
    </div>
    {phoneRoster&&<div className="bl-phone-columns roster-columns-dock"><ListColumns phoneRoster list="billing" view={d.listView} billingOptical={d.canReadRosterOnus}/></div>}
    {expanded&&<Form id="billing-advanced-filters" className="bl-advanced-filters" method="get" action="/billing/list">
      <input type="hidden" name="limit" value={d.showAll?"all":String(d.limit)}/><input type="hidden" name="period" value={d.billingPeriod}/><input type="hidden" name="payment_method" value={d.f.method}/><input type="hidden" name="sort" value={d.sortKey}/><input type="hidden" name="dir" value={d.sortDirection}/>
      <div className="bl-fields">
        <div className="bl-field"><label>{t("Server")}</label><select disabled={!d.canFilterServer} name="server" defaultValue={d.f.server}><option value="">{t("All Servers")}</option>{(d.servers as any[]).map(x=><option key={x.value} value={x.value}>{x.label||x.value}</option>)}</select></div>
        <div className="bl-field"><label>{t("Protocol Type")}</label><select name="protocol" defaultValue={d.f.protocol}><option value="">{t("All Protocols")}</option>{(d.protocols as any[]).map(x=><option key={x.value} value={x.value}>{x.value}</option>)}</select></div>
        <div className="bl-field"><label>{t("Zone")}</label><select name="zone" defaultValue={d.f.zone}><option value="">{t("All Zones")}</option>{(d.zones as any[]).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="bl-field"><label>{t("Sub Zone")}</label><select name="sub_zone" defaultValue={d.f.sub}><option value="">{t("All Sub Zones")}</option>{(d.subs as any[]).filter((x:any)=>!d.f.zone||String(x.parent_id)===d.f.zone).map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="bl-field"><label>{t("Box")}</label><select name="box" defaultValue={d.f.box}><option value="">{t("All Boxes")}</option>{(d.boxes as any[]).filter((x:any)=>!d.f.sub||String(x.parent_id)===d.f.sub).map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="bl-field"><label>{t("Package")}</label><select name="package" defaultValue={d.f.pkg}><option value="">{t("All Packages")}</option>{(d.packages as any[]).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="bl-field"><label>{t("Billing Status")}</label><select name="billing_status" defaultValue={d.f.billing}><option value="">{t("All")}</option>{(d.billings as any[]).map(x=><option key={x.value} value={x.value}>{x.value}</option>)}</select></div>
        <div className="bl-field"><label>{t("Payment Status")}</label><select name="payment_status" defaultValue={d.f.payment}><option value="">{allClientsLabel}</option><option value="billed">{billedMonthLabel}</option><option value="paid">{t("Paid")}</option><option value="unpaid">{t("Unpaid")}</option><option value="partial">{t("Partially Paid")}</option><option value="due">{t("Outstanding balance")}</option><option value="no-invoice">{noInvoiceLabel}</option></select></div>
        <div className="bl-field"><label>{t("Connection Snapshot")}</label><select disabled={!d.canFilterConnection} name="connection_status" defaultValue={d.f.live}><option value="">{t("All statuses")}</option><option value="online">{t("Online")}</option><option value="offline">{t("Offline")}</option><option value="unknown">{t("Unknown")}</option></select></div>
        <div className="bl-field"><label>{t("Connection Type")}</label><select name="connection_type" defaultValue={d.f.connection}><option value="">{t("All")}</option>{(d.connections as any[]).map(x=><option key={x.value} value={x.value}>{x.value}</option>)}</select></div>
        <div className="bl-field"><label>{t("Client Type")}</label><select name="client_type" defaultValue={d.f.client}><option value="">{t("All")}</option>{(d.clients as any[]).map(x=><option key={x.value} value={x.value}>{x.value}</option>)}</select></div>
        <div className="bl-field"><label>{t("Customer Status")}</label><select name="customer_status" defaultValue={d.f.status}><option value="">{t("All")}</option><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option><option value="blocked">{t("Blocked")}</option><option value="left">{t("Left")}</option></select></div>
        <div className="bl-field"><label>{t("Expire From")}</label><input type="date" name="expire_from" defaultValue={d.f.from}/></div>
        <div className="bl-field"><label>{t("Expire To")}</label><input type="date" name="expire_to" defaultValue={d.f.to}/></div>
      </div>
      <input type="hidden" name="q" value={d.f.q}/>
      <div className="bl-filter-actions"><Link className="bl-btn" to="/billing/list">{t("Reset")}</Link><button className="bl-btn bl-blue" type="submit">{t("Apply Filters")}</button></div>
    </Form>}
  </section>

  <section className="bl-card bl-roster-card">


    <Form reloadDocument method="get" action="/billing/list" className="roster-table-search" role="search" aria-label={t("Billing List")} data-erp-style="item:billing-list-search" key={"search:"+selectionScope}>
        <input type="hidden" name="limit" value={d.showAll?"all":String(d.limit)}/><input type="hidden" name="period" value={d.billingPeriod}/>
        {Array.from(params.entries()).filter(([key])=>!["limit","period","page","q","zone","package","payment_method"].includes(key)).map(([key,value])=><input key={key} type="hidden" name={key} value={value}/>)}
        {d.f.zone&&<input type="hidden" name="zone" value={d.f.zone}/>}{d.f.pkg&&<input type="hidden" name="package" value={d.f.pkg}/>}{d.canFilterMethod&&d.f.method&&<input type="hidden" name="payment_method" value={d.f.method}/>}
        <div className="bl-search-box"><input ref={searchInput} id="billing-list-search-input" data-list-search type="search" name="q" aria-label={t("Search")} maxLength={80} defaultValue={d.f.q} placeholder={t(d.canSearchNetwork?"Name, code, PPPoE, mobile, MAC, OLT/ONU…":"Name, code, PPPoE, mobile…")} /><kbd>Ctrl K</kbd></div>
        <button type="submit" className="bl-btn bl-blue bl-search-submit" aria-label={t("Search")} title={t("Search")}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/></svg></button>
    </Form>
    <div className="bl-wrap client-roster-wrap roster-phone-table" tabIndex={phoneRoster?0:undefined} role={phoneRoster?"region":undefined} aria-label={phoneRoster?t("Billing List"):undefined}><table id="billing-list-table" className="bl-table client-roster-table">
      <thead><tr>
        <th className="roster-select" scope="col">{phoneRoster&&<span className="bl-sl-title">{t("SL No.")}</span>}<input aria-label={t("Select up to 100 customers on this page")} type="checkbox" checked={pageIds.length>0&&pageIds.slice(0,100).every(id=>selected.includes(id))} onChange={e=>toggleAll(e.currentTarget.checked)}/></th>
        <GroupedListCells phoneRoster={phoneRoster} list="billing" view={d.listView} groups={billingGroups} phoneOptical={phoneRoster&&d.canReadRosterOnus} phoneAction={phoneRoster} phoneColumns={[{key:"vip",label:"VIP",after:"c10"},{key:"plan-fee",label:"Monthly Bill",after:"c11"}]}>
        <th>{t("Customer Code")}</th><th>{sortLabel("username","ID / PPPoE")}</th><th>{t("Customer Name")}</th><th>{t("Mobile Number")}</th>
        <th>{sortLabel("zone",t("Zone"))}</th><th>{t("Client Type")}</th><th>{t("Connection Type")}</th><th>{t("Registered Address")}</th>
        <th>{t("Package")}</th><th>{t("Speed")}</th><th>{sortLabel("expire",t("Expire Date"))}</th><th>{t("Monthly Bill")}</th><th>{t("Received")}</th>
        <th>{t("VAT")}</th><th>{sortLabel("due",t("Due"))}</th><th>{t("Advance")}</th><th>{t("Payment Date")}</th><th>{t("Server")}</th><th>{t("M.Status / Last Seen")}</th><th>{t("B.Status")}</th></GroupedListCells>{!phoneRoster&&<th className="roster-group roster-actions" data-roster-group="actions">{t("Action")}</th>}
      </tr></thead><tbody>
        {(d.rows as any[]).map((r,index)=>{
          const rowSync=syncAllowed&&<RosterRowSync label={String(r.client_code||r.name||r.id)} active={rosterSync.target?.kind==="row"&&rosterSync.target.id===Number(r.id)} disabled={bulkBusy||navigation.state!=="idle"} onSync={()=>void rosterSync.runRow(Number(r.id))}/>;
          const statusDot=canShowPresence&&<span className="roster-phone-presence-dot" data-list-col="c18" data-tone={observedPresence(r)||"unknown"} role="img" aria-label={localizedKnownStatus(observedPresence(r)||"unknown")} title={localizedKnownStatus(observedPresence(r)||"unknown")}/>;
          const underPhoto=phoneRoster&&sourceFieldVisible("c2")&&(canShowPresence||syncAllowed);
          return <tr key={r.id}>
          <td className="roster-select"><label className={phoneRoster?"bl-row-serial-select":undefined}><input aria-label={t("Select customer {name}").replace("{name}",String(r.name||""))} type="checkbox" checked={selected.includes(Number(r.id))} onChange={e=>toggleOne(Number(r.id),e.currentTarget.checked)}/>{phoneRoster&&<span className="bl-row-number">{((d.page-1)*d.limit+index+1).toLocaleString(language==="bn"?"bn-BD":"en-BD")}</span>}</label></td>
          <GroupedListCells phoneRoster={phoneRoster} list="billing" view={d.listView} groups={billingGroups} row={r} phoneIdentityTools={underPhoto?<>{statusDot}{rowSync}</>:undefined} phoneOptical={phoneRoster&&d.canReadRosterOnus&&<BillingRosterOnuCell sample={r.roster_onu} available={d.rosterOnusAvailable} t={t}/>} phoneAction={phoneRoster&&<ListActions list="billing" mode="row" view={rowView} row={r} receiveAllowed={mayCollect} receivePeriod={d.billingPeriod} commands={{status:d.canBulk&&<button type="button" className={"bl-status-toggle "+(r.status==="active"?"is-on":"is-off")} disabled={bulkBusy} aria-label={t(r.status==="active"?"Set customer inactive (stops future invoices)":"Set customer active (resumes future billing)")} aria-pressed={r.status==="active"} title={t("Customer Status")+": "+t(r.status==="active"?"Active":"Inactive")} onClick={()=>toggleCustomerStatus(Number(r.id),String(r.status||"inactive"))}><span className="bl-toggle-dot"/>{localizedKnownStatus(r.status==="active"?"active":"inactive")}</button>}}/>} phoneColumns={[{key:"vip",label:"VIP",after:"c10",value:Number(r.is_vip)===1?<span className="bl-phone-vip-badge">{t("VIP")}</span>:<></>},
            {key:"plan-fee",label:"Monthly Bill",after:"c11",value:r.monthly_bill==null?null:money(r.monthly_bill)}]}>
          <td>{phoneRoster&&r.client_code?<button type="button" className="roster-phone-copy-code" aria-label={t("Copy customer code")+": "+r.client_code} onClick={()=>copyValue(r.client_code)}>{r.client_code} <span aria-hidden="true">⧉</span></button>:<><span className="roster-code">{t("Code")}: {r.client_code||"—"}</span>{r.client_code&&<button type="button" className="bl-copy" title={t("Copy customer code")} aria-label={t("Copy customer code")} onClick={()=>copyValue(r.client_code)}>⧉</button>}</>}{phoneRoster&&canShowNetworkDetails&&<div data-list-col="c17" className="roster-phone-code-bw"><div data-list-col="c18"><div className="bl-live-rates"><span>↓ {trafficRate(r.live_traffic?.download_bps)}</span> · <span>↑ {trafficRate(r.live_traffic?.upload_bps)}</span>{!r.live_traffic?.rate_sampled_at&&<small className="bl-no-traffic"> · {t("no fresh sample")}</small>}</div></div></div>}{!phoneRoster&&Number(r.is_vip)===1&&<div className="bl-muted">{t("VIP Client")}</div>}</td><td><span className="bl-pppoe">{!phoneRoster?"PPP: ":""}{canShowNetworkDetails&&r.username?<ClientRemoteIpLink ip={r.live_traffic?.ip_state==="live"?r.live_traffic?.live_pppoe_ip:null} state={r.live_traffic?.ip_state} sourceColumns={["c17","c18"]}>{r.username}</ClientRemoteIpLink>:r.username||"—"}</span>{r.username&&<button type="button" className="bl-copy" title={t("Copy PPPoE username")} aria-label={t("Copy PPPoE username")} onClick={()=>copyValue(r.username)}>⧉</button>}
          {!underPhoto&&<>{phoneRoster&&statusDot}{rowSync}</>}</td><td><div className="bl-identity roster-identity"><RosterCustomerPhoto id={Number(r.id)} name={r.name} hasPhoto={!phoneRoster&&Number(r.roster_has_photo)===1} className="bl-avatar roster-avatar">{observedPresence(r)&&<span className={"roster-presence-dot "+observedPresence(r)} data-list-col="c18"/>}</RosterCustomerPhoto><Link className="roster-name" to={"/customers/"+r.id}>{r.name}</Link></div>{!phoneRoster&&canShowNetworkDetails&&<div className="bl-optical-link" data-list-col="c17"><div data-list-col="c18"><ClientNetworkDetails customerId={Number(r.id)} allowed={canShowNetworkDetails} mode="optical"/></div></div>}</td>
          <td><span className="bl-phone">{r.mobile_number||r.phone||"—"}{whatsapp(r.mobile_number||r.phone)&&<a className="bl-whatsapp" href={whatsapp(r.mobile_number||r.phone)!} target="_blank" rel="noopener noreferrer" title={t("Open WhatsApp")} aria-label={t("Open WhatsApp")}><BrandIcon brand="whatsapp"/></a>}</span></td><td><span className="roster-code">⌖ {[r.zone_name,r.sub_zone_name,r.box_name].filter(Boolean).join(" · ")||t("Not assigned")}</span></td>
          <td>{r.client_type||"—"}{r.client_profile&&<div className="bl-muted">{t(r.client_profile)}</div>}</td><td>{r.connection_type||"—"}</td><td>{r.address||"—"}</td><td><span className="roster-package">{r.package_name||"—"}</span>{canShowNetworkDetails&&<div data-list-col="c17"><div data-list-col="c18">{!phoneRoster&&<div className="bl-live-rates"><span>↓ {trafficRate(r.live_traffic?.download_bps)}</span> · <span>↑ {trafficRate(r.live_traffic?.upload_bps)}</span>{!r.live_traffic?.rate_sampled_at&&<small className="bl-no-traffic"> · {t("no fresh sample")}</small>}</div>}{!phoneRoster&&r.live_traffic?.rate_sampled_at&&<ClientTrafficSparkline history={r.live_traffic.rate_history||[]} compact/>}{!phoneRoster&&<ClientNetworkDetails customerId={Number(r.id)} allowed={canShowNetworkDetails} mode="traffic" label={t("Live graph")}/>}</div></div>}</td><td>{r.speed_mbps?r.speed_mbps+" Mbps":"—"}</td>
          <td><CustomerBillingSettings customerId={Number(r.id)} customerName={r.name} expiry={r.expire_date} isVip={r.is_vip===undefined?undefined:Number(r.is_vip)===1} allowed={d.listView.items.some(item=>["extend-date","grace-date","edit"].includes(item.id))} from="billing" variant="inline"><span className={"bl-expiry is-"+expiryState(r.expire_date)}>{expiryLabel(r.expire_date)}</span></CustomerBillingSettings></td><td>{phoneRoster?(Number(r.period_invoice_count)>0?<Link className="bl-invoice-mark" to={invoiceRecordsUrl(Number(r.id))} title={t("Invoice Records")+": "+money(r.period_amount)} aria-label={t("Invoice Records")+": "+(r.name||r.client_code||r.id)}><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/></svg></Link>:"—"):Number(r.period_invoice_count)>0?<Link to={invoiceRecordsUrl(Number(r.id))} className="bl-invoice-row-link" aria-label={t("Invoice Records")+": "+(r.name||r.client_code||r.id)}>{money(r.period_amount)}</Link>:money(r.period_amount)}</td><td>{money(r.period_received)}</td><td title={t("VAT is not tracked in this ledger")}>—</td>
          <td><span title={r.period_payment_status==="no-invoice"?noInvoiceLabel:undefined} className={"bl-payment-line "+(r.period_payment_status==="no-invoice"?"is-unbilled":r.period_payment_status==="partial"?"is-partial":Number(r.period_due)>0?"is-due":"is-paid")}>{r.period_payment_status==null?"—":r.period_payment_status==="paid"?money(r.period_received):r.period_payment_status==="partial"?t("Partial")+": "+money(r.period_due):r.period_payment_status==="unpaid"?t("Due")+": "+money(r.period_due):t("No Invoice")}</span>{!phoneRoster&&r.period_payment_status==="no-invoice"&&sourceFieldVisible("c11")&&r.monthly_bill!=null&&<small className="bl-package-charge" data-list-col="c11" title={packageChargeLabel} aria-label={packageChargeLabel+": "+money(r.monthly_bill)}>{t("Package")}: {money(r.monthly_bill)}</small>}</td><td>{money(r.advance)}</td><td><span className="bl-payment-meta">{r.period_payment_method&&<PaymentMethodBadge method={r.period_payment_method} iconOnly={phoneRoster}/>}{phoneRoster&&r.period_receipt_collector&&<span className="bl-collector-mark" role="img" aria-label={t("Received by")+": "+r.period_receipt_collector} title={t("Received by")+": "+r.period_receipt_collector}><svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 19v-1a7 7 0 1 1 14 0v1z"/></svg></span>}{r.period_last_payment&&<span>{dateText(r.period_last_payment)}</span>}</span></td><td><span className="roster-package">◉ {r.server_name||t("Not assigned")}</span>{phoneRoster&&canShowNetworkDetails&&<div data-list-col="c18" className="bl-router-addresses">
           {[r.live_traffic?.live_pppoe_ip,r.live_traffic?.live_pppoe_ipv6].filter((ip,index,ips)=>ip&&ips.indexOf(ip)===index).map(ip=><div className="bl-router-ip" key={ip}><span>{ip.includes(":")?"IPv6":"IPv4"}: </span><ClientRemoteIpLink ip={ip} state="live">{ip}</ClientRemoteIpLink></div>)}
           <BillingMacLockMark customerId={Number(r.id)} allowed={d.canBulk&&d.canSync&&Boolean(r.username)} initial={r.live_traffic?.live_pppoe_mac} state={r.live_traffic?.mac_lock_state} t={t} bn={language==="bn"}/>
          </div>}</td>
          <td><CustomerConnectionControl customerId={Number(r.id)} customerName={r.name||""} customerCode={r.client_code||r.username||""} observedStatus={observedPresence(r)} allowed={d.canBulk&&d.canSync} lazy compact diagnosticsInBillingIdentity={phoneRoster} presenceInSwitch={phoneRoster} details={<span className="bl-control-duration"><ConnectionDuration status={observedPresence(r)} since={observedPresence(r)==="online"?r.online_since:observedPresence(r)==="offline"?r.offline_since:null}/></span>}/></td>

          <td>{r.period_payment_status?<BillingStatusAction customerId={Number(r.id)} customerCode={r.client_code||r.username||""} customerName={r.name||""} phone={r.mobile_number||r.phone||undefined} due={r.period_due} received={r.period_received} expiry={r.expire_date} period={d.billingPeriod} status={r.period_payment_status||"no-invoice"} style={{color:receiveAction?.text||undefined,background:receiveAction?.background||undefined}} allowed={mayCollect} compactAmount={phoneRoster} canViewPayments={d.canViewPayments} canEditPayment={d.canEditPayment} receiptPaymentId={r.period_receipt_payment_id}/>:<span>—</span>}{!phoneRoster&&observedPresence(r)&&<small className={"bl-observed-status is-"+observedPresence(r)} data-list-col="c18">{localizedKnownStatus(observedPresence(r))}</small>}</td>
          </GroupedListCells>
          
          {!phoneRoster&&<td className="roster-group roster-actions" data-roster-label={t("Action")} data-roster-group="actions"><ListActions list="billing" mode="row" view={rowView} row={r} receiveAllowed={mayCollect} receivePeriod={d.billingPeriod} commands={{status:d.canBulk&&<button type="button" className={"bl-status-toggle "+(r.status==="active"?"is-on":"is-off")} disabled={bulkBusy} aria-label={t(r.status==="active"?"Set customer inactive (stops future invoices)":"Set customer active (resumes future billing)")} aria-pressed={r.status==="active"} title={t("Customer Status")+": "+t(r.status==="active"?"Active":"Inactive")} onClick={()=>toggleCustomerStatus(Number(r.id),String(r.status||"inactive"))}><span className="bl-toggle-dot"/>{localizedKnownStatus(r.status==="active"?"active":"inactive")}</button>}}/></td>}

        </tr>;})}
        {!d.rows.length&&<tr><td colSpan={22} style={{textAlign:"center",padding:25,color:"#94a3b8"}}>{t("No billing records found.")}</td></tr>}
      </tbody></table></div>
    <div className="bl-pages"><Form className="bl-page-size" method="get" action="/billing/list"><input type="hidden" name="period" value={d.billingPeriod}/>{Array.from(params.entries()).filter(([key])=>!["limit","page","period"].includes(key)).map(([key,value])=><input key={key} type="hidden" name={key} value={value}/>)}<label>{t("Show")} <select name="limit" defaultValue={d.showAll?"all":String(d.limit)} onChange={event=>event.currentTarget.form?.requestSubmit()}>{PAGE_SIZES.map(size=><option key={size} value={size}>{size}</option>)}<option value="all">{t("All")}</option></select> {t("per page")}</label></Form><span>{t("Showing {start}–{end} of {total} customers · Page {page} of {pages}").replace("{start}",String(d.total?(d.page-1)*d.limit+1:0)).replace("{end}",String(Math.min(d.page*d.limit,d.total))).replace("{total}",String(d.total)).replace("{page}",String(d.page)).replace("{pages}",String(d.pages))}</span><span><Link aria-disabled={d.page<=1} to={urlFor(Math.max(1,d.page-1))}>{t("Previous")}</Link>{pageItems.map((page,index)=>page===0?<span className="bl-page-ellipsis" key={`ellipsis-${index}`}>…</span>:<Link key={page} aria-current={page===d.page?"page":undefined} to={urlFor(page)}>{page}</Link>)}<Link aria-disabled={d.page>=d.pages} to={urlFor(Math.min(d.pages,d.page+1))}>{t("Next")}</Link></span></div>
    <details className="bl-card" style={{marginTop:14}}>
      <summary style={{cursor:"pointer",fontSize:12,fontWeight:700}}>{t("Recent Bulk Operation Audit")}</summary>
      <div className="bl-wrap"><table className="bl-table" style={{minWidth:650}}><thead><tr><th>{t("Date / Time")}</th><th>{t("Performed By")}</th><th>{t("Action")}</th><th>{t("Details")}</th><th>{t("Customers Updated")}</th></tr></thead><tbody>
        {(d.auditRows as any[]).map((a:any)=><tr key={a.id}><td>{String(a.created_at||"").slice(0,19)}</td><td>{a.actor_name}</td><td>{a.action}</td><td>{a.summary}</td><td>{a.affected_count}</td></tr>)}
        {!(d.auditRows as any[]).length&&<tr><td colSpan={5} style={{textAlign:"center"}}>{t("No bulk operations recorded yet.")}</td></tr>}
      </tbody></table></div>
    </details>
  </section>
  {selected.length>0&&<div className="roster-bulk-bar" role="region" aria-label={t("Selected clients")}>
    <strong>{selected.length} {t("selected")}</strong>
    {d.canNotify&&d.listView.items.some(item=>item.id==="sms")&&<button type="button" disabled={!d.smsConfigured||bulkBusy} onClick={()=>notifySelected("sms")}>{t("Send Bulk SMS")}</button>}
    {d.canNotify&&!d.manualDisabled&&<button type="button" disabled title={t("Selected-client generation unavailable; use the authorized billing run for a complete month")}>{t("Generate Invoice")}</button>}
    <CustomerConnectionBulkControl ids={selected} allowed={d.canBulk&&d.canSync&&d.listView.items.some(item=>item.id==="c18")} onUpdated={()=>revalidator.revalidate()}/>
    <button type="button" onClick={()=>{setSelected([]);setBulkMode("");}}>{t("Clear Selection")}</button>
  </div>}
  </main>;
}

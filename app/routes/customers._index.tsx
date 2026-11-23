import { bulkActions, columnNames } from "../lib/list-layout";
import { ListColumns, ListActions, ListCells } from "../components/ListColumns";
import {mergeTable,tableSettings} from "../lib/ui-table.server";
import { listForStaff, readListLayout } from "../lib/list-layout.server";
const customerRemainingDays = (value: string | null | undefined): string => {
  if (!value) return "—";
  const day = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "—";
  const expiry = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(expiry)) return "—";
  const now = new Date();
  const bdToday = new Date(now.getTime() + 6 * 3600000).toISOString().slice(0, 10);
  const remaining = Math.round((expiry - Date.parse(bdToday + "T00:00:00Z")) / 86400000);
  return remaining < 0 ? `Expired ${Math.abs(remaining)}d` : `${remaining}d`;
};

import { ConnectionDuration } from "../components/connection-duration";
import { CustomerConnectionControl } from "../components/customer-connection-control";
import { CustomerStatusToggle } from "../components/customer-status-toggle";
import { useUiLanguage } from "../lib/use-ui-language";

import { useEffect, useState } from "react";
import { Form, Link, useLoaderData, useNavigate, useRevalidator } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getCustomersPaginated } from "../lib/db";
import { getCustomerPresenceCounts } from "../lib/customer-presence-summary";
import { getStaffSession, hasPermission } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { getSmsConfig } from "../lib/sms";

const filterLabel = {display:"grid",gap:5,fontSize:11,fontWeight:700,color:"#526777"} as const;
const filterControl = {width:"100%",minWidth:0,boxSizing:"border-box" as const,padding:9,border:"1px solid #d4e0e7",borderRadius:8,background:"#fff",fontSize:12};

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const db = env.DB;
  // The Worker has already checked the session, but this second loader read
  // can fail independently. A temporary KV/D1 outage must not force login.
  const session = await getStaffSession(env, request, false, {throwOnError:true})
    .catch(() => { throw new Response("Session verification temporarily unavailable", {status:503}); });
  if (!session) throw new Response("Authentication required", { status: 401 });
  if (!hasPermission(session, "customers.view")) throw new Response("Customer view permission required", { status: 403 });
  const adminScope = session.role === "admin" || session.role === "super_admin";
  const scopeSql = adminScope ? "" : " AND " + STAFF_CUSTOMER_SCOPE_SQL;
  const scopeArgs = adminScope ? [] : [session.staffId];
  const url = new URL(request.url);

  const search = url.searchParams.get("q") || "";
  const requestedStatus = (url.searchParams.get("status") || "").toLowerCase();
  const status = ["active", "inactive", "left", "blocked", "deactivated", "waiver"].includes(requestedStatus) ? requestedStatus : "";
  const uiTable=await tableSettings(db,"clients");
  const limitParam = (url.searchParams.get("limit") || String(uiTable?.pageSize||100)).toLowerCase();
  const pageSize = limitParam === "all" ? Number.MAX_SAFE_INTEGER : [10,25,50,100,250,500,1000].includes(Number(limitParam)) ? Number(limitParam) : 100;
  const sortParam = url.searchParams.get("sort") || "default";
  const sort = ["code","username","zone","expire","due"].includes(sortParam) ? sortParam : "default";
  const direction = url.searchParams.get("dir") === "asc" ? "asc" : "desc";
  const clean = (key: string, max = 100) => (url.searchParams.get(key) || "").trim().slice(0,max);
  const layout = await mergeTable(db,"clients",await readListLayout(db,"clients"),uiTable);
  const mayReadColumn = (label:string) => {
    const field = layout.items.find(i=>i.id==="c"+columnNames.clients.indexOf(label));
    return (!field?.permission || hasPermission(session,field.permission)) && (!field?.resourcePermission||hasPermission(session,field.resourcePermission));
  };
  const filterPayments = (hasPermission(session,"billing.view") || hasPermission(session,"payments.view"))
    && mayReadColumn("Due") && mayReadColumn("Received");
  const filterInternet = hasPermission(session,"customers.update") && hasPermission(session,"network.mikrotik.manage") && mayReadColumn("Internet ON/OFF");
  const payment = clean("payment_status"), internet = clean("internet_state");
  if ((payment&&!filterPayments)||(internet&&!filterInternet)) throw new Response("Filter permission required",{status:403});
  const filters = {
    server: clean("server"), protocol: clean("protocol"), profile: clean("profile"),
    zone: clean("zone",12), subZone: clean("sub_zone",12), box: clean("box",12), packageId: clean("package",12),
    clientType: clean("client_type"), connectionType: clean("connection_type"), billingStatus: clean("billing_status"),
    connectionStatus: clean("connection_status"), assignedTo: clean("assigned_to",150),
    paymentStatus:["paid","partial","unpaid"].includes(payment)?payment:"",
    internetState:["on","off"].includes(internet)?internet:"",
    expireFrom: clean("expire_from",10), expireTo: clean("expire_to",10),
  };
  const requestedPage = Math.max(
    1,
    Number(url.searchParams.get("page")) || 1
  );

  const result = await getCustomersPaginated(db, search, requestedPage, pageSize, status, filters, sort, direction, session);
  const { data: customerRows, pagination } = result;
  // Derive live rates from the two newest cumulative samples belonging to each
  // customer's current PPPoE session. A missing telemetry table/sample must not
  // take down the customer list.
  const liveTrafficByCustomer = new Map<number, any>();
  const pageCustomerIds = customerRows.map((row: any) => Number(row.id)).filter((id: number) => Number.isSafeInteger(id) && id > 0);
  try {
    for (let offset = 0; offset < pageCustomerIds.length; offset += 100) {
      const batch = pageCustomerIds.slice(offset, offset + 100);
      const placeholders = batch.map(() => "?").join(",");
      const liveRows = await db.prepare(`WITH active_sessions AS (
        SELECT customer_id,router_id,session_id,ROW_NUMBER() OVER(PARTITION BY customer_id ORDER BY last_seen_at DESC,started_at DESC) AS active_rank
        FROM network_pppoe_sessions WHERE status='active' AND ended_at IS NULL AND customer_id IN (${placeholders})
      ), ranked_samples AS (
        SELECT u.customer_id,u.download_bytes_total,u.upload_bytes_total,u.sampled_at,
          ROW_NUMBER() OVER(PARTITION BY u.customer_id ORDER BY u.sampled_at DESC,u.id DESC) AS sample_rank
        FROM network_pppoe_usage_samples u JOIN active_sessions a
          ON a.customer_id=u.customer_id AND a.router_id=u.router_id AND a.session_id=u.session_id AND a.active_rank=1
      )
      SELECT latest.customer_id,latest.sampled_at,
        CASE WHEN previous.sampled_at IS NOT NULL AND (julianday(latest.sampled_at)-julianday(previous.sampled_at))*86400.0 BETWEEN 1 AND 180
          THEN MAX(0,latest.download_bytes_total-previous.download_bytes_total)*8.0/((julianday(latest.sampled_at)-julianday(previous.sampled_at))*86400.0) END AS download_bps,
        CASE WHEN previous.sampled_at IS NOT NULL AND (julianday(latest.sampled_at)-julianday(previous.sampled_at))*86400.0 BETWEEN 1 AND 180
          THEN MAX(0,latest.upload_bytes_total-previous.upload_bytes_total)*8.0/((julianday(latest.sampled_at)-julianday(previous.sampled_at))*86400.0) END AS upload_bps,
        CASE WHEN previous.sampled_at IS NOT NULL
          AND (julianday(latest.sampled_at)-julianday(previous.sampled_at))*86400.0 BETWEEN 1 AND 180
          AND datetime(latest.sampled_at)>=datetime('now','-180 seconds') THEN 1 ELSE 0 END AS is_fresh
      FROM ranked_samples latest LEFT JOIN ranked_samples previous
        ON previous.customer_id=latest.customer_id AND previous.sample_rank=2
      WHERE latest.sample_rank=1`).bind(...batch).all<any>();
      for (const row of liveRows.results || []) liveTrafficByCustomer.set(Number(row.customer_id), row);
      const durationRows = await db.prepare(`SELECT c.id AS customer_id,
        (SELECT MAX(0,CAST((julianday('now')-julianday(s.started_at))*86400 AS INTEGER))
          FROM network_pppoe_sessions s WHERE s.customer_id=c.id AND s.status='active' AND s.ended_at IS NULL
          ORDER BY s.last_seen_at DESC,s.started_at DESC LIMIT 1) AS online_seconds,
        CASE WHEN ccs.offline_since IS NOT NULL
          THEN MAX(0,CAST((julianday('now')-julianday(ccs.offline_since))*86400 AS INTEGER)) END AS offline_seconds
        FROM customers c LEFT JOIN customer_connection_state ccs ON ccs.customer_id=c.id
        WHERE c.id IN (${placeholders})`).bind(...batch).all<any>();
      for (const row of durationRows.results || []) {
        const live = liveTrafficByCustomer.get(Number(row.customer_id)) || {};
        live.online_seconds = row.online_seconds;
        live.offline_seconds = row.offline_seconds;
        liveTrafficByCustomer.set(Number(row.customer_id), live);
      }
    }
  } catch {
    // Keep the directory usable when accounting telemetry is unavailable.
  }
  const data = customerRows.map((row: any) => ({ ...row, live_traffic: liveTrafficByCustomer.get(Number(row.id)) || null }));
  const [activeCount, dueCount, newCount, presence] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n FROM customers c WHERE c.archived_at IS NULL AND c.status = 'active'" + scopeSql).bind(...scopeArgs).first<any>(),
    db.prepare(`SELECT COUNT(DISTINCT c.id) AS n
      FROM customers c
      JOIN invoices i ON i.customer_id = c.id
      WHERE c.archived_at IS NULL
        AND i.archived_at IS NULL
        AND i.status IN ('unpaid','partial','overdue')
        AND MAX(i.amount - COALESCE((
          SELECT SUM(COALESCE(py.amount, 0) + COALESCE(py.discount_amount, 0))
          FROM payments py
          WHERE py.invoice_id = i.id
            AND lower(py.payment_status) = 'completed'
        ), 0), 0) > 0 ${scopeSql}`).bind(...scopeArgs).first<any>(),
    db.prepare("SELECT COUNT(*) AS n FROM customers c WHERE c.archived_at IS NULL AND date(c.created_at) >= date('now', 'start of month')" + scopeSql).bind(...scopeArgs).first<any>(),
    getCustomerPresenceCounts(db, session)
  ]);
  const canNotify = Boolean(session && hasPermission(session,"billing.create_invoice"));
  const canPay = Boolean(session && hasPermission(session,"payments.create"));
  const smsConfig = canNotify ? await getSmsConfig(db) : null;
  const integrationEnv = env as Env & { RESEND_API_KEY?: string; INVOICE_FROM_EMAIL?: string };
  // Geography options have no independent Branch/POP owner. For scoped staff,
  // expose only options actually referenced by a visible customer. Never let a
  // filter menu disclose the company-wide customer/router/assignment inventory.
  const boxScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c WHERE c.box_id=b.id AND ${STAFF_CUSTOMER_SCOPE_SQL})`;
  const zoneScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c
    JOIN config_options b ON b.id=c.box_id AND b.category='box'
    JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone'
    WHERE sz.parent_id=z.id AND ${STAFF_CUSTOMER_SCOPE_SQL})`;
  const subZoneScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c
    JOIN config_options b ON b.id=c.box_id AND b.category='box'
    WHERE b.parent_id=sz.id AND ${STAFF_CUSTOMER_SCOPE_SQL})`;
  const packageScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c WHERE c.package_id=p.id AND ${STAFF_CUSTOMER_SCOPE_SQL})`;
  const [staffRows, boxRows, zoneRows, subZoneRows, packageRows, serverRows, protocolRows, profileRows, clientTypeRows, connectionRows, billingRows] = await Promise.all([
    db.prepare(adminScope ? "SELECT id,name FROM staff WHERE is_active=1 ORDER BY name" : `SELECT s.id,s.name FROM staff s WHERE s.is_active=1 AND EXISTS(
      SELECT 1 FROM staff_branch_scopes viewer JOIN staff_branch_scopes member
        ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id)
      WHERE viewer.staff_id=? AND member.staff_id=s.id
    ) ORDER BY s.name`).bind(...scopeArgs).all<any>(),
    db.prepare("SELECT b.id,b.name,sz.name sub_zone_name,z.name zone_name,sz.id sub_zone_id,z.id zone_id FROM config_options b JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' AND sz.status='active' JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' AND z.status='active' WHERE b.category='box' AND b.status='active'" + boxScope + " ORDER BY z.name,sz.name,b.name").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT z.id,z.name FROM config_options z WHERE z.category='zone' AND z.status='active'" + zoneScope + " ORDER BY z.name").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT sz.id,sz.name,sz.parent_id FROM config_options sz WHERE sz.category='sub-zone' AND sz.status='active'" + subZoneScope + " ORDER BY sz.name").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT p.id,p.name,p.speed_mbps,p.price FROM packages p WHERE p.is_active=1" + packageScope + " ORDER BY p.name").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT DISTINCT c.server_name AS value FROM customers c WHERE c.archived_at IS NULL AND trim(COALESCE(c.server_name,''))<>''" + scopeSql + " ORDER BY value").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT DISTINCT c.protocol_type AS value FROM customers c WHERE c.archived_at IS NULL AND trim(COALESCE(c.protocol_type,''))<>''" + scopeSql + " ORDER BY value").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT DISTINCT c.mikrotik_profile AS value FROM customers c WHERE c.archived_at IS NULL AND trim(COALESCE(c.mikrotik_profile,''))<>''" + scopeSql + " ORDER BY value").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT DISTINCT c.client_type AS value FROM customers c WHERE c.archived_at IS NULL AND trim(COALESCE(c.client_type,''))<>''" + scopeSql + " ORDER BY value").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT DISTINCT c.connection_type AS value FROM customers c WHERE c.archived_at IS NULL AND trim(COALESCE(c.connection_type,''))<>''" + scopeSql + " ORDER BY value").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT v.value, COALESCE(c.name,upper(substr(v.value,1,1))||substr(v.value,2)) AS label FROM (SELECT 'left' AS value UNION ALL SELECT 'free' UNION ALL SELECT 'personal' UNION ALL SELECT 'inactive' UNION ALL SELECT 'active') v LEFT JOIN config_options c ON c.id=(SELECT id FROM config_options WHERE category='billing-status' AND lower(coalesce(code,name))=v.value ORDER BY id LIMIT 1)").all<any>(),
  ]);

  return {
    data,
    listView: await listForStaff(db,session,"clients",data,layout),
    filterPayments,filterInternet,
    search,
    status,
    page: pagination.page,
    total: pagination.total,
    totalPages: Math.max(1, pagination.totalPages),
    pageSize: pagination.pageSize,
    limit: limitParam === "all" ? "all" : String(pagination.pageSize),
    sort, direction, filters,
    filterOptions: {
      staff: staffRows.results || [], boxes: boxRows.results || [], zones: zoneRows.results || [],
      subZones: subZoneRows.results || [], packages: packageRows.results || [],
      servers: serverRows.results || [], protocols: protocolRows.results || [], profiles: profileRows.results || [],
      clientTypes: clientTypeRows.results || [], connectionTypes: connectionRows.results || [], billingStatuses: billingRows.results || [],
    },
    stats: { active: Number(activeCount?.n || 0), due: Number(dueCount?.n || 0), newThisMonth: Number(newCount?.n || 0), presence },
    canBulk: Boolean(session && hasPermission(session,"customers.update")),
    canSync: Boolean(session && hasPermission(session,"network.mikrotik.manage")),
    canNotify,
    canPay,
    canBillingView: Boolean(session && hasPermission(session,"billing.view")),
    smsConfigured: Boolean(smsConfig?.apiUrl),
    emailConfigured: Boolean(integrationEnv.RESEND_API_KEY?.trim() && integrationEnv.INVOICE_FROM_EMAIL?.trim()),
    staff: staffRows.results || [], boxes: boxRows.results || [],
  };
}

export default function CustomersPage() {
    const { t, language } = useUiLanguage();
  const localizedKnownStatus = (value: unknown) => {
    const raw = String(value ?? "").trim();
    const key = raw.toLowerCase();
    const labels: Record<string,string> = { active:"Active", inactive:"Inactive", left:"Left", blocked:"Blocked", online:"Online", offline:"Offline", unknown:"Unknown", pending:"Pending", paid:"Paid", unpaid:"Unpaid", overdue:"Overdue", partial:"Partially Paid", completed:"Completed", failed:"Failed", disabled:"Disabled", enabled:"Enabled", expired:"Expired", cancelled:"Cancelled" };
    return labels[key] ? t(labels[key]) : raw || t("Unknown");
  };
const { listView, data, search, status, page, total, totalPages, stats, canBulk, canSync, canNotify, canPay, canBillingView, filterPayments, filterInternet, smsConfigured, emailConfigured, staff, boxes, pageSize, limit, sort, direction, filters, filterOptions } =
    useLoaderData<typeof loader>();
  const navigate=useNavigate();
  const revalidator = useRevalidator();
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") revalidator.revalidate();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [revalidator]);
  const canSelect = canBulk || canSync || canNotify || canBillingView;
  const [selected, setSelected] = useState<number[]>([]);
  const [bulkOpen,setBulkOpen]=useState(false);
  const [bulkAction, setBulkAction] = useState("set-status");
  const [bulkValue, setBulkValue] = useState("inactive");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [statusSyncBusy, setStatusSyncBusy] = useState(false);
  const [bulkMessage, setBulkMessage] = useState("");
  const [bulkDistrict, setBulkDistrict] = useState("");
  const [bulkUpazila, setBulkUpazila] = useState("");
  const pageIds = data.map((customer: any) => Number(customer.id));
  const pageSelectableIds = pageIds.slice(0, 100);
  const allSelected = pageSelectableIds.length > 0 && pageSelectableIds.every((id: number) => selected.includes(id));
  const toggleCustomerSelection = (id: number, checked: boolean) => {
    if (!checked) {
      setSelected((current) => current.filter((selectedId) => selectedId !== id));
      setBulkMessage("");
      return;
    }
    if (selected.includes(id)) return;
    if (selected.length >= 100) {
      setBulkMessage(t("Bulk actions and status sync are limited to 100 clients at a time."));
      return;
    }
    setBulkMessage("");
    setSelected((current) => current.length < 100 ? [...new Set([...current, id])] : current);
  };
  const togglePageSelection = (checked: boolean) => {
    if (!checked) {
      setSelected((current) => current.filter((id) => !pageIds.includes(id)));
      setBulkMessage("");
      return;
    }
    const candidates = pageSelectableIds.filter((id) => !selected.includes(id));
    const additions = candidates.slice(0, Math.max(0, 100 - selected.length));
    setSelected((current) => [...new Set([...current, ...additions])].slice(0, 100));
    setBulkMessage(additions.length < candidates.length ? t("Selection limited to 100 clients at a time.") : "");
  };
  const runBulk = async () => {
    if (!selected.length || selected.length > 100) { setBulkMessage(t("Select between 1 and 100 clients.")); return; }
    const payload: Record<string, unknown> = { action: bulkAction, ids: selected };
    if (bulkAction === "set-status") payload.status = bulkValue;
    if (bulkAction === "set-box") payload.boxId = Number(bulkValue);
    if (bulkAction === "assign-employee") payload.staffId = Number(bulkValue);
    if (bulkAction === "extend-expiry") payload.days = Number(bulkValue);
    if (bulkAction === "set-profile") payload.profile = bulkValue;
    if (bulkAction === "set-package") payload.packageId = Number(bulkValue);
    if (bulkAction === "set-vip") payload.vip = bulkValue === "true";
    if (bulkAction === "set-district" || bulkAction === "set-thana") {
      payload.action = "set-location";
      payload.field = bulkAction === "set-district" ? "district" : "upazila";
      payload.value = bulkAction === "set-district" ? bulkDistrict.trim() : bulkUpazila.trim();
    }
    setBulkBusy(true); setBulkMessage("");
    try {
      const response = await fetch("/api/customers/bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const result = await response.json() as {message?:string;updated?:number};
      if (!response.ok) throw new Error(result.message || t("Bulk update failed"));
      setBulkMessage(t("{count} client records updated and audited.").replace("{count}",String(result.updated))); setSelected([]); window.location.reload();
    } catch (error) { setBulkMessage(error instanceof Error ? error.message : t("Bulk update failed")); }
    finally { setBulkBusy(false); }
  };

  const money = (value: number | string) =>
    "৳" + Number(value || 0).toLocaleString("en-BD");
  const formatTrafficRate = (value: unknown) => {
    const bps = Number(value);
    if (!Number.isFinite(bps) || bps < 0) return "—";
    const units = ["bps", "Kbps", "Mbps", "Gbps"];
    let rate = bps, unit = 0;
    while (rate >= 1000 && unit < units.length - 1) { rate /= 1000; unit++; }
    return `${rate.toFixed(unit === 0 ? 0 : 2)} ${units[unit]}`;
  };
  const formatStatusDuration = (value: unknown) => {
    const seconds = Math.max(0, Math.floor(Number(value) || 0));
    const days = Math.floor(seconds / 86400), hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (days) return `${days}d ${hours}h`;
    if (hours) return `${hours}h ${minutes}m`;
    if (minutes) return `${minutes}m ${seconds % 60}s`;
    return `${seconds}s`;
  };

  const directoryParams = (number: number) => {
    const params = new URLSearchParams();
    params.set("page", String(number));
    params.set("limit", limit);
    if (search) params.set("q", search);
    if (status) params.set("status", status);
    if (sort !== "default") params.set("sort", sort);
    if (sort !== "default") params.set("dir", direction);
    const entries: Array<[string,string]> = [
      ["server",filters.server],["protocol",filters.protocol],["profile",filters.profile],
      ["zone",filters.zone],["sub_zone",filters.subZone],["box",filters.box],["package",filters.packageId],
      ["client_type",filters.clientType],["connection_type",filters.connectionType],["billing_status",filters.billingStatus],
      ["connection_status",filters.connectionStatus],["assigned_to",filters.assignedTo],["expire_from",filters.expireFrom],["expire_to",filters.expireTo],
      ["payment_status",filters.paymentStatus],["internet_state",filters.internetState],
    ];
    for (const [key,value] of entries) if (value) params.set(key,value);
    return params;
  };
  const pageUrl = (number: number) => `/customers?${directoryParams(number).toString()}`;
  function filterUrl(changes:Record<string,string>){
    const query=directoryParams(1);
    for(const [key,value] of Object.entries(changes)){
      if(value)query.set(key,value);else query.delete(key);
    }
    return "/customers?"+query.toString();
  }
  const pageWindowStart = Math.max(1, Math.min(page - 2, totalPages - 4));
  const pageWindowEnd = Math.min(totalPages, pageWindowStart + 4);
  const sortUrl = (key: string) => {
    const params = directoryParams(1);
    params.set("sort",key);
    params.set("dir",sort===key&&direction==="asc"?"desc":"asc");
    return `/customers?${params.toString()}`;
  };
  const downloadCsv = () => {
    const headers = ["Customer Code","PPPoE Username","Client Name","Mobile","Zone","Sub Zone","Box","Client Type","Connection Type","Registered Address","Package","Speed Mbps","MikroTik Profile","Device MAC / Serial","Expire Date","Monthly Bill","Received","VAT","Due","Advance","Payment Date","Server","MikroTik Status","Last Seen","Billing Status","Client Status"].map(t);
    const rows = (data as any[]).map((c:any) => [c.client_code,c.username,c.name,c.mobile_number||c.phone,c.zone_name,c.sub_zone_name,c.box_name,c.client_type,c.connection_type,c.present_address||c.address,c.package_name,c.speed_mbps,c.mikrotik_profile,c.device_serial,c.expire_date,c.monthly_bill,c.received,t("Not tracked"),c.due,c.advance,c.last_payment,c.server_name,c.connection_status,c.last_online_at,c.billing_status,c.status]);
    const csv = "\uFEFF" + [headers,...rows].map((row:any[]) => row.map(value => `"${String(value??"").replaceAll('"','""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
    const anchor = document.createElement("a"); anchor.href=url; anchor.download=`clients-page-${page}.csv`; anchor.click(); URL.revokeObjectURL(url);
  };
  const downloadExcel = () => {
    const headers = ["Customer Code","PPPoE Username","Client Name","Mobile","Zone","Sub Zone","Box","Client Type","Connection Type","Registered Address","Package","Speed Mbps","MikroTik Profile","Device MAC / Serial","Expire Date","Monthly Bill","Received","VAT","Due","Advance","Payment Date","Server","MikroTik Status","Last Seen","Billing Status","Client Status"].map(t);
    const rows = (data as any[]).map((c:any) => [c.client_code,c.username,c.name,c.mobile_number||c.phone,c.zone_name,c.sub_zone_name,c.box_name,c.client_type,c.connection_type,c.present_address||c.address,c.package_name,c.speed_mbps,c.mikrotik_profile,c.device_serial,c.expire_date,c.monthly_bill,c.received,t("Not tracked"),c.due,c.advance,c.last_payment,c.server_name,c.connection_status,c.last_online_at,c.billing_status,c.status]);
    const escape = (value:unknown) => String(value??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\"/g,"&quot;");
    const row = (values:unknown[]) => "<Row>"+values.map(value=>"<Cell><Data ss:Type=\"String\">"+escape(value)+"</Data></Cell>").join("")+"</Row>";
    const workbook = '<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Clients"><Table>'+row(headers)+rows.map(row).join("")+'</Table></Worksheet></Workbook>';
    const url = URL.createObjectURL(new Blob(["\uFEFF"+workbook],{type:"application/vnd.ms-excel;charset=utf-8"}));
    const anchor = document.createElement("a"); anchor.href=url; anchor.download=`clients-page-${page}.xls`; anchor.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  const downloadInvoices = () => {
    if (!selected.length || !canBillingView) return;
    window.open("/billing/invoices/print?customer_ids="+selected.slice(0,100).join(","),"_blank","noopener,noreferrer");
  };
  const notifySelected = async (channel:"sms"|"email") => {
    if (!selected.length || !canNotify || bulkBusy) return;
    const label = channel === "sms" ? "SMS" : "Email";
    if (!window.confirm(t("Queue a {channel} notice for the latest unpaid or partially paid invoices of {count} selected clients? This will not create an invoice or payment.").replace("{channel}",label).replace("{count}",String(selected.length)))) return;
    setBulkBusy(true);
    try {
      const response = await fetch("/api/billing-notifications",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ids:selected,channel})});
      const result = await response.json() as {success?:boolean;message?:string;error?:string;queued?:number;already_queued?:number;already_sent?:number;no_invoice?:number;no_contact?:number;failed?:number};
      if (!response.ok || !result.success) throw new Error(result.error||result.message||t("{channel} request failed").replace("{channel}",label));
      window.alert(`${result.message||t("Notification request processed.")}\n${t("Queued")}: ${result.queued||0} · ${t("Already queued")}: ${result.already_queued||0} · ${t("Already sent")}: ${result.already_sent||0} · ${t("No due invoice")}: ${result.no_invoice||0} · ${t("Missing contact")}: ${result.no_contact||0}${result.failed?" · "+t("Failed")+": "+result.failed:""}`);
      revalidator.revalidate();
    } catch (error) { window.alert(error instanceof Error?error.message:t("{channel} request failed").replace("{channel}",label)); }
    finally { setBulkBusy(false); }
  };
  const downloadInvoicesDisabled = !selected.length || !canBillingView;
  const syncSelected = async () => {
    if (!selected.length || !canSync || statusSyncBusy) return;
    if (!window.confirm(t("Read and sync live PPPoE status for {count} selected customers from their assigned MikroTik routers? Router configuration will not change.").replace("{count}",String(selected.length)))) return;
    setStatusSyncBusy(true);
    try {
      const response = await fetch("/api/mikrotik/sync-selected-clients",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ids:selected})});
      const result = await response.json() as {success?:boolean;error?:string;message?:string;synced?:number;online?:number;offline?:number;unmapped?:number;failed_routers?:number};
      if (!response.ok || !result.success) throw new Error(result.error||result.message||t("MikroTik status sync failed"));
      window.alert(`${result.message||`${result.synced||0} ${t("client status(es) synced")}`}\n${t("Online")}: ${result.online||0} · ${t("Offline")}: ${result.offline||0} · ${t("Unmapped")}: ${result.unmapped||0}`);
      setSelected([]); window.location.reload();
    } catch (error) { window.alert(error instanceof Error?error.message:t("MikroTik status sync failed")); }
    finally { setStatusSyncBusy(false); }
  };

  return (
    <div className="customers-page">
      <style>{`
        .customers-page { width:100%; color:#1e293b; }
        .customer-header {
          display:flex; justify-content:space-between;
          align-items:center; gap:15px; flex-wrap:wrap;
          margin-bottom:24px;
        }
        .customer-header h1 { font-size:25px; margin-bottom:5px; }
        .customer-muted { color:#64748b; font-size:13px; }
        .customer-btn {
          display:inline-block; padding:11px 17px;
          background:#941b81; color:white; border-radius:8px;
          font-weight:600; font-size:14px;
        }
        .customer-card {
          background:white; border-radius:12px;
          padding:20px; border:1px solid #e2e8f0;
          margin-bottom:18px;
        }
        .customer-search {
          display:flex; gap:10px; flex-wrap:wrap;
        }
        .customer-search input {
          flex:1; min-width:180px; padding:11px 13px;
          border:1px solid #cbd5e1; border-radius:8px;
          font-size:14px;
        }
        .customer-search select { padding:11px 12px; border:1px solid #cbd5e1; border-radius:8px; background:#fff; font-size:14px; }        .customer-search button {
          border:0; background:#1e293b; color:white;
          border-radius:8px; padding:11px 20px;
          cursor:pointer;
        }
        .customer-table-wrap { overflow-x:auto; width:100%; } .customer-mobile-list{display:none}.customer-mobile-item{border:1px solid #e2e8f0;border-radius:10px;padding:12px;margin-top:10px;background:#fff}.customer-mobile-head{display:flex;justify-content:space-between;gap:10px;margin-bottom:8px}.customer-mobile-code{font-weight:800;color:#1e3a5f;font-size:14px}.customer-mobile-name{font-weight:700;color:#941b81;font-size:14px}.customer-mobile-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;margin-top:10px}.customer-mobile-grid small{display:block;color:#64748b;font-size:11px;margin-bottom:3px}.customer-mobile-item{font-size:14px}.customer-mobile-grid small{font-size:13px;font-weight:650}.customer-mobile-grid strong{font-size:14px;line-height:1.5}.customer-mobile-code,.customer-mobile-name{font-size:16px}.customer-mobile-actions a{font-size:14px;min-height:44px;display:inline-flex;align-items:center}.customer-mobile-grid strong{font-size:14px;overflow-wrap:anywhere}.customer-mobile-actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:12px;padding-top:10px;border-top:1px solid #edf1f5}.customer-mobile-actions a{color:#941b81;font-size:12px;font-weight:700}.customer-mobile-menu{flex:0 0 auto}.customer-mobile-menu[open]{flex-basis:100%}.customer-mobile-menu summary{list-style:none;cursor:pointer;min-height:44px;display:inline-flex;align-items:center;color:#941b81;font-size:12px;font-weight:800}.customer-mobile-menu summary::-webkit-details-marker{display:none}
        .customer-table {
          width:100%; border-collapse:collapse;
          min-width:750px; font-size:13px;
        }
        .customer-table th {
          text-align:left; background:#f8fafc;
          padding:13px 12px; color:#475569;
          border-bottom:1px solid #e2e8f0;
        }
        .customer-table td {
          padding:13px 12px; border-bottom:1px solid #f1f5f9;
        }
        .customer-table tr:hover { background:#f8fafc; }
        .customer-status {
          display:inline-block; padding:4px 9px;
          border-radius:20px; font-size:12px;
          background:#e2e8f0; color:#475569;
        }
        .customer-status.active {
          background:#dcfce7; color:#166534;
        }
        .customer-pagination {
          display:flex; justify-content:space-between;
          align-items:center; gap:12px; flex-wrap:wrap;
          margin-top:18px;
        }
        .customer-pages { display:flex; gap:7px; }
        .customer-pages a {
          padding:8px 12px; border:1px solid #cbd5e1;
          border-radius:7px; font-size:13px;
        }
        .customer-pages a.current {
          background:#941b81; color:white;
          border-color:#941b81;
        }
        .customer-pages a.disabled {
          opacity:.4; pointer-events:none;
        }

        /* JupiterBD customer workspace — calm brand palette */
        .customers-page{--jb-purple:#941b81;--jb-purple-dark:#64105f;--jb-cyan:#079ed0;--jb-ink:#30243a;--jb-muted:#716779;--jb-line:#e7e0eb;--jb-soft:#f7f5f8;color:var(--jb-ink)}
        .customers-page .customer-header h1{font-size:24px;font-weight:800;color:var(--jb-purple-dark);letter-spacing:-.3px}
        .customers-page .customer-muted{color:var(--jb-muted)}
        .customers-page .customer-btn{background:var(--jb-purple);border-radius:9px;box-shadow:0 3px 10px #64105f1a}
        .customers-page .customer-btn:hover{background:var(--jb-purple-dark)}
        .customers-page .customer-card{border:1px solid var(--jb-line);border-radius:14px;padding:18px;background:#fff;box-shadow:0 4px 16px #32102f08}
        .customers-page .customer-search input,.customers-page .customer-search select{border:1px solid #ddd4e3;border-radius:9px;background:#fff;color:var(--jb-ink);min-height:42px}
        .customers-page .customer-search input:focus,.customers-page .customer-search select:focus{outline:2px solid #079ed033;border-color:var(--jb-cyan)}
        .customers-page .customer-search button{background:var(--jb-purple);border-radius:9px;font-weight:700}
        .customers-page .customer-table{min-width:980px;border-collapse:separate;border-spacing:0;font-size:12.5px}
        .customers-page .customer-table th{background:#f5f0f6;color:#5d3158;padding:13px 11px;font-weight:750;border-bottom:1px solid var(--jb-line);white-space:nowrap}
        .customers-page .customer-table th:first-child{border-radius:8px 0 0 0}
        .customers-page .customer-table th:last-child{border-radius:0 8px 0 0}
        .customers-page .customer-table td{padding:13px 11px;border-bottom:1px solid #f0ebf2;color:#392f40;vertical-align:middle}
        .customers-page .customer-table tr:hover td{background:#fbf8fc}
        .customers-page .customer-table td a:not(.bill-receive-button){color:var(--jb-purple)!important}
        .customers-page .customer-status{background:#f1edf3;color:#65566b;border:1px solid #e7e0eb;font-weight:650}
        .customers-page .customer-status.active{background:#e8f8f6;color:#087e70;border-color:#c9eee8}
        .customers-page .customer-pages a{border:1px solid var(--jb-line);border-radius:8px;color:var(--jb-purple);font-weight:650}
        .customers-page .customer-pages a.current{background:var(--jb-purple);border-color:var(--jb-purple);color:#fff}
        .customers-page .customer-mobile-item{border-color:var(--jb-line);border-radius:12px;box-shadow:0 3px 12px #32102f08}
        .customers-page .customer-mobile-name{color:var(--jb-purple)!important}
        @media(max-width:600px){.customers-page .customer-card{padding:13px}.customers-page .customer-header h1{font-size:21px}}

        /* JupiterBD customer directory — navy/cyan workspace */
        .customers-page{--jb-purple:#8d278f;--jb-purple-dark:#65216f;--jb-cyan:#079bd3;--jb-ink:#173448;--jb-muted:#687d8b;--jb-line:#dce6ed;--jb-soft:#f3f7fa;color:var(--jb-ink)}
        .customers-page .customer-header{margin-bottom:18px}
        .customers-page .customer-header h1{color:#12344a;font-size:25px;font-weight:850;letter-spacing:-.45px}
        .customers-page .customer-muted{color:#687d8b}
        .customers-page .customer-btn{background:#079bd3;border-radius:10px;box-shadow:0 4px 12px #079bd326}
        .customers-page .customer-btn:hover{background:#087eae}
        .customers-page .customer-card{border:1px solid #dce6ed;border-radius:14px;padding:18px;background:#fff;box-shadow:0 5px 18px #12344a0a}
        .customers-page .customer-search input,.customers-page .customer-search select{border:1px solid #d4e0e7;border-radius:9px;background:#fff;color:#173448;min-height:43px}
        .customers-page .customer-search input:focus,.customers-page .customer-search select:focus{outline:3px solid #079bd31c;border-color:#079bd3}
        .customers-page .customer-search button{background:#12344a;border-radius:9px;font-weight:750}
        .customers-page .customer-table{min-width:980px;border-collapse:separate;border-spacing:0;font-size:12.5px}
        .customers-page .customer-table th{background:#edf5f9;color:#31566a;padding:13px 11px;font-weight:750;border-bottom:1px solid #dce6ed;white-space:nowrap}
        .customers-page .customer-table th:first-child{border-radius:8px 0 0 0}
        .customers-page .customer-table th:last-child{border-radius:0 8px 0 0}
        .customers-page .customer-table td{padding:13px 11px;border-bottom:1px solid #edf2f5;color:#263f50;vertical-align:middle}
        .customers-page .customer-table tr:hover td{background:#f5fafc}
        .customers-page .customer-table td a:not(.bill-receive-button){color:#087eae!important;font-weight:700}
        .customers-page .customer-status{background:#edf2f5;color:#5a6d79;border:1px solid #dce6ed;font-weight:650}
        .customers-page .customer-status.active{background:#e8f8f6;color:#087e70;border-color:#c9eee8}
        .customers-page .customer-pages a{border:1px solid #dce6ed;border-radius:8px;color:#087eae;font-weight:650}
        .customers-page .customer-pages a.current{background:#12344a;border-color:#12344a;color:#fff}
        .customers-page .customer-mobile-item{border-color:#dce6ed;border-radius:12px;box-shadow:0 3px 12px #12344a0a}
        .customers-page .customer-mobile-name{color:#087eae!important}
        .customers-page .customer-mobile-actions a{color:#087eae}
        /* Legacy billing visual reference: pill actions, strong navy headings and clear cell boundaries. */
        .customers-page .customer-table { border-collapse:collapse; }
        .customers-page .customer-table th { background:#21445e; color:#fff; border:1px solid #426078; font-size:13px; font-weight:800; padding:13px 12px; }
        .customers-page .customer-table td { border:1px solid #e3eaf0; padding:13px 12px; font-size:14px; line-height:1.45; }
        .customers-page .customer-table td a { font-size:14px; }
        .customers-page .customer-btn,.customers-page .customer-search button { border-radius:999px; background:#21445e; font-weight:800; min-height:43px; box-shadow:0 3px 7px #132d4220; }
        .customers-page .customer-mobile-actions a { border-radius:999px; box-shadow:0 2px 5px #12344a12; }
        .customers-page .customer-mobile-grid > div { border:1px solid #dce7ee; }
        .customers-page .customer-mobile-item { border:1px solid #cbdde8; }
        /* Compact billing-style customer rows on phones and tablets. */
        @media screen and (max-width:1024px), screen and (max-device-width:760px) {
          .customers-page .customer-table-wrap { display:none !important; }
          .customers-page .customer-mobile-list { display:block !important; }
          .customers-page .customer-mobile-item { padding:10px 12px !important; margin-top:7px !important; border-radius:9px !important; box-shadow:none !important; }
          .customers-page .customer-mobile-head { margin-bottom:3px !important; align-items:center; }
          .customers-page .customer-mobile-code { font-size:12px !important; margin-bottom:0 !important; }
          .customers-page .customer-mobile-name { font-size:15px !important; line-height:1.2 !important; }
          .customers-page .customer-mobile-item > .customer-muted { font-size:11px !important; }
          .customers-page .customer-mobile-grid { grid-template-columns:repeat(3,minmax(0,1fr)) !important; gap:5px !important; margin-top:7px !important; }
          .customers-page .customer-mobile-grid > div { padding:6px 7px !important; border-radius:5px !important; background:#f7fafc !important; }
          .customers-page .customer-mobile-grid small { font-size:10px !important; font-weight:650 !important; margin-bottom:1px !important; }
          .customers-page .customer-mobile-grid strong { font-size:12px !important; line-height:1.3 !important; }
          .customers-page .customer-mobile-actions { display:flex !important; flex-wrap:wrap !important; gap:5px !important; margin-top:7px !important; padding-top:7px !important; }
          .customers-page .customer-mobile-actions a { min-height:30px !important; padding:5px 9px !important; font-size:11px !important; border-radius:7px !important; flex:1 1 auto; box-shadow:none !important; }
          .customers-page .customer-status { font-size:11px !important; padding:3px 7px !important; }
          .customers-page .customer-card { padding:10px !important; margin-bottom:10px !important; }
        }
        @media screen and (max-width:380px), screen and (max-device-width:380px) {
          .customers-page .customer-mobile-grid { grid-template-columns:repeat(2,minmax(0,1fr)) !important; }
        }
        /* Requested legacy Billing List layout: dense, horizontally scrollable table on phones. */
        @media screen and (max-width:1024px), screen and (max-device-width:760px) {
          .customers-page .customer-mobile-list { display:none !important; }
          .customers-page .customer-table-wrap { display:block !important; overflow-x:auto !important; overflow-y:hidden; max-width:100%; -webkit-overflow-scrolling:touch; scrollbar-width:thin; }
          .customers-page .customer-table { min-width:1180px !important; width:max-content !important; border-collapse:collapse !important; font-size:13px !important; }
          .customers-page .customer-table th { background:#21445e !important; color:#fff !important; font-size:12px !important; padding:10px 9px !important; border:1px solid #49677b !important; }
          .customers-page .customer-table td { font-size:13px !important; line-height:1.4 !important; padding:10px 9px !important; border:1px solid #e1e8ee !important; }
          .customers-page .customer-table td a { font-size:13px !important; }
          .customers-page .customer-table td .customer-muted { font-size:11px !important; }
          .customers-page .customer-card { min-width:0; }
        }
        /* Mobile-first directory: readable cards even when a phone browser uses a wide CSS viewport. */
        @media(max-width:1024px) {
          .customers-page { width:100%; min-width:0; }
          .customers-page .customer-table-wrap { display:none !important; }
          .customers-page .customer-mobile-list { display:block !important; }
          .customers-page .customer-card { padding:14px; border-radius:15px; }
          .customers-page .customer-mobile-item { padding:16px; border-radius:15px; margin-top:13px; border:1px solid #d4e5ed; box-shadow:0 5px 18px #12344a0b; }
          .customers-page .customer-mobile-head { align-items:flex-start; gap:12px; }
          .customers-page .customer-mobile-code { font-size:15px; letter-spacing:.1px; margin-bottom:5px; }
          .customers-page .customer-mobile-name { font-size:19px; line-height:1.35; display:inline-block; }
          .customers-page .customer-mobile-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; }
          .customers-page .customer-mobile-grid > div { padding:11px; border-radius:10px; background:#f3f8fb; min-width:0; }
          .customers-page .customer-mobile-grid small { font-size:13px; font-weight:700; color:#506b7b; margin-bottom:5px; }
          .customers-page .customer-mobile-grid strong { font-size:16px; line-height:1.4; color:#183b51; overflow-wrap:anywhere; }
          .customers-page .customer-mobile-actions { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:9px; margin-top:14px; }
          .customers-page .customer-mobile-actions a { display:flex; align-items:center; justify-content:center; text-align:center; min-height:46px; padding:10px 8px; border-radius:9px; font-size:14px; font-weight:800; background:#eaf5fa; color:#086c97; text-decoration:none; }
          .customers-page .customer-mobile-actions a:first-child { background:#123e59; color:white !important; }
          .customers-page .customer-mobile-actions a:nth-child(2) { background:#dff5f1; color:#087769 !important; }
          .customers-page .customer-status { font-size:13px; padding:6px 10px; white-space:nowrap; }
          .customers-page .customer-search { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:9px; }
          .customers-page .customer-search input { grid-column:1/-1; width:100%; min-width:0; font-size:15px; }
          .customers-page .customer-search select { min-width:0; width:100%; font-size:14px; }
          .customers-page .customer-search button { min-height:45px; font-size:14px; }
          .customers-page .customer-header h1 { font-size:23px; }
        }
        @media(max-width:380px) {
          .customers-page .customer-mobile-grid { grid-template-columns:1fr; }
          .customers-page .customer-mobile-actions { grid-template-columns:1fr; }
        }
        @media(max-width:600px) {
          .customer-card { padding:13px; }
          .customer-header h1 { font-size:21px; }
          .customer-table-wrap { display:none; }
          .customer-mobile-list { display:block; }
          .customer-mobile-grid { grid-template-columns:repeat(2,minmax(0,1fr)); }
          .customer-pagination { align-items:flex-start; }
        }
        /* Final mobile override: legacy billing's ONE CLIENT = ONE TABLE ROW. */
        @media screen and (max-width:1024px), screen and (max-device-width:760px) {
          .customers-page .customer-mobile-list { display:none !important; }
          .customers-page .customer-table-wrap { display:block !important; width:100% !important; max-width:100% !important; overflow-x:auto !important; -webkit-overflow-scrolling:touch; }
          .customers-page .customer-table { display:table !important; min-width:1120px !important; width:1120px !important; table-layout:auto; border-collapse:collapse !important; }
          .customers-page .customer-table th { background:#21445e !important; color:white !important; padding:7px 8px !important; font-size:12px !important; border:1px solid #49677b !important; }
          .customers-page .customer-table td { padding:6px 8px !important; font-size:12px !important; line-height:1.3 !important; border:1px solid #e1e8ee !important; }
          .customers-page .customer-table td a { font-size:12px !important; }
          .customers-page .customer-table .customer-muted { font-size:10px !important; }
          .customers-page .customer-table td details summary { font-size:16px !important; }
        }
      `}</style>

      <div className="customer-header">
        <div>
          <h1>{t("👥 Customers")}</h1>
          <div className="customer-muted">
            {t("Customer Management System")}
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <ListActions list="clients" mode="page" view={listView} selected={selected.length} commands={{
            excel:<button onClick={downloadExcel}/>,csv:<button onClick={downloadCsv}/>,print:<button onClick={()=>window.print()}/>,
            refresh:<button disabled={revalidator.state!=="idle"} onClick={()=>revalidator.revalidate()}/>,
            download:canBillingView&&<button disabled={downloadInvoicesDisabled} onClick={downloadInvoices}/>,
            sync:canSync&&<button disabled={!selected.length||statusSyncBusy} onClick={()=>void syncSelected()}/>,
            sms:canNotify&&<button disabled={!selected.length||!smsConfigured||bulkBusy} onClick={()=>void notifySelected("sms")}/>,
            email:canNotify&&<button disabled={!selected.length||!emailConfigured||bulkBusy} onClick={()=>void notifySelected("email")}/>,
            ...Object.fromEntries(Object.keys(bulkActions).map(key=>["bulk-"+key,canBulk&&<button disabled={!selected.length} onClick={()=>{
              setBulkAction(key);setBulkValue(key==="set-status"?"inactive":key==="set-vip"?"true":"");setBulkOpen(true);
            }}/>])),
            clear:<button disabled={!selected.length} onClick={()=>{setSelected([]);setBulkMessage("");setBulkOpen(false);}}/>
          }}/>
        </div>
      </div>

      <details className="list-overview"><summary>{t("Customer Summary")}</summary>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,185px),1fr))",gap:12,marginBottom:16}}>
        <div style={{background:"linear-gradient(135deg,#eff6ff,#ffffff)",color:"#1d4ed8",padding:15,borderRadius:14,border:"1px solid #bfdbfe",borderLeft:"4px solid #3b82f6",boxShadow:"0 4px 14px rgba(30,64,175,.07)"}}><small>{t("Running Clients")}</small><div style={{fontSize:19,fontWeight:700}}>{stats.active.toLocaleString("en-BD")}</div></div>
        <Link to="/customers?connection_status=online" style={{textDecoration:"none",background:"linear-gradient(135deg,#ecfdf5,#ffffff)",color:"#166534",padding:15,borderRadius:14,border:"1px solid #a7f3d0",borderLeft:"4px solid #10b981",boxShadow:"0 4px 14px rgba(16,185,129,.07)"}}><small>{t("Online Clients")}</small><div style={{fontSize:19,fontWeight:700}}>{stats.presence.available?stats.presence.online.toLocaleString("en-BD"):"—"}</div><small>● {t("Verified within 5 min")}</small></Link>
        <Link to="/customers?connection_status=offline" style={{textDecoration:"none",background:"linear-gradient(135deg,#fff1f2,#ffffff)",color:"#be123c",padding:15,borderRadius:14,border:"1px solid #fecdd3",borderLeft:"4px solid #f43f5e",boxShadow:"0 4px 14px rgba(244,63,94,.07)"}}><small>{t("Offline Clients")}</small><div style={{fontSize:19,fontWeight:700}}>{stats.presence.available?stats.presence.offline.toLocaleString("en-BD"):"—"}</div><small>● {t("Verified within 5 min")}</small></Link>
        <Link to="/customers?connection_status=unknown" style={{textDecoration:"none",background:"linear-gradient(135deg,#f8fafc,#ffffff)",color:"#475569",padding:15,borderRadius:14,border:"1px solid #cbd5e1",borderLeft:"4px solid #94a3b8"}}><small>{t("Unknown / Stale Clients")}</small><div style={{fontSize:19,fontWeight:700}}>{stats.presence.available?stats.presence.unknown.toLocaleString("en-BD"):"—"}</div><small>{t("Unverified or stale")}</small></Link>
        <div style={{background:"linear-gradient(135deg,#faf5ff,#ffffff)",color:"#7e22ce",padding:15,borderRadius:14,border:"1px solid #e9d5ff",borderLeft:"4px solid #a855f7"}}><small>{t("Clients With Due")}</small><div style={{fontSize:19,fontWeight:700}}>{stats.due.toLocaleString("en-BD")}</div></div>
        <div style={{background:"linear-gradient(135deg,#ecfeff,#ffffff)",color:"#0e7490",padding:15,borderRadius:14,border:"1px solid #a5f3fc",borderLeft:"4px solid #06b6d4"}}><small>{t("New This Month")}</small><div style={{fontSize:19,fontWeight:700}}>{stats.newThisMonth.toLocaleString("en-BD")}</div></div>
      </div>
      <p style={{fontSize:11,color:"#64748b",margin:"0 0 14px"}}>{t("Online / Offline counts use fresh verified PPPoE state from the last 5 minutes. Missing or stale observations are counted separately, never assumed Offline.")}</p>
      </details>
      <nav className="client-quick-filters" aria-label={t("Quick client filters")}>
        <label>{t("Area")} <select value={filters.zone} aria-label={t("Area")} onChange={e=>navigate(filterUrl({zone:e.target.value,sub_zone:"",box:""}))}>
          <option value="">{t("All areas")}</option>{filterOptions.zones.map((z:any)=><option key={z.id} value={z.id}>{z.name}</option>)}
        </select></label>
        {filterInternet && <div role="group" aria-label={t("Internet ON/OFF")}>
          {["on","off"].map(state=><Link key={state} data-menu-key={"client-internet-"+state} aria-pressed={filters.internetState===state} title={t("Router-confirmed Internet setting")} to={filterUrl({internet_state:filters.internetState===state?"":state})}>{t(state==="on"?"Internet ON":"Internet OFF")}</Link>)}
        </div>}
        {filterPayments && <div role="group" aria-label={t("Payment Status")}>
          {["paid","partial","unpaid"].map(state=><Link key={state} data-menu-key={"client-payment-"+state} aria-pressed={filters.paymentStatus===state} to={filterUrl({payment_status:filters.paymentStatus===state?"":state})}>{t(state==="paid"?"Paid":state==="partial"?"Partially paid":"Unpaid")}</Link>)}
        </div>}
        {([
          {label:"All",params:{}},
          {label:"Online",params:{connection_status:"online"}},
          {label:"Offline",params:{connection_status:"offline"}},
          {label:"Disabled",params:{status:"blocked"}},
          {label:"Expiring Soon",params:{expire_from:new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()),expire_to:new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(Date.now()+7*86400000))}}
        ] as const).map(item=>{
          const current=directoryParams(1);
          ["page","connection_status","status","expire_from","expire_to"].forEach(key=>current.delete(key));
          if(item.label==="All"){current.delete("payment_status");current.delete("internet_state");}
          Object.entries(item.params).forEach(([key,value])=>current.set(key,value));
          const active=item.label==="All"?!status&&!filters.connectionStatus&&!filters.expireFrom&&!filters.expireTo&&!filters.paymentStatus&&!filters.internetState:item.label==="Online"?filters.connectionStatus==="online":item.label==="Offline"?filters.connectionStatus==="offline":item.label==="Disabled"?status==="blocked":!!filters.expireFrom&&!!filters.expireTo;
          return <Link key={item.label} to={`/customers?${current.toString()}`} aria-current={active?"page":undefined} style={{padding:"9px 14px",borderRadius:999,border:active?"1px solid #0f5c89":"1px solid #d5e2eb",background:active?"#e6f4fb":"#fff",color:"#21465e",fontSize:12,fontWeight:700,textDecoration:"none"}}>{t(item.label)}</Link>;
        })}
      </nav>
      <div className="customer-card">
        <Form id="client-list-filters" method="get" action="/customers" style={{display:"grid",gap:12}}>
          <details className="list-filters">
            <summary style={{cursor:"pointer",color:"#21465e",fontWeight:700,fontSize:13}}>{t("Advanced Filters")}</summary>
            <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10,marginTop:12}}>
              <label style={filterLabel}>{t("Customer Status")}
            <select name="status" defaultValue={status} aria-label={t("Filter customer status")}><option value="">{t("All client statuses")}</option><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option><option value="left">{t("Left")}</option><option value="blocked">{t("Blocked")}</option><option value="deactivated">{t("Deactivated")}</option><option value="waiver">{t("Waiver")}</option></select>
              </label>
              <label style={filterLabel}>{t("Server")}<select name="server" defaultValue={filters.server} style={filterControl}><option value="">{t("All Servers")}</option>{filterOptions.servers.map((x:any)=><option key={x.value} value={x.value}>{x.label||x.value}</option>)}</select></label>
              <label style={filterLabel}>{t("Protocol Type")}<select name="protocol" defaultValue={filters.protocol} style={filterControl}><option value="">{t("All Protocols")}</option>{filterOptions.protocols.map((x:any)=><option key={x.value} value={x.value}>{x.value}</option>)}</select></label>
              <label style={filterLabel}>{t("Profile")}<select name="profile" defaultValue={filters.profile} style={filterControl}><option value="">{t("All Profiles")}</option>{filterOptions.profiles.map((x:any)=><option key={x.value} value={x.value}>{x.value}</option>)}</select></label>
              <label style={filterLabel}>{t("Sub Zone")}<select name="sub_zone" defaultValue={filters.subZone} style={filterControl}><option value="">{t("All Sub Zones")}</option>{filterOptions.subZones.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
              <label style={filterLabel}>{t("Box")}<select name="box" defaultValue={filters.box} style={filterControl}><option value="">{t("All Boxes")}</option>{filterOptions.boxes.map((x:any)=><option key={x.id} value={x.id}>{x.zone_name} / {x.sub_zone_name} / {x.name}</option>)}</select></label>
              <label style={filterLabel}>{t("Package")}<select name="package" defaultValue={filters.packageId} style={filterControl}><option value="">{t("All Packages")}</option>{filterOptions.packages.map((x:any)=><option key={x.id} value={x.id}>{x.name} · {x.speed_mbps} Mbps</option>)}</select></label>
              <label style={filterLabel}>{t("Client Type")}<select name="client_type" defaultValue={filters.clientType} style={filterControl}><option value="">{t("All Client Types")}</option>{filterOptions.clientTypes.map((x:any)=><option key={x.value} value={x.value}>{x.value}</option>)}</select></label>
              <label style={filterLabel}>{t("Connection Type")}<select name="connection_type" defaultValue={filters.connectionType} style={filterControl}><option value="">{t("All Connection Types")}</option>{filterOptions.connectionTypes.map((x:any)=><option key={x.value} value={x.value}>{x.value}</option>)}</select></label>
              <label style={filterLabel}>{t("Billing Status")}<select name="billing_status" defaultValue={filters.billingStatus} style={filterControl}><option value="">{t("All Billing Statuses")}</option>{filterOptions.billingStatuses.map((x:any)=><option key={x.value} value={x.value}>{x.value}</option>)}</select></label>
              <label style={filterLabel}>{t("MikroTik Status")}<select name="connection_status" defaultValue={filters.connectionStatus} style={filterControl}><option value="">{t("All Live Statuses")}</option><option value="online">{t("Online")}</option><option value="offline">{t("Offline")}</option><option value="unknown">{t("Unknown / stale")}</option></select></label>
              <label style={filterLabel}>{t("Assigned To")}<select name="assigned_to" defaultValue={filters.assignedTo} style={filterControl}><option value="">{t("All Staff")}</option>{filterOptions.staff.map((x:any)=><option key={x.id} value={x.name}>{x.name}</option>)}</select></label>
              <label style={filterLabel}>{t("Expire Date From")}<input type="date" name="expire_from" defaultValue={filters.expireFrom} style={filterControl}/></label>
              <label style={filterLabel}>{t("Expire Date To")}<input type="date" name="expire_to" defaultValue={filters.expireTo} style={filterControl}/></label>
            </div>
            <div className="list-tools"><button type="submit">{t("Apply Filters")}</button><Link to="/customers">{t("Clear")}</Link></div>
          </details>
          <input type="hidden" name="page" value="1"/>
          {filters.zone&&<input type="hidden" name="zone" value={filters.zone}/>}
          {filters.paymentStatus&&<input type="hidden" name="payment_status" value={filters.paymentStatus}/>}
          {filters.internetState&&<input type="hidden" name="internet_state" value={filters.internetState}/>}
          {sort!=="default"&&<input type="hidden" name="sort" value={sort}/>}<input type="hidden" name="dir" value={direction}/>
        </Form>
      </div>

      {canBulk && selected.length>0 && bulkOpen && listView.items.some(i=>i.id==="bulk-"+bulkAction) && <section className="customer-card list-selected"><h2>{t(listView.items.find(i=>i.id==="bulk-"+bulkAction)?.label||"Bulk Client Operations")}</h2><div className="list-tools">
        {bulkAction === "set-status" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option></select>}
        {bulkAction === "set-box" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="">{t("Choose Box")}</option>{boxes.map((b:any)=><option key={b.id} value={b.id}>{b.zone_name} / {b.sub_zone_name} / {b.name}</option>)}</select>}
        {bulkAction === "set-district" && <input value={bulkDistrict} onChange={e=>setBulkDistrict(e.target.value)} maxLength={120} placeholder={t("District")} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}/>}
        {bulkAction === "set-thana" && <input value={bulkUpazila} onChange={e=>setBulkUpazila(e.target.value)} maxLength={120} placeholder={t("Upazila / Thana")} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}/>}
        {bulkAction === "assign-employee" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="">{t("Choose employee")}</option>{staff.map((s:any)=><option key={s.id} value={s.id}>{s.name}</option>)}</select>}
        {bulkAction === "set-package" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="">{t("Choose package")}</option>{filterOptions.packages.map((p:any)=><option key={p.id} value={p.id}>{p.name} · {p.speed_mbps} Mbps · ৳{p.price}</option>)}</select>}
        {bulkAction === "set-profile" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="">{t("Choose profile")}</option><option value="Home">{t("Home")}</option><option value="Corporate">{t("Corporate")}</option><option value="SME">{t("SME")}</option><option value="Reseller">{t("Reseller")}</option></select>}
        {bulkAction === "set-vip" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="true">{t("Mark VIP")}</option><option value="false">{t("Remove VIP")}</option></select>}
        {bulkAction === "extend-expiry" && <label>{t("Days")} <input type="number" min="1" max="365" value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{width:80,padding:9,border:"1px solid #cbd5e1",borderRadius:8}}/></label>}
        <button type="button" disabled={bulkBusy || selected.length===0 || selected.length>100 || (bulkAction!=="extend-expiry" && !["set-district","set-thana"].includes(bulkAction) && !bulkValue) || (bulkAction==="set-district"&&!bulkDistrict.trim()) || (bulkAction==="set-thana"&&!bulkUpazila.trim())} onClick={()=>void runBulk()} className="customer-btn">{bulkBusy?t("Updating…"):t("Apply to selected")}</button>
        </div></section>}
      {bulkMessage&&<p role="status" className="customer-muted">{bulkMessage}</p>}

      <div className="customer-card">
        <div className="customer-header">
          <div>
            <strong>{status ? `${localizedKnownStatus(status)} ${t("Clients")}` : t("Customer List")}</strong>
            <div className="customer-muted">
              {t("{count} customers found").replace("{count}",String(total))}
            </div>
          </div>
          <div className="customer-muted">
            {t("Page {page} of {totalPages}").replace("{page}",String(page)).replace("{totalPages}",String(totalPages))}
          </div>
        </div>

        <div className="client-list-toolbar">
            <label style={{display:"flex",alignItems:"center",gap:7,fontSize:12,color:"#526777"}}>{t("Show entries")}<select form="client-list-filters" name="limit" defaultValue={limit} aria-label={t("Show client entries")} onChange={e=>e.currentTarget.form?.requestSubmit()} style={{padding:10,border:"1px solid #d4e0e7",borderRadius:9,background:"white"}}>{[10,25,50,100,250,500,1000].map(n=><option key={n} value={n}>{n}</option>)}<option value="all">{t("All")}</option></select></label>
          <ListColumns list="clients" view={listView}/>
          <div className="list-search">
            <input form="client-list-filters" aria-label={t("Search")} type="search" name="q" defaultValue={search} placeholder={t("Search code, name, mobile, PPPoE, package, address, server...")} />
            <button type="submit" form="client-list-filters">{t("Search")}</button>
          </div>
        </div>
        <p id="customer-table-scroll-hint" className="customer-scroll-hint">
          {language === "bn" ? "সব কলাম ও Action দেখতে টেবিলটি ডানে-বামে সরান।" : "Swipe sideways to see all columns and actions."}
        </p>
        <div className="customer-table-wrap" tabIndex={0} role="region" aria-label={t("Customer List")} aria-describedby="customer-table-scroll-hint">
          <table id="customer-list-table" className="customer-table">
            <thead>
              <tr>
                {canSelect && <th><input type="checkbox" aria-label={t("Select up to 100 clients on this page")} title={t("Selection is limited to 100 clients at a time")} checked={allSelected} onChange={e=>togglePageSelection(e.target.checked)}/></th>}
                <ListCells list="clients" view={listView}>
                <th><Link to={sortUrl("code")}>{t("Customer Code")} ↕</Link></th>
                <th><Link to={sortUrl("username")}>{t("ID / PPPoE Username")} ↕</Link></th>
                <th>{t("Customer Name")}</th>
                <th>{t("Mobile Number")}</th>
                <th><Link to={sortUrl("zone")}>{t("Zone / Sub Zone / Box")} ↕</Link></th>
                <th>{t("Client Type")}</th>
                <th>{t("Connection Type")}</th>
                <th>{t("Registered Address")}</th>
                <th>{t("Package / Speed")}</th>
                <th>{t("MikroTik Profile")}</th>
                <th>{t("Device MAC / Serial")}</th>
                <th><Link to={sortUrl("expire")}>{t("Expire Date")} ↕</Link></th>
                <th>{t("Monthly Bill")}</th>
                <th>{t("Received")}</th>
                <th title={t("VAT is not tracked in the customer ledger")}>{t("VAT")}</th>
                <th><Link to={sortUrl("due")}>{t("Due")} ↕</Link></th>
                <th>{t("Advance")}</th>
                <th>{t("Payment Date")}</th>
                <th>{t("Server")}</th>
                <th>{t("M.Status / Last Seen")}</th>
                <th>C.Status</th><th>R.Days</th>
                <th>{t("B.Status")}</th>
                <th>{t("Internet ON/OFF")}</th>
                <th>{t("Action")}</th>
                </ListCells>
              </tr>
            </thead>

            <tbody>
              {data.length > 0 ? (
                data.map((customer: any) => (
                  <tr key={customer.id}>
                    {canSelect && <td><input type="checkbox" aria-label={`Select ${customer.name}`} checked={selected.includes(Number(customer.id))} disabled={!selected.includes(Number(customer.id))&&selected.length>=100} onChange={e=>toggleCustomerSelection(Number(customer.id),e.target.checked)}/></td>}
                    <ListCells list="clients" view={listView} row={customer}>
                    <td style={{fontWeight:700,color:"#1e3a5f"}}>{customer.client_code || "—"}</td>
                    <td>{customer.username || "—"}<div title={customer.live_traffic?.is_fresh ? `${t("Live traffic")} · ${t("sampled")} ${customer.live_traffic.sampled_at}` : t("Waiting for fresh samples from this active PPPoE session")} style={{marginTop:4,fontSize:11,fontWeight:700,color:customer.connection_status==="online"&&customer.live_traffic?.is_fresh?"#166534":"#64748b",whiteSpace:"nowrap"}}>↓ {customer.connection_status==="online"&&customer.live_traffic?.is_fresh ? formatTrafficRate(customer.live_traffic.download_bps) : "—"} · ↑ {customer.connection_status==="online"&&customer.live_traffic?.is_fresh ? formatTrafficRate(customer.live_traffic.upload_bps) : "—"}{customer.connection_status==="online"&&customer.live_traffic?.is_fresh ? "" : " · "+t("no fresh sample")}</div>{customer.connection_status==="online"&&customer.live_traffic?.online_seconds!=null&&<div className="customer-muted" style={{fontSize:11,marginTop:2}}>{t("Online for")} {formatStatusDuration(customer.live_traffic.online_seconds)}</div>}{customer.connection_status==="offline"&&customer.live_traffic?.offline_seconds!=null&&<div className="customer-muted" style={{fontSize:11,marginTop:2}}>{t("Offline for")} {formatStatusDuration(customer.live_traffic.offline_seconds)}</div>}</td>
                    <td><Link to={`/customers/${customer.id}`} style={{color:"#941b81",fontWeight:700}}>{customer.name}</Link><div className="customer-muted">{customer.email || t("No email")}</div></td>
                    <td>{customer.mobile_number || customer.phone || "—"}</td>
                    <td>{[customer.zone_name,customer.sub_zone_name,customer.box_name].filter(Boolean).join(" / ") || t("Not assigned")}</td>
                    <td>{customer.client_type || "—"}</td>
                    <td>{customer.connection_type || "—"}</td>
                    <td style={{minWidth:180,maxWidth:260,whiteSpace:"normal"}}>{customer.present_address || customer.address || "—"}</td>
                    <td>
                      {customer.package_name || t("No package")}
                      {customer.speed_mbps
                        ? ` (${customer.speed_mbps} Mbps)`
                        : ""}
                    </td>
                    <td>{customer.mikrotik_profile || "—"}</td>
                    <td>{customer.device_serial || "—"}</td>
                    <td>{customer.expire_date || "—"}</td>
                    <td>{money(customer.monthly_bill)}</td>
                    <td>{money(customer.received)}</td>
                    <td title={t("VAT is not tracked in the customer ledger")}>—</td>
                    <td><span className={"customer-status "+(Number(customer.due)>0?"":"active")}>{money(customer.due)}</span></td>
                    <td>{money(customer.advance)}</td>
                    <td>{customer.last_payment || "—"}</td>
                    <td>{customer.server_name || "—"}</td>
                    <td>{localizedKnownStatus(customer.connection_status||"unknown")} <ConnectionDuration status={customer.observed_connection_status} since={customer.observed_connection_status==="online"?customer.online_since:customer.offline_since}/></td>
                    <td>{localizedKnownStatus(customer.connection_status || "unknown")}</td><td>{customerRemainingDays(customer.expire_date)}</td>
                    <td><span className="customer-status">{localizedKnownStatus(customer.billing_status || "pending")}</span></td>
                    <td><CustomerConnectionControl customerId={Number(customer.id)} observedStatus={customer.connection_status} allowed={canBulk&&canSync} lazy compact/></td>
                    <td><ListActions list="clients" mode="row" view={listView} row={customer} commands={{status:canBulk&&<CustomerStatusToggle id={Number(customer.id)} status={String(customer.status||"")} allowed={canBulk}/>}}/></td>
                    </ListCells>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={Math.max(1,listView.items.filter(i=>i.place==="column").length+Number(canSelect))} style={{ textAlign: "center", padding: 35 }}>
                    {t("No customers found.")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="customer-mobile-list">
          {data.length ? data.map((customer: any) => (
            <article className="customer-mobile-item" key={`mobile-${customer.id}`}>
              <div className="customer-mobile-head"><div><div className="customer-mobile-code">{customer.client_code || "—"}</div><Link className="customer-mobile-name" to={`/customers/${customer.id}`}>{customer.name}</Link></div><span className={"customer-status " + (customer.status === "active" ? "active" : "")}>{localizedKnownStatus(customer.status || "unknown")}</span></div>
              <div className="customer-muted">{t("PPPoE")}: {customer.username || "—"}</div>
              <div style={{marginTop:5,fontSize:12,fontWeight:700,color:customer.live_traffic?.is_fresh&&customer.connection_status==="online"?"#166534":"#64748b"}}>↓ {customer.connection_status==="online"&&customer.live_traffic?.is_fresh?formatTrafficRate(customer.live_traffic.download_bps):"—"} · ↑ {customer.connection_status==="online"&&customer.live_traffic?.is_fresh?formatTrafficRate(customer.live_traffic.upload_bps):"—"}{customer.connection_status==="online"&&customer.live_traffic?.online_seconds!=null?` · ${t("Online")} ${formatStatusDuration(customer.live_traffic.online_seconds)}`:customer.connection_status==="offline"&&customer.live_traffic?.offline_seconds!=null?` · ${t("Offline")} ${formatStatusDuration(customer.live_traffic.offline_seconds)}`:` · ${localizedKnownStatus(customer.connection_status||"unknown")}`}</div>
              <div className="customer-mobile-grid">
                <div><small>C.Status</small><strong>{localizedKnownStatus(customer.connection_status || "unknown")}</strong></div>
                <div><small>R.Days</small><strong>{customerRemainingDays(customer.expire_date)}</strong></div>
                <div><small>{t("Mobile")}</small><strong>{customer.mobile_number || customer.phone || "—"}</strong></div>
                <div><small>{t("Package")}</small><strong>{customer.package_name || t("No package")}</strong></div>
                <div><small>{t("Monthly Bill")}</small><strong>{money(customer.monthly_bill)}</strong></div>
                <div><small>{t("Balance Due")}</small><strong>{money(customer.balance)}</strong></div>
                <div><small>{t("Billing Status")}</small><strong>{localizedKnownStatus(customer.billing_status || "pending")}</strong></div>
                <div><small>{t("Zone / Sub Zone / Box")}</small><strong>{[customer.zone_name,customer.sub_zone_name,customer.box_name].filter(Boolean).join(" / ") || t("Not assigned")}</strong></div>
              </div>
              <div className="customer-mobile-actions"><ListActions list="clients" mode="row" view={listView} row={customer} commands={{status:canBulk&&<CustomerStatusToggle id={Number(customer.id)} status={String(customer.status||"")} allowed={canBulk}/>}}/></div>
            </article>
          )) : <div className="customer-muted" style={{padding:18,textAlign:"center"}}>{t("No customers found.")}</div>}
        </div>
        <div className="customer-pagination">
          <div className="customer-muted">
            {t("Showing {start} - {end} of {total} entries").replace("{start}",String(total===0?0:(page-1)*pageSize+1)).replace("{end}",String(Math.min(page*pageSize,total))).replace("{total}",String(total))}
          </div>

          <div className="customer-pages">
            <Link
              className={page <= 1 ? "disabled" : ""}
              to={pageUrl(Math.max(1,page - 1))}
            >
              {t("Previous")}
            </Link>
            {Array.from({length:pageWindowEnd-pageWindowStart+1},(_,index)=>pageWindowStart+index).map(number=><Link key={number} className={number===page?"current":""} to={pageUrl(number)}>{number}</Link>)}
            <Link
              className={page >= totalPages ? "disabled" : ""}
              to={pageUrl(Math.min(totalPages,page + 1))}
            >
              {t("Next")}
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}


import { CustomerStatusToggle } from "../components/customer-status-toggle";
import { CustomerConnectionControl } from "../components/customer-connection-control";
import { useUiLanguage } from "../lib/use-ui-language";

import { useState } from "react";
import { Form, Link, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getCustomersPaginated } from "../lib/db";
import { getStaffSession } from "../lib/auth.server";

const PAGE_SIZE = 20;

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const url = new URL(request.url);

  const search = url.searchParams.get("q") || "";
  const requestedStatus = (url.searchParams.get("status") || "").toLowerCase();
  const status = ["active", "inactive", "left", "blocked"].includes(requestedStatus) ? requestedStatus : "";
  const requestedPage = Math.max(
    1,
    Number(url.searchParams.get("page")) || 1
  );

  const result = await getCustomersPaginated(env.DB, search, requestedPage, PAGE_SIZE, status);
  const { data, pagination } = result;
  const [activeCount, dueCount, newCount] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS n FROM customers WHERE archived_at IS NULL AND status = 'active'").first<any>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM customers WHERE archived_at IS NULL AND COALESCE(balance, 0) > 0").first<any>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM customers WHERE archived_at IS NULL AND date(created_at) >= date('now', 'start of month')").first<any>()
  ]);
  const session = await getStaffSession(env, request);
  const [staffRows, boxRows] = session?.role === "admin" || session?.role === "super_admin" ? await Promise.all([
    env.DB.prepare("SELECT id,name FROM staff WHERE is_active=1 ORDER BY name").all<any>(),
    env.DB.prepare("SELECT b.id,b.name,sz.name sub_zone_name,z.name zone_name FROM config_options b JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' AND sz.status='active' JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' AND z.status='active' WHERE b.category='box' AND b.status='active' ORDER BY z.name,sz.name,b.name").all<any>()
  ]) : [{ results: [] }, { results: [] }];

  return {
    data,
    search,
    status,
    page: pagination.page,
    total: pagination.total,
    totalPages: Math.max(1, pagination.totalPages),
    pageSize: PAGE_SIZE,
    stats: { active: Number(activeCount?.n || 0), due: Number(dueCount?.n || 0), newThisMonth: Number(newCount?.n || 0) },
    canBulk: session?.role === "admin" || session?.role === "super_admin",
    staff: staffRows.results || [], boxes: boxRows.results || [],
  };
}

export default function CustomersPage() {
    const { t } = useUiLanguage();
const { data, search, status, page, total, totalPages, stats, canBulk, staff, boxes } =
    useLoaderData<typeof loader>();
  const [selected, setSelected] = useState<number[]>([]);
  const [bulkAction, setBulkAction] = useState("set-status");
  const [bulkValue, setBulkValue] = useState("inactive");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMessage, setBulkMessage] = useState("");
  const pageIds = data.map((customer: any) => Number(customer.id));
  const allSelected = pageIds.length > 0 && pageIds.every((id: number) => selected.includes(id));
  const runBulk = async () => {
    if (!selected.length || selected.length > 100) { setBulkMessage("Select between 1 and 100 clients."); return; }
    const payload: Record<string, unknown> = { action: bulkAction, ids: selected };
    if (bulkAction === "set-status") payload.status = bulkValue;
    if (bulkAction === "set-box") payload.boxId = Number(bulkValue);
    if (bulkAction === "assign-employee") payload.staffId = Number(bulkValue);
    if (bulkAction === "extend-expiry") payload.days = Number(bulkValue);
    setBulkBusy(true); setBulkMessage("");
    try {
      const response = await fetch("/api/customers/bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "Bulk update failed");
      setBulkMessage(`${result.updated} client records updated and audited.`); setSelected([]); window.location.reload();
    } catch (error) { setBulkMessage(error instanceof Error ? error.message : "Bulk update failed"); }
    finally { setBulkBusy(false); }
  };

  const money = (value: number | string) =>
    "৳" + Number(value || 0).toLocaleString("en-BD");

  const pageUrl = (number: number) =>
    `/customers?page=${number}&q=${encodeURIComponent(search)}&status=${encodeURIComponent(status)}`;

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
        .customer-table-wrap { overflow-x:auto; width:100%; } .customer-mobile-list{display:none}.customer-mobile-item{border:1px solid #e2e8f0;border-radius:10px;padding:12px;margin-top:10px;background:#fff}.customer-mobile-head{display:flex;justify-content:space-between;gap:10px;margin-bottom:8px}.customer-mobile-code{font-weight:800;color:#1e3a5f;font-size:14px}.customer-mobile-name{font-weight:700;color:#941b81;font-size:14px}.customer-mobile-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;margin-top:10px}.customer-mobile-grid small{display:block;color:#64748b;font-size:11px;margin-bottom:3px}.customer-mobile-item{font-size:14px}.customer-mobile-grid small{font-size:13px;font-weight:650}.customer-mobile-grid strong{font-size:14px;line-height:1.5}.customer-mobile-code,.customer-mobile-name{font-size:16px}.customer-mobile-actions a{font-size:14px;min-height:44px;display:inline-flex;align-items:center}.customer-mobile-grid strong{font-size:14px;overflow-wrap:anywhere}.customer-mobile-actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:12px;padding-top:10px;border-top:1px solid #edf1f5}.customer-mobile-actions a{color:#941b81;font-size:12px;font-weight:700}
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
        .customers-page .customer-table td a{color:var(--jb-purple)!important}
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
        .customers-page .customer-table td a{color:#087eae!important;font-weight:700}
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
          <h1>👥 Customers</h1>
          <div className="customer-muted">
            Customer Management System
          </div>
        </div>

        <Link className="customer-btn" to="/customers/new">
          + Add Customer
        </Link>
      </div>

      <div style={{display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))",gap:8,marginBottom:14}}>
        <div style={{background:"#e8f8fc",color:"#075b78",padding:12,borderRadius:10,border:"1px solid #ccecf5"}}><small>{t("Running Clients")}</small><div style={{fontSize:19,fontWeight:700}}>{stats.active.toLocaleString("en-BD")}</div></div>
        <div style={{background:"#f5edf5",color:"#74156d",padding:12,borderRadius:10,border:"1px solid #ead8e8"}}><small>{t("Clients With Due")}</small><div style={{fontSize:19,fontWeight:700}}>{stats.due.toLocaleString("en-BD")}</div></div>
        <div style={{background:"#f0f8fb",color:"#087eae",padding:12,borderRadius:10,border:"1px solid #d7edf5"}}><small>{t("New This Month")}</small><div style={{fontSize:19,fontWeight:700}}>{stats.newThisMonth.toLocaleString("en-BD")}</div></div>
      </div>
      <div className="customer-card">
        <Form method="get" action="/customers" className="customer-search">
          <input
            type="search"
            name="q"
            defaultValue={search}
            placeholder="Search any customer detail: code, name, mobile, PPPoE, package, zone..."
          />
          <select name="status" defaultValue={status} aria-label="Filter customer status">            <option value="">{t("All statuses")}</option><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option><option value="left">{t("Left")}</option><option value="blocked">{t("Blocked")}</option>          </select>          <button type="submit">{t("Search")}</button>
          {search && (
            <Link className="customer-btn" to="/customers">
              Clear
            </Link>
          )}
        </Form>
      </div>

      {canBulk && <div className="customer-card" style={{display:"flex",alignItems:"end",gap:9,flexWrap:"wrap"}}>
        <strong style={{alignSelf:"center"}}>Bulk client actions</strong>
        <span className="customer-muted">{selected.length} selected (max 100)</span>
        <select aria-label="Bulk action" value={bulkAction} onChange={e=>{setBulkAction(e.target.value);setBulkValue(e.target.value === "set-status" ? "inactive" : "");}} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}>
          <option value="set-status">Change status</option><option value="set-box">Change Box</option><option value="assign-employee">Assign employee</option><option value="extend-expiry">Extend expiry</option>
        </select>
        {bulkAction === "set-status" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="active">Active</option><option value="inactive">Inactive</option></select>}
        {bulkAction === "set-box" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="">Choose Box</option>{boxes.map((b:any)=><option key={b.id} value={b.id}>{b.zone_name} / {b.sub_zone_name} / {b.name}</option>)}</select>}
        {bulkAction === "assign-employee" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="">Choose employee</option>{staff.map((s:any)=><option key={s.id} value={s.id}>{s.name}</option>)}</select>}
        {bulkAction === "extend-expiry" && <label>Days <input type="number" min="1" max="365" value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{width:80,padding:9,border:"1px solid #cbd5e1",borderRadius:8}}/></label>}
        <button type="button" disabled={bulkBusy || selected.length===0 || selected.length>100 || (bulkAction!=="extend-expiry" && !bulkValue)} onClick={()=>void runBulk()} className="customer-btn">{bulkBusy?"Updating…":"Apply to selected"}</button>
        {selected.length>0&&<button type="button" onClick={()=>setSelected([])} className="customer-btn">Clear selection</button>}
        {bulkMessage&&<span role="status" className="customer-muted">{bulkMessage}</span>}
      </div>}

      <div className="customer-card">
        <div className="customer-header">
          <div>
            <strong>{status ? status.charAt(0).toUpperCase()+status.slice(1)+" Clients" : "Customer List"}</strong>
            <div className="customer-muted">
              {total} customers found
            </div>
          </div>
          <div className="customer-muted">
            Page {page} of {totalPages}
          </div>
        </div>

        <div className="customer-table-wrap">
          <table className="customer-table">
            <thead>
              <tr>
                {canBulk && <th><input type="checkbox" aria-label="Select all clients on this page" checked={allSelected} onChange={e=>setSelected(e.target.checked?[...new Set([...selected,...pageIds])]:selected.filter(id=>!pageIds.includes(id)))}/></th>}
                <th>{t("Customer Code")}</th>
                <th>{t("ID / PPPoE Username")}</th>
                <th>{t("Customer Name")}</th>
                <th>{t("Mobile Number")}</th>
                <th>{t("Zone / Sub Zone / Box")}</th>
                <th>{t("Package")}</th>
                <th>{t("Monthly Bill")}</th>
                <th>{t("Balance")}</th>
                <th>{t("Billing Status")}</th>
                <th>{t("Customer Status")}</th>
                <th>{t("Billing Details / On-Off")}</th>
                <th>{t("Action")}</th>
              </tr>
            </thead>

            <tbody>
              {data.length > 0 ? (
                data.map((customer: any) => (
                  <tr key={customer.id}>
                    {canBulk && <td><input type="checkbox" aria-label={`Select ${customer.name}`} checked={selected.includes(Number(customer.id))} onChange={e=>setSelected(prev=>e.target.checked?[...new Set([...prev,Number(customer.id)])]:prev.filter(id=>id!==Number(customer.id)))}/></td>}
                    <td style={{fontWeight:700,color:"#1e3a5f"}}>{customer.client_code || "—"}</td>
                    <td>{customer.username || "—"}<div className="customer-muted">Internal ID: #{customer.id}</div></td>
                    <td><Link to={`/customers/${customer.id}`} style={{color:"#941b81",fontWeight:700}}>{customer.name}</Link><div className="customer-muted">{customer.email || "No email"}</div></td>
                    <td>{customer.mobile_number || customer.phone || "—"}</td>
                    <td>{[customer.zone_name,customer.sub_zone_name,customer.box_name].filter(Boolean).join(" / ") || "Not assigned"}</td>
                    <td>
                      {customer.package_name || "No package"}
                      {customer.speed_mbps
                        ? ` (${customer.speed_mbps} Mbps)`
                        : ""}
                    </td>
                    <td>{money(customer.monthly_bill)}</td>
                    <td>{money(customer.balance)}</td>
                    <td><span className="customer-status">{customer.billing_status || "pending"}</span></td>
                    <td><span className={"customer-status " + (customer.status === "active" ? "active" : "")}>{customer.status || "Unknown"}</span> <CustomerStatusToggle id={Number(customer.id)} status={customer.status} allowed={canBulk}/> <CustomerConnectionControl customerId={Number(customer.id)}/></td>
                    <td><Link to={`/billing/list?q=${encodeURIComponent(customer.client_code || customer.username || customer.name || "")}`} style={{fontWeight:800,color:"#173d9c"}}>Billing / On-Off</Link></td>
                    <td><details><summary style={{cursor:"pointer",fontSize:18}}>⋮</summary><div style={{display:"grid",gap:6,minWidth:130}}><Link to={`/customers/${customer.id}`}>{t("View Profile")}</Link><Link to="/billing/list">{t("Billing List")}</Link><Link to="/billing">{t("Invoice Management")}</Link></div></details></td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={canBulk ? 13 : 12} style={{ textAlign: "center", padding: 35 }}>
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
              <div className="customer-mobile-head"><div><div className="customer-mobile-code">{customer.client_code || "—"}</div><Link className="customer-mobile-name" to={`/customers/${customer.id}`}>{customer.name}</Link></div><span className={"customer-status " + (customer.status === "active" ? "active" : "")}>{customer.status || "Unknown"}</span></div>
              <div className="customer-muted">PPPoE: {customer.username || "—"} · ID #{customer.id}</div>
              <div className="customer-mobile-grid">
                <div><small>{t("Mobile")}</small><strong>{customer.mobile_number || customer.phone || "—"}</strong></div>
                <div><small>{t("Package")}</small><strong>{customer.package_name || "No package"}</strong></div>
                <div><small>{t("Monthly Bill")}</small><strong>{money(customer.monthly_bill)}</strong></div>
                <div><small>{t("Balance Due")}</small><strong>{money(customer.balance)}</strong></div>
                <div><small>{t("Billing Status")}</small><strong>{customer.billing_status || "pending"}</strong></div>
                <div><small>{t("Zone / Sub Zone / Box")}</small><strong>{[customer.zone_name,customer.sub_zone_name,customer.box_name].filter(Boolean).join(" / ") || "Not assigned"}</strong></div>
              </div>
              <div className="customer-mobile-actions"><Link to={`/billing/list?q=${encodeURIComponent(customer.client_code || customer.username || customer.name || "")}`}>Billing Details / On-Off</Link><Link to={`/customers/${customer.id}`}>{t("View Profile")}</Link><Link to="/billing/list">{t("Billing List")}</Link><Link to="/billing">{t("Invoices")}</Link></div>
            </article>
          )) : <div className="customer-muted" style={{padding:18,textAlign:"center"}}>{t("No customers found.")}</div>}
        </div>
        <div className="customer-pagination">
          <div className="customer-muted">
            Showing {total === 0 ? 0 : (page - 1) * 20 + 1}
            {" - "}
            {Math.min(page * 20, total)} of {total}
          </div>

          <div className="customer-pages">
            <a
              className={page <= 1 ? "disabled" : ""}
              href={pageUrl(page - 1)}
            >
              {t("Previous")}
            </a>

            <a className="current">{page}</a>

            <a
              className={page >= totalPages ? "disabled" : ""}
              href={pageUrl(page + 1)}
            >
              {t("Next")}
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}

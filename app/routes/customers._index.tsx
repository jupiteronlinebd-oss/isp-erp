import { useUiLanguage } from "../lib/use-ui-language";

import { Form, Link, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getCustomersPaginated } from "../lib/db";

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

  return {
    data,
    search,
    status,
    page: pagination.page,
    total: pagination.total,
    totalPages: Math.max(1, pagination.totalPages),
    pageSize: PAGE_SIZE,
    stats: { active: Number(activeCount?.n || 0), due: Number(dueCount?.n || 0), newThisMonth: Number(newCount?.n || 0) },
  };
}

export default function CustomersPage() {
    const { t } = useUiLanguage();
const { data, search, status, page, total, totalPages, stats } =
    useLoaderData<typeof loader>();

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
          background:#2563eb; color:white; border-radius:8px;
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
        .customer-table-wrap { overflow-x:auto; width:100%; } .customer-mobile-list{display:none}.customer-mobile-item{border:1px solid #e2e8f0;border-radius:10px;padding:12px;margin-top:10px;background:#fff}.customer-mobile-head{display:flex;justify-content:space-between;gap:10px;margin-bottom:8px}.customer-mobile-code{font-weight:800;color:#1e3a5f;font-size:14px}.customer-mobile-name{font-weight:700;color:#1d4ed8;font-size:14px}.customer-mobile-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;margin-top:10px}.customer-mobile-grid small{display:block;color:#64748b;font-size:11px;margin-bottom:3px}.customer-mobile-grid strong{font-size:12px;overflow-wrap:anywhere}.customer-mobile-actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:12px;padding-top:10px;border-top:1px solid #edf1f5}.customer-mobile-actions a{color:#1d4ed8;font-size:12px;font-weight:700}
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
          background:#2563eb; color:white;
          border-color:#2563eb;
        }
        .customer-pages a.disabled {
          opacity:.4; pointer-events:none;
        }
        @media(max-width:600px) {
          .customer-card { padding:13px; }
          .customer-header h1 { font-size:21px; }
          .customer-table-wrap { display:none; }
          .customer-mobile-list { display:block; }
          .customer-mobile-grid { grid-template-columns:repeat(2,minmax(0,1fr)); }
          .customer-pagination { align-items:flex-start; }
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
        <div style={{background:"#16a6c7",color:"white",padding:12,borderRadius:8}}><small>{t("Running Clients")}</small><div style={{fontSize:19,fontWeight:700}}>{stats.active.toLocaleString("en-BD")}</div></div>
        <div style={{background:"#20a99f",color:"white",padding:12,borderRadius:8}}><small>{t("Clients With Due")}</small><div style={{fontSize:19,fontWeight:700}}>{stats.due.toLocaleString("en-BD")}</div></div>
        <div style={{background:"#8061ce",color:"white",padding:12,borderRadius:8}}><small>{t("New This Month")}</small><div style={{fontSize:19,fontWeight:700}}>{stats.newThisMonth.toLocaleString("en-BD")}</div></div>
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
                <th>{t("Action")}</th>
              </tr>
            </thead>

            <tbody>
              {data.length > 0 ? (
                data.map((customer: any) => (
                  <tr key={customer.id}>
                    <td style={{fontWeight:700,color:"#1e3a5f"}}>{customer.client_code || "—"}</td>
                    <td>{customer.username || "—"}<div className="customer-muted">Internal ID: #{customer.id}</div></td>
                    <td><Link to={`/customers/${customer.id}`} style={{color:"#1d4ed8",fontWeight:700}}>{customer.name}</Link><div className="customer-muted">{customer.email || "No email"}</div></td>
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
                    <td><span className={"customer-status " + (customer.status === "active" ? "active" : "")}>{customer.status || "Unknown"}</span></td>
                    <td><details><summary style={{cursor:"pointer",fontSize:18}}>⋮</summary><div style={{display:"grid",gap:6,minWidth:130}}><Link to={`/customers/${customer.id}`}>{t("View Profile")}</Link><Link to="/billing/list">{t("Billing List")}</Link><Link to="/billing">{t("Invoice Management")}</Link></div></details></td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={11} style={{ textAlign: "center", padding: 35 }}>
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
              <div className="customer-mobile-actions"><Link to={`/customers/${customer.id}`}>{t("View Profile")}</Link><Link to="/billing/list">{t("Billing List")}</Link><Link to="/billing">{t("Invoices")}</Link></div>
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

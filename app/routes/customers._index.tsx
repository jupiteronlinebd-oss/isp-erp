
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

  return {
    data,
    search,
    status,
    page: pagination.page,
    total: pagination.total,
    totalPages: Math.max(1, pagination.totalPages),
    pageSize: PAGE_SIZE,
  };
}

export default function CustomersPage() {
  const { data, search, status, page, total, totalPages } =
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
        .customer-search select { padding:11px 12px; border:1px solid #cbd5e1; border-radius:8px; background:#fff; font-size:14px; }\n        .customer-search button {
          border:0; background:#1e293b; color:white;
          border-radius:8px; padding:11px 20px;
          cursor:pointer;
        }
        .customer-table-wrap { overflow-x:auto; }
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

      <div className="customer-card">
        <Form method="get" action="/customers" className="customer-search">
          <input
            type="search"
            name="q"
            defaultValue={search}
            placeholder="Search any customer detail: code, name, mobile, PPPoE, package, zone..."
          />
          <select name="status" defaultValue={status} aria-label="Filter customer status">\n            <option value="">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option><option value="left">Left</option><option value="blocked">Blocked</option>\n          </select>\n          <button type="submit">Search</button>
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
                <th>ID</th>
                <th>Customer Name</th>
                <th>Phone</th>
                <th>Zone / Sub Zone / Box</th>
                <th>Package</th>
                <th>Monthly Bill</th>
                <th>Balance</th>
                <th>Status</th>
                <th>Profile</th>
              </tr>
            </thead>

            <tbody>
              {data.length > 0 ? (
                data.map((customer: any) => (
                  <tr key={customer.id}>
                    <td>#{customer.id}</td>
                    <td>
                      <Link to={`/customers/${customer.id}`} style={{color:"#1d4ed8",fontWeight:700}}>{customer.name}</Link>
                      <div className="customer-muted">
                        {customer.client_code ? `Code: ${customer.client_code}` : "No Customer Code"} · {customer.email || "No email"}
                      </div>
                    </td>
                    <td>{customer.phone}<div className="customer-muted">{customer.username ? `PPPoE: ${customer.username}` : "No PPPoE username"}</div></td>
                    <td>{[customer.zone_name,customer.sub_zone_name,customer.box_name].filter(Boolean).join(" / ") || "Not assigned"}</td>
                    <td>
                      {customer.package_name || "No package"}
                      {customer.speed_mbps
                        ? ` (${customer.speed_mbps} Mbps)`
                        : ""}
                    </td>
                    <td>{money(customer.monthly_bill)}</td>
                    <td>{money(customer.balance)}</td>
                    <td>
                      <span
                        className={
                          "customer-status " +
                          (customer.status === "active" ? "active" : "")
                        }
                      >
                        {customer.status || "Unknown"}
                      </span>
                    </td>
                    <td><Link to={`/customers/${customer.id}`} style={{color:"#2563eb",fontWeight:600}}>View Profile →</Link></td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={9} style={{ textAlign: "center", padding: 35 }}>
                    No customers found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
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
              Previous
            </a>

            <a className="current">{page}</a>

            <a
              className={page >= totalPages ? "disabled" : ""}
              href={pageUrl(page + 1)}
            >
              Next
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}

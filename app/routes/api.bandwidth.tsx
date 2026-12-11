import type { LoaderFunctionArgs } from "react-router";
import { getCustomerBandwidth } from "../lib/db";
import { getStaffSession, hasPermission } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { readCollectorUsage, type CollectorTelemetryEnv } from "../lib/collector-telemetry.server";

const noStore = { "Cache-Control": "private, no-store" };
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: noStore });

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as CollectorTelemetryEnv;
  const url = new URL(request.url);
  const customer = Number(url.searchParams.get("customer_id"));
  const days = Number(url.searchParams.get("days") ?? 30);
  if (!Number.isSafeInteger(customer) || customer <= 0) return reply({ success: false, error: "Valid customer_id required" }, 400);
  if (!env.COLLECTOR_TELEMETRY_MODE) return reply({ success: true, data: await getCustomerBandwidth(env.DB, customer, days) });

  const staff = await getStaffSession(env, request);
  if (!staff) return reply({ success: false, error: "Authentication required" }, 401);
  const admin = staff.role === "admin" || staff.role === "super_admin";
  if (!admin && !hasPermission(staff, "network.view")) return reply({ success: false, error: "Network view permission required" }, 403);
  const customerQuery = "SELECT c.id FROM customers c WHERE c.id=? AND c.archived_at IS NULL";
  const visible = admin ? await env.DB.prepare(customerQuery).bind(customer).first()
    : await env.DB.prepare(customerQuery + " AND " + STAFF_CUSTOMER_SCOPE_SQL).bind(customer, staff.staffId).first();
  if (!visible) return reply({ success: false, error: "Customer not found" }, 404);
  if (!Number.isInteger(days) || days < 1 || days > 90) return reply({ success: false, error: "Select 1 to 90 days" }, 400);
  const wantsCsv = url.searchParams.get("format") === "csv";
  if (wantsCsv && !admin && !hasPermission(staff, "network.graphs.export")) return reply({ success: false, error: "Graph export permission required" }, 403);
  try {
    const rows = await readCollectorUsage(env, customer, days);
    if (!wantsCsv) return reply({ success: true, data: rows });
    const csv = ["date,upload_bytes,download_bytes,total_bytes",
      ...rows.map(row => [row.date, row.upload_bytes, row.download_bytes, row.total_bytes].join(","))].join("\r\n");
    return new Response(csv, { headers: { ...noStore, "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="pppoe-usage.csv"' } });
  } catch {
    return reply({ success: false, error: "Collector usage unavailable" }, 503);
  }
}

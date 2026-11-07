import { createRequestHandler } from "react-router";
import { runAutoCleanup } from "../app/lib/cleanup";
import { runAutoSuspend } from "../app/lib/auto-suspend";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../app/lib/auth.server";

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

function securityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function requiredPermission(path: string, method: string): string | null {
  if (path === "/" || path === "/api/dashboard") return "dashboard.view";
  if (path === "/staff-permissions") return "roles.manage";
  if (path === "/payments/approvals" || path === "/api/payments/approvals") return "payments.approve";
  if (path === "/payments/transfers") return "payments.view";
  if (path === "/payments/reassignments") return "payments.transfer.request";
  if (path === "/payments/unmatched") return "payments.unmatched.assign";
  if (path === "/finance-controls") return "dashboard.view";
  if (path === "/api/payment-transfers" || path === "/api/payment-reassignments") return method === "GET" || method === "HEAD" ? "payments.view" : "payments.transfer.request";
  if (path === "/api/payment-reassignment-approvals") return "payments.transfer.approve";
  if (path === "/api/unmatched-payments") return method === "GET" || method === "HEAD" ? "payments.unmatched.view" : "payments.unmatched.assign";
  if (path === "/api/payment-transfers/approvals") return "payments.transfer.approve";
  if (path === "/api/finance-accounts") return method === "GET" || method === "HEAD" ? "payments.ledger.view" : "payments.accounts.manage";
  if (path === "/api/finance-ledger") return "payments.ledger.view";
  if (path === "/api/record-deletion-requests") return method === "GET" || method === "HEAD" ? "records.delete.request" : "records.delete.request";
  if (path === "/api/record-deletion-approvals") return "records.delete.approve";
  if (path.startsWith("/customers") || path === "/api/customers") {
    if (method === "DELETE") return "customers.delete";
    if (method !== "GET" && method !== "HEAD") {
      if (path === "/customers/new" || path === "/api/customers") return "customers.create";
      if (/^\/customers\/\d+\/edit$/.test(path)) return "customers.update";
      return null;
    }
    return "customers.view";
  }
  if (path.startsWith("/billing") || path === "/api/invoices") {
    if (method === "DELETE" || /\/(delete|cancel)(\/|$)/i.test(path)) return "billing.delete_invoice";
    if (method !== "GET" && method !== "HEAD") {
      if (path === "/api/invoices") return "billing.create_invoice";
      return "billing.update_invoice";
    }
    return "billing.view";
  }
  if (path === "/api/payments/approvals") return "payments.approve";
  if (path === "/api/payment-transfers/approvals") return "payments.transfer.approve";
  if (path === "/api/payment-transfers") return method === "GET" || method === "HEAD" ? "payments.view" : "payments.transfer.request";
  if (path === "/api/payments") {
    if (method === "GET" || method === "HEAD") return "payments.view";
    return "payments.create";
  }
  if (path === "/network" || path.startsWith("/network/") || path.startsWith("/api/network-") ||
      path.startsWith("/api/map-devices") || path.startsWith("/api/map-fiber") ||
      path.startsWith("/api/map-coverage") || path.startsWith("/api/map-customers") ||
      path.startsWith("/api/olt-")) return "network.view";
  if (path.startsWith("/configuration")) return "roles.manage";
  // Fail closed: routes without an explicit permission mapping remain administrator-only.
  return null;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const publicPaths = new Set(["/login", "/api/login", "/api/bootstrap-admin"]);
    const isPublicInvoice = url.pathname.startsWith("/invoice/view/");

    if (!publicPaths.has(url.pathname) && !isPublicInvoice) {
      const session = await getStaffSession(env as AuthEnv, request);
      if (!session) {
        if (url.pathname.startsWith("/api/")) {
          return securityHeaders(Response.json({ success: false, error: "Authentication required" }, { status: 401 }));
        }
        return securityHeaders(Response.redirect(new URL("/login", request.url), 302));
      }
      if (!["GET", "HEAD"].includes(request.method) && !isSameOrigin(request)) {
        return securityHeaders(Response.json({ success: false, error: "Cross-origin request blocked" }, { status: 403 }));
      }
      const permission = requiredPermission(url.pathname, request.method);
      if (permission && !hasPermission(session, permission)) {
        return securityHeaders(Response.json(
          { success: false, error: "You do not have permission to perform this action", required_permission: permission },
          { status: 403 }
        ));
      }
      if (!permission && session.role !== "admin" && session.role !== "super_admin") {
        return securityHeaders(Response.json({ success: false, error: "Administrator permission required" }, { status: 403 }));
      }
    }

    const response = await requestHandler(request, { cloudflare: { env, ctx } });
    return securityHeaders(response);
  },

  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    await Promise.all([runAutoCleanup(env.DB), runAutoSuspend(env.DB)]);
  },
} satisfies ExportedHandler<Env>;

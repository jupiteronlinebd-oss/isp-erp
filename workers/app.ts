import { createRequestHandler } from "react-router";
import { runAutoCleanup } from "../app/lib/cleanup";
import { runAutoSuspend } from "../app/lib/auto-suspend";
import { getAdminSession, isSameOrigin, type AuthEnv } from "../app/lib/auth.server";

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
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const publicPaths = new Set(["/login", "/api/login", "/api/bootstrap-admin"]);
    const isPublicInvoice = url.pathname.startsWith("/invoice/view/");

    if (!publicPaths.has(url.pathname) && !isPublicInvoice) {
      const session = await getAdminSession(env as AuthEnv, request);
      if (!session) {
        if (url.pathname.startsWith("/api/")) {
          return securityHeaders(Response.json(
            { success: false, error: "Authentication required" },
            { status: 401 }
          ));
        }
        return securityHeaders(Response.redirect(new URL("/login", request.url), 302));
      }

      if (!["GET", "HEAD"].includes(request.method) && !isSameOrigin(request)) {
        return securityHeaders(Response.json(
          { success: false, error: "Cross-origin request blocked" },
          { status: 403 }
        ));
      }
    }

    const response = await requestHandler(request, {
      cloudflare: { env, ctx },
    });
    return securityHeaders(response);
  },

  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    await Promise.all([
      runAutoCleanup(env.DB),
      runAutoSuspend(env.DB),
    ]);
  },
} satisfies ExportedHandler<Env>;

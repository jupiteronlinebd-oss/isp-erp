import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({ request, context }: LoaderFunctionArgs) {
  if (request.method !== "GET") return Response.json({ success: false, error: "GET required." }, { status: 405 });
  const env = context.cloudflare.env as AuthEnv;
  const staff = await getStaffSession(env, request);
  if (!staff) return Response.json({ success: false, error: "Staff login required." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  if (!hasPermission(staff, "customers.create") && !hasPermission(staff, "customers.update")) {
    return Response.json({ success: false, error: "Customer create or update permission required." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const terms = await env.DB.prepare(
      "SELECT version,body,created_at FROM customer_service_terms WHERE active=1 LIMIT 1"
    ).first<{version:string;body:string;created_at:string}>();
    return Response.json({
      success: true,
      terms: terms || null,
      btrcReference: "https://lims.btrc.gov.bd/uploads/service_guideline/Regulatory%20and%20Licensing%20Guideline%20for%20Internet%20Service%20Provider%20%28ISP%29%20in%20Bangladesh.pdf",
      btrcAmendments: "https://btrc.gov.bd/pages/notices/6922ed7fdbfbab28ce0c1e0c"
    }, { headers: { "Cache-Control": "no-store", "Pragma": "no-cache" } });
  } catch {
    return Response.json({ success: false, error: "Customer service terms storage is not installed yet." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

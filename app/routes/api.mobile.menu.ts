import { noPopLabels, readPopDisplayLabels } from "../lib/pop-display-labels.server";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission } from "../lib/auth.server";
import { published, type UiEnv } from "../lib/ui-settings.server";
import { validateUi } from "../lib/ui-contract";
import { capability } from "../lib/ui-catalog";
import { projectVisibleMobileMenu, type MobileMenuKey } from "../lib/mobile-menu-projection";

// Read-only projection of the *existing published ERP Customizer navigation*.
// No second settings table, client-supplied role, tenant selector, or write API.
const grants: Record<MobileMenuKey, readonly string[]> = {
  customers: ["customers.view"],
  // Match the native combined invoice/collection module permission contract.
  billing: ["billing.view", "payments.view"],
  collection: ["payments.view"],
  support: ["customers.view"],
  network: ["network.nms.view"],
  hrm: ["hrm.attendance.self"],
  branches: ["branches.manage"],
  reports: ["customers.view", "billing.view", "payments.view"],
  btrc: ["btrc.dis.view"],
  olt: ["network.nms.view"],
  accounting: ["btrc.accounting.view"],
  paymentSettings: ["payments.settlement.view", "payments.settlement.settings"]
};
const adminOnly = new Set<MobileMenuKey>(["branches", "btrc", "paymentSettings"]);
const headers = { "Cache-Control": "private, no-store", "Vary": "Authorization, Cookie" };

export async function loader({request, context}: LoaderFunctionArgs) {
  if (request.method !== "GET") return Response.json({success:false,error:"Method not allowed"}, {status:405,headers});
  const env = context.cloudflare.env as UiEnv;
  let staff: Awaited<ReturnType<typeof getStaffSession>>;
  try { staff = await getStaffSession(env, request, false, {throwOnError:true}); }
  catch { return Response.json({success:false,error:"Session verification temporarily unavailable",retryable:true},{status:503,headers}); }
  if (!staff) return Response.json({success:false,error:"Authentication required"},{status:401,headers});
  try {
    const [snapshot,popLabels]=await Promise.all([published(env.DB,env.CACHE),readPopDisplayLabels(env.DB).catch(()=>noPopLabels)]);
    if (snapshot.revision) validateUi(snapshot.config);
    const customNav = snapshot.config.navigation.items.length > 0;
    if (!customNav) return Response.json({success:true,revision:snapshot.revision,customNav:false,items:[],popLabels},{headers});
    // Honor published menu-specific UI capability grants, exactly as the
    // existing ERP staff projection does, before applying native API rights.
    const rows = await env.DB.prepare(
      "SELECT p.permission_key FROM erp_ui_capabilities c JOIN permissions p ON p.id=c.permission_id WHERE c.resource_kind='menu'"
    ).all<{permission_key:string}>();
    // A failed or incomplete capability read is not evidence of an empty
    // policy. Do not expose a more permissive menu on a storage outage.
    if (rows.success !== true || !Array.isArray(rows.results) ||
        rows.results.some(row => !row || typeof row.permission_key !== "string" || !row.permission_key)) {
      throw new Error("Mobile menu capability read unavailable");
    }
    const managed = new Set(rows.results.map(row => row.permission_key));
    const administrator = staff.role === "admin" || staff.role === "super_admin";
    const items = projectVisibleMobileMenu(
      snapshot.config.navigation.items,
      uiKey => !managed.has(capability("menu",uiKey)) || hasPermission(staff,capability("menu",uiKey)),
      key => (!adminOnly.has(key) || administrator) &&
        (key !== "collection" && administrator || grants[key].some(permission => hasPermission(staff,permission)))
    );
    return Response.json({success:true,revision:snapshot.revision,customNav:true,items,popLabels},{headers});
  } catch {
    // Configuration outages cannot weaken auth or reveal the private settings
    // document. Clients retain only their previously verified presentation.
    return Response.json({success:false,error:"Mobile menu temporarily unavailable",retryable:true},{status:503,headers});
  }
}

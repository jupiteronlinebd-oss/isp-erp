import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

/**
 * Bulk customer operations update profile, package/monthly rate, assignment, expiry,
 * location or status. Invoice/payment records, credentials and network settings stay unchanged.
 * The route checks the customer update permission and same-origin writes.
 */
export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") {
    return Response.json({ success: false, message: "Method not allowed" }, { status: 405 });
  }
  if (!isSameOrigin(request)) return Response.json({ success: false, message: "Invalid request origin" }, { status: 403 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, message: "JSON request body required" }, { status: 415 });
  }

  let body: unknown;
  try { body = await request.json(); }
  catch { return Response.json({ success: false, message: "Malformed JSON" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ success: false, message: "Invalid request body" }, { status: 400 });
  }

  const input = body as Record<string, unknown>;
  const action = String(input.action);
  if (!["set-status", "set-box", "assign-employee", "extend-expiry", "set-vip", "set-profile", "set-location", "set-package"].includes(action)) {
    return Response.json({ success: false, message: "Unsupported bulk action" }, { status: 400 });
  }
  if (!Array.isArray(input.ids) || input.ids.length < 1 || input.ids.length > 100) {
    return Response.json({ success: false, message: "Select between 1 and 100 customers" }, { status: 400 });
  }
  const ids = [...new Set(input.ids.map(value => Number(value)))];
  if (ids.length !== input.ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    return Response.json({ success: false, message: "Customer IDs must be unique positive integers" }, { status: 400 });
  }

  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env as AuthEnv, request);
  if (!session) return Response.json({ success: false, message: "Authentication required" }, { status: 401 });
  if (!hasPermission(session, "customers.update")) return Response.json({ success: false, message: "Customer update permission required" }, { status: 403 });

  const db = env.DB;
  const placeholders = ids.map(() => "?").join(",");
  let update: D1PreparedStatement;
  let summary = "";

  if (action === "set-status") {
    const status = input.status;
    if (!["active","inactive","personal","free","left"].includes(String(status))) return Response.json({ success: false, message: "Invalid client status" }, { status: 400 });
    update = db.prepare("UPDATE customers SET status=?, updated_at=datetime('now') WHERE id IN (" + placeholders + ")").bind(status, ...ids);
    summary = "Customer status changed to " + status;
  } else if (action === "set-box") {
    const boxId = Number(input.boxId);
    if (!Number.isSafeInteger(boxId) || boxId <= 0) return Response.json({ success: false, message: "Invalid Box" }, { status: 400 });
    const box = await db.prepare("SELECT b.id,b.name,sz.name sub_zone_name,z.name zone_name FROM config_options b JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' AND sz.status='active' JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' AND z.status='active' WHERE b.id=? AND b.category='box' AND b.status='active'").bind(boxId).first<{id:number;name:string;sub_zone_name:string;zone_name:string}>();
    if (!box) return Response.json({ success: false, message: "Selected Box or its Zone/Sub Zone is inactive or invalid" }, { status: 400 });
    update = db.prepare("UPDATE customers SET box_id=?, updated_at=datetime('now') WHERE id IN (" + placeholders + ")").bind(boxId, ...ids);
    summary = "Customers moved to " + box.zone_name + " / " + box.sub_zone_name + " / " + box.name;
  } else if (action === "assign-employee") {
    const staffId = Number(input.staffId);
    if (!Number.isSafeInteger(staffId) || staffId <= 0) return Response.json({ success: false, message: "Invalid employee" }, { status: 400 });
    const staff = await db.prepare("SELECT id,name FROM staff WHERE id=? AND is_active=1").bind(staffId).first<{id:number;name:string}>();
    if (!staff) return Response.json({ success: false, message: "Employee not found or inactive" }, { status: 400 });
    update = db.prepare("UPDATE customers SET assigned_to=?, updated_at=datetime('now') WHERE id IN (" + placeholders + ")").bind(staff.name, ...ids);
    summary = "Customers assigned to " + staff.name;
  } else if (action === "set-location") {
    const field = String(input.field || "");
    const value = String(input.value || "").trim();
    if (field !== "district" && field !== "upazila") return Response.json({ success: false, message: "Choose District or Upazila/Thana" }, { status: 400 });
    if (!value || value.length > 120) return Response.json({ success: false, message: "Location value must be between 1 and 120 characters" }, { status: 400 });
    update = field === "district"
      ? db.prepare("UPDATE customers SET district=?, updated_at=datetime('now') WHERE id IN (" + placeholders + ")").bind(value, ...ids)
      : db.prepare("UPDATE customers SET upazila=?, updated_at=datetime('now') WHERE id IN (" + placeholders + ")").bind(value, ...ids);
    summary = field === "district" ? "Customer District changed to " + value : "Customer Upazila/Thana changed to " + value;
  } else if (action === "set-vip") {
    if (typeof input.vip !== "boolean") return Response.json({ success: false, message: "VIP value must be true or false" }, { status: 400 });
    const vip = input.vip ? 1 : 0;
    update = db.prepare("UPDATE customers SET is_vip=?, updated_at=datetime('now') WHERE id IN (" + placeholders + ")").bind(vip, ...ids);
    summary = vip ? "Marked customers as VIP" : "Removed VIP status from customers";
  } else if (action === "set-profile") {
    const profile = String(input.profile || "").trim();
    if (!["Home", "Corporate", "SME", "Reseller"].includes(profile)) return Response.json({ success: false, message: "Select a valid client profile" }, { status: 400 });
    update = db.prepare("UPDATE customers SET client_profile=?, updated_at=datetime('now') WHERE id IN (" + placeholders + ")").bind(profile, ...ids);
    summary = "Client profile changed to " + profile;
  } else if (action === "set-package") {
    const packageId = Number(input.packageId);
    if (!Number.isSafeInteger(packageId) || packageId <= 0) return Response.json({ success: false, message: "Choose an active package" }, { status: 400 });
    const pkg = await db.prepare("SELECT id,name,price FROM packages WHERE id=? AND is_active=1").bind(packageId).first<{id:number;name:string;price:number}>();
    if (!pkg) return Response.json({ success: false, message: "Selected package is unavailable" }, { status: 400 });
    update = db.prepare("UPDATE customers SET package_id=?,monthly_bill=?,updated_at=datetime('now') WHERE id IN (" + placeholders + ")").bind(packageId,Number(pkg.price||0),...ids);
    summary = "Customer package changed to " + pkg.name + " and monthly bill set to " + Number(pkg.price||0);
  } else {
    const days = Number(input.days);
    if (!Number.isSafeInteger(days) || days < 1 || days > 365) return Response.json({ success: false, message: "Extension must be between 1 and 365 days" }, { status: 400 });
    update = db.prepare("UPDATE customers SET expire_date=date(CASE WHEN date(expire_date) IS NULL OR date(expire_date) < date('now') THEN date('now') ELSE date(expire_date) END, '+' || ? || ' days'), updated_at=datetime('now') WHERE id IN (" + placeholders + ")").bind(days, ...ids);
    summary = "Billing expiry extended by " + days + " day(s)";
  }

  const audit = db.prepare(
    "INSERT INTO customer_bulk_audit (actor_staff_id,actor_name,actor_email,action,summary,target_ids_json,affected_count) VALUES (?,?,?,?,?,?,?)"
  ).bind(session.staffId, session.name, session.email, action, summary, JSON.stringify(ids), ids.length);

  // D1 batch commits the customer update and its audit record together.
  const results = await db.batch([update, audit]);
  const updated = Number(results[0]?.meta?.changes || 0);
  // Keep existing Router Agent in sync after a lifecycle or package/profile update.
  // No arbitrary router fallback: only active, mapped PPPoE Router Agents receive commands.
  if (updated > 0 && ["set-status","set-package","set-profile"].includes(action)) {
    try {
      await db.prepare(`INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,status)
        SELECT COALESCE(c.mikrotik_router_id,p.mikrotik_router_id),c.id,'sync','pending'
        FROM customers c LEFT JOIN packages p ON p.id=c.package_id
        JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
        WHERE c.id IN (${placeholders}) AND c.archived_at IS NULL
          AND lower(c.protocol_type)='pppoe' AND r.is_active=1 AND r.connection_mode='router_agent'`)
        .bind(...ids).run();
    } catch (error) {
      console.error("Bulk customer changes saved; Router Agent queue failed", {action,ids,error});
      return Response.json({success:false,message:"Customer changes saved, but MikroTik sync could not be queued. Retry from client details.",updated},{status:503});
    }
  }
  return Response.json({ success: true, message: "Bulk customer update completed and audited", updated }, { headers: { "Cache-Control": "no-store" } });
}

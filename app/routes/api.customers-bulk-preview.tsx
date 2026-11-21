import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

/** Read-only bulk customer import preview. No database mutations or financial postings. */
export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  const env = context.cloudflare.env as Env;
  const staff = await getStaffSession(env as AuthEnv, request);
  if (!staff || !(hasPermission(staff, "customers.create") || hasPermission(staff, "customers.write"))) {
    return Response.json({ error: "Permission denied" }, { status: 403 });
  }
  if (!isSameOrigin(request)) {
    return Response.json({ error: "Cross-origin request denied" }, { status: 403 });
  }
  if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ error: "JSON required" }, { status: 415 });
  }
  let payload: unknown;
  const bodyLength = Number(request.headers.get("content-length") || 0);
  if (bodyLength > 2_000_000) return Response.json({ error: "Preview payload exceeds 2 MB" }, { status: 413 });
  try {
    const body = await request.text();
    if (body.length > 2_000_000) return Response.json({ error: "Preview payload exceeds 2 MB" }, { status: 413 });
    payload = JSON.parse(body);
  } catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }
  const rows = (payload as { rows?: unknown })?.rows;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 500) {
    return Response.json({ error: "Provide 1–500 customer rows" }, { status: 400 });
  }
  const str = (row: Record<string, unknown>, ...keys: string[]) => {
    for (const key of keys) {
      const v = row[key];
      if (typeof v === "string" || typeof v === "number") {
        const value = String(v).trim();
        if (value) return value;
      }
    }
    return "";
  };
  const seenCodes = new Set<string>(), seenUsernames = new Set<string>();
  const parsed = rows.map((raw, index) => {
    const row = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const code = str(row, "client_code", "C.Code");
    const username = str(row, "username", "ID/IP");
    const name = str(row, "name", "Name");
    const phone = str(row, "phone", "Mobile", "Phone");
    const billingDay = str(row, "billing_day", "Ex.Date");
    const issues: string[] = [];
    if (!code) issues.push("Customer Code missing");
    if (!name) issues.push("Name missing");
    if (!phone) issues.push("Phone missing");
    if (billingDay && (!/^\d{1,2}$/.test(billingDay) || Number(billingDay) < 1 || Number(billingDay) > 31)) issues.push("Billing day invalid");
    if (code && seenCodes.has(code.toLowerCase())) issues.push("Duplicate Customer Code in file");
    if (username && seenUsernames.has(username.toLowerCase())) issues.push("Duplicate PPPoE Username in file");
    if (code) seenCodes.add(code.toLowerCase());
    if (username) seenUsernames.add(username.toLowerCase());
    return { row: index + 1, client_code: code, username, name, billing_day: billingDay || null, issues };
  });
  const codes = parsed.map(r => r.client_code).filter(Boolean);
  const usernames = parsed.map(r => r.username).filter(Boolean);
  // Database collision check, without interpolating user-controlled SQL.
  const existingCodes = new Set<string>(), existingUsers = new Set<string>();
  for (let i = 0; i < codes.length; i += 75) {
    const batch = codes.slice(i, i + 75);
    const { results } = await env.DB.prepare(`SELECT client_code FROM customers WHERE LOWER(client_code) IN (${batch.map(() => "?").join(",")})`)
      .bind(...batch.map(x => x.toLowerCase())).all<{ client_code: string }>();
    for (const item of results) existingCodes.add(item.client_code.toLowerCase());
  }
  for (let i = 0; i < usernames.length; i += 75) {
    const batch = usernames.slice(i, i + 75);
    const { results } = await env.DB.prepare(`SELECT username FROM customers WHERE LOWER(username) IN (${batch.map(() => "?").join(",")})`)
      .bind(...batch.map(x => x.toLowerCase())).all<{ username: string }>();
    for (const item of results) existingUsers.add(item.username.toLowerCase());
  }
  for (const item of parsed) {
    if (item.client_code && existingCodes.has(item.client_code.toLowerCase())) item.issues.push("Customer Code already exists in ERP");
    if (item.username && existingUsers.has(item.username.toLowerCase())) item.issues.push("PPPoE Username already exists in ERP");
  }
  return Response.json({
    mode: "preview_only", total: parsed.length,
    ready: parsed.filter(x => x.issues.length === 0).length,
    review: parsed.filter(x => x.issues.length > 0).length,
    rows: parsed,
    notice: "No customers, invoices, payments, or balances were changed."
  }, { headers: { "Cache-Control": "no-store" } });
}

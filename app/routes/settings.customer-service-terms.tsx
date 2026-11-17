import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";

type TermsRow = { id: number; version: string; body: string; created_at: string; active: number };
function adminOnly(role: string) { return role === "admin" || role === "super_admin"; }

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const staff = await getStaffSession(env, request);
  if (!staff) throw redirect("/login");
  if (!adminOnly(staff.role)) throw new Response("Administrator permission required.", { status: 403 });
  try {
    const result = await env.DB.prepare(
      "SELECT id,version,body,created_at,active FROM customer_service_terms ORDER BY id DESC LIMIT 30"
    ).all<TermsRow>();
    return { terms: result.results || [], migrationReady: true };
  } catch {
    return { terms: [] as TermsRow[], migrationReady: false };
  }
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") return { error: "POST required." };
  if (!isSameOrigin(request)) return { error: "Same-origin request required." };
  const env = context.cloudflare.env as AuthEnv;
  const staff = await getStaffSession(env, request);
  if (!staff) return { error: "Staff login required." };
  if (!adminOnly(staff.role)) return { error: "Administrator permission required." };
  const form = await request.formData();
  const version = String(form.get("version") || "").trim();
  const body = String(form.get("body") || "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(version)) {
    return { error: "Use a unique version label (2–64 letters, numbers, dot, underscore or hyphen)." };
  }
  if (body.length < 40 || body.length > 12000) return { error: "Enter your approved service terms (40–12,000 characters)." };
  try {
    const existing = await env.DB.prepare("SELECT id FROM customer_service_terms WHERE version=? LIMIT 1")
      .bind(version).first();
    if (existing) return { error: "That terms version already exists. Choose a new version label." };
    await env.DB.batch([
      env.DB.prepare("UPDATE customer_service_terms SET active=0 WHERE active=1"),
      env.DB.prepare("INSERT INTO customer_service_terms(version,body,active,created_by_staff_id) VALUES(?,?,1,?)")
        .bind(version, body, staff.staffId),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(staff.staffId, "customer.service_terms.published", "customers", "service_terms", version, JSON.stringify({ version, characters: body.length }))
    ]);
    return redirect("/settings/customer-service-terms");
  } catch {
    return { error: "Could not save service terms. Check that the add-only onboarding migration has been applied." };
  }
}

export default function CustomerServiceTermsSettings() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>() as { error?: string } | undefined;
  const input: React.CSSProperties = { width: "100%", boxSizing: "border-box", padding: 10, border: "1px solid #cbd5e1", borderRadius: 8, font: "inherit" };
  return <main style={{ maxWidth: 900, margin: "18px auto", padding: 16, color: "#183047" }}>
    <p><Link to="/customers/new" style={{ color: "#116c8c" }}>← Customer Registration</Link></p>
    <h1 style={{ marginBottom: 4 }}>Customer Service Terms · গ্রাহক সেবার শর্তাবলি</h1>
    <p style={{ color: "#64748b", lineHeight: 1.6 }}>Only an administrator can publish terms. The form stores versioned plain text; each signed onboarding record keeps the exact terms version and text that was accepted. Previous versions remain available.</p>
    <p style={{ border: "1px solid #ead7a2", borderRadius: 8, padding: 12, background: "#fffaf0", color: "#754c0e" }}>
      BTRC ISP licensing guidance is a regulatory reference, not a replacement for JupiterBD’s customer service agreement. Review the official
      {" "}<a href="https://lims.btrc.gov.bd/uploads/service_guideline/Regulatory%20and%20Licensing%20Guideline%20for%20Internet%20Service%20Provider%20%28ISP%29%20in%20Bangladesh.pdf" target="_blank" rel="noreferrer">BTRC ISP guideline</a>
      {" "}and{" "}<a href="https://btrc.gov.bd/pages/notices/6922ed7fdbfbab28ce0c1e0c" target="_blank" rel="noreferrer">amendment notice</a>. Enter the service terms approved for your own business below; no sample terms are prefilled.
    </p>
    {!data.migrationReady && <p role="alert" style={{ color: "#9a3412" }}>The isolated onboarding terms migration has not been applied. No client data was changed.</p>}
    {actionData?.error && <p role="alert" style={{ padding: 10, background: "#fee2e2", borderRadius: 8, color: "#991b1b" }}>{actionData.error}</p>}
    <Form method="post" style={{ display: "grid", gap: 12, background: "#fff", padding: 16, border: "1px solid #dbe5ec", borderRadius: 12 }}>
      <label style={{ display: "grid", gap: 6, fontWeight: 700 }}>Version label · সংস্করণ
        <input name="version" required maxLength={64} placeholder="2026-11-17-v1" style={input}/>
      </label>
      <label style={{ display: "grid", gap: 6, fontWeight: 700 }}>Approved JupiterBD service terms · অনুমোদিত সেবার শর্তাবলি
        <textarea name="body" required minLength={40} maxLength={12000} rows={14} style={{ ...input, resize: "vertical", lineHeight: 1.55 }}/>
      </label>
      <button type="submit" disabled={!data.migrationReady} style={{ padding: 12, border: 0, borderRadius: 8, background: "#116c8c", color: "#fff", fontWeight: 800 }}>Publish new active version · নতুন সংস্করণ প্রকাশ</button>
    </Form>
    <section style={{ marginTop: 18, background: "#fff", padding: 16, border: "1px solid #dbe5ec", borderRadius: 12 }}>
      <h2 style={{ fontSize: 17 }}>Published versions · প্রকাশিত সংস্করণ</h2>
      {data.terms.length ? data.terms.map(row => <article key={row.id} style={{ borderTop: "1px solid #e2e8f0", padding: "12px 0" }}>
        <strong>{row.version} {Number(row.active) === 1 ? "· Active / চালু" : ""}</strong>
        <small style={{ display: "block", color: "#64748b", margin: "4px 0 8px" }}>{row.created_at}</small>
        <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", font: "inherit", margin: 0 }}>{row.body}</pre>
      </article>) : <p>No terms have been published yet. Existing customer registration remains available; signed e-KYC stays blocked until approved terms are published.</p>}
    </section>
  </main>;
}

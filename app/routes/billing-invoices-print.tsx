import { useUiLanguage } from "../lib/use-ui-language";
import { useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) throw new Response("Unauthorized", { status: 401 });
  if (!hasPermission(session, "billing.view")) throw new Response("Billing view permission required", { status: 403 });

  const raw = new URL(request.url).searchParams.get("customer_ids") || "";
  const ids = [...new Set(raw.split(",").map(value => Number(value)).filter(value => Number.isSafeInteger(value) && value > 0))].slice(0, 100);
  if (!ids.length) throw new Response("Select at least one customer.", { status: 400 });

  const placeholders = ids.map(() => "?").join(",");
  const { results: invoices } = await env.DB.prepare(\`
    SELECT i.id,i.invoice_number,i.amount,i.status,i.issue_date,i.due_date,i.billing_period,
      c.id customer_id,c.client_code,c.username,c.name customer_name,c.phone,c.mobile_number,c.address,
      p.name package_name,p.speed_mbps,
      COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.invoice_id=i.id AND lower(py.payment_status)='completed'),0) received,
      COALESCE((SELECT SUM(py.discount_amount) FROM payments py WHERE py.invoice_id=i.id AND lower(py.payment_status)='completed'),0) discount
    FROM invoices i
    JOIN customers c ON c.id=i.customer_id
    LEFT JOIN packages p ON p.id=COALESCE(i.package_id,c.package_id)
    WHERE i.archived_at IS NULL AND c.archived_at IS NULL AND c.id IN (\${placeholders})
    ORDER BY c.name,i.created_at DESC,i.id DESC
    LIMIT 1000
  \`).bind(...ids).all();
  return Response.json({ invoices }, { headers: { "Cache-Control": "no-store" } });
}

const money = (value: unknown) => "৳" + Number(value || 0).toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateText = (value: unknown) => value ? String(value).slice(0, 10) : "—";

export default function BillingInvoicePrintPage() {
  const { t } = useUiLanguage();
  const data = useLoaderData<typeof loader>();
  const invoices = (data as any).invoices as any[];
  return <main className="invoice-print">
    <style>{\`
      .invoice-print{font-family:Arial,sans-serif;color:#1e293b;background:#f1f5f9;padding:20px;min-height:100vh}
      .invoice-print-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;max-width:900px;margin:0 auto 14px}
      .invoice-print-head h1{font-size:21px;margin:0}
      .invoice-sheet{max-width:900px;margin:0 auto 18px;background:#fff;border:1px solid #dbe4ec;border-radius:10px;padding:28px;box-shadow:0 4px 16px #0f172a12}
      .invoice-brand{color:#147a91;font-size:20px;font-weight:800}
      .invoice-top{display:flex;justify-content:space-between;gap:20px;border-bottom:2px solid #24465e;padding-bottom:14px}
      .invoice-grid{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin:20px 0}
      .invoice-grid small,.invoice-muted{display:block;color:#64748b;font-size:12px}
      .invoice-sheet h2{font-size:18px;margin:6px 0}
      .invoice-line{display:flex;justify-content:space-between;gap:14px;border-bottom:1px solid #e2e8f0;padding:10px 0}
      .invoice-total{font-size:17px;font-weight:800;border-top:2px solid #24465e;margin-top:8px;padding-top:13px}
      .invoice-button{border:0;border-radius:7px;background:#24465e;color:#fff;font-weight:700;padding:10px 14px;cursor:pointer}
      .invoice-empty{max-width:900px;margin:auto;background:white;padding:22px;border-radius:9px}
      @media(max-width:600px){.invoice-print{padding:10px}.invoice-sheet{padding:17px}.invoice-top{display:block}.invoice-grid{grid-template-columns:1fr}}
      @media print{@page{size:A4;margin:12mm}body *{visibility:hidden!important}.invoice-print,.invoice-print *{visibility:visible!important}.invoice-print{position:absolute;inset:0;width:100%;padding:0;background:#fff}.invoice-print-head{display:none!important}.invoice-sheet{max-width:none;margin:0;border:0;border-radius:0;box-shadow:none;padding:0;page-break-after:always;break-after:page}.invoice-sheet:last-child{page-break-after:auto;break-after:auto}.no-print{display:none!important}}
    \`}</style>
    <header className="invoice-print-head no-print"><h1>{t("Download Invoice")}</h1><button className="invoice-button" onClick={() => window.print()}>{t("Print / Save PDF")}</button></header>
    {invoices.length ? invoices.map((invoice:any) => {
      const received = Number(invoice.received || 0);
      const discount = Number(invoice.discount || 0);
      const balance = Math.max(Number(invoice.amount || 0) - received - discount, 0);
      return <article className="invoice-sheet" key={invoice.id}>
        <div className="invoice-top"><div><div className="invoice-brand">{t("Jupiter Online Services")}</div><div className="invoice-muted">JupiterBD ISP ERP</div></div><div style={{textAlign:"right"}}><b>{t("Invoice")}</b><h2>{invoice.invoice_number || "#"+invoice.id}</h2><div className="invoice-muted">{t("Issue Date")}: {dateText(invoice.issue_date)}</div><div className="invoice-muted">{t("Due date")}: {dateText(invoice.due_date)}</div></div></div>
        <div className="invoice-grid"><div><small>{t("Customer")}</small><h2>{invoice.customer_name || "—"}</h2><div>{invoice.client_code || "—"}{invoice.username ? " · "+invoice.username : ""}</div><div>{invoice.mobile_number || invoice.phone || "—"}</div><div className="invoice-muted">{invoice.address || "—"}</div></div><div><small>{t("Billing Period")}</small><h2>{invoice.billing_period || String(invoice.issue_date || "").slice(0,7) || "—"}</h2><div className="invoice-muted">{t("Package")}: {invoice.package_name || "—"}{invoice.speed_mbps ? " · "+invoice.speed_mbps+" Mbps" : ""}</div><div className="invoice-muted">{t("Status")}: {invoice.status || "—"}</div></div></div>
        <div className="invoice-line"><span>{t("Monthly Bill")}</span><b>{money(invoice.amount)}</b></div>
        <div className="invoice-line"><span>{t("Received")}</span><span>{money(received)}</span></div>
        <div className="invoice-line"><span>{t("Discount")}</span><span>{money(discount)}</span></div>
        <div className="invoice-line invoice-total"><span>{t("Balance Due")}</span><span>{money(balance)}</span></div>
      </article>;
    }) : <div className="invoice-empty">{t("No invoice records found.")}</div>}
  </main>;
}

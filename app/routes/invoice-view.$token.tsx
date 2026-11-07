import type { LoaderFunctionArgs } from "react-router";

function escapeHtml(value: unknown): string {
 return String(value ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
}
export async function loader({context,params}:LoaderFunctionArgs) {
 const token=String(params.token||"");
 if(!/^[0-9a-f]{64}$/i.test(token)) return new Response("Invoice link is invalid or expired.",{status:404});
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
 const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
 const db=(context.cloudflare.env as Env).DB;
 const row=await db.prepare(`SELECT i.invoice_number,i.amount,i.status,i.issue_date,i.due_date,i.notes,
 c.name AS customer_name,c.phone AS customer_phone,c.email AS customer_email,c.address AS customer_address,
 p.name AS package_name,p.speed_mbps
 FROM invoices i JOIN customers c ON c.id=i.customer_id
 LEFT JOIN packages p ON p.id=i.package_id
 WHERE i.access_token_hash=? AND i.access_expires_at>datetime('now') LIMIT 1`).bind(hash).first<any>();
 if(!row) return new Response("Invoice link is invalid or expired.",{status:404,headers:{"Cache-Control":"no-store"}});
 const money=new Intl.NumberFormat("en-BD",{style:"currency",currency:"BDT",maximumFractionDigits:2}).format(Number(row.amount));
 const due=escapeHtml(row.due_date||"Not specified");
 const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Invoice ${escapeHtml(row.invoice_number)}</title><style>
 *{box-sizing:border-box}body{font:15px Arial,sans-serif;color:#172033;background:#f1f5f9;margin:0;padding:24px}.paper{max-width:760px;margin:24px auto;background:white;padding:36px;border-radius:10px;box-shadow:0 4px 24px #0f172a18}.top{display:flex;justify-content:space-between;gap:20px;border-bottom:2px solid #24475b;padding-bottom:18px}.brand{color:#087e9e;font-weight:800;font-size:24px}.muted{color:#64748b}.grid{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin:24px 0}.amount{font-size:25px;font-weight:800}.line{padding:14px 0;border-bottom:1px solid #e2e8f0}button{background:#164e63;color:white;border:0;border-radius:7px;padding:12px 18px;font-weight:bold}@media(max-width:600px){body{padding:0}.paper{margin:0;padding:20px;border-radius:0}.top,.grid{display:block}.grid>div{margin:18px 0}}@media print{body{background:white;padding:0}.paper{box-shadow:none;margin:0;max-width:none}button{display:none}}
 </style></head><body><main class="paper"><div class="top"><div><div class="brand">JUPITER ONLINE SERVICES</div><div class="muted">www.jupiterbd.net</div></div><div style="text-align:right"><b>INVOICE</b><div>${escapeHtml(row.invoice_number)}</div><div class="muted">Issue: ${escapeHtml(row.issue_date)}</div><div class="muted">Due: ${due}</div></div></div>
 <div class="grid"><div><b>BILL TO</b><h3>${escapeHtml(row.customer_name)}</h3><div>${escapeHtml(row.customer_phone)}</div><div>${escapeHtml(row.customer_email)}</div><div>${escapeHtml(row.customer_address)}</div></div><div><b>PAYMENT STATUS</b><h3>${escapeHtml(String(row.status).toUpperCase())}</h3><div class="muted">Please pay by the due date.</div></div></div>
 <div class="line"><b>Item</b><span style="float:right"><b>Amount</b></span></div><div class="line">Monthly Internet Bill — ${escapeHtml(row.package_name||"Internet Service")}${row.speed_mbps? " ("+escapeHtml(row.speed_mbps)+" Mbps)":""}<span style="float:right">${money}</span></div><div class="line amount">Balance Due <span style="float:right">${money}</span></div>
 <p class="muted">For payment, visit <b>https://portal.jupiterbd.net</b>. If you have already paid, please ignore this reminder.</p><p class="muted">This is a private invoice link. Do not share it with others.</p><button onclick="window.print()">Print / Save as PDF</button></main></body></html>`;
 return new Response(html,{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Robots-Tag":"noindex, nofollow"}});
}

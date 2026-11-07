import { useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getDashboardStats, getTickets } from "../lib/db";

export async function loader({ context }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const db = env.DB;
  const [stats, tickets, unpaid, unpaidClientCount, monthly, finance, billingCounts, statuses, network, operations] = await Promise.all([
    getDashboardStats(db),
    getTickets(db).catch(() => []),
    db.prepare(`SELECT c.id,c.name,c.phone,COALESCE(SUM(MAX(0,i.amount-COALESCE(p.received,0))),0) AS due
      FROM invoices i JOIN customers c ON c.id=i.customer_id
      LEFT JOIN (SELECT invoice_id,SUM(amount) AS received FROM payments WHERE lower(payment_status)='completed' GROUP BY invoice_id) p ON p.invoice_id=i.id
      WHERE i.status IN ('unpaid','partial','overdue') AND i.archived_at IS NULL AND c.archived_at IS NULL
      GROUP BY c.id,c.name,c.phone ORDER BY due DESC LIMIT 20`).all().then(r=>r.results).catch(()=>[]),
    db.prepare(`SELECT COUNT(DISTINCT customer_id) AS total FROM invoices WHERE status IN ('unpaid','partial','overdue') AND archived_at IS NULL`).first().then(r=>Number(r?.total||0)).catch(()=>0),
    db.prepare(`SELECT strftime('%Y-%m',created_at) AS month,COUNT(*) AS total
      FROM customers WHERE created_at >= date('now','-11 months','start of month')
      GROUP BY strftime('%Y-%m',created_at) ORDER BY month`).all().then(r=>r.results).catch(()=>[]),
    db.prepare(`SELECT
      COALESCE(SUM(i.amount),0) AS billed,
      COALESCE(SUM(CASE WHEN i.status='paid' THEN i.amount ELSE COALESCE(p.received,0) END),0) AS collected,
      COALESCE(SUM(CASE WHEN i.status IN ('unpaid','partial','overdue') THEN MAX(0,i.amount-COALESCE(p.received,0)) ELSE 0 END),0) AS due
      FROM invoices i
      LEFT JOIN (SELECT invoice_id,SUM(amount) AS received FROM payments WHERE lower(payment_status)='completed' GROUP BY invoice_id) p ON p.invoice_id=i.id
      WHERE i.archived_at IS NULL`).first().catch(()=>null),
    db.prepare(`SELECT
      COUNT(DISTINCT customer_id) AS billingClients,
      COUNT(DISTINCT CASE WHEN status='paid' THEN customer_id END) AS paidClients,
      COUNT(DISTINCT CASE WHEN status='partial' THEN customer_id END) AS partialClients
      FROM invoices WHERE archived_at IS NULL`).first().catch(()=>null),
    db.prepare("SELECT status,COUNT(*) AS total FROM customers GROUP BY status").all().then(r=>r.results).catch(()=>[]),
    db.prepare(`SELECT
      SUM(CASE WHEN lower(type) LIKE '%olt%' THEN 1 ELSE 0 END) AS olts,
      SUM(CASE WHEN lower(type) LIKE '%router%' OR lower(type) LIKE '%mikrotik%' THEN 1 ELSE 0 END) AS routers,
      SUM(CASE WHEN lower(type) LIKE '%pop%' THEN 1 ELSE 0 END) AS pops,
      SUM(CASE WHEN lower(status)='online' THEN 1 ELSE 0 END) AS online,
      COUNT(*) AS total
      FROM network_devices`).first().catch(()=>null),
    Promise.all([
      db.prepare("SELECT COUNT(*) AS total FROM olt_pon_ports").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM pon_port_customers").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM splitters").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM inventory_items WHERE quantity <= min_quantity").first().catch(()=>null),
      db.prepare("SELECT COALESCE(SUM(net_salary),0) AS total FROM payroll WHERE status='pending'").first().catch(()=>null),
      db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM payments").first().catch(()=>null)
    ])
  ]);
  return {stats,tickets,unpaid,unpaidClientCount,monthly,finance:finance||{collected:0,due:0,billed:0},billingCounts:billingCounts||{billingClients:0,paidClients:0,partialClients:0},statuses,network:network||{},operations};
}

const money=(v:unknown)=>"৳ "+Number(v||0).toLocaleString("en-BD",{maximumFractionDigits:2});
export default function DashboardPage() {
  const {stats,tickets,unpaid,unpaidClientCount,monthly,finance,billingCounts,statuses,network,operations}=useLoaderData<typeof loader>();
  const customerStatusCount=(status:string)=>Number(statuses.find((item:any)=>String(item.status||"").toLowerCase()===status)?.total||0);
  const cards=[
    ["Total Client",stats.customers,"All registered customers","blue","♙"],
    ["Running Clients",stats.activeCustomers,"Active subscriptions","teal","✓"],
    ["Inactive Clients",Math.max(0,stats.customers-stats.activeCustomers),"Not currently active","purple","⊗"],
    ["Left Clients",customerStatusCount("left"),"Customers marked as left","dark","↩"],
    ["Billing Clients",Number(billingCounts.billingClients||0),"Customers with invoices","blue","▤"],
    ["Paid Clients",Number(billingCounts.paidClients||0),"Customers with paid invoices","teal","✓"],
    ["Partially Paid Clients",Number(billingCounts.partialClients||0),"Customers with an outstanding partial invoice","purple","◒"],
    ["Clients With Due",unpaidClientCount,"Customers with an outstanding balance","dark","৳"],
    ["Total Invoices",stats.invoices,"Invoices recorded","blue","▤"],
    ["Open Support Tickets",stats.openTickets,"Need support attention","orange","✉"],
    ["Online Network Devices",stats.onlineDevices,"Of "+stats.devices+" registered devices","teal","⌁"],
    ["Blocked Clients",customerStatusCount("blocked"),"Customers marked as blocked","orange","⊘"],
    ["Registered Staff",stats.staff,"Active staff accounts","purple","♧"],
    ["OLT Devices",Number(network.olts||0),"Registered OLT devices","dark","▣"],
    ["MikroTik / Routers",Number(network.routers||0),"Registered routers","blue","⌁"],
    ["POP Locations",Number(network.pops||0),"Devices marked as POP","teal","⌖"],
    ["PON Ports",Number(operations[0]?.total||0),"Registered OLT PON ports","purple","▤"],
    ["ONU Records",Number(operations[1]?.total||0),"ONT/ONU customer records","orange","◉"],
    ["Splitters",Number(operations[2]?.total||0),"Registered fiber splitters","dark","⑂"]
  ];
  const maxMonth=Math.max(1,...monthly.map((m:any)=>Number(m.total)));
  const fmtMonth=(m:string)=>{const [y,mo]=m.split("-");return new Date(Number(y),Number(mo)-1,1).toLocaleString("en",{month:"short"});};
  return <div className="full-dash">
    <style>{`
      .full-dash{color:#243248}.fd-head{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:17px}.fd-head h1{font-size:24px;margin:0;font-weight:800}.fd-muted{font-size:11px;color:#7d899b;margin-top:4px}
      .fd-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:16px}
      .fd-card{color:white;border-radius:7px;min-height:84px;padding:12px 13px;box-shadow:0 3px 8px #17233d22;position:relative;overflow:hidden}
      .fd-card.blue{background:linear-gradient(120deg,#079dd0,#22b8c8)}.fd-card.teal{background:linear-gradient(120deg,#20aaa7,#2db9b4)}.fd-card.purple{background:linear-gradient(120deg,#7954d4,#8d79d9)}.fd-card.dark{background:linear-gradient(120deg,#4d5964,#626c75)}.fd-card.orange{background:linear-gradient(120deg,#db7914,#e9a12b)}
      .fd-cardtop{display:flex;align-items:center;gap:9px}.fd-icon{font-size:23px;font-weight:700}.fd-label{font-size:12px;opacity:.96}.fd-number{font-size:24px;font-weight:700;margin-left:33px}.fd-note{font-size:9px;opacity:.86;text-align:center;margin-top:4px}
      .fd-panel{background:white;border:1px solid #dce3ea;border-radius:7px;margin:13px 0;padding:14px;box-shadow:0 2px 5px #15243a0b;min-width:0}.fd-panel h2{font-size:15px;margin:0 0 12px;font-weight:700}
      .fd-chart{height:175px;display:flex;align-items:end;gap:7px;padding:8px 4px 0;border-bottom:1px solid #ccd4de;overflow-x:auto}.fd-barwrap{flex:1;min-width:20px;height:100%;display:flex;flex-direction:column;justify-content:end;align-items:center;gap:5px}.fd-bar{width:min(100%,30px);border-radius:3px 3px 0 0;background:linear-gradient(#17b5c4,#1676cf);min-height:2px}.fd-barval{font-size:9px;color:#657286}.fd-month{font-size:10px;color:#68768a}
      .fd-finance{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.fd-fin{padding:13px;border-radius:6px;background:#f0f4f8;border-left:4px solid #1aa9bd}.fd-fin small{display:block;color:#69778b;font-size:10px}.fd-fin strong{display:block;font-size:18px;margin-top:5px;overflow-wrap:anywhere}
      .fd-tablewrap{overflow-x:auto} .fd-table{border-collapse:collapse;width:100%;font-size:11px;min-width:430px}.fd-table th{background:#24465d;color:white;text-align:left;padding:10px 8px}.fd-table td{padding:9px 8px;border-bottom:1px solid #e9edf1}.fd-empty{text-align:center;color:#8995a5;padding:22px;font-size:12px}
      .fd-two{display:grid;grid-template-columns:1fr;gap:0}.fd-ticket{display:flex;justify-content:space-between;gap:8px;padding:10px 0;border-bottom:1px solid #edf0f4;font-size:11px}.fd-tag{font-size:9px;background:#fff0d9;color:#9c5b12;padding:4px 7px;border-radius:12px;height:max-content}
      @media(min-width:760px){.fd-grid{grid-template-columns:repeat(4,minmax(0,1fr))}.fd-two{grid-template-columns:1fr 1fr;gap:14px}.fd-chart{height:220px}}
      @media(max-width:360px){.fd-grid{grid-template-columns:1fr}.fd-finance{grid-template-columns:1fr}}
    `}</style>
    <header className="fd-head"><div><h1>ISP Control Center</h1><div className="fd-muted">JupiterBD · Live database dashboard</div></div><span className="fd-muted">Operational summary</span></header>
    <section className="fd-grid">{cards.map(([label,value,note,color,icon])=><article className={"fd-card "+color} key={String(label)}><div className="fd-cardtop"><span className="fd-icon">{icon}</span><span className="fd-label">{label}</span></div><div className="fd-number">{Number(value||0).toLocaleString("en-BD")}</div><div className="fd-note">{note}</div></article>)}</section>
    <section className="fd-panel"><h2>Monthly New Client</h2><div className="fd-muted">Customer records created in the last 12 months</div><div className="fd-chart">{monthly.map((m:any)=><div className="fd-barwrap" key={m.month}><span className="fd-barval">{m.total}</span><div className="fd-bar" style={{height:(Number(m.total)/maxMonth*78)+"%"}}/><span className="fd-month">{fmtMonth(m.month)}</span></div>)}</div>{!monthly.length&&<div className="fd-empty">No monthly customer history available yet.</div>}</section>
    <section className="fd-panel"><h2>Billing & Collection Summary</h2><div className="fd-finance"><div className="fd-fin"><small>Total Billed</small><strong>{money(finance.billed)}</strong></div><div className="fd-fin"><small>Collected Bill</small><strong>{money(finance.collected)}</strong></div><div className="fd-fin"><small>Total Due</small><strong>{money(finance.due)}</strong></div><div className="fd-fin"><small>Recorded Payments</small><strong>{stats.payments.toLocaleString("en-BD")}</strong></div></div></section>
    <section className="fd-panel"><h2>Top 20 Unpaid Clients</h2><div className="fd-tablewrap"><table className="fd-table"><thead><tr><th>Client</th><th>Mobile</th><th>Bill / Due Amount</th></tr></thead><tbody>{unpaid.map((c:any)=><tr key={c.id}><td>{c.name}</td><td>{c.phone||"—"}</td><td>{money(c.due)}</td></tr>)}</tbody></table>{!unpaid.length&&<div className="fd-empty">No unpaid invoice records found.</div>}</div></section>
    <div className="fd-two"><section className="fd-panel"><h2>Network & Operations</h2><div className="fd-finance"><div className="fd-fin"><small>Online Devices</small><strong>{stats.onlineDevices} / {stats.devices}</strong></div><div className="fd-fin"><small>Active Clients</small><strong>{stats.activeCustomers} / {stats.customers}</strong></div></div><div className="fd-muted">OLT: {Number(network.olts||0)} · Router: {Number(network.routers||0)} · POP: {Number(network.pops||0)} · PON: {Number(operations[0]?.total||0)} · ONU: {Number(operations[1]?.total||0)} · Splitter: {Number(operations[2]?.total||0)}</div><div className="fd-muted">Device counts come from registered records; live status requires device integration.</div></section>
    <section className="fd-panel"><h2>Recent Support Tickets</h2>{tickets.slice(0,6).map((t:any)=><div className="fd-ticket" key={t.id}><span><strong>{t.ticket_number}</strong> · {t.subject}<br/><small>{t.customer_name||"Customer"} · {t.status}</small></span><span className="fd-tag">{t.priority}</span></div>)}{!tickets.length&&<div className="fd-empty">No support tickets found.</div>}</section></div>
  </div>;
}

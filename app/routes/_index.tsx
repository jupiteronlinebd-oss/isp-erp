import { Link, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";
import { getDashboardStats, getTickets } from "../lib/db";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const db = env.DB;
  const session = await getStaffSession(env as AuthEnv, request).catch(() => null);
  const [stats, tickets, unpaid, unpaidClientCount, monthly, finance, billingCounts, statuses, network, operations] = await Promise.all([
    getDashboardStats(db),
    getTickets(db).catch(() => []),
    db.prepare(`SELECT c.id,c.name,c.phone,COALESCE(SUM(i.amount),0) AS bill,COALESCE(SUM(MAX(0,i.amount-COALESCE(p.received,0))),0) AS due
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
      SUM(CASE WHEN lower(status)='offline' THEN 1 ELSE 0 END) AS offline,
      SUM(CASE WHEN lower(type) LIKE '%olt%' AND lower(status)='online' THEN 1 ELSE 0 END) AS onlineOlts,
      SUM(CASE WHEN lower(type) LIKE '%olt%' AND lower(status)='offline' THEN 1 ELSE 0 END) AS offlineOlts,
      SUM(CASE WHEN (lower(type) LIKE '%router%' OR lower(type) LIKE '%mikrotik%') AND lower(status)='online' THEN 1 ELSE 0 END) AS onlineRouters,
      SUM(CASE WHEN (lower(type) LIKE '%router%' OR lower(type) LIKE '%mikrotik%') AND lower(status)='offline' THEN 1 ELSE 0 END) AS offlineRouters,
      SUM(CASE WHEN (lower(type) LIKE '%link%' OR lower(type) LIKE '%uplink%' OR lower(type) LIKE '%upstream%') AND lower(status)='online' THEN 1 ELSE 0 END) AS onlineLinks,
      SUM(CASE WHEN (lower(type) LIKE '%link%' OR lower(type) LIKE '%uplink%' OR lower(type) LIKE '%upstream%') AND lower(status)='offline' THEN 1 ELSE 0 END) AS offlineLinks,
      COUNT(*) AS total
      FROM network_devices`).first().catch(()=>null),
    Promise.all([
      db.prepare("SELECT COUNT(*) AS total FROM olt_pon_ports").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM pon_port_customers").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM splitters").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM inventory_items WHERE quantity <= min_quantity").first().catch(()=>null),
      db.prepare("SELECT COALESCE(SUM(net_salary),0) AS total FROM payroll WHERE status='pending'").first().catch(()=>null),
      db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM payments").first().catch(()=>null),
      db.prepare("SELECT COUNT(DISTINCT customer_id) AS total FROM payments WHERE payment_date >= date('now','start of month') AND payment_status='completed'").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM customers WHERE status='active' AND expire_date IS NOT NULL AND date(expire_date)<date('now')").first().catch(()=>null),
      db.prepare("SELECT COALESCE(SUM(monthly_bill),0) AS total FROM customers WHERE status='active'").first().catch(()=>null),
      db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE payment_date >= date('now','start of month') AND payment_status='completed'").first().catch(()=>null),
      db.prepare(`SELECT COALESCE(z.name,'Unassigned') AS name,COUNT(*) AS total FROM tickets t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN config_options bx ON bx.id=c.box_id AND bx.category='box' LEFT JOIN config_options sz ON sz.id=bx.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' WHERE lower(t.status) IN ('open','pending','in_progress') GROUP BY z.name ORDER BY total DESC LIMIT 8`).all().then(r=>r.results).catch(()=>[]),
      db.prepare(`SELECT COALESCE(sz.name,'Unassigned') AS name,COUNT(*) AS total FROM tickets t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN config_options bx ON bx.id=c.box_id AND bx.category='box' LEFT JOIN config_options sz ON sz.id=bx.parent_id AND sz.category='sub-zone' WHERE lower(t.status) IN ('open','pending','in_progress') GROUP BY sz.name ORDER BY total DESC LIMIT 8`).all().then(r=>r.results).catch(()=>[]),
      db.prepare(`SELECT COALESCE(s.name,'Unassigned') AS name,COUNT(*) AS total FROM tickets t LEFT JOIN staff s ON s.id=t.assigned_to WHERE lower(t.status) IN ('resolved','closed') GROUP BY s.name ORDER BY total DESC LIMIT 8`).all().then(r=>r.results).catch(()=>[]),
      db.prepare(`SELECT subject AS name,COUNT(*) AS total FROM tickets WHERE created_at >= date('now','start of month') GROUP BY subject ORDER BY total DESC LIMIT 8`).all().then(r=>r.results).catch(()=>[])
    ])
  ]);
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";
import { getDashboardStats, getTickets } from "../lib/db";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const db = env.DB;
  const session = await getStaffSession(env as AuthEnv, request).catch(() => null);
  const [stats, tickets, unpaid, unpaidClientCount, monthly, finance, billingCounts, statuses, network, operations] = await Promise.all([
    getDashboardStats(db),
    getTickets(db).catch(() => []),
    db.prepare(`SELECT c.id,c.name,c.phone,COALESCE(SUM(i.amount),0) AS bill,COALESCE(SUM(MAX(0,i.amount-COALESCE(p.received,0))),0) AS due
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
      SUM(CASE WHEN lower(status)='offline' THEN 1 ELSE 0 END) AS offline,
      SUM(CASE WHEN lower(type) LIKE '%olt%' AND lower(status)='online' THEN 1 ELSE 0 END) AS onlineOlts,
      SUM(CASE WHEN lower(type) LIKE '%olt%' AND lower(status)='offline' THEN 1 ELSE 0 END) AS offlineOlts,
      SUM(CASE WHEN (lower(type) LIKE '%router%' OR lower(type) LIKE '%mikrotik%') AND lower(status)='online' THEN 1 ELSE 0 END) AS onlineRouters,
      SUM(CASE WHEN (lower(type) LIKE '%router%' OR lower(type) LIKE '%mikrotik%') AND lower(status)='offline' THEN 1 ELSE 0 END) AS offlineRouters,
      SUM(CASE WHEN (lower(type) LIKE '%link%' OR lower(type) LIKE '%uplink%' OR lower(type) LIKE '%upstream%') AND lower(status)='online' THEN 1 ELSE 0 END) AS onlineLinks,
      SUM(CASE WHEN (lower(type) LIKE '%link%' OR lower(type) LIKE '%uplink%' OR lower(type) LIKE '%upstream%') AND lower(status)='offline' THEN 1 ELSE 0 END) AS offlineLinks,
      COUNT(*) AS total
      FROM network_devices`).first().catch(()=>null),
    Promise.all([
      db.prepare("SELECT COUNT(*) AS total FROM olt_pon_ports").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM pon_port_customers").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM splitters").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM inventory_items WHERE quantity <= min_quantity").first().catch(()=>null),
      db.prepare("SELECT COALESCE(SUM(net_salary),0) AS total FROM payroll WHERE status='pending'").first().catch(()=>null),
      db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM payments").first().catch(()=>null),
      db.prepare("SELECT COUNT(DISTINCT customer_id) AS total FROM payments WHERE payment_date >= date('now','start of month') AND payment_status='completed'").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM customers WHERE status='active' AND expire_date IS NOT NULL AND date(expire_date)<date('now')").first().catch(()=>null),
      db.prepare("SELECT COALESCE(SUM(monthly_bill),0) AS total FROM customers WHERE status='active'").first().catch(()=>null),
      db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE payment_date >= date('now','start of month') AND payment_status='completed'").first().catch(()=>null),
      db.prepare(`SELECT COALESCE(z.name,'Unassigned') AS name,COUNT(*) AS total FROM tickets t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN config_options bx ON bx.id=c.box_id AND bx.category='box' LEFT JOIN config_options sz ON sz.id=bx.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' WHERE lower(t.status) IN ('open','pending','in_progress') GROUP BY z.name ORDER BY total DESC LIMIT 8`).all().then(r=>r.results).catch(()=>[]),
      db.prepare(`SELECT COALESCE(sz.name,'Unassigned') AS name,COUNT(*) AS total FROM tickets t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN config_options bx ON bx.id=c.box_id AND bx.category='box' LEFT JOIN config_options sz ON sz.id=bx.parent_id AND sz.category='sub-zone' WHERE lower(t.status) IN ('open','pending','in_progress') GROUP BY sz.name ORDER BY total DESC LIMIT 8`).all().then(r=>r.results).catch(()=>[]),
      db.prepare(`SELECT COALESCE(s.name,'Unassigned') AS name,COUNT(*) AS total FROM tickets t LEFT JOIN staff s ON s.id=t.assigned_to WHERE lower(t.status) IN ('resolved','closed') GROUP BY s.name ORDER BY total DESC LIMIT 8`).all().then(r=>r.results).catch(()=>[]),
      db.prepare(`SELECT subject AS name,COUNT(*) AS total FROM tickets WHERE created_at >= date('now','start of month') GROUP BY subject ORDER BY total DESC LIMIT 8`).all().then(r=>r.results).catch(()=>[])
    ])
  ]);
  const internetChecks = await Promise.all([
    ["Google","https://www.google.com/generate_204"],
    ["Facebook","https://www.facebook.com/"],
    ["YouTube","https://www.youtube.com/generate_204"]
  ].map(async ([name, endpoint]) => {
    const started = Date.now();
    try {
      const response = await fetch(endpoint, { method: "HEAD", signal: AbortSignal.timeout(3500), redirect: "follow" });
      return { name, status: response.status < 500 ? "reachable" : "unreachable", latency: Date.now() - started };
    } catch {
      return { name, status: "unreachable", latency: null };
    }
  }));
  return {stats,tickets,unpaid,unpaidClientCount,monthly,finance:finance||{collected:0,due:0,billed:0},billingCounts:billingCounts||{billingClients:0,paidClients:0,partialClients:0},statuses,network:network||{},operations,internetChecks,cardPermissions:session?.permissions||[]};
}

const money=(v:unknown)=>"৳ "+Number(v||0).toLocaleString("en-BD",{maximumFractionDigits:2});
export default function DashboardPage() {
  const {stats,tickets,unpaid,unpaidClientCount,monthly,finance,billingCounts,statuses,network,operations,internetChecks,cardPermissions}=useLoaderData<typeof loader>();
  const customerStatusCount=(status:string)=>Number(statuses.find((item:any)=>String(item.status||"").toLowerCase()===status)?.total||0);
  const cards=[
    ["Total Client",stats.customers,"All registered clients","blue","♙","/customers"],
    ["Running Clients",stats.activeCustomers,"Active subscriptions","teal","✓","/customers?status=active"],
    ["Inactive Clients",customerStatusCount("inactive"),"Clients marked inactive","purple","⊗","/customers?status=inactive"],
    ["Waiver Clients",customerStatusCount("waiver"),"Waiver status clients","dark","⊘","/customers"],
    ["New Client",Number(monthly.find((m:any)=>String(m.month)===new Date().toISOString().slice(0,7))?.total||0),"Recently registered this month","blue","+","/customers/new"],
    ["Renewed Clients",Number(operations[6]?.total||0),"Clients who paid this month","teal","↻","/billing/collections"],
    ["Deactivated Clients",customerStatusCount("deactivated"),"Deactivated status clients","purple","◉","/customers?status=inactive"],
    ["Left Clients",customerStatusCount("left"),"Clients marked as left","dark","↩","/customers?status=left"],
    ["Billing Clients",Number(billingCounts.billingClients||0),"Clients with invoices","blue","▤","/billing/list"],
    ["Paid Clients",Number(billingCounts.paidClients||0),"Clients with paid invoices","teal","✓","/billing/list?payment_status=paid"],
    ["Partially Paid",Number(billingCounts.partialClients||0),"Clients with partial payment","purple","◒","/billing/list?payment_status=partial"],
    ["Unpaid Clients",unpaidClientCount,"Clients with an outstanding balance","dark","৳","/billing/list?payment_status=due"],
    ["Online Devices",Number(stats.onlineDevices||0),"Online registered network devices","blue","▥","/network"],
    ["Blocked Clients",customerStatusCount("blocked"),"Clients marked as blocked","teal","⊘","/customers?status=blocked"],
    ["Bill Date Expire",Number(operations[7]?.total||0),"Active clients past expiry date","purple","◷","/billing/list"],
    ["Unpaid Extension","—","Extension metrics unavailable","dark","◷","/billing/list?payment_status=due"],
    ["Total POP",Number(network.pops||0),"Registered POP locations","blue","⌖","/pop/list"],
    ["Total POP Clients",Number(operations[1]?.total||0),"Customer records linked to PON ports","teal","♧","/pop/list"],
    ["Enabled POP Clients","—","Enablement metrics unavailable","purple","✓","/pop/list"],
    ["Disabled POP Clients","—","Enablement metrics unavailable","dark","×","/pop/list"]
  ];
  const dashboardKey=(label:unknown)=>"dashboard.cards."+String(label).toLowerCase().replace(/[^a-z0-9]+/g,"_").replace(/^_|_$/g,"")+".view";
  const allowedCards=new Set(cardPermissions as string[]);
  const visibleCards=allowedCards.has("*")?cards:cards.filter(([label])=>allowedCards.has(dashboardKey(label)));
  const maxMonth=Math.max(1,...monthly.map((m:any)=>Number(m.total)));
  const fmtMonth=(m:string)=>{const [y,mo]=m.split("-");return new Date(Number(y),Number(mo)-1,1).toLocaleString("en",{month:"short"});};
  return <div className="full-dash">
    <style>{`
      .full-dash{color:#173047}.fd-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 14px}.fd-head h1{font-size:24px;margin:0;font-weight:700}.fd-action{background:#1e415c;color:#fff;padding:8px 12px;border-radius:18px;font-size:13px;font-weight:700}.fd-muted{font-size:12px;color:#6b7786;margin-top:4px}
      .fd-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:13px 16px;margin-bottom:22px}
      .fd-card{color:#173047;border-radius:14px;min-height:82px;padding:11px 11px 22px;background:linear-gradient(145deg,#fff,#f8fbfd);border:1px solid #dce7ee;box-shadow:0 5px 16px #123c560d;position:relative;overflow:hidden;display:block;transition:transform .16s,box-shadow .16s}.fd-card:before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;background:#0b91a5}.fd-card:hover{transform:translateY(-2px);box-shadow:0 9px 22px #123c561a}
      .fd-card.blue:before{background:#0788b5}.fd-card.teal:before{background:#0b9b8d}.fd-card.purple:before{background:#7756c8}.fd-card.dark:before{background:#31566c}.fd-card.orange:before{background:#d97736}
      .fd-cardtop{display:flex;align-items:center;gap:9px}.fd-icon{font-size:18px;font-weight:800;width:34px;height:34px;display:grid;place-items:center;border-radius:10px;background:#e7f4f7;color:#087f99;line-height:1}.fd-card.teal .fd-icon{background:#e5f7f2;color:#0b897c}.fd-card.purple .fd-icon{background:#f0ebfb;color:#6d4ab8}.fd-card.dark .fd-icon{background:#eaf0f4;color:#31566c}.fd-card.orange .fd-icon{background:#fff1e6;color:#bd5b27}.fd-label{font-size:12px;line-height:1.2;font-weight:700;color:#526777}.fd-number{font-size:24px;line-height:1.08;margin:6px 0 0 43px;font-weight:800;letter-spacing:-.4px;color:#173047}.fd-note{position:absolute;bottom:0;left:0;right:0;background:#f1f6f8;color:#738593;font-size:10px;text-align:left;padding:4px 8px 4px 12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fd-monitor{margin:0 0 18px;padding:15px;border-radius:17px;background:linear-gradient(135deg,#102d43,#174b63 60%,#126b78);color:#f4fbff;box-shadow:0 10px 28px #123c5624}.fd-monitor-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px}.fd-monitor-head h2{font-size:17px;margin:0;font-weight:800}.fd-monitor-head span{font-size:10px;color:#b9dce5}.fd-monitor-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.fd-monitor-card{min-width:0;padding:11px;border:1px solid #ffffff20;border-radius:12px;background:#ffffff0c}.fd-monitor-top{display:flex;align-items:center;justify-content:space-between;gap:5px}.fd-monitor-name{font-size:12px;font-weight:700;color:#eaf7fb}.fd-monitor-value{font-size:21px;font-weight:800;margin-top:8px;line-height:1.1}.fd-monitor-meta{font-size:10px;color:#b7d2dc;margin-top:5px}.fd-monitor-pill{font-size:9px;padding:3px 6px;border-radius:20px;background:#ffffff16;color:#d5eaf0;white-space:nowrap}.fd-monitor-pill.up{background:#0d8b6b45;color:#9cf0ce}.fd-monitor-pill.down{background:#a52e3d55;color:#ffc0c7}.fd-monitor-foot{font-size:10px;color:#a9c8d3;margin-top:11px;line-height:1.45}
      .fd-panel{background:#fff;border:1px solid #d9e5ed;border-radius:12px;margin:0;padding:14px;box-shadow:0 5px 18px #123c5610;min-width:0}.fd-panel h2{font-size:17px;margin:0 0 12px;font-weight:700}
      .fd-two{display:grid;grid-template-columns:1fr;gap:14px;margin:0 0 18px}.fd-two .fd-panel{min-height:235px}.fd-chart{height:190px;display:flex;align-items:end;gap:7px;padding:8px 4px 0;border-bottom:1px solid #cfd5dc;overflow-x:auto}.fd-barwrap{flex:1;min-width:20px;height:100%;display:flex;flex-direction:column;justify-content:end;align-items:center;gap:4px}.fd-bar{width:min(100%,28px);border-radius:0;background:#0c9fe5;min-height:2px}.fd-barval{font-size:11px;color:#657286}.fd-month{font-size:11px;color:#25364a}
      .fd-finance{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:13px 16px;margin-bottom:15px}.fd-fin{color:#fff;padding:9px 10px 22px;min-height:67px;border-radius:5px;background:linear-gradient(115deg,#0099c9,#22bbcc);position:relative;box-shadow:0 3px 7px #17233d26}.fd-fin:nth-child(4n+2){background:linear-gradient(115deg,#21aaa7,#2bb9b2)}.fd-fin:nth-child(4n+3){background:linear-gradient(115deg,#7652d1,#9180d7)}.fd-fin:nth-child(4n){background:linear-gradient(115deg,#4e5962,#626c74)}.fd-fin small{font-size:13px}.fd-fin strong{display:block;font-size:22px;margin-top:2px;line-height:1.1}.fd-fin em{position:absolute;bottom:0;left:0;right:0;background:#00000017;text-align:center;font-size:11px;padding:3px;font-style:normal}
      .fd-ops-grid{display:grid;grid-template-columns:1fr;gap:14px;margin:0 0 18px}.fd-ops-grid>.fd-panel{min-height:210px}.fd-data-list{display:grid;gap:8px}.fd-data-list>div{display:flex;justify-content:space-between;border-bottom:1px solid #e8edf1;padding:8px;font-size:13px}.fd-data-list strong{color:#1385b0}.fd-status-stack{display:grid;grid-template-rows:repeat(4,1fr);gap:6px}.fd-mini{display:flex;align-items:center;gap:12px;color:white;padding:7px 10px;border-radius:5px;box-shadow:0 3px 7px #17233d26}.fd-mini.red{background:linear-gradient(110deg,#df3329,#c5241d)}.fd-mini.orange{background:linear-gradient(110deg,#ef8d00,#b57317)}.fd-mini>b{font-size:28px;line-height:1}.fd-mini span{font-size:13px;flex:1}.fd-mini strong{display:block;font-size:20px;line-height:1.05}.fd-mini small{display:block;text-align:center;font-size:9px;background:#00000017;margin:3px -10px -7px;padding:3px;font-size:11px}.fd-solver-chart{display:grid;gap:12px;padding:10px 4px}.fd-solver-row{display:grid;grid-template-columns:110px 1fr 28px;align-items:center;gap:8px;font-size:11px}.fd-solver-row>div{height:12px;border-left:1px solid #cfd5dc;border-bottom:1px solid #cfd5dc}.fd-solver-row i{display:block;height:11px;background:#159be5;min-width:3px}.fd-solver-row strong{text-align:right;color:#159be5}.fd-active-chart{height:190px;display:flex;align-items:end;justify-content:center;border-bottom:1px solid #cfd5dc}.fd-active-chart>div{height:90%;width:90px;display:flex;flex-direction:column;align-items:center;justify-content:end;gap:4px}.fd-active-chart span{font-size:12px;color:#16845a}.fd-active-chart i{display:block;width:38px;background:#42c3b0;min-height:3px}.fd-active-chart small{font-size:10px}
      .fd-tablewrap{overflow:auto;max-height:300px}.fd-table{border-collapse:collapse;width:100%;font-size:11px;min-width:440px}.fd-table th{background:#24465d;color:#fff;text-align:left;padding:10px 8px;position:sticky;top:0}.fd-table td{padding:9px 8px;border-bottom:1px solid #e9edf1}.fd-empty{text-align:center;color:#8995a5;padding:22px;font-size:13px}.fd-section-title{font-size:20px;margin:18px 0 10px}
      @media(min-width:1000px){.fd-ops-grid{grid-template-columns:repeat(4,minmax(0,1fr))}}@media(min-width:760px){.fd-grid{grid-template-columns:repeat(4,minmax(0,1fr))}.fd-two{grid-template-columns:1fr 1fr}.fd-chart{height:220px}.fd-finance{grid-template-columns:repeat(4,minmax(0,1fr))}}
      @media(max-width:420px){.fd-grid{gap:9px}.fd-card{min-height:72px;padding:8px 7px 20px}.fd-icon{width:30px;height:30px;font-size:16px}.fd-number{margin-left:39px;font-size:21px}.fd-label{font-size:11px}.fd-monitor{padding:11px}.fd-monitor-grid{gap:7px}.fd-monitor-card{padding:9px}.fd-monitor-value{font-size:18px}}
      /* Touch-first dashboard layout: keep cards readable even when mobile browsers request desktop layout. */
      @media (pointer:coarse) and (max-width:1100px){
        .fd-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:16px}
        .fd-card{min-height:78px;padding:9px 8px 21px}
        .fd-number{font-size:22px}
        .fd-ops-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:14px}
        .fd-ops-grid>.fd-panel{min-height:0;padding:12px}
        .fd-ops-grid>.fd-status-stack{grid-column:1/-1;grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:none;gap:8px}
        .fd-empty{padding:12px 8px}
        .fd-panel h2{font-size:15px}
        .fd-two{gap:10px;margin-bottom:14px}
        .fd-two>.fd-panel{min-height:0}
        .fd-chart{height:160px}
        .fd-finance{gap:10px}
        .fd-monitor{margin-bottom:14px}
      }
      @media (pointer:coarse) and (min-width:700px) and (max-width:1100px) and (min-height:901px){
        .fd-grid{grid-template-columns:repeat(3,minmax(0,1fr))}
        .fd-ops-grid>.fd-status-stack{grid-column:auto;grid-template-columns:1fr;grid-template-rows:repeat(4,1fr)}
        .fd-two{grid-template-columns:1fr 1fr}
        .fd-finance{grid-template-columns:repeat(3,minmax(0,1fr))}
      }
      @media (pointer:coarse) and (max-height:900px) and (max-width:1100px){
        .fd-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
        .fd-ops-grid>.fd-status-stack{grid-column:1/-1;grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:none}
        .fd-two{grid-template-columns:1fr}
        .fd-finance{grid-template-columns:repeat(2,minmax(0,1fr))}
      }

    `}</style>
    <header className="fd-head"><div><h1>Dashboard</h1><div className="fd-muted">JupiterBD · ISP Management</div></div></header>
    <section className="fd-monitor">
      <div className="fd-monitor-head"><h2>Network Operations Center</h2><span>DEVICE SETUP READY</span></div>
      <div className="fd-monitor-grid">
        <Link to="/network" className="fd-monitor-card">
          <div className="fd-monitor-top"><span className="fd-monitor-name">OLT Monitoring</span><span className="fd-monitor-pill">{Number(network.olts||0)} REGISTERED</span></div>
          <div className="fd-monitor-value">{Number(network.olts||0)>0?`${Number(network.onlineOlts||0)} / ${Number(network.olts||0)}`:"Not configured"}</div><div className="fd-monitor-meta">{Number(network.olts||0)>0?"Last saved ERP status · Add SNMP polling for live health":"Add OLT later from Network configuration"}</div>
        </Link>
        <Link to="/network" className="fd-monitor-card">
          <div className="fd-monitor-top"><span className="fd-monitor-name">Core Router</span><span className="fd-monitor-pill">{Number(network.routers||0)} REGISTERED</span></div>
          <div className="fd-monitor-value">{Number(network.routers||0)>0?`${Number(network.onlineRouters||0)} / ${Number(network.routers||0)}`:"Not configured"}</div><div className="fd-monitor-meta">{Number(network.routers||0)>0?"Last saved ERP status · Live polling requires connection":"Add MikroTik later from Network configuration"}</div>
        </Link>
        <Link to="/network" className="fd-monitor-card">
          <div className="fd-monitor-top"><span className="fd-monitor-name">Link Monitoring</span><span className="fd-monitor-pill">{Number(network.onlineLinks||0)+Number(network.offlineLinks||0)} TRACKED</span></div>
          <div className="fd-monitor-value">{Number(network.onlineLinks||0)+Number(network.offlineLinks||0)>0? <>{Number(network.onlineLinks||0)} <span style={{fontSize:12,color:"#9cf0ce"}}>UP</span> · {Number(network.offlineLinks||0)} <span style={{fontSize:12,color:"#ffc0c7"}}>DOWN</span></>:"Not configured"}</div><div className="fd-monitor-meta">Add network links later to enable status tracking</div>
        </Link>
      </div>
      <div className="fd-monitor-foot">Router, OLT, ONU and link status will appear here only when real device telemetry or verified monitoring data is connected. No external website response time is presented as ISP network latency.</div>
    </section>
    <section className="fd-grid">{visibleCards.map(([label,value,note,color,icon,to])=><Link to={String(to)} className={"fd-card "+color} key={String(label)} title={"Open "+String(label)}><div className="fd-cardtop"><span className="fd-icon">{icon}</span><span className="fd-label">{label}</span></div><div className="fd-number">{typeof value==="number"?value.toLocaleString("en-BD"):value}</div><div className="fd-note">{note}</div></Link>)}</section>
    <section className="fd-ops-grid">
      <div className="fd-panel"><h2>Zone Wise Problem Occurrence</h2>{operations[10]?.length?<div className="fd-data-list">{operations[10].map((row:any)=><div key={row.name}><span>{row.name}</span><strong>{row.total}</strong></div>)}</div>:<div className="fd-empty">No data</div>}</div>
      <div className="fd-panel"><h2>Sub-Zone Wise Problem Occurrence</h2>{operations[11]?.length?<div className="fd-data-list">{operations[11].map((row:any)=><div key={row.name}><span>{row.name}</span><strong>{row.total}</strong></div>)}</div>:<div className="fd-empty">No data</div>}</div>
      <div className="fd-status-stack">
        <Link to="/support" className="fd-mini red"><b>▣</b><span>Pending Tickets<strong>{tickets.filter((t:any)=>String(t.status).toLowerCase()==="pending").length}</strong><small>Support requests waiting</small></span></Link>
        <Link to="/support" className="fd-mini orange"><b>⟳</b><span>Processing Tickets<strong>{tickets.filter((t:any)=>["in_progress","processing"].includes(String(t.status).toLowerCase())).length}</strong><small>Support requests in progress</small></span></Link>
        <Link to="/modules/tasks" className="fd-mini red"><b>☷</b><span>Pending Task<strong>—</strong><small>Task data not available</small></span></Link>
        <Link to="/modules/tasks" className="fd-mini orange"><b>⟳</b><span>Processing Task<strong>—</strong><small>Task data not available</small></span></Link>
      </div>
      <div className="fd-panel"><h2>Monthly Problem Occurrence</h2>{operations[13]?.length?<div className="fd-data-list">{operations[13].map((row:any)=><div key={row.name}><span>{row.name}</span><strong>{row.total}</strong></div>)}</div>:<div className="fd-empty">No data</div>}</div>
    </section>
    <div className="fd-two">
      <section className="fd-panel"><h2>Most Problem Solver (Quantity)</h2>{operations[12]?.length?<div className="fd-solver-chart">{operations[12].map((row:any)=><div className="fd-solver-row" key={row.name}><span>{row.name}</span><div><i style={{width:(Number(row.total)/Math.max(1,...operations[12].map((item:any)=>Number(item.total)))*100)+"%"}}/></div><strong>{row.total}</strong></div>)}</div>:<div className="fd-empty">No data</div>}</section>
      <section className="fd-panel"><h2>Monthly New Client</h2><div className="fd-chart">{monthly.map((m:any)=><div className="fd-barwrap" key={m.month}><span className="fd-barval">{m.total}</span><div className="fd-bar" style={{height:(Number(m.total)/maxMonth*78)+"%"}}/><span className="fd-month">{fmtMonth(m.month)}</span></div>)}</div>{!monthly.length&&<div className="fd-empty">No monthly customer data.</div>}</section>
    </div>
    <div className="fd-two">
      <section className="fd-panel"><h2>Company Performance (Active Client)</h2><div className="fd-active-chart"><div style={{height:"100%"}}><span>{Number(stats.activeCustomers||0)}</span><i style={{height:Math.max(3,Math.min(100,Number(stats.activeCustomers||0)/Math.max(1,Number(stats.customers||1))*100))+"%"}}></i><small>Current</small></div></div></section>
      <section className="fd-panel"><h2>Top 20 Unpaid Client</h2><div className="fd-tablewrap"><table className="fd-table"><thead><tr><th>User Name</th><th>Mobile</th><th>Bill Amount</th><th>Due Amount</th></tr></thead><tbody>{unpaid.map((c:any)=><tr key={c.id}><td><Link to={"/customers/"+c.id}>{c.name}</Link></td><td>{c.phone||"—"}</td><td>{money(c.bill)}</td><td>{money(c.due)}</td></tr>)}</tbody></table>{!unpaid.length&&<div className="fd-empty">No unpaid invoice records.</div>}</div></section>
    </div>
    <h2 className="fd-section-title">Monthly Account Summary</h2>
    <section className="fd-finance">
      {[
        ["Monthly Bill",money(operations[8]?.total),"Active clients monthly billing","/billing/list"],
        ["Collected Bill",money(operations[9]?.total),"Payments received this month","/billing/collections"],
        ["Discount","—","Discount records","/billing/list"],
        ["Total Due",money(finance.due),"Outstanding invoices","/billing/list?payment_status=due"],
        ["Service Sales Invoice","—","Service sales","/modules/sales-service"],
        ["Product Sales Invoice","—","Product sales","/modules/sales-service"],
        ["Income","—","Income records","/modules/income"],
        ["Expense","—","Expense records","/modules/expense"],
        ["Credited Amount","—","POP credit records","/pop/funding"],
        ["POP Fund","—","POP funds","/pop/funding"],
        ["POP Bill","—","POP billing","/pop/payments"],
        ["Receivable Amount","—","POP receivables","/pop/settlement"],
        ["Bandwidth Provider Bill","—","Provider billing","/modules/bandwidth-buy"],
        ["Bandwidth Provider Due","—","Provider due","/modules/bandwidth-buy"],
        ["Bandwidth POP Bill","—","POP bandwidth billing","/modules/bandwidth-sale"],
        ["Paid Salary","—","Payroll","/modules/hr-payroll"],
        ["SMS Balance","—","SMS service","/modules/sms"],
        ["Purchase Payable Due","—","Purchase payables","/modules/purchase"],
        ["Purchase Paid Amount","—","Purchase payments","/modules/purchase"],
        ["Cash On Hand","—","Daily account","/modules/daily-account"]
      ].map(([label,value,note,to])=><Link to={String(to)} className="fd-fin" key={String(label)}><small>{label}</small><strong>{value}</strong><em>{note} · Open</em></Link>)}
    </section>
  </div>;
}

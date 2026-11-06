import { useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getDashboardStats, getTickets } from "../lib/db";

export async function loader({ context }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const [stats, tickets] = await Promise.all([
    getDashboardStats(env.DB),
    getTickets(env.DB).catch(() => [])
  ]);
  return { stats, tickets };
}

export default function DashboardPage() {
  const { stats, tickets } = useLoaderData<typeof loader>();
  const cards = [
    { label: "Total Clients", value: stats.customers, note: "Registered customers", icon: "♙", color: "blue" },
    { label: "Active Clients", value: stats.activeCustomers, note: "Active subscriptions", icon: "◉", color: "green" },
    { label: "Unpaid Invoices", value: stats.unpaidInvoices, note: "Invoices awaiting payment", icon: "▤", color: "orange" },
    { label: "Open Tickets", value: stats.openTickets, note: "Needs support attention", icon: "✉", color: "purple" },
    { label: "Network Devices", value: stats.devices, note: "Registered devices", icon: "⌁", color: "cyan" },
    { label: "Online Devices", value: stats.onlineDevices, note: "Reported online", icon: "⌁", color: "teal" },
  ];
  return (
    <div className="dash">
      <style>{`
        .dash{color:#17233d}.dash-head{display:flex;justify-content:space-between;align-items:center;gap:16px;margin-bottom:22px;flex-wrap:wrap}
        .dash h1{font-size:25px;margin:0 0 5px;font-weight:800;letter-spacing:-.5px}.dash-sub{color:#7b879d;font-size:13px}
        .dash-date{border:1px solid #e4eaf3;background:#fff;padding:10px 13px;border-radius:10px;color:#52617a;font-size:12px;font-weight:600}
        .dash-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-bottom:18px}
        .dash-stat{padding:19px;border-radius:13px;color:#fff;min-height:122px;box-shadow:0 8px 20px #1d35570d;position:relative;overflow:hidden}
        .dash-stat:after{content:"";position:absolute;width:105px;height:105px;border:1px solid #ffffff30;border-radius:50%;right:-24px;top:-34px}
        .dash-stat.blue{background:linear-gradient(130deg,#1684ed,#1459d9)}.dash-stat.green{background:linear-gradient(130deg,#20b978,#07966d)}
        .dash-stat.orange{background:linear-gradient(130deg,#ff9b24,#ed6b12)}.dash-stat.purple{background:linear-gradient(130deg,#8660e8,#6342c8)}
        .dash-stat.cyan{background:linear-gradient(130deg,#13a9c7,#087f9e)}.dash-stat.teal{background:linear-gradient(130deg,#12a88a,#07836c)}
        .dash-stat-top{display:flex;justify-content:space-between;align-items:center}.dash-stat-label{font-size:13px;font-weight:700;opacity:.94}
        .dash-icon{font-size:23px;background:#ffffff25;width:39px;height:39px;border-radius:11px;display:grid;place-items:center}
        .dash-value{font-size:29px;font-weight:800;margin-top:12px;letter-spacing:-.5px}.dash-note{font-size:11px;opacity:.85;margin-top:3px}
        .dash-panels{display:grid;grid-template-columns:minmax(0,1.45fr) minmax(280px,1fr);gap:16px}
        .dash-panel{background:#fff;border:1px solid #e7ecf4;border-radius:13px;padding:19px;min-width:0;box-shadow:0 4px 15px #1d355708}
        .dash-panel h2{font-size:15px;margin:0 0 4px;font-weight:800}.dash-panel-sub{font-size:11px;color:#8792a6;margin-bottom:16px}
        .dash-health{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
        .dash-health-item{background:#f7f9fd;border:1px solid #edf1f7;border-radius:10px;padding:14px}
        .dash-health-label{font-size:11px;color:#78869d}.dash-health-value{font-size:22px;font-weight:800;margin-top:5px;color:#1c2b49}
        .dash-progress{height:7px;border-radius:8px;background:#e8edf5;margin-top:10px;overflow:hidden}.dash-progress span{display:block;height:100%;background:#1da879;border-radius:8px}
        .dash-ticket{display:flex;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid #eff2f7;align-items:flex-start}
        .dash-ticket:last-child{border-bottom:0}.dash-ticket-title{font-size:12px;font-weight:700;color:#293750}.dash-ticket-meta{font-size:10px;color:#8994a8;margin-top:4px}
        .dash-pill{font-size:10px;font-weight:700;padding:4px 7px;border-radius:20px;background:#fff1df;color:#c16b12;white-space:nowrap}
        .dash-empty{padding:22px 8px;text-align:center;color:#8a96a9;font-size:12px}
        .dash-bottom{margin-top:16px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
        .dash-mini{background:#fff;border:1px solid #e7ecf4;border-radius:12px;padding:15px}.dash-mini-label{font-size:11px;color:#7c899f}.dash-mini-value{font-size:20px;font-weight:800;margin-top:5px}
        @media(max-width:900px){.dash-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.dash-panels{grid-template-columns:1fr}}
        @media(max-width:560px){.dash-grid{grid-template-columns:1fr 1fr;gap:9px}.dash-stat{padding:13px;min-height:110px}.dash-value{font-size:23px}.dash-stat-label{font-size:11px}.dash-icon{width:32px;height:32px;font-size:18px}.dash-panel{padding:14px}.dash-bottom{grid-template-columns:1fr 1fr}.dash h1{font-size:22px}}
        @media(max-width:380px){.dash-grid{grid-template-columns:1fr}.dash-bottom{grid-template-columns:1fr}}
      `}</style>
      <div className="dash-head">
        <div><h1>Dashboard</h1><div className="dash-sub">Welcome to JupiterBD ISP Management System</div></div>
        <div className="dash-date">◷ &nbsp; Live database summary</div>
      </div>
      <section className="dash-grid">
        {cards.map((card) => <article className={`dash-stat ${card.color}`} key={card.label}>
          <div className="dash-stat-top"><span className="dash-stat-label">{card.label}</span><span className="dash-icon">{card.icon}</span></div>
          <div className="dash-value">{Number(card.value || 0).toLocaleString("en-BD")}</div>
          <div className="dash-note">{card.note}</div>
        </article>)}
      </section>
      <section className="dash-panels">
        <article className="dash-panel">
          <h2>Network &amp; Operations Overview</h2><div className="dash-panel-sub">Current counts reported by the ERP database</div>
          <div className="dash-health">
            <div className="dash-health-item"><div className="dash-health-label">Online network devices</div><div className="dash-health-value">{stats.onlineDevices} / {stats.devices}</div><div className="dash-progress"><span style={{width:`${stats.devices ? Math.min(100,stats.onlineDevices/stats.devices*100) : 0}%`}} /></div></div>
            <div className="dash-health-item"><div className="dash-health-label">Active customers</div><div className="dash-health-value">{stats.activeCustomers} / {stats.customers}</div><div className="dash-progress"><span style={{width:`${stats.customers ? Math.min(100,stats.activeCustomers/stats.customers*100) : 0}%`}} /></div></div>
            <div className="dash-health-item"><div className="dash-health-label">Registered staff</div><div className="dash-health-value">{stats.staff}</div></div>
            <div className="dash-health-item"><div className="dash-health-label">Recorded payments</div><div className="dash-health-value">{stats.payments}</div></div>
          </div>
        </article>
        <article className="dash-panel">
          <h2>Recent Support Tickets</h2><div className="dash-panel-sub">Latest tickets from the database</div>
          {tickets.length ? tickets.slice(0,5).map((ticket: any) => <div className="dash-ticket" key={ticket.id}>
            <div><div className="dash-ticket-title">{ticket.ticket_number} · {ticket.subject}</div><div className="dash-ticket-meta">{ticket.customer_name || `Customer #${ticket.customer_id}`} · {ticket.status}</div></div>
            <span className="dash-pill">{ticket.priority}</span>
          </div>) : <div className="dash-empty">No support tickets found.</div>}
        </article>
      </section>
      <section className="dash-bottom">
        <div className="dash-mini"><div className="dash-mini-label">Total Invoices</div><div className="dash-mini-value">{stats.invoices.toLocaleString("en-BD")}</div></div>
        <div className="dash-mini"><div className="dash-mini-label">Open Support Tickets</div><div className="dash-mini-value">{stats.openTickets.toLocaleString("en-BD")}</div></div>
        <div className="dash-mini"><div className="dash-mini-label">Registered Network Devices</div><div className="dash-mini-value">{stats.devices.toLocaleString("en-BD")}</div></div>
      </section>
    </div>
  );
}

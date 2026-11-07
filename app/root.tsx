import { Links, Meta, Outlet, Scripts, ScrollRestoration, NavLink, useLoaderData, useLocation } from "react-router";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { getDashboardStats } from "./lib/db";

export const meta: MetaFunction = () => [
  { title: "JupiterBD | ISP Management" },
  { name: "description", content: "JupiterBD ISP Management System" },
];

export async function loader({ context, request }: LoaderFunctionArgs) {
  const pathname = new URL(request.url).pathname;
  if (pathname === "/login" || pathname === "/api/login" || pathname === "/api/bootstrap-admin") {
    return { stats: null };
  }
  const env = context.cloudflare.env as Env;
  const stats = await getDashboardStats(env.DB);
  return { stats };
}

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="bn">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
        <style>{`
          @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Hind+Siliguri:wght@400;500;600;700&display=swap');
          :root{font-family:Inter,'Hind Siliguri',sans-serif;color:#172033;background:#f5f7fb;font-synthesis:none}
          *{box-sizing:border-box}html,body{margin:0;min-height:100%;}body{font-size:14px}a{color:inherit;text-decoration:none}button,input{font:inherit}
          :root{--navy:#101b36;--navy2:#172647;--blue:#2563eb;--muted:#74809a;--line:#e8edf5;--surface:#fff}
          .j-shell{min-height:100vh;display:flex;background:#f5f7fb}
          .j-sidebar{width:258px;background:linear-gradient(180deg,#111d3a 0%,#172849 100%);color:#dbe5f7;display:flex;flex-direction:column;flex-shrink:0;min-height:100vh;position:sticky;top:0;height:100vh}
          .j-brand{height:82px;padding:18px 22px;display:flex;align-items:center;gap:12px;border-bottom:1px solid #ffffff16}
          .j-brand-mark{width:42px;height:42px;border-radius:13px;background:linear-gradient(135deg,#3b82f6,#22c1c3);display:grid;place-items:center;color:white;font-weight:800;font-size:19px;box-shadow:0 7px 18px #0003}
          .j-brand-name{font-size:17px;font-weight:800;letter-spacing:.2px;color:#fff}.j-brand-sub{font-size:10px;color:#9fb0ce;letter-spacing:1.5px;margin-top:3px}
          .j-nav{padding:16px 13px;overflow:auto;flex:1}.j-nav-group{margin-bottom:12px}.j-nav-label{font-size:10px;font-weight:700;letter-spacing:1.4px;color:#8294b6;padding:12px 12px 8px}
          .j-nav a{display:flex;align-items:center;gap:12px;padding:11px 13px;border-radius:10px;color:#aebbd2;margin:3px 0;font-size:13px;font-weight:600;transition:.18s}
          .j-nav a:hover{background:#ffffff12;color:#fff}.j-nav a.active{background:linear-gradient(90deg,#2563eb,#3979ee);color:white;box-shadow:0 7px 18px #1454c544}.j-nav details{margin:3px 0}.j-nav summary{display:flex;align-items:center;gap:12px;padding:11px 13px;border-radius:10px;color:#aebbd2;font-size:13px;font-weight:600;cursor:pointer;list-style:none}.j-nav summary::-webkit-details-marker{display:none}.j-nav summary:hover{background:#ffffff12;color:#fff}.j-nav .j-subnav{padding:3px 0 5px 24px}.j-nav .j-subnav a{font-size:12px;padding:8px 12px;margin:2px 0;border-radius:7px}
          .j-nav-icon{width:20px;text-align:center;font-size:16px}.j-side-foot{padding:16px 18px;border-top:1px solid #ffffff16;font-size:11px;color:#8fa1c1}
          .j-main{min-width:0;flex:1}.j-topbar{height:76px;background:#fff;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;padding:0 32px;gap:18px}
          .j-top-title{font-weight:700;font-size:15px;color:#202b43}.j-top-sub{font-size:11px;color:#8792a8;margin-top:4px}
          .j-top-right{display:flex;align-items:center;gap:16px}.j-live{display:flex;align-items:center;gap:7px;color:#16845a;font-size:12px;font-weight:700;background:#eaf8f1;padding:8px 11px;border-radius:20px}
          .j-live-dot{width:7px;height:7px;border-radius:50%;background:#20b879;box-shadow:0 0 0 3px #20b87922}
          .j-avatar{width:36px;height:36px;border-radius:12px;background:#eaf0ff;color:#275bd4;display:grid;place-items:center;font-weight:800}
          .j-content{padding:28px 32px;max-width:1600px;margin:0 auto}
          @media(max-width:900px){.j-sidebar{width:220px}.j-topbar{padding:0 20px}.j-content{padding:22px 20px}}
          @media(max-width:640px){.j-shell{display:block}.j-sidebar{position:relative;width:100%;height:auto;min-height:0}.j-brand{height:66px}.j-nav{display:flex;gap:12px;padding:9px 12px;overflow-x:auto}.j-nav-group{display:flex;gap:5px;align-items:center;margin:0;flex-shrink:0}.j-nav-label,.j-side-foot{display:none}.j-nav a{white-space:nowrap;padding:9px 12px;margin:0}.j-topbar{height:62px;padding:0 16px}.j-top-sub{display:none}.j-content{padding:18px 14px}}
        `}</style>
      </head>
      <body>{children}<ScrollRestoration /><Scripts /></body>
    </html>
  );
}

const navGroups = [
  { title: "MAIN MENU", items: [
    { to: "/", label: "Dashboard", icon: "⌂", end: true },
    { to: "/modules/configuration", label: "Configuration", icon: "⚙", children: [
      {to:"/configuration/zone",label:"Zone"},{to:"/configuration/sub-zone",label:"Sub Zone"},{to:"/configuration/box",label:"Box"},{to:"/configuration/connection-type",label:"Connection Type"},{to:"/configuration/client-type",label:"Client Type"},{to:"/configuration/protocol-type",label:"Protocol Type"},{to:"/configuration/billing-status",label:"Billing Status"},{to:"/configuration/package",label:"Package"},{to:"/configuration/district",label:"District"},{to:"/configuration/upazila",label:"Upazila"}
    ] },
    { to: "/modules/vas", label: "VAS", icon: "▣" },
    { to: "/customers", label: "Client", icon: "♙", children: [
      { to: "/customers/requests", label: "New Request" },
      { to: "/customers/new", label: "Add New" },
      { to: "/customers", label: "Client List" },
      { to: "/customers?status=left", label: "Left Client" },
      { to: "/customers/scheduler", label: "Scheduler" },
      { to: "/customers/change-requests", label: "Change Request" },
      { to: "/modules/client-portal-manage", label: "Portal Manage" },
    ] },
    { to: "/billing", label: "Billing & Invoice", icon: "▤" },
    { to: "/modules/mikrotik", label: "Mikrotik Server", icon: "⌁" },
    { to: "/modules/hr-payroll", label: "HR & Payroll", icon: "♧" },
    { to: "/modules/olts", label: "OLT Management", icon: "▣" },
    { to: "/network", label: "Network Diagram", icon: "⌘" },
    { to: "/modules/leave", label: "Leave Management", icon: "◷" },
    { to: "/pop/list", label: "POP", icon: "⌖", children: [
      {to:"/pop/package",label:"Package"},
      {to:"/pop/tariff-config",label:"Tariff Config"},
      {to:"/pop/add",label:"Add POP"},
      {to:"/pop/list",label:"POP List"},
      {to:"/pop/funding",label:"POP Funding"},
      {to:"/pop/payments",label:"Client PGW Payments"},
      {to:"/pop/settlement",label:"PGW Transaction Settlement"},
      {to:"/pop/notice",label:"POP Notice"}
    ] },
    { to: "/modules/events", label: "Events & Holidays", icon: "▦" },
    { to: "/modules/tickets", label: "Support & Ticketing", icon: "✉" },
    { to: "/modules/tasks", label: "Task Management", icon: "☷" },
    { to: "/modules/bandwidth-buy", label: "Bandwidth Buy", icon: "⇅" },
    { to: "/modules/bandwidth-sale", label: "Bandwidth Sale", icon: "⇧" },
    { to: "/modules/purchase", label: "Purchase", icon: "🛒" },
    { to: "/modules/inventory", label: "Inventory", icon: "▦" },
    { to: "/modules/assets", label: "Assets", icon: "▣" },
    { to: "/modules/sales-service", label: "Sales & Service", icon: "♧" },
    { to: "/modules/income", label: "Income", icon: "↗" },
    { to: "/modules/expense", label: "Expense", icon: "↘" },
    { to: "/modules/daily-account", label: "Daily Account", icon: "▤" },
    { to: "/modules/accounting", label: "Accounting", icon: "৳" },
    { to: "/modules/reports", label: "Report", icon: "▥" },
    { to: "/modules/sms", label: "SMS Service", icon: "♧" },
    { to: "/modules/affiliation", label: "Affiliation", icon: "♙" },
    { to: "/modules/settings", label: "System", icon: "⚙" },
    { to: "/modules/tutorials", label: "Tutorials", icon: "▶" },
    { to: "/modules/release", label: "Release (v8.2.4)", icon: "⚒" },
  ]},
];

export default function App() {
  const { stats } = useLoaderData<typeof loader>();
  if (useLocation().pathname === "/login") return <Outlet context={{ stats }} />;
  return (
    <div className="j-shell">
      <aside className="j-sidebar">
        <div className="j-brand">
          <div className="j-brand-mark">J</div>
          <div><div className="j-brand-name">JupiterBD</div><div className="j-brand-sub">ISP MANAGEMENT</div></div>
        </div>
        <nav className="j-nav">
          {navGroups.map((group) => (
            <section className="j-nav-group" key={group.title}>
              <div className="j-nav-label">{group.title}</div>
              {group.items.map((item) => item.children ? (
                <details key={item.to} className="j-nav-parent">
                  <summary><span className="j-nav-icon">{item.icon}</span>{item.label}<span style={{marginLeft:"auto"}}>⌄</span></summary>
                  <div className="j-subnav">{item.children.map((child) => <NavLink key={child.to} to={child.to}><span className="j-nav-icon">◦</span>{child.label}</NavLink>)}</div>
                </details>
              ) : (
                <NavLink key={item.to} to={item.to} end={item.end}>
                  <span className="j-nav-icon">{item.icon}</span>{item.label}
                </NavLink>
              ))}
            </section>
          ))}
        </nav>
        <div className="j-side-foot">JupiterBD ISP ERP · Control Center</div>
      </aside>
      <section className="j-main">
        <header className="j-topbar">
          <div><div className="j-top-title">ISP Control Center</div><div className="j-top-sub">Manage your network and subscribers</div></div>
          <div className="j-top-right"><div className="j-live"><span className="j-live-dot"></span> System Workspace</div><div className="j-avatar">JB</div>{useLocation().pathname !== "/login" && <form action="/api/logout" method="post" style={{margin:0}}><button type="submit" style={{border:"1px solid #dce3ee",background:"#fff",borderRadius:8,padding:"8px 11px",fontWeight:700,color:"#34415a",cursor:"pointer"}}>Logout</button></form>}</div>
        </header>
        <main className="j-content"><Outlet context={{ stats }} /></main>
      </section>
    </div>
  );
}

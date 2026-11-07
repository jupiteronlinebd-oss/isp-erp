import { Links, Meta, Outlet, Scripts, ScrollRestoration, NavLink, useLoaderData, useLocation } from "react-router";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { getDashboardStats } from "./lib/db";
import { useEffect, useState } from "react";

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
          .j-menu-toggle{display:none;width:40px;height:40px;border:1px solid var(--line);border-radius:10px;background:#fff;color:#24324b;font-size:21px;cursor:pointer;align-items:center;justify-content:center;flex-shrink:0}.j-sidebar-backdrop{display:none}\n          .j-top-title{font-weight:700;font-size:15px;color:#202b43}.j-top-sub{font-size:11px;color:#8792a8;margin-top:4px}
          .j-top-right{display:flex;align-items:center;gap:16px}.j-live{display:flex;align-items:center;gap:7px;color:#16845a;font-size:12px;font-weight:700;background:#eaf8f1;padding:8px 11px;border-radius:20px}
          .j-live-dot{width:7px;height:7px;border-radius:50%;background:#20b879;box-shadow:0 0 0 3px #20b87922}
          .j-avatar{width:36px;height:36px;border-radius:12px;background:#eaf0ff;color:#275bd4;display:grid;place-items:center;font-weight:800}
          .j-content{padding:28px 32px;max-width:1600px;margin:0 auto}
          @media(max-width:1100px){.j-shell{display:block}.j-sidebar{position:fixed;z-index:1001;left:0;top:0;bottom:0;width:min(82vw,320px);height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;min-height:0;display:flex!important;flex-direction:column!important;overflow:hidden;transform:translateX(-105%);transition:transform .24s ease;box-shadow:12px 0 35px #07142c35;padding-bottom:env(safe-area-inset-bottom)}.j-sidebar.j-sidebar-open{transform:translateX(0)}.j-brand{height:66px;min-height:66px;flex:0 0 66px}.j-nav{display:block;flex:1 1 auto;height:calc(100dvh - 66px - env(safe-area-inset-bottom));min-height:0;max-height:calc(100dvh - 66px - env(safe-area-inset-bottom));gap:0;padding:10px 12px 28px;overflow-y:scroll;overflow-x:hidden;overscroll-behavior-y:contain;-webkit-overflow-scrolling:touch;touch-action:pan-y;scrollbar-width:thin}.j-nav-group{display:block;margin:0 0 10px}.j-nav-label,.j-side-foot{display:none}.j-nav a{white-space:normal;padding:11px 13px;margin:3px 0}.j-nav summary{padding:11px 13px}.j-sidebar-backdrop{display:block;position:fixed;inset:0;z-index:1000;background:#08132680;opacity:0;visibility:hidden;transition:opacity .2s ease,visibility .2s ease}.j-sidebar-backdrop.j-backdrop-open{opacity:1;visibility:visible}.j-menu-toggle{display:inline-flex}.j-topbar{height:62px;padding:0 14px;justify-content:flex-start}.j-topbar>div:first-child{min-width:0;flex:1}.j-top-sub{display:none}.j-top-right{gap:8px}.j-live{display:none}.j-content{padding:18px 14px}}@media(min-width:1101px){.j-sidebar{transform:none!important}.j-sidebar-backdrop{display:none!important}}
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
    { to: "/billing/list", label: "Billing & Invoice", icon: "▤", children: [
      { to: "/billing/list", label: "Billing List" },
      { to: "/billing", label: "Invoice Management" },
      { to: "/billing/collections", label: "Daily Bill Collection" },
      { to: "/payments/approvals", label: "Payment Approvals" },
      { to: "/payments/transfers", label: "Account Transfers" },
      { to: "/finance-controls", label: "Finance Ledger & Archive" },
      { to: "/demo-finance", label: "DEMO Branch / POP Finance" }
    ] },
    { to: "/modules/mikrotik", label: "Mikrotik Server", icon: "⌁" },
    { to: "/modules/hr-payroll", label: "HR & Payroll", icon: "♧" },
    { to: "/modules/olts", label: "OLT Management", icon: "▣" },
    { to: "/network", label: "Network Diagram", icon: "⌘" },
    { to: "/modules/leave", label: "Leave Management", icon: "◷" },
    { to: "/branches", label: "Branch Management", icon: "▥" },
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
    { to: "/support", label: "Support & Ticketing", icon: "✉" },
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
    { to: "/staff-permissions", label: "Staff & Permissions", icon: "🔐" },
    { to: "/modules/tutorials", label: "Tutorials", icon: "▶" },
    { to: "/modules/release", label: "Release (v8.2.4)", icon: "⚒" },
  ]},
];

export default function App() {
  const { stats } = useLoaderData<typeof loader>();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  useEffect(() => { setSidebarOpen(false); }, [location.pathname]);
  if (location.pathname === "/login") return <Outlet context={{ stats }} />;
  return (
    <div className="j-shell">
      <button type="button" aria-label="Close navigation menu" className={"j-sidebar-backdrop" + (sidebarOpen ? " j-backdrop-open" : "")} onClick={() => setSidebarOpen(false)} />
      <aside className={"j-sidebar" + (sidebarOpen ? " j-sidebar-open" : "")}>
        <div className="j-brand">
          <div className="j-brand-mark">J</div>
          <div><div className="j-brand-name">JupiterBD</div><div className="j-brand-sub">ISP MANAGEMENT</div></div>
        </div>
        <nav className="j-nav" onClick={(event) => { if ((event.target as HTMLElement).closest("a")) setSidebarOpen(false); }}>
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
          <button type="button" className="j-menu-toggle" aria-label={sidebarOpen ? "Close menu" : "Open menu"} aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(v => !v)}>{sidebarOpen ? "×" : "☰"}</button>
          <div><div className="j-top-title">ISP Control Center</div><div className="j-top-sub">Manage your network and subscribers</div></div>
          <div className="j-top-right"><div className="j-live"><span className="j-live-dot"></span> System Workspace</div><div className="j-avatar">JB</div>{location.pathname !== "/login" && <form action="/api/logout" method="post" style={{margin:0}}><button type="submit" style={{border:"1px solid #dce3ee",background:"#fff",borderRadius:8,padding:"8px 11px",fontWeight:700,color:"#34415a",cursor:"pointer"}}>Logout</button></form>}</div>
        </header>
        <main className="j-content"><Outlet context={{ stats }} /></main>
      </section>
    </div>
  );
}

import { Links, Meta, Outlet, Scripts, ScrollRestoration, NavLink, useLoaderData, useLocation } from "react-router";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { getDashboardStats } from "./lib/db";
import { getStaffSession, type AuthEnv } from "./lib/auth.server";
import { useEffect, useState } from "react";

export const meta: MetaFunction = () => [
  { title: "JupiterBD | ISP Management" },
  { name: "description", content: "JupiterBD ISP Management System" },
];

export async function loader({ context, request }: LoaderFunctionArgs) {
  const pathname = new URL(request.url).pathname;
  if (pathname === "/login" || pathname === "/forgot-password" || pathname === "/api/login" || pathname === "/api/bootstrap-admin") {
    return { stats: null, nextBillDate: null, sessionRole: null };
  }
  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env as AuthEnv, request).catch(() => null);
  const [stats, nextBill] = await Promise.all([
    getDashboardStats(env.DB),
    env.DB.prepare("SELECT MIN(due_date) AS due_date FROM invoices WHERE archived_at IS NULL AND status IN ('unpaid','partial','overdue') AND due_date >= date('now')").first<{due_date:string|null}>().catch(()=>null)
  ]);
  return { stats, nextBillDate: nextBill?.due_date || null, sessionRole: session?.role || null };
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
          @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Hind+Siliguri:wght@400;500;600;700&display=swap');
          :root{font-family:'Inter','Hind Siliguri',Arial,Tahoma,sans-serif;color:#172033;background:#f5f7fb;font-synthesis:none;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
          *{box-sizing:border-box}html,body{margin:0;min-height:100%;}body{font-size:15px;line-height:1.45}a{color:inherit;text-decoration:none}button,input{font:inherit}
          :root{--navy:#101b36;--navy2:#172647;--blue:#2563eb;--muted:#74809a;--line:#e8edf5;--surface:#fff}
          .j-shell{min-height:100vh;display:flex;background:#e9e9e9}
          .j-sidebar{width:205px;background:#f1f1f1;color:#173047;display:flex;flex-direction:column;flex-shrink:0;min-height:100vh;position:sticky;top:0;height:100vh}
          .j-brand{height:62px;min-height:62px;padding:10px 14px;display:flex;align-items:center;gap:10px;background:#1e415c;border-bottom:1px solid #ffffff20}
          .j-brand-logo{width:42px;height:42px;object-fit:cover;object-position:center;border-radius:10px;background:#fff;flex-shrink:0}
          .j-brand-name{font-size:14px;font-weight:700;letter-spacing:0;color:#fff}.j-brand-sub{font-size:11px;color:#d0deea;letter-spacing:0;margin-top:2px}
          .j-nav{padding:8px 5px;overflow:auto;flex:1}.j-nav-group{margin-bottom:12px}.j-nav-label{font-size:11px;font-weight:700;letter-spacing:1px;color:#788693;padding:9px 10px 6px}
          .j-nav a{display:flex;align-items:center;gap:10px;padding:10px;border-radius:4px;color:#173047;margin:1px 0;font-size:13px;font-weight:600;transition:.18s}
          .j-nav a:hover{background:#e5e9ec;color:#173047}.j-nav a.active{background:#e4e7e9;color:#173047;box-shadow:none}.j-nav details{margin:3px 0}.j-nav summary{display:flex;align-items:center;gap:10px;padding:10px;border-radius:4px;color:#173047;font-size:13px;font-weight:600;cursor:pointer;list-style:none}.j-nav summary::-webkit-details-marker{display:none}.j-nav summary:hover{background:#e5e9ec;color:#173047}.j-nav .j-subnav{padding:3px 0 5px 24px}.j-nav .j-subnav a{font-size:12.5px;padding:8px 12px;margin:2px 0;border-radius:7px}
          .j-nav-icon{width:20px;text-align:center;font-size:15px}.j-side-foot{padding:14px 12px;border-top:1px solid #d6dce0;font-size:11px;color:#72808d}
          .j-main{min-width:0;flex:1}.j-topbar{height:62px;background:#1e415c;color:#fff;border-bottom:1px solid #18384f;display:flex;align-items:center;justify-content:flex-start;padding:0 14px;gap:10px}
          .j-menu-toggle{display:none;width:40px;height:40px;border:1px solid var(--line);border-radius:10px;background:#fff;color:#24324b;font-size:21px;cursor:pointer;align-items:center;justify-content:center;flex-shrink:0}.j-sidebar-backdrop{display:none}\n          .j-top-search-wrap{position:relative;flex:0 1 230px;width:min(230px,20vw);min-width:125px}.j-top-search{display:flex;align-items:center;background:white;border-radius:18px;overflow:hidden;width:100%}.j-search-results{position:absolute;top:calc(100% + 7px);left:0;width:min(360px,88vw);max-height:360px;overflow:auto;background:#fff;color:#24364a;border:1px solid #d8e0e7;border-radius:8px;box-shadow:0 10px 28px #07142c33;z-index:1200}.j-search-state{padding:12px 14px;color:#718096;font-size:13px}.j-search-result{display:block;padding:10px 14px;border-bottom:1px solid #edf0f3}.j-search-result:hover,.j-search-all:hover{background:#f2f6f9}.j-search-result strong{display:block;font-size:13px;color:#1e415c}.j-search-result small{display:block;font-size:11px;color:#718096;margin-top:3px}.j-search-all{display:block;padding:10px 14px;color:#147da7;font-size:12px;font-weight:700}.j-top-search input{min-width:0;flex:1;border:0;outline:0;padding:8px 12px;font-size:13px;color:#24364a}.j-top-search button{border:0;background:white;color:#1e415c;font-size:19px;padding:0 9px;cursor:pointer}.j-top-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-left:auto;min-width:0}.j-language-toggle{border:1px solid #ffffff55;background:#ffffff14;color:#fff;border-radius:7px;padding:7px 10px;font-size:11px;font-weight:700;white-space:nowrap;cursor:pointer}.j-language-toggle:hover{background:#ffffff28}.j-invoice-message{font-size:12px;font-weight:700;white-space:nowrap}.j-top-alert,.j-next-bill{background:#ffc400;color:#182531;border-radius:18px;padding:7px 10px;font-size:11px;font-weight:700;white-space:nowrap}.j-top-link{color:#fff;background:#ffffff12;border-radius:5px;padding:8px 9px;font-size:11px;font-weight:700;white-space:nowrap}.j-top-icon{position:relative;width:29px;height:29px;display:grid;place-items:center;border-radius:50%;background:#ffffff14;color:#fff;font-size:14px}.j-top-icon small{position:absolute;right:-3px;top:-4px;min-width:14px;height:14px;padding:0 3px;border-radius:7px;background:#101820;color:white;font-size:9px;text-align:center;line-height:13px}.j-top-title{font-weight:700;font-size:14px;color:#fff}.j-top-sub{font-size:12px;color:#cfdae2;margin-top:3px}.j-live{display:flex;align-items:center;gap:7px;color:#e4f4ed;font-size:12px;font-weight:700;background:#ffffff12;padding:8px 11px;border-radius:5px}
          .j-live-dot{width:7px;height:7px;border-radius:50%;background:#20b879;box-shadow:0 0 0 3px #20b87922}
          .j-avatar{width:36px;height:36px;border-radius:12px;background:#eaf0ff;color:#275bd4;display:grid;place-items:center;font-weight:800}.j-mobile-logout{display:none}.j-mobile-logout button{width:100%;border:1px solid #d5dee8;background:#fff;color:#173047;border-radius:8px;padding:12px 14px;font-weight:700;text-align:left;cursor:pointer}
          .j-content{padding:20px 24px;max-width:1600px;margin:0 auto}
          @media(max-width:1100px){.j-shell{display:block}.j-sidebar{position:fixed;z-index:1001;left:0;top:0;bottom:0;width:min(82vw,320px);height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;min-height:0;display:flex!important;flex-direction:column!important;overflow:hidden;transform:translateX(-105%);transition:transform .24s ease;box-shadow:12px 0 35px #07142c35;padding-bottom:env(safe-area-inset-bottom)}.j-sidebar.j-sidebar-open{transform:translateX(0)}.j-brand{height:66px;min-height:66px;flex:0 0 66px}.j-nav{display:block;flex:1 1 auto;height:calc(100dvh - 66px - env(safe-area-inset-bottom));min-height:0;max-height:calc(100dvh - 66px - env(safe-area-inset-bottom));gap:0;padding:10px 12px 28px;overflow-y:scroll;overflow-x:hidden;overscroll-behavior-y:contain;-webkit-overflow-scrolling:touch;touch-action:pan-y;scrollbar-width:thin}.j-nav-group{display:block;margin:0 0 10px}.j-nav-label,.j-side-foot{display:none}.j-nav a{white-space:normal;padding:11px 13px;margin:3px 0}.j-nav summary{padding:11px 13px}.j-sidebar-backdrop{display:block;position:fixed;inset:0;z-index:1000;background:#08132680;opacity:0;visibility:hidden;transition:opacity .2s ease,visibility .2s ease}.j-sidebar-backdrop.j-backdrop-open{opacity:1;visibility:visible}.j-menu-toggle{display:inline-flex}.j-topbar{height:62px;padding:0 14px;justify-content:flex-start}.j-topbar>div:first-child{min-width:0;flex:1}.j-top-actions{gap:6px}.j-top-search-wrap{width:165px;flex-basis:165px;min-width:0}.j-top-link{display:none}.j-invoice-message,.j-next-bill{display:none}.j-top-alert{font-size:9px;padding:7px}.j-live{display:none}.j-logout{display:flex;flex:0 0 auto}.j-logout button{width:32px;height:32px;padding:0!important;min-width:32px;border:1px solid #7bd5dc!important;border-radius:10px!important;background:linear-gradient(135deg,#ffffff,#d9fbf7)!important;color:#123c56!important;font-size:19px!important;display:grid;place-items:center;box-shadow:0 2px 8px #061b2a30}.j-mobile-logout{display:block;flex:0 0 auto;padding:12px 12px calc(12px + env(safe-area-inset-bottom));border-top:1px solid #d6dce0;background:#f1f1f1}.j-content{padding:14px 12px}}@media(max-width:620px){.j-language-toggle{font-size:10px;padding:6px 7px}.j-top-search-wrap{width:125px;flex-basis:125px}.j-top-actions{gap:5px}.j-top-alert{display:none}.j-top-icon{width:25px;height:25px}}@media(min-width:1101px){.j-sidebar{transform:none!important}.j-sidebar-backdrop{display:none!important}}
        `}</style>
      </head>
      <body>{children}<ScrollRestoration /><Scripts /></body>
    </html>
  );
}

const navGroups = [
  { title: "MAIN MENU", items: [
    { to: "/", label: "Dashboard", icon: "⌂", end: true },
    { to: "/customers", label: "Client & Billing", icon: "♙", children: [
      { to: "/customers/requests", label: "New Request" },
      { to: "/customers/new", label: "Add New Client" },
      { to: "/customers", label: "Client List" },
      { to: "/customers?status=left", label: "Left Client" },
      { to: "/customers/scheduler", label: "Scheduler" },
      { to: "/customers/change-requests", label: "Change Request" },
      { to: "/modules/client-portal-manage", label: "Portal Manage" },
      { to: "/billing/list", label: "Billing List" },
      { to: "/billing", label: "Invoice Management" },
      { to: "/billing/collections", label: "Daily Bill Collection" },
      { to: "/payments/approvals", label: "Payment Approvals" },
      { to: "/payments/transfers", label: "Account Transfers" },
      { to: "/finance-controls", label: "Finance Ledger & Archive" },
      { to: "/demo-finance", label: "DEMO Branch / POP Finance" }
    ] },
    { to: "/modules/hr-payroll", label: "HR & Payroll", icon: "♧", children: [
      { to: "/modules/leave", label: "Leave Management" },
      { to: "/modules/events", label: "Events & Holidays" },
      { to: "/modules/affiliation", label: "Affiliation" }
    ] },
    { to: "/network", label: "Network", icon: "⌘", children: [
      {to:"/network",label:"Network Diagram"},
      {to:"/modules/olts",label:"OLT Management"},
      {to:"/modules/mikrotik",label:"Mikrotik Server"}
    ] },
    { to: "/branches", label: "Branch Management", icon: "▥", children: [
      {to:"/pop/list",label:"POP"},
      {to:"/pop/package",label:"POP Package"},
      {to:"/pop/tariff-config",label:"POP Tariff Config"},
      {to:"/pop/add",label:"Add POP"},
      {to:"/pop/list",label:"POP List"},
      {to:"/pop/funding",label:"POP Funding"},
      {to:"/pop/payments",label:"Client PGW Payments"},
      {to:"/pop/settlement",label:"PGW Transaction Settlement"},
      {to:"/pop/notice",label:"POP Notice"}
    ] },
    { to: "/support", label: "Support & Ticketing", icon: "✉", children: [
      { to: "/modules/tasks", label: "Task Management" }
    ] },
    { to: "/modules/bandwidth-buy", label: "Bandwidth Management", icon: "⇅", children: [
      { to: "/modules/bandwidth-buy", label: "Bandwidth Buy" },
      { to: "/modules/bandwidth-sale", label: "Bandwidth Sale" }
    ] },
    { to: "/modules/inventory", label: "Inventory", icon: "▦", children: [
      { to: "/modules/inventory", label: "Inventory Overview" },
      { to: "/modules/purchase", label: "Purchase" },
      { to: "/modules/assets", label: "Assets" },
      { to: "/modules/sales-service", label: "Sales & Service" }
    ] },
    { to: "/modules/accounting", label: "Accounting", icon: "৳", children: [
      { to: "/modules/accounting", label: "Accounting Overview" },
      { to: "/modules/income", label: "Income" },
      { to: "/modules/expense", label: "Expense" },
      { to: "/modules/daily-account", label: "Daily Account" }
    ] },
    { to: "/modules/reports", label: "Report", icon: "▥" },
    { to: "/modules/settings", label: "Settings", icon: "⚙", children: [
      {to:"/modules/settings",label:"General Settings"},
      {to:"/modules/configuration",label:"Configuration"},
      {to:"/modules/sms",label:"SMS Service"},
      {to:"/staff-permissions",label:"Staff & Permissions"},
      {to:"/security-activity",label:"Security Activity"}
    ] },
    { to: "/modules/tutorials", label: "Tutorials", icon: "▶" },
  ]},
];

export default function App() {
  const { stats, nextBillDate, sessionRole } = useLoaderData<typeof loader>();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerMatches, setCustomerMatches] = useState<any[]>([]);
  const [customerSearchState, setCustomerSearchState] = useState<"idle"|"loading"|"ready"|"error">("idle");
  const [uiLanguage, setUiLanguage] = useState<"bn"|"en">("bn");
  useEffect(() => {
    const saved = window.localStorage.getItem("jupiter-ui-language");
    if (saved === "bn" || saved === "en") setUiLanguage(saved);
  }, []);
  useEffect(() => {
    document.documentElement.lang = uiLanguage;
    window.localStorage.setItem("jupiter-ui-language", uiLanguage);
    window.dispatchEvent(new Event("jupiter-language-change"));
  }, [uiLanguage]);
  const toggleUiLanguage = () => setUiLanguage(current => current === "bn" ? "en" : "bn");
  const t = (value: string) => {
    if (uiLanguage === "en") return value;
    const dictionary: Record<string,string> = {
      "MAIN MENU":"প্রধান মেনু","Dashboard":"ড্যাশবোর্ড","Client & Billing":"ক্লায়েন্ট ও বিলিং",
      "New Request":"নতুন আবেদন","Add New Client":"নতুন ক্লায়েন্ট যোগ","Client List":"ক্লায়েন্ট তালিকা",
      "Left Client":"সেবা ত্যাগকারী ক্লায়েন্ট","Scheduler":"সময়সূচি","Change Request":"পরিবর্তনের আবেদন",
      "Portal Manage":"পোর্টাল ব্যবস্থাপনা","Billing List":"বিলিং তালিকা","Invoice Management":"ইনভয়েস ব্যবস্থাপনা",
      "Daily Bill Collection":"দৈনিক বিল আদায়","Payment Approvals":"পেমেন্ট অনুমোদন","Account Transfers":"হিসাব স্থানান্তর",
      "Finance Ledger & Archive":"ফাইন্যান্স লেজার ও আর্কাইভ","DEMO Branch / POP Finance":"ডেমো শাখা / POP ফাইন্যান্স",
      "HR & Payroll":"এইচআর ও বেতন","Leave Management":"ছুটি ব্যবস্থাপনা","Events & Holidays":"ইভেন্ট ও ছুটি",
      "Affiliation":"অধিভুক্তি","Network":"নেটওয়ার্ক","Network Diagram":"নেটওয়ার্ক ডায়াগ্রাম",
      "OLT Management":"OLT ব্যবস্থাপনা","Mikrotik Server":"MikroTik সার্ভার","Branch Management":"শাখা ব্যবস্থাপনা",
      "POP":"POP","POP Package":"POP প্যাকেজ","POP Tariff Config":"POP ট্যারিফ কনফিগারেশন","Add POP":"POP যোগ করুন",
      "POP List":"POP তালিকা","POP Funding":"POP ফান্ডিং","Client PGW Payments":"ক্লায়েন্ট PGW পেমেন্ট",
      "PGW Transaction Settlement":"PGW লেনদেন নিষ্পত্তি","POP Notice":"POP নোটিশ","Support & Ticketing":"সাপোর্ট ও টিকিট",
      "Task Management":"কাজ ব্যবস্থাপনা","Bandwidth Management":"ব্যান্ডউইথ ব্যবস্থাপনা","Bandwidth Buy":"ব্যান্ডউইথ ক্রয়",
      "Bandwidth Sale":"ব্যান্ডউইথ বিক্রয়","Inventory":"ইনভেন্টরি","Inventory Overview":"ইনভেন্টরি সারসংক্ষেপ",
      "Purchase":"ক্রয়","Assets":"সম্পদ","Sales & Service":"বিক্রয় ও সেবা","Accounting":"হিসাবরক্ষণ",
      "Accounting Overview":"হিসাবরক্ষণ সারসংক্ষেপ","Income":"আয়","Expense":"ব্যয়","Daily Account":"দৈনিক হিসাব",
      "Report":"রিপোর্ট","Settings":"সেটিংস","General Settings":"সাধারণ সেটিংস","Configuration":"কনফিগারেশন",
      "SMS Service":"SMS সেবা","Staff & Permissions":"স্টাফ ও অনুমতি","Security Activity":"নিরাপত্তা কার্যক্রম",
      "Tutorials":"টিউটোরিয়াল","JOS AI":"JOS AI","JOS AI CONTROL":"JOS AI নিয়ন্ত্রণ",
      "Jos AI Assistant":"Jos AI সহকারী","Jos AI Activity & Logs":"Jos AI কার্যক্রম ও লগ",
      "Search Customer":"ক্লায়েন্ট খুঁজুন","Searching customers…":"ক্লায়েন্ট খোঁজা হচ্ছে…",
      "Search unavailable. Press Enter to open the customer list.":"সার্চ করা যাচ্ছে না। Enter চাপলে ক্লায়েন্ট তালিকা খুলবে।",
      "See all matching customers":"মিল পাওয়া সব ক্লায়েন্ট দেখুন","No matching customers":"কোনো ক্লায়েন্ট পাওয়া যায়নি",
      "You have an unpaid invoice":"আপনার একটি বকেয়া ইনভয়েস আছে","ⓘ Please Click for Details":"ⓘ বিস্তারিত দেখতে ক্লিক করুন",
      "Next Bill.Date:":"পরবর্তী বিলের তারিখ:","Open Support Ticket":"সাপোর্ট টিকিট খুলুন",
      "Online Client Monitoring":"অনলাইন ক্লায়েন্ট মনিটরিং","Logout":"লগআউট",
      "JupiterBD ISP ERP · Control Center":"JupiterBD ISP ERP · নিয়ন্ত্রণ কেন্দ্র"
    };
    return dictionary[value] || value;
  };
    useEffect(() => { setSidebarOpen(false); setCustomerQuery(""); setCustomerMatches([]); }, [location.pathname]);
  useEffect(() => {
    if (["/login", "/forgot-password", "/client/login"].includes(location.pathname)) return;
    let idleTimer: number;
    let activitySinceHeartbeat = true;
    const expire = async () => {
      try { await fetch("/api/logout?reason=idle_timeout", { method: "POST", credentials: "same-origin" }); }
      finally { window.location.assign("/login?reason=idle"); }
    };
    const resetIdle = () => {
      activitySinceHeartbeat = true;
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => { void expire(); }, 10 * 60 * 1000);
    };
    const events: Array<keyof WindowEventMap> = ["pointerdown", "keydown", "touchstart", "scroll", "mousemove"];
    events.forEach(event => window.addEventListener(event, resetIdle, { passive: true }));
    resetIdle();
    const heartbeat = window.setInterval(async () => {
      if (!activitySinceHeartbeat) return;
      activitySinceHeartbeat = false;
      try {
        const response = await fetch("/api/session-heartbeat", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}" });
        if (response.status === 401) window.location.assign("/login?reason=expired");
      } catch { /* transient network failure; idle timer remains authoritative */ }
    }, 60 * 1000);
    return () => {
      window.clearTimeout(idleTimer);
      window.clearInterval(heartbeat);
      events.forEach(event => window.removeEventListener(event, resetIdle));
    };
  }, [location.pathname]);
  useEffect(() => {
    const query = customerQuery.trim();
    if (query.length < 2) { setCustomerMatches([]); setCustomerSearchState("idle"); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setCustomerSearchState("loading");
      try {
        const response = await fetch("/api/customers?q="+encodeURIComponent(query)+"&page=1&limit=8", {credentials:"same-origin",headers:{Accept:"application/json"},signal:controller.signal});
        const result = await response.json() as {success?:boolean;data?:any[]};
        if (!response.ok || !result.success) throw new Error("Search unavailable");
        setCustomerMatches(Array.isArray(result.data)?result.data:[]);
        setCustomerSearchState("ready");
      } catch (error) {
        if (!controller.signal.aborted) { setCustomerMatches([]); setCustomerSearchState("error"); }
      }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [customerQuery]);
  if (location.pathname === "/login" || location.pathname === "/forgot-password" || location.pathname === "/client/login") return <Outlet context={{ stats }} />;
  return (
    <div className="j-shell">
      <button type="button" aria-label="Close navigation menu" className={"j-sidebar-backdrop" + (sidebarOpen ? " j-backdrop-open" : "")} onClick={() => setSidebarOpen(false)} />
      <aside className={"j-sidebar" + (sidebarOpen ? " j-sidebar-open" : "")}>
        <a href="/" className="j-brand" aria-label="Jupiter Online Services dashboard">
          <img className="j-brand-logo" src="/jupiter-logo.png" alt="Jupiter Online Services" />
          <div><div className="j-brand-name">Jupiter Online Services</div><div className="j-brand-sub">ISP Management</div></div>
        </a>
        <nav className="j-nav" onClick={(event) => { if ((event.target as HTMLElement).closest("a")) setSidebarOpen(false); }}>
          {navGroups.map((group) => (
            <section className="j-nav-group" key={group.title}>
              <div className="j-nav-label">{t(group.title)}</div>
              {group.items.map((item) => item.children ? (
                <details key={item.to} className="j-nav-parent">
                  <summary><span className="j-nav-icon">{item.icon}</span>{t(item.label)}<span style={{marginLeft:"auto"}}>⌄</span></summary>
                  <div className="j-subnav">{item.children.map((child) => <NavLink key={child.to} to={child.to}><span className="j-nav-icon">◦</span>{t(child.label)}</NavLink>)}</div>
                </details>
              ) : (
                item.to === "/" ? (
                <a key={item.to} href="/" className={location.pathname === "/" ? "active" : ""} aria-current={location.pathname === "/" ? "page" : undefined}>
                  <span className="j-nav-icon">{item.icon}</span>{item.label}
                </a>
              ) : (
                <NavLink key={item.to} to={item.to} end={item.end}>
                  <span className="j-nav-icon">{item.icon}</span>{item.label}
                </NavLink>
              )
              ))}
            </section>
          ))}
          {sessionRole && <section className="j-nav-group">
            <div className="j-nav-label">JOS AI</div>
            <NavLink to="/jos-ai"><span className="j-nav-icon">✧</span>{t("Jos AI Assistant")}</NavLink>
          </section>}
          {sessionRole === "super_admin" && <section className="j-nav-group">
            <div className="j-nav-label">JOS AI CONTROL</div>
            <NavLink to="/jos-ai-logs"><span className="j-nav-icon">✧</span>{t("Jos AI Activity & Logs")}</NavLink>
          </section>}
        </nav>
        <form className="j-mobile-logout" action="/api/logout" method="post"><button type="submit">↪ &nbsp; {t("Logout")}</button></form>
        <div className="j-side-foot">JupiterBD ISP ERP · Control Center</div>
      </aside>
      <section className="j-main">
        <header className="j-topbar">
          
          <button type="button" className="j-menu-toggle" aria-label={sidebarOpen ? "Close menu" : "Open menu"} aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(v => !v)}>{sidebarOpen ? "×" : "☰"}</button>
          <div className="j-top-search-wrap"><form action="/customers" method="get" className="j-top-search"><input name="q" value={customerQuery} onChange={event=>setCustomerQuery(event.currentTarget.value)} placeholder={t("Search Customer")} aria-label="Search customer" autoComplete="off" role="combobox" aria-autocomplete="list" aria-expanded={customerQuery.trim().length>=2} /><button type="submit" aria-label="Search customers">⌕</button></form>{customerQuery.trim().length>=2&&<div className="j-search-results" role="listbox">{customerSearchState==="loading"?<div className="j-search-state">{t("Searching customers…")}</div>:customerSearchState==="error"?<div className="j-search-state">{t("Search unavailable. Press Enter to open the customer list.")}</div>:customerMatches.length? <>{customerMatches.map(customer=><NavLink className="j-search-result" role="option" key={customer.id} to={"/customers/"+customer.id}><strong>{customer.name}</strong><small>{[customer.client_code,customer.phone,customer.username].filter(Boolean).join(" · ")}</small></NavLink>)}<NavLink className="j-search-all" to={"/customers?q="+encodeURIComponent(customerQuery.trim())}>{t("See all matching customers")}</NavLink></>:<div className="j-search-state">{t("No matching customers")}</div>}</div>}</div>
          <div className="j-top-actions"><button type="button" className="j-language-toggle" onClick={toggleUiLanguage} aria-label={uiLanguage==="bn"?"Switch language to English":"বাংলায় পরিবর্তন করুন"} title={uiLanguage==="bn"?"Switch to English":"বাংলায় পরিবর্তন করুন"}>{uiLanguage==="bn"?"বাংলা | English":"English | বাংলা"}</button>{Number(stats?.unpaidInvoices||0)>0&&<><span className="j-invoice-message">{t("You have an unpaid invoice")}</span><NavLink className="j-top-alert" to="/billing/list?payment_status=due">{t("ⓘ Please Click for Details")}</NavLink></>}{nextBillDate&&<span className="j-next-bill">▣ {t("Next Bill.Date:")} {(()=>{const [y,m,d]=String(nextBillDate).slice(0,10).split("-").map(Number);const months=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];return d+" "+(months[m-1]||"")+" "+y;})()}</span>}<NavLink className="j-top-link" to="/support">▣ {t("Open Support Ticket")}</NavLink><NavLink className="j-top-link" to="/network">▣ {t("Online Client Monitoring")}</NavLink><NavLink className="j-top-icon" to="/support" aria-label="Open tickets">♧<small>{Number(stats?.openTickets||0)}</small></NavLink><NavLink className="j-top-icon" to="/billing/list?payment_status=due" aria-label="Unpaid invoices">ⓘ<small>{Number(stats?.unpaidInvoices||0)}</small></NavLink><div className="j-avatar" title="JupiterBD user">JB</div>{location.pathname !== "/login" && <form className="j-logout" action="/api/logout" method="post" style={{margin:0}}><button type="submit" style={{border:"1px solid #dce3ee",background:"#fff",borderRadius:8,padding:"8px 11px",fontWeight:700,color:"#34415a",cursor:"pointer"}} title="Logout" aria-label={t("Logout")}>↪</button></form>}</div>
        </header>
        <main className="j-content"><Outlet context={{ stats }} /></main>
      </section>
    </div>
  );
}

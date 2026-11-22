import {ErpAppearance} from "./components/ErpAppearance";
import {validAppearance, appearanceKey, type Appearance} from "./lib/erp-appearance";
import { StaffAccountMenu } from "./components/StaffAccountMenu";
import { PageHelp } from "./components/PageHelp";
import { CustomerSearch } from "./components/CustomerSearch";
import { Links, Meta, Outlet, Scripts, ScrollRestoration, NavLink, useLoaderData, useLocation, useRouteError, isRouteErrorResponse } from "react-router";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { getDashboardStats } from "./lib/db";
import { getStaffSession, hasPermission, type AuthEnv } from "./lib/auth.server";
import { permittedStaffDocumentAction } from "./lib/hrm-staff-document-access.server";
import { readSoftwareSubscription } from "./lib/software-subscription";
import { useEffect, useState } from "react";
import { translateText } from "./locales";
import { UiLanguageContext } from "./lib/ui-language-context";
import SessionLocationGuard from "./components/SessionLocationGuard";
import StaffErpPageAudit from "./components/StaffErpPageAudit";
import "./styles/jupiter-reference-ui.css";
import "./styles/jupiter-brand.css";

// Sidebar navigation: Report > BTRC and Tutorials at bottom; UI-only change. Production build revalidation.
export const meta: MetaFunction = () => [
  { title: "JupiterBD | ISP Management" },
  { name: "description", content: "JupiterBD ISP Management System" },
];

export async function loader({ context, request }: LoaderFunctionArgs) {
  const pathname = new URL(request.url).pathname;
  if (pathname === "/login" || pathname === "/forgot-password" || pathname === "/api/login" || pathname === "/api/bootstrap-admin") {
    return { appearance:null as Appearance|null, stats: null, subscription: null, sessionRole: null, assignedRoleNames:[] as string[], staffPhotoId:null, staffName:"", staffEmail:"", sessionPermissions: [] as string[] };
  }
  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env as AuthEnv, request).catch(() => null);
  if (!session) return { appearance:null as Appearance|null, stats: null, subscription: null, sessionRole: null, assignedRoleNames:[] as string[], staffPhotoId:null, staffName:"", staffEmail:"", sessionPermissions: [] as string[] };
  const isAdmin=session.role==="admin"||session.role==="super_admin";
  const readBilling=isAdmin||hasPermission(session,"billing.view")||hasPermission(session,"payments.view");
  const readSupport=isAdmin||hasPermission(session,"support.view")||hasPermission(session,"tickets.view");
  const canViewSubscription = hasPermission(session, "settings.subscription.view") || hasPermission(session, "settings.subscription.manage");
  const [stats, subscription, photo, assignedRoles,appearance] = await Promise.all([
    readBilling||readSupport?getDashboardStats(env.DB,session,{customers:false,invoices:readBilling,payments:false,support:readSupport,network:false,staff:false}):Promise.resolve(null),
    canViewSubscription ? readSoftwareSubscription(env.DB).catch(() => null) : Promise.resolve(null),
    permittedStaffDocumentAction(session,session.staffId,"view")
      ? env.DB.prepare("SELECT id FROM hrm_staff_documents WHERE staff_id=? AND document_type='photo' AND content_type IN ('image/jpeg','image/png','image/webp') ORDER BY created_at DESC,id DESC LIMIT 1")
        .bind(session.staffId).first<{id:number}>().catch(()=>null)
      : Promise.resolve(null),
    !isAdmin && hasPermission(session,"dashboard.view")
      ? env.DB.prepare(`SELECT DISTINCT trim(r.role_name) AS name FROM staff_role_assignments a
          JOIN roles r ON r.id=a.role_id WHERE a.staff_id=? AND trim(r.role_name)<>''
          ORDER BY name COLLATE NOCASE`).bind(session.staffId).all<{name:string}>()
        .then(rows=>rows.results.map(row=>row.name)).catch(()=>[])
      : Promise.resolve([]),
    env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(appearanceKey).first<{value:string}>().then(row=>{
      if(!row)return null;
      try {const value:unknown=JSON.parse(row.value);return validAppearance(value)?value:null;} catch {return null;}
    })
  ]);
  // The shared layout renders two badges, not a complete business dashboard.
  // Serialize only their authorized scoped values, including on public routes.
  return { appearance, stats:{openTickets:readSupport?stats?.openTickets??null:null,
    unpaidInvoices:readBilling?stats?.unpaidInvoices??null:null},
    subscription:subscription?.enabled ? subscription : null,sessionRole:session.role,assignedRoleNames:assignedRoles,staffPhotoId:photo?.id??null,staffName:session.name,staffEmail:session.email,sessionPermissions:session.permissions };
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
          :root{--navy:#12344a;--navy2:#1b526e;--blue:#079bd3;--muted:#68758a;--line:#dce6ed;--surface:#fff;--brand-accent:#8d278f;--jupiter-purple:#8d278f;--jupiter-purple-dark:#65216f;--jupiter-cyan:#079bd3;--jupiter-cyan-soft:#e8f8ff}
          /* Shared ERP theme: dashboard, sidebar, header, content and common controls. */
          .j-shell[data-theme="dark"]{background:#0b1426;color:#e2e8f0;--surface:#17243a;--line:#334155;--muted:#cbd5e1;color-scheme:dark}
          .j-shell[data-theme="dark"] .j-sidebar{background:#101e32!important;color:#e2e8f0!important}
          .j-shell[data-theme="dark"] .j-nav a,
          .j-shell[data-theme="dark"] .j-nav summary{color:#e2e8f0}
          .j-shell[data-theme="dark"] .j-nav-label{color:#a9bdd4}
          .j-shell[data-theme="dark"] .j-nav a:hover,
          .j-shell[data-theme="dark"] .j-nav summary:hover{background:#233650;color:#fff}
          .j-shell[data-theme="dark"] .j-nav a.active{background:#342b55;color:#f5c8f3}
          .j-shell[data-theme="dark"] .j-content,
          .j-shell[data-theme="dark"] .j-main{background:#0b1426;color:#e2e8f0}
          .j-shell[data-theme="dark"] .j-topbar{background:#0c233d}
          .j-shell[data-theme="dark"] .j-menu-toggle,
          .j-shell[data-theme="dark"] .j-mobile-logout button{background:#17243a;color:#e2e8f0;border-color:#334155}
          .j-shell[data-theme="dark"] .j-content :is(input,select,textarea){background:#17243a;color:#e2e8f0;border-color:#475569}
          .j-shell[data-theme="dark"] .j-content :is(table,th,td){border-color:#334155}
          .j-shell[data-theme="dark"] .j-content :is(th){background:#243550;color:#e2e8f0}
          .j-shell[data-theme="dark"] .j-content :is(a,button):focus-visible{outline:2px solid #93c5fd;outline-offset:2px}

          /* User-selected accent affects navigation and focus, not semantic status colors. */
          .j-shell[data-accent="blue"]{--erp-accent:#1689d5}
          .j-shell[data-accent="green"]{--erp-accent:#159c75}
          .j-shell[data-accent="purple"]{--erp-accent:#8857d9}
          .j-shell[data-accent="gold"]{--erp-accent:#d7a13d}
          .j-shell[data-accent="teal"]{--erp-accent:#0a9eac}
          .j-shell[data-accent="pink"]{--erp-accent:#d85c8b}
          .j-shell[data-accent="amber"]{--erp-accent:#d78b27}
          .j-shell[data-accent="gray"]{--erp-accent:#708199}
          .j-shell .j-nav a.active{box-shadow:inset 3px 0 var(--erp-accent,#1689d5)}
          .j-shell .j-content :is(a,button):focus-visible{outline:2px solid var(--erp-accent,#1689d5);outline-offset:2px}
          .j-shell[data-theme="dark"] .j-nav a.active{box-shadow:inset 3px 0 var(--erp-accent,#1689d5)}
          /* Make the chosen accent visible beyond the focus outline. Keep status semantics unchanged. */
          .j-shell .j-nav a.active{color:var(--erp-accent,#1689d5);background:color-mix(in srgb,var(--erp-accent,#1689d5) 12%,transparent);font-weight:800}
          .j-shell .j-sidebar{border-right:3px solid var(--erp-accent,#1689d5)}
          .j-shell .j-topbar{border-bottom:2px solid var(--erp-accent,#1689d5)}
          .j-shell .j-content :is(input,select,textarea):focus-visible{outline:2px solid var(--erp-accent,#1689d5);outline-offset:1px}
          .j-shell[data-theme="dark"] .j-nav a.active{color:color-mix(in srgb,var(--erp-accent,#1689d5) 75%,white);background:color-mix(in srgb,var(--erp-accent,#1689d5) 20%,transparent)}

          /* Reference-matched Command Center sidebar: visual-only; keep navigation, RBAC and handlers intact. */
          .j-shell:not([data-theme="dark"]) .j-sidebar{background:linear-gradient(180deg,#192a53 0%,#28245b 52%,#342266 100%);color:#e9eafa;border-right:1px solid #554b8c!important;box-shadow:3px 0 18px #14234718!important}
          .j-shell:not([data-theme="dark"]) .j-brand{background:#16264b;border-bottom:1px solid #425b8a!important}
          .j-shell:not([data-theme="dark"]) .j-nav-label{color:#9fb2e4;font-size:10px;letter-spacing:1.1px}
          .j-shell:not([data-theme="dark"]) .j-nav a,.j-shell:not([data-theme="dark"]) .j-nav summary{color:#e3e9fc;border-radius:9px;margin:2px 5px;padding:10px 11px}
          .j-shell:not([data-theme="dark"]) .j-nav a:hover,.j-shell:not([data-theme="dark"]) .j-nav summary:hover{background:#ffffff1a;color:#fff}
          .j-shell:not([data-theme="dark"]) .j-nav a.active{background:linear-gradient(100deg,#7058e9,#4c65d9);color:#fff;box-shadow:0 4px 14px #090c3638,inset 3px 0 #bcb0ff;font-weight:800}
          .j-shell:not([data-theme="dark"]) .j-side-foot{background:#251e53;color:#aebde3;border-color:#534881}
          .j-shell:not([data-theme="dark"]) .j-nav .j-subnav{border-left:1px solid #7063a2;margin-left:19px;padding-left:8px}
          .j-shell:not([data-theme="dark"]) .j-nav .j-subnav a{color:#cbd5f4}
          .j-shell:not([data-theme="dark"]) .j-nav .j-subnav a.active{color:#fff}
          .j-shell:not([data-theme="dark"]) .j-topbar{background:linear-gradient(100deg,#15264a,#233a70);border-bottom:1px solid #3c5891}
          .j-shell:not([data-theme="dark"]) .j-content{background:#f4f6fc}
          .j-shell:not([data-theme="dark"]) .j-sidebar .j-mobile-logout{background:#251e53;border-color:#534881}
          @media(max-width:1100px){.j-shell:not([data-theme="dark"]) .j-sidebar{box-shadow:12px 0 35px #07142c55!important}}
          .j-shell{min-height:100vh;display:flex;background:#f3f6fa}
          .j-sidebar{width:205px;background:#fff;color:#173047;display:flex;flex-direction:column;flex-shrink:0;min-height:100vh;position:sticky;top:0;height:100vh;border:0!important;border-right:0!important;box-shadow:none!important;outline:0!important;box-sizing:border-box}
          .j-brand{height:62px;min-height:62px;flex:0 0 62px;padding:2px 8px;display:flex;align-items:center;justify-content:center;gap:0;background:#12344a;border:0!important;border-bottom:3px solid #079bd3!important;border-radius:0!important;box-shadow:none!important;outline:0!important;overflow:hidden;box-sizing:border-box}
          .j-brand-logo{width:112px;height:56px;max-width:100%;object-fit:contain;object-position:center;border-radius:0;background:transparent;padding:0;flex:0 0 112px;filter:none}.j-brand>div{display:none!important}
          .j-brand-name{font-size:12px;font-weight:800;letter-spacing:0;color:#fff}.j-brand-sub{font-size:9px;color:#d0deea;letter-spacing:0;margin-top:1px}
          .j-nav{padding:8px 5px;overflow:auto;flex:1}.j-nav-group{margin-bottom:12px}.j-nav-label{font-size:11px;font-weight:700;letter-spacing:1px;color:#788693;padding:9px 10px 6px}
          .j-nav a{display:flex;align-items:center;gap:10px;padding:10px;border-radius:4px;color:#173047;margin:1px 0;font-size:13px;font-weight:600;transition:.18s}
          .j-nav a:hover{background:#fbedf8;color:#941b81}.j-nav a.active{background:#f7e8f3;color:#941b81;box-shadow:inset 3px 0 #941b81}.j-nav details{margin:3px 0}.j-nav summary{display:flex;align-items:center;gap:10px;padding:10px;border-radius:4px;color:#173047;font-size:13px;font-weight:600;cursor:pointer;list-style:none}.j-nav summary::-webkit-details-marker{display:none}.j-nav summary:hover{background:#e5e9ec;color:#173047}.j-nav .j-subnav{padding:3px 0 5px 24px}.j-nav .j-subnav a{font-size:12.5px;padding:8px 12px;margin:2px 0;border-radius:7px}
          .j-nav-icon{width:20px;text-align:center;font-size:15px}.j-side-foot{padding:14px 12px;border-top:1px solid #d6dce0;font-size:11px;color:#72808d}
          .j-main{min-width:0;flex:1;border:0;box-shadow:none;outline:0}.j-topbar{height:62px;min-height:62px;box-sizing:border-box;background:#12344a;color:#fff;border-bottom:3px solid #079bd3;display:flex;align-items:center;justify-content:flex-start;padding:0 14px;gap:10px}
          .j-menu-toggle{display:none;width:40px;height:40px;border:1px solid var(--line);border-radius:10px;background:#fff;color:#24324b;font-size:21px;cursor:pointer;align-items:center;justify-content:center;flex-shrink:0}.j-sidebar-backdrop{display:none}\n          .j-top-search-wrap{position:relative;flex:0 1 230px;width:min(230px,20vw);min-width:125px}.j-top-search{display:flex;align-items:center;background:white;border-radius:18px;overflow:hidden;width:100%}.j-search-results{position:absolute;top:calc(100% + 7px);left:0;width:min(360px,88vw);max-height:360px;overflow:auto;background:#fff;color:#24364a;border:1px solid #d8e0e7;border-radius:8px;box-shadow:0 10px 28px #07142c33;z-index:1200}.j-search-state{padding:12px 14px;color:#718096;font-size:13px}.j-search-result{display:block;padding:10px 14px;border-bottom:1px solid #edf0f3}.j-search-result:hover,.j-search-all:hover{background:#f2f6f9}.j-search-result strong{display:block;font-size:13px;color:#1e415c}.j-search-result small{display:block;font-size:11px;color:#718096;margin-top:3px}.j-search-all{display:block;padding:10px 14px;color:#147da7;font-size:12px;font-weight:700}.j-top-search input{min-width:0;flex:1;border:0;outline:0;padding:8px 12px;font-size:13px;color:#24364a}.j-top-search button{border:0;background:white;color:#1e415c;font-size:19px;padding:0 9px;cursor:pointer}.j-top-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-left:auto;min-width:0}.j-language-toggle{border:1px solid #ffffff55;background:#ffffff14;color:#fff;border-radius:7px;padding:7px 10px;font-size:11px;font-weight:700;white-space:nowrap;cursor:pointer}.j-language-toggle:hover{background:#ffffff28}.j-invoice-message{font-size:12px;font-weight:700;white-space:nowrap}.j-top-alert,.j-next-bill{background:#ffc400;color:#182531;border-radius:18px;padding:7px 10px;font-size:11px;font-weight:700;white-space:nowrap}.j-top-link{color:#fff;background:#ffffff12;border-radius:5px;padding:8px 9px;font-size:11px;font-weight:700;white-space:nowrap}.j-top-icon{position:relative;width:29px;height:29px;display:grid;place-items:center;border-radius:50%;background:#ffffff14;color:#fff;font-size:14px}.j-top-icon small{position:absolute;right:-3px;top:-4px;min-width:14px;height:14px;padding:0 3px;border-radius:7px;background:#101820;color:white;font-size:9px;text-align:center;line-height:13px}.j-top-title{font-weight:700;font-size:14px;color:#fff}.j-top-sub{font-size:12px;color:#cfdae2;margin-top:3px}.j-live{display:flex;align-items:center;gap:7px;color:#e4f4ed;font-size:12px;font-weight:700;background:#ffffff12;padding:8px 11px;border-radius:5px}
          .j-live-dot{width:7px;height:7px;border-radius:50%;background:#20b879;box-shadow:0 0 0 3px #20b87922}
          .j-avatar{width:36px;height:36px;border-radius:12px;background:#eaf0ff;color:#275bd4;display:grid;place-items:center;font-weight:800}.j-mobile-logout{display:none}.j-mobile-logout button{width:100%;border:1px solid #d5dee8;background:#fff;color:#173047;border-radius:8px;padding:12px 14px;font-weight:700;text-align:left;cursor:pointer}
          .j-content{padding:20px 24px;max-width:1600px;margin:0 auto;background:#f3f7fa;min-height:calc(100vh - 62px)}
          @media(max-width:1100px){.j-shell{display:block}.j-sidebar{position:fixed;z-index:1001;left:0;top:0;bottom:0;width:min(82vw,320px);height:100vh;height:100dvh;max-height:100vh;max-height:100dvh;min-height:0;display:flex!important;flex-direction:column!important;overflow:hidden;transform:translateX(-105%);transition:transform .24s ease;box-shadow:12px 0 35px #07142c35;padding-bottom:env(safe-area-inset-bottom)}.j-sidebar.j-sidebar-open{transform:translateX(0)}.j-brand{height:62px;min-height:62px;flex:0 0 62px}.j-nav{display:block;flex:1 1 auto;height:calc(100dvh - 62px - env(safe-area-inset-bottom));min-height:0;max-height:calc(100dvh - 62px - env(safe-area-inset-bottom));gap:0;padding:10px 12px 28px;overflow-y:scroll;overflow-x:hidden;overscroll-behavior-y:contain;-webkit-overflow-scrolling:touch;touch-action:pan-y;scrollbar-width:thin}.j-nav-group{display:block;margin:0 0 10px}.j-nav-label,.j-side-foot{display:none}.j-nav a{white-space:normal;padding:11px 13px;margin:3px 0}.j-nav summary{padding:11px 13px}.j-sidebar-backdrop{display:block;position:fixed;inset:0;z-index:1000;background:#08132680;opacity:0;visibility:hidden;transition:opacity .2s ease,visibility .2s ease}.j-sidebar-backdrop.j-backdrop-open{opacity:1;visibility:visible}.j-menu-toggle{display:inline-flex}.j-topbar{height:62px;padding:0 14px;justify-content:flex-start}.j-topbar>div:first-child{min-width:0;flex:1}.j-top-actions{gap:6px}.j-top-search-wrap{width:165px;flex-basis:165px;min-width:0}.j-top-link{display:none}.j-invoice-message,.j-next-bill{display:none}.j-top-alert{font-size:9px;padding:7px}.j-live{display:none}.j-logout{display:flex;flex:0 0 auto}.j-logout button{width:32px;height:32px;padding:0!important;min-width:32px;border:1px solid #7bd5dc!important;border-radius:10px!important;background:linear-gradient(135deg,#ffffff,#d9fbf7)!important;color:#123c56!important;font-size:19px!important;display:grid;place-items:center;box-shadow:0 2px 8px #061b2a30}.j-mobile-logout{display:block;flex:0 0 auto;padding:12px 12px calc(12px + env(safe-area-inset-bottom));border-top:1px solid #d6dce0;background:#f1f1f1}.j-content{padding:14px 12px}}@media(max-width:620px){.j-language-toggle{font-size:10px;padding:6px 7px}.j-top-search-wrap{width:125px;flex-basis:125px}.j-top-actions{gap:5px}.j-top-alert{display:none}.j-top-icon{width:25px;height:25px}}@media(min-width:761px){.j-menu-toggle{display:none!important}.j-sidebar{transform:none!important}.j-sidebar-backdrop{display:none!important}}@media(max-width:760px){.j-menu-toggle{display:inline-flex!important}}\n          /* Android browsers can expose a desktop-sized CSS viewport on narrow phones. */\n          @media(max-device-width:760px){.j-shell{display:block!important;width:100%;min-width:0;overflow-x:hidden}.j-sidebar{position:fixed!important;left:0;top:0;bottom:0;width:min(82vw,320px)!important;height:100dvh!important;min-height:0!important;transform:translateX(-105%)!important;z-index:1001}.j-sidebar.j-sidebar-open{transform:translateX(0)!important}.j-menu-toggle{display:inline-flex!important}.j-sidebar-backdrop{display:block!important}.j-sidebar-backdrop.j-backdrop-open{opacity:1;visibility:visible}.j-main{width:100%;min-width:0;margin:0}.j-topbar{width:100%;min-width:0;padding-left:10px;padding-right:10px}.j-top-search-wrap{width:min(34vw,165px);flex:0 1 min(34vw,165px)}.j-content{width:100%;max-width:100%;min-width:0;padding:12px 10px;overflow-x:hidden}}
        .j-language-tabs{display:inline-flex;align-items:center;flex-shrink:0;border:1px solid #d6dded;border-radius:999px;overflow:hidden;background:#fff;margin-left:4px}.j-language-tabs button{border:0;background:transparent;color:#475569;padding:8px 10px;min-height:34px;font-size:11px;font-weight:800;cursor:pointer;white-space:nowrap}.j-language-tabs button.active{background:#6536bd;color:#fff}.j-language-tabs button:focus-visible{outline:2px solid #21b6e8;outline-offset:-2px}@media(max-width:620px){.j-language-tabs button{padding:7px 8px;font-size:10px}}`}</style>
      </head>
      <body>{children}<ScrollRestoration /><Scripts /></body>
    </html>
  );
}

type NavItem = { to: string; label: string; icon?: string; end?: boolean; children?: NavItem[] };

const navGroups: { title: string; items: NavItem[] }[] = [
  { title: "MAIN MENU", items: [
    { to: "/", label: "Dashboard", icon: "⌂", end: true },
    { to: "/customers", label: "Clients", icon: "♙", children: [
      { to: "/customers/requests", label: "New Request" },
      { to: "/customers/new", label: "Add New Client" },
      { to: "/customers", label: "Client List" },
      { to: "/customers/left", label: "Left Client" },
      { to: "/customers/scheduler", label: "Scheduler" },
      { to: "/customers/change-requests", label: "Change Request" },
      { to: "/modules/client-portal-manage", label: "Portal Manage" }
    ] },
    { to: "/billing/list", label: "Billing", icon: "৳", children: [
      { to: "/billing/list", label: "Billing" },
      { to: "/billing/collections", label: "Daily Bill Collection" },
      { to: "/billing/payment-settlements", label: "Payment Settlements" },
    ] },
    { to: "/modules/hr-payroll", label: "HR & Payroll", icon: "♧", children: [
      { to: "/modules/hrm-my-attendance", label: "My Mobile Attendance" },
      { to: "/modules/hrm-my-payslips", label: "My Payslips" },
      { to: "/modules/hrm-payroll-payments", label: "Salary Payment Ledger" },
      { to: "/modules/hrm-final-settlements", label: "Final Settlement" },
      { to: "/modules/leave", label: "Leave Management" },
      { to: "/modules/hrm-attendance-report", label: "Attendance Report" },
      { to: "/modules/hrm-weekly-offs", label: "Weekly Off & Comp Off" },
      { to: "/modules/hrm-staff", label: "Staff Directory" },
      { to: "/modules/hrm-locations", label: "Attendance Locations" },
      { to: "/modules/hrm-attendance-devices", label: "Attendance Devices" },
      { to: "/modules/hrm-device-enrollment", label: "Biometric Device Enrollment" },

      { to: "/modules/events", label: "Events & Holidays" },
      { to: "/modules/affiliation", label: "Affiliation" }
    ] },
    { to: "/network", label: "Network", icon: "⌘", children: [
      { to: "/network", label: "Network Diagram" },
      { to: "/network/traffic-analytics", label: "Network Traffic Analytics", children: [
        { to: "/network/traffic-graphs", label: "Traffic Graph" },
      ] },
      { to: "/network/ip-management", label: "IP Management" },
      { to: "/network/online-clients", label: "Online Clients Monitoring" },
      { to: "/modules/mikrotik", label: "MikroTik Server", children: [
        { to: "/modules/mikrotik", label: "Router Agent Create / Manage" },
        { to: "/modules/mikrotik/telemetry/setup#mikrotik-agent-setup", label: "Router Telemetry Setup" },
        { to: "/modules/mikrotik/telemetry/live#mikrotik-operations", label: "Live Telemetry & Ping" },
        { to: "/network/packet-loss", label: "Packet Loss History" }
      ] },
      { to: "/modules/olts", label: "OLT Management", children: [
        { to: "/network/nms", label: "Enterprise NMS & FTTH" },
        { to: "/network/olt-dashboard", label: "OLT Dashboard" },
        { to: "/network/olt-snmp-monitoring", label: "OLT Optical Monitoring" },
        { to: "/network/olt-router-discovery", label: "OLT Router Auto Discovery" },
        { to: "/modules/olts", label: "OLT Settings & Devices" },
        { to: "/network#olt-topology-details", label: "PON / Splitter / ONU Topology" },
        { to: "/modules/network", label: "Shared OLT / Switch Device Tools" }
      ] },
      { to: "/modules/switches", label: "Switch Management", children: [
        { to: "/modules/switches", label: "Switch Inventory" },
        { to: "/modules/network", label: "Shared OLT / Switch Device Tools" }
      ] }
    ] },
    { to: "/branches", label: "Branch Management", icon: "▥", children: [
      {to:"/pop/list",label:"Branch"},
      {to:"/pop/package",label:"Branch Package"},
      {to:"/pop/tariff-config",label:"Branch Tariff Config"},
      {to:"/pop/add",label:"Add Branch"},
      {to:"/pop/list",label:"Branch List"},
      {to:"/pop/funding",label:"Branch Funding"},
      {to:"/pop/payments",label:"Client PGW Payments"},
      {to:"/pop/settlement",label:"PGW Transaction Settlement"},
      {to:"/pop/notice",label:"Branch Notice"}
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
      {to:"/settings/invoice-brand",label:"Invoice settings"},
      {to:"/settings/billing-grace",label:"Default grace period"},
      {to:"/settings/software-subscription",label:"Software Subscription"},
      {to:"/settings/payments",label:"Payments / Settlement Modes"},
      {to:"/settings/automatic-activity",label:"Automatic Activity"},
      {to:"/modules/configuration",label:"Configuration",children:[
        {to:"/configuration/zone",label:"Zone"},
        {to:"/configuration/sub-zone",label:"Sub Zone"},
        {to:"/configuration/box",label:"Box"},
        {to:"/configuration/connection-type",label:"Connection Type"},
        {to:"/configuration/client-type",label:"Client Type"},
        {to:"/configuration/protocol-type",label:"Protocol Type"},
        {to:"/configuration/billing-status",label:"Billing Status"},
        {to:"/configuration/package",label:"Package"},
        {to:"/configuration/district",label:"District"},
        {to:"/configuration/upazila",label:"Upazila"}
      ]},
      {to:"/modules/vas",label:"VAS"},
      {to:"/modules/sms",label:"SMS Service"},
      {to:"/portal-notices",label:"Customer Portal Notices"},
      {to:"/staff-permissions",label:"Staff & Permissions"},
      {to:"/security-activity",label:"Security Activity"},
      {to:"/security-geofence",label:"Employee Geo Security"}
    ] },

  ]},
];

export default function App() {
  const { appearance, stats, subscription, sessionRole, sessionPermissions, assignedRoleNames, staffPhotoId, staffName } = useLoaderData<typeof loader>() ?? { appearance:null, stats: null, subscription: null, sessionRole: null, assignedRoleNames:[] as string[], staffPhotoId:null, staffName:"", staffEmail:"", sessionPermissions: [] as string[] };
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [erpTheme,setErpTheme]=useState<"light"|"dark">("light");
  const [erpAccent,setErpAccent]=useState("blue");
  useEffect(()=>{
    const read=()=>{
      try {
        const mode=window.localStorage.getItem("jupiter-dashboard-theme");
        setErpTheme(mode==="dark"||(mode==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches)?"dark":"light");
        const accent=window.localStorage.getItem("jupiter-erp-accent")||"blue";
        setErpAccent(["blue","green","purple","gold","teal","pink","amber","gray"].includes(accent)?accent:"blue");
      } catch {}
    };
    read();
    const media=window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener?.("change",read);
    window.addEventListener("jupiter-theme-change",read);
    window.addEventListener("storage",read);
    return ()=>{media.removeEventListener?.("change",read);window.removeEventListener("jupiter-theme-change",read);window.removeEventListener("storage",read);};
  },[]);

  useEffect(() => {
    // Refresh staff geofence verification only with previously granted location access.
    // Never prompt for permission in the background or modify idle-session handling.
    if (!sessionRole || typeof navigator === "undefined" || !navigator.geolocation || !navigator.permissions?.query) return;
    let disposed = false;
    let lastAttempt = 0;
    const refresh = async () => {
      if (disposed || document.visibilityState !== "visible" || Date.now() - lastAttempt < 5 * 60_000) return;
      try {
        const permission = await navigator.permissions.query({ name: "geolocation" });
        if (disposed || permission.state !== "granted") return;
        lastAttempt = Date.now();
        navigator.geolocation.getCurrentPosition(position => {
          if (disposed || document.visibilityState !== "visible") return;
          void fetch("/api/session-location", {
            method: "POST", credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              latitude: position.coords.latitude, longitude: position.coords.longitude,
              accuracy: position.coords.accuracy, captured_at: Date.now()
            })
          }).then(response => {
            if ((response.status === 401 || response.status === 403) && !disposed) {
              // Let the existing session/login flow handle reauthentication.
              window.dispatchEvent(new Event("focus"));
            }
          }).catch(() => {});
        }, () => {}, { enableHighAccuracy: false, maximumAge: 0, timeout: 10000 });
      } catch { /* Unsupported permission API: leave existing login verification unchanged. */ }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 60_000);
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { disposed = true; window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [sessionRole]);

  const [uiLanguage, setUiLanguage] = useState<"bn"|"en">("bn");
  useEffect(() => {
    const saved = window.localStorage.getItem("jupiter-ui-language");
    if (saved === "bn" || saved === "en") setUiLanguage(saved);
    function syncLanguage(event: StorageEvent) {
      if (event.key==="jupiter-ui-language" && (event.newValue==="bn" || event.newValue==="en")) setUiLanguage(event.newValue);
    }
    window.addEventListener("storage",syncLanguage);
    return ()=>window.removeEventListener("storage",syncLanguage);
  }, []);
  useEffect(() => {
    document.documentElement.lang = uiLanguage;
    window.localStorage.setItem("jupiter-ui-language", uiLanguage);
    window.dispatchEvent(new Event("jupiter-language-change"));
  }, [uiLanguage]);
  const toggleUiLanguage = () => setUiLanguage(current => current === "bn" ? "en" : "bn");
  const t = (value: string) => translateText(value, uiLanguage);
  const baseRole=(sessionRole || "").split(/[_\s-]+/).filter(Boolean).map(word=>
    ["hr","hrm","noc","it","isp","pop"].includes(word.toLowerCase())?word.toUpperCase():word.charAt(0).toUpperCase()+word.slice(1)).join(" ");
  const names=assignedRoleNames?.length?assignedRoleNames:baseRole?[baseRole]:[];
  const roleLabel=[...new Set(names.map(t))].join(" / ");
  const dashboardTitle=[roleLabel,t("Dashboard")].filter(Boolean).join(" ");
  useEffect(() => { setSidebarOpen(false); }, [location.pathname]);
  // No inactivity logout; server revocation and location verification remain enforced.
  useEffect(() => {
    if (["/login", "/forgot-password", "/client/login"].includes(location.pathname)) return;
    const heartbeat = window.setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const response = await fetch("/api/session-heartbeat", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}" });
        if (response.status === 401) window.location.assign("/login?reason=expired");
      } catch { /* transient connectivity loss must not force logout */ }
    }, 60 * 1000);
    return () => window.clearInterval(heartbeat);
  }, [location.pathname]);
  if (location.pathname === "/login" || location.pathname === "/forgot-password" || location.pathname === "/client/login") return <div data-help-page=""><PageHelp key={location.pathname} path={location.pathname} language={uiLanguage}/><Outlet context={{ stats }} /></div>;
  return (
    <div className="j-shell" data-theme={erpTheme} data-accent={erpAccent}>
      {sessionRole && sessionRole!=="admin" && sessionRole!=="super_admin" && <SessionLocationGuard />}
      {sessionRole && <StaffErpPageAudit />}
      <button type="button" aria-label="Close navigation menu" className={"j-sidebar-backdrop" + (sidebarOpen ? " j-backdrop-open" : "")} onClick={() => setSidebarOpen(false)} />
      <aside className={"j-sidebar" + (sidebarOpen ? " j-sidebar-open" : "")}>
        <a href="/" className="j-brand" aria-label="JupiterBD ERP dashboard">
          <span className="j-brand-mark" aria-hidden="true"><img className="j-brand-logo" src="/jupiter-logo.svg?v=20261122-ref" alt="" /></span>
          <div className="j-brand-identity"><div className="j-brand-name">JupiterBD ERP</div><div className="j-brand-sub">Jupiter Online Services</div></div>
        </a>
        <nav className="j-nav" onClick={(event) => { if ((event.target as HTMLElement).closest("a")) setSidebarOpen(false); }}>
          {navGroups.map((group) => (
            <section className="j-nav-group" key={group.title}>
              <div className="j-nav-label">{t(group.title)}</div>
              {group.items.filter(item=>item.label!=="HR & Payroll"
                      ||sessionRole==="admin"||sessionRole==="super_admin"
                      ||sessionPermissions.includes("hrm.view")
                      ||sessionPermissions.includes("hrm.attendance.self")).map((item) => item.label === "Report" ? (
                <details key={item.to} className="j-nav-parent" open={location.pathname.startsWith("/modules/reports") || location.pathname.startsWith("/reports/btrc") || location.pathname.startsWith("/network/accounting") || location.pathname.startsWith("/btrc/settings")}>
                  <summary data-menu-key={item.label}><span className="j-nav-icon">{item.icon}</span>{t("Report")}<span style={{marginLeft:"auto"}}>⌄</span></summary>
                  <div className="j-subnav">
                    <NavLink to="/modules/reports"><span className="j-nav-icon">◦</span>{t("Report Overview")}</NavLink>
                    {(sessionRole === "admin" || sessionRole === "super_admin" || sessionPermissions.includes("btrc.dis.view") || sessionPermissions.includes("btrc.accounting.view") || sessionPermissions.includes("btrc.accounting.manage") || sessionPermissions.includes("btrc.traffic_graph.view")) && (
            <details className="j-nav-parent" open={location.pathname.startsWith("/reports/btrc-dis") || location.pathname.startsWith("/reports/btrc-traffic-graph") || location.pathname.startsWith("/network/accounting") || location.pathname.startsWith("/btrc/settings")}>
              <summary data-menu-key="BTRC"><span className="j-nav-icon">▤</span>{t("BTRC")}<span style={{marginLeft:"auto"}}>⌄</span></summary>
              <div className="j-subnav">
                {(sessionRole === "admin" || sessionRole === "super_admin" || sessionPermissions.includes("btrc.dis.view")) && <><NavLink to="/reports/btrc-client-detail"><span className="j-nav-icon">◦</span>{t("BTRC Detailed Client Report")}</NavLink><NavLink to="/reports/btrc-upstream"><span className="j-nav-icon">◦</span>{t("BTRC Monthly DIS Upstream Report")}</NavLink></>}
                {(sessionRole === "admin" || sessionRole === "super_admin" || sessionPermissions.includes("btrc.accounting.view")) && <NavLink to="/network/accounting"><span className="j-nav-icon">◦</span>{t("BTRC Log")}</NavLink>}
                {(sessionRole === "admin" || sessionRole === "super_admin" || sessionPermissions.includes("btrc.traffic_graph.view")) && <NavLink to="/reports/btrc-traffic-graph"><span className="j-nav-icon">◦</span>{t("BTRC Traffic Graph")}</NavLink>}
                {(sessionRole === "admin" || sessionRole === "super_admin" || sessionPermissions.includes("btrc.accounting.manage")) && <NavLink to="/btrc/settings"><span className="j-nav-icon">◦</span>{t("BTRC Settings")}</NavLink>}
              </div>
            </details>

                    )}
                  </div>
                </details>
              ) : item.children ? (
                <details
                  key={item.to}
                  className="j-nav-parent"
                  open={item.label === "Clients"
                    ? location.pathname.startsWith("/customers") || location.pathname === "/modules/client-portal-manage"
                    : item.label === "Billing"
                      ? location.pathname.startsWith("/billing") || location.pathname.startsWith("/payments/") || ["/finance-controls", "/demo-finance"].includes(location.pathname)
                      : item.label === "Settings"
                        ? location.pathname.startsWith("/modules/settings") || location.pathname.startsWith("/settings/automatic-activity") || location.pathname.startsWith("/settings/payments") || location.pathname.startsWith("/modules/configuration") || location.pathname.startsWith("/modules/vas") || location.pathname.startsWith("/modules/sms") || location.pathname.startsWith("/staff-permissions") || location.pathname.startsWith("/security-activity") || location.pathname.startsWith("/configuration/")
                        : item.label === "Network"
                          ? location.pathname.startsWith("/network") || location.pathname.startsWith("/modules/mikrotik") || ["/modules/olts", "/modules/switches", "/modules/network"].includes(location.pathname)
                          : undefined}
                >
                  <summary data-menu-key={item.label}><span className="j-nav-icon">{item.icon}</span>{t(item.label)}<span style={{marginLeft:"auto"}}>⌄</span></summary>
                  <div className="j-subnav">{item.children.filter(child=>{
                      if(child.to==="/settings/invoice-brand")return sessionPermissions.includes("*")||sessionPermissions.includes("settings.invoice_brand.manage");
                      if(child.to==="/settings/billing-grace")return sessionPermissions.includes("*")||sessionPermissions.includes("settings.billing_grace.manage");
                      if(child.to==="/settings/software-subscription")return sessionPermissions.includes("*")||sessionPermissions.includes("settings.subscription.manage");
                      if(item.label==="Network"&&child.to==="/network/online-clients")return sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("*")||sessionPermissions.includes("customers.view")||sessionPermissions.includes("customers.list");
                      if(item.label==="Network"&&child.to==="/network/nms")return sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("*")||sessionPermissions.includes("network.nms.view");if(item.label==="Network"&&(child.to==="/network/olt-dashboard"||child.to==="/network/olt-router-discovery"))return sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("*")||sessionPermissions.includes("network.olt.view");
                      if(item.label==="Network"&&child.to==="/modules/olts"&&!child.children)return sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("*")||sessionPermissions.includes("network.olt.view")||sessionPermissions.includes("network.olt.manage");
                      if(item.label==="Settings"&&child.to==="/settings/payments")
                        return sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("payments.settlement.view");
                      if(item.label==="Billing"&&child.to==="/billing/payment-settlements")
                        return sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("payments.settlement.view");
                      if(item.label==="Settings"&&child.to==="/settings/automatic-activity")
                        return sessionRole==="admin"||sessionRole==="super_admin";
                      if(item.label!=="HR & Payroll")return true;
                      const isAdmin=sessionRole==="admin"||sessionRole==="super_admin";
                      if(isAdmin)return true;
                      const can=(p:string)=>sessionPermissions.includes(p)||sessionPermissions.includes("*");
                      if(child.to==="/modules/hrm-my-attendance")return can("hrm.attendance.self");
                      if(child.to==="/modules/hrm-my-payslips")return can("hrm.payroll.payslip.self");
                      if(child.to==="/modules/hrm-payroll-payments")return can("hrm.payroll.payment.view");
                      if(child.to==="/modules/hrm-final-settlements")return can("hrm.settlement.view");
                      if(child.to==="/modules/leave")return can("hrm.leave.self")||can("hrm.leave.manage");
                      if(child.to==="/modules/hrm-attendance-report")return can("hrm.attendance.report");
                      if(child.to==="/modules/hrm-staff")return can("hrm.staff.view")||can("hrm.staff.manage");
                      if(child.to==="/modules/hrm-locations")return can("hrm.attendance.locations.manage");
                      if(child.to==="/modules/hrm-attendance-devices")return can("hrm.devices.view");
                      if(child.to==="/modules/hrm-device-enrollment")return can("hrm.devices.enroll");

                      return false;
                    }).map((child) => child.children ? (
                    <details key={child.to} className="j-nav-parent" open={location.pathname === child.to || Boolean(child.children?.some((nested) => {
                      const hashIndex = nested.to.indexOf("#");
                      const nestedPath = hashIndex >= 0 ? nested.to.slice(0, hashIndex) : nested.to;
                      const nestedHash = hashIndex >= 0 ? nested.to.slice(hashIndex) : "";
                      return location.pathname === nestedPath && (!nestedHash || location.hash === nestedHash);
                    })) || (child.to === "/network/traffic-analytics" && location.pathname.startsWith("/network/traffic-graphs")) || location.pathname.startsWith("/configuration/")}>
                      <summary data-menu-key={child.to}><span className="j-nav-icon">◦</span>{t(child.label)}<span style={{marginLeft:"auto"}}>⌄</span></summary>
                      <div className="j-subnav">{child.children.filter((nested) => {
                        if (item.label !== "Network") return true;
                        const isAdmin = sessionRole === "admin" || sessionRole === "super_admin";
                        const can = (permission: string) => sessionPermissions.includes(permission) || sessionPermissions.includes("*");
                        if (nested.to === "/network/nms") return isAdmin || can("network.nms.view");
                        if (nested.to === "/network/olt-dashboard" || nested.to === "/network/olt-router-discovery") return isAdmin || can("network.olt.view");
                        if (nested.to === "/modules/olts") return isAdmin || can("network.olt.view") || can("network.olt.manage");
                        return true;
                      }).map((nested) => <NavLink key={nested.to} to={nested.to}><span className="j-nav-icon">◦</span>{t(nested.label)}</NavLink>)}</div>
                    </details>
                  ) : <NavLink key={child.to} to={child.to}><span className="j-nav-icon">◦</span>{t(child.label)}</NavLink>)}</div>
                </details>
              ) : (
                item.to === "/" ? (
                <a key={item.to} href="/" className={location.pathname === "/" ? "active" : ""} aria-current={location.pathname === "/" ? "page" : undefined}>
                  <span className="j-nav-icon" aria-hidden="true">{item.icon}</span><span className="j-dashboard-nav-label">{dashboardTitle}</span>
                </a>
              ) : (
                <NavLink key={item.to} to={item.to} end={item.end}>
                  <span className="j-nav-icon">{item.icon}</span>{t(item.label)}
                </NavLink>
              )
              ))}
            </section>
          ))}
          {(sessionRole === "admin" || sessionRole === "super_admin" || sessionPermissions.includes("backup.view")) && <section className="j-nav-group">
            <div className="j-nav-label">SYSTEM</div>
            <NavLink to="/backup-settings"><span className="j-nav-icon">▣</span>{t("Backup & Recovery")}</NavLink>
          </section>}
          {sessionRole && <section className="j-nav-group">
            <div className="j-nav-label">JOS AI</div>
            <NavLink to="/jos-ai"><span className="j-nav-icon">✧</span>{t("Jos AI Assistant")}</NavLink>
          </section>}
          {sessionRole && <section className="j-nav-group">
            <div className="j-nav-label">MOBILE APP</div>
            <a href="/mobile-app/" target="_blank" rel="noreferrer"><span className="j-nav-icon">▣</span>Open Mobile App</a>
            <a href="/mobile-app/android.apk"><span className="j-nav-icon">↓</span>Download Android APK</a>
          </section>}
          {sessionRole === "super_admin" && <section className="j-nav-group">
            <div className="j-nav-label">JOS AI CONTROL</div>
            <NavLink to="/jos-ai-logs"><span className="j-nav-icon">✧</span>{t("Jos AI Activity & Logs")}</NavLink>
          </section>}
          <section className="j-nav-group">
            <NavLink to="/modules/tutorials"><span className="j-nav-icon">▶</span>{t("Tutorials")}</NavLink>
          </section>
        </nav>
        <form className="j-mobile-logout" action="/api/logout" method="post" onSubmit={async (event) => { event.preventDefault(); try { await fetch("/api/logout", { method: "POST", credentials: "same-origin", cache: "no-store" }); } finally { window.location.replace("/login"); } }}><button type="submit">↪ &nbsp; {t("Logout")}</button></form>
        <div className="j-side-foot">JupiterBD ISP ERP · Control Center</div>
      </aside>
      <section className="j-main">
        <header className="j-topbar" data-dashboard={location.pathname==="/"}>
          
          <button type="button" className="j-menu-toggle" aria-label={sidebarOpen ? "Close menu" : "Open menu"} aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(v => !v)}>{sidebarOpen ? "×" : "☰"}</button>
          {location.pathname!=="/" && <CustomerSearch key={location.pathname} t={t}/>}
          <div className="j-top-actions">
            {sessionRole && <ErpAppearance saved={appearance||null} mode={erpTheme} path={location.pathname} canEdit={sessionPermissions.includes("*")||sessionPermissions.includes("settings.appearance.manage")} t={t}/>}

            <div className="j-language-tabs" role="group" aria-label="Select interface language"><button type="button" className={uiLanguage==="en"?"active":""} aria-pressed={uiLanguage==="en"} onClick={()=>setUiLanguage("en")}>EN</button><button type="button" className={uiLanguage==="bn"?"active":""} aria-pressed={uiLanguage==="bn"} onClick={()=>setUiLanguage("bn")}>বাংলা</button></div>{subscription && <a className="j-next-bill" data-menu-key="software-subscription" href={subscription.portalUrl} target="_blank" rel="noopener noreferrer" aria-label={t("Software Subscription") + (subscription.dueDate ? " · " + subscription.dueDate : "") + " · CRM"}>
              <span>{t("Software Subscription")}</span>{subscription.dueDate && <time dateTime={subscription.dueDate}>{new Intl.DateTimeFormat(uiLanguage==="bn"?"bn-BD":"en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"}).format(new Date(subscription.dueDate))}</time>} ↗
            </a>}<NavLink className="j-top-link" to="/support">▣ {t("Open Support Ticket")}</NavLink>{(sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("*")||sessionPermissions.some(p=>["network.mikrotik.view","network.olt.view","network.switch.view","customers.view","customers.list"].includes(p)))&&
          <details className="j-monitor-menu" style={{position:"relative",flexShrink:0}}>
            <summary data-menu-key="monitoring" className="j-top-link" style={{cursor:"pointer",listStyle:"none"}}>▣ {t("Online Client Monitoring")} ▾</summary>
            <div onClick={event=>{if((event.target as HTMLElement).closest("a"))event.currentTarget.closest("details")?.removeAttribute("open");}}
                 style={{position:"absolute",top:"calc(100% + 8px)",right:0,zIndex:1200,width:252,padding:7,background:"#fff",color:"#19374f",border:"1px solid #d9e4eb",borderRadius:10,boxShadow:"0 12px 30px #071d3440",display:"grid",gap:3}}>
              {(sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("*")||sessionPermissions.some(p=>p.startsWith("network.")&&p.endsWith(".view")))&&
                <NavLink to="/network" style={{display:"block",padding:"10px",borderRadius:7,fontSize:13,fontWeight:700}}>◉ Network Monitoring</NavLink>}
              {(sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("*")||sessionPermissions.includes("network.olt.view"))&&
                <NavLink to="/network/olt-dashboard" style={{display:"block",padding:"10px",borderRadius:7,fontSize:13,fontWeight:700}}>◉ OLT Dashboard</NavLink>}
              {(sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("*")||sessionPermissions.includes("network.olt.view"))&&
                <NavLink to="/network/olt-router-discovery" style={{display:"block",padding:"10px",borderRadius:7,fontSize:13,fontWeight:700}}>◎ OLT Router Auto Discovery</NavLink>}
              {(sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("*")||sessionPermissions.includes("network.olt.view")||sessionPermissions.includes("network.olt.manage"))&&
                <NavLink to="/modules/olts" style={{display:"block",padding:"10px",borderRadius:7,fontSize:13,fontWeight:700}}>⚙ OLT Settings &amp; Devices</NavLink>}
              {(sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("*")||sessionPermissions.includes("customers.view")||sessionPermissions.includes("customers.list"))&&
                <NavLink to="/network/online-clients" style={{display:"block",padding:"10px",borderRadius:7,fontSize:13,fontWeight:700}}>◉ Client Online / Offline</NavLink>}
              {(sessionRole==="admin"||sessionRole==="super_admin"||sessionPermissions.includes("*")||sessionPermissions.includes("network.olt.view"))&&
                <NavLink to="/network/traffic-graphs" style={{display:"block",padding:"10px",borderRadius:7,fontSize:13,fontWeight:700}}>▥ OLT Traffic Graphs</NavLink>}
            </div>
          </details>}<NavLink className="j-top-icon" to="/support" aria-label="Open tickets">♧<small>{stats?.openTickets==null?"—":Number(stats.openTickets)}</small></NavLink><NavLink className="j-top-icon" to="/billing/list?payment_status=due" aria-label="Unpaid invoices">ⓘ<small>{stats?.unpaidInvoices==null?"—":Number(stats.unpaidInvoices)}</small></NavLink>{sessionRole ? <StaffAccountMenu
            name={staffName} roleLabel={roleLabel} photoId={staffPhotoId} t={t}/>
          : <NavLink className="j-account-button" to="/login">{t("Sign in")} →</NavLink>}</div>
        </header>
        <main className="j-content" data-help-page=""><PageHelp key={location.pathname} path={location.pathname} language={uiLanguage}/><UiLanguageContext.Provider value={uiLanguage}><Outlet context={{ stats, dashboardTitle, roleLabel }} /></UiLanguageContext.Provider></main>
      </section>
    </div>
  );
}


export function ErrorBoundary() {
  const error = useRouteError();
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const title = status === 401 ? "Sign in required"
    : status === 403 ? "Access denied (403)"
    : status === 404 ? "Page not found (404)" : "Unexpected Server Error";
  const message = status === 401 ? "Your session has expired or you are not signed in. Please sign in to continue."
    : status === 403 ? "Access to this page is restricted. Contact your administrator if you need access."
    : status === 404 ? "The requested page was not found." : "Please try again or contact support.";
  useEffect(() => {
    console.error("Route Error:", {
      status,
      message: error instanceof Error ? error.message : isRouteErrorResponse(error) ? error.statusText : "Unknown route error",
    });
  }, [error, status]);
  return (
    <main role="alert" style={{ maxWidth: 640, margin: "10vh auto", padding: 24, fontFamily: "sans-serif" }}>
      <h1>{title}</h1>
      <p>{message}</p>
      {status === 401 && <p style={{textAlign:"right"}}><a className="j-account-button" href="/login">Sign in →</a></p>}
      <a href="/">Return to Dashboard</a>
    </main>
  );
}



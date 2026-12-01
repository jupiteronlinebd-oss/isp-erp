import {settingsTabAccess} from "../lib/payment-settings-access.server";
import {invoiceBrandPermission} from "../lib/invoice-presentation";
import {exportPolicy,setExportPolicy} from "../lib/export-guard.server";
import {enterpriseFeatures,featureEnabled,canManageFeatures,saveFeature} from "../lib/enterprise-controls.server";
import {isSameOrigin} from "../lib/auth.server";
import {Form,type ActionFunctionArgs} from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import { useState } from "react";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import type { LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { useSettingsMenu, useIspRolesLabel } from "../components/SettingsWorkspaceNav";

export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,request);
 if(!actor||request.method!=="POST"||!isSameOrigin(request))throw new Response("Unauthorized",{status:403});
 const form=await request.formData();if(form.get("intent")==="export-policy"){await setExportPolicy(env,actor,String(form.get("mode")));return {saved:true};}await saveFeature(env,actor,String(form.get("feature")),String(form.get("mode")));
 return {saved:true};
}
export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request,false,{throwOnError:true}).catch(()=>{
    throw new Response("Session verification temporarily unavailable",{status:503,headers:{"Retry-After":"10","Cache-Control":"no-store"}});
  });
  if(!session) throw new Response("Staff login required",{status:401});
  const admin=session.role==="admin"||session.role==="super_admin"||session.permissions.includes("*");
  const tabs=await settingsTabAccess(context.cloudflare.env,session);
  const scope=await env.DB.prepare("SELECT staff_id FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first()
    .then(row => row ? "scoped" : "global").catch((error:unknown) => {
      if (/no such (table|view): (enterprise_staff_scopes|staff_direct_pop_scopes|staff_branch_scopes)/i.test(String(error))) return "unavailable";
      throw new Response("Settings temporarily unavailable",{status:503,headers:{"Retry-After":"10"}});
    });
  const head=scope==="global" && await canManageFeatures(context.cloudflare.env,session);
  const exportSettings=head?await exportPolicy(context.cloudflare.env):null;
  const exportAlerts=exportSettings?.tenant?(await (context.cloudflare.env as AuthEnv).DB.prepare("SELECT actor_staff_id,created_at FROM erp_audit_logs WHERE action='export.owner_alert' AND entity_id=? ORDER BY id DESC LIMIT 10").bind(exportSettings.tenant).all<{actor_staff_id:number;created_at:string}>()).results:[];
  return {
    exportSettings,exportAlerts,canManageLists:hasPermission(session,"settings.list_layout.manage"),
    enterprise:head?(await enterpriseFeatures(context.cloudflare.env)).filter(f=>!f.locked):[],
    canUseTurbo:["customers.view","customers.update","network.mikrotik.manage"].every(p=>hasPermission(session,p))&&await featureEnabled(context.cloudflare.env,"night_boost"),
    canUseRetention:hasPermission(session,"customers.retention.manage")&&await featureEnabled(context.cloudflare.env,"churn_optical"),
    canPostJournal:hasPermission(session,"finance.journal.manage")&&scope==="global",
    canSetShifts:["admin","super_admin"].includes(session.role)&&hasPermission(session,"hrm.devices.manage")&&scope==="global",
    canUseField:hasPermission(session,"field.dispatch.manage")||hasPermission(session,"field.dispatch.work"),
    canConfigureWallets:(["admin","super_admin"].includes(session.role)&&hasPermission(session,"payments.settlement.settings"))||
      (hasPermission(session,"payments.branch_ledger.view")&&scope==="scoped"),
    canConfigureUpstream:["admin","super_admin"].includes(session.role)&&hasPermission(session,"network.nms.devices.manage")&&scope==="global",
    canConfigureMobile:["admin","super_admin"].includes(session.role)&&hasPermission(session,"ui.brand.assets")&&scope==="global",
    canConfigureConnectors:session.role==="admin"||session.role==="super_admin",
    sections:[
      {title:"General & Tenant Setup",description:"Core installation settings and ISP identity.",to:"/modules/settings",show:admin||hasPermission(session,"settings.manage")||hasPermission(session,"settings.view")},
      {title:"Payment Gateways",description:"Gateway credentials, provider access and settlement controls.",to:"/settings/payments",show:tabs.payments},
      {title:"MFS SMS",description:"Incoming provider messages and manual review.",to:"/settings/payments?tab=mfs",show:tabs.mfs},
      {title:"My ISP & Roles",description:"Staff, roles and granular module permissions.",to:"/staff-permissions",show:tabs.roles},
      {title:"Payment Settlements",description:"Review pending, automatic and rejected settlements.",to:"/billing/payment-settlements",show:tabs.settlements},
      {title:"Appearance & Display",description:"Brand, navigation visibility, icons, dashboard cards and theme.",to:"/settings/customizer",show:hasPermission(session,"ui.customize")},
      {title:"Billing & Documents",description:"Invoice branding and billing grace-period settings.",to:"/settings/invoice-brand",show:hasPermission(session,invoiceBrandPermission)},
      {title:"Storage & Compliance",description:"Backup, storage governance and BTRC collection settings.",to:"/storage-governance",show:tabs.roles||hasPermission(session,"backup.view")},
    ]
  };
}
export default function MasterSettings(){
  const data=useLoaderData<typeof loader>();
  const rolesLabel = useIspRolesLabel();
  const {t} = useUiLanguage();
  const [query,setQuery] = useState("");
  const {visible:menuVisible,token} = useSettingsMenu();
  const sections = data.sections.filter(section => section.show && menuVisible(section.to) && [section.to === "/staff-permissions" ? rolesLabel : section.title,section.description].some(text => text.toLowerCase().includes(query.trim().toLowerCase())));
  return <main className="master-settings">
    <header><p>Settings / Workspace</p><h1>Master Settings</h1></header>
    {data.exportSettings&&<details><summary>Report export controls</summary><Form method="post"><input type="hidden" name="intent" value="export-policy"/>
    <label>Mass export lock <select name="mode" defaultValue={data.exportSettings.locked?"on":"off"}><option value="off">OFF</option><option value="on">ON</option></select></label>
    <p>When enabled, staff need the bulk export permission for report and finance journal CSV downloads.</p><button>Save</button></Form>
    {data.exportAlerts.length>0&&<ul aria-label="Owner alerts">{data.exportAlerts.map((r,i)=><li key={i}>{r.created_at} · Blocked export by staff {r.actor_staff_id}</li>)}</ul>}</details>}
    {data.enterprise.length>0&&<details><summary>Enterprise features / এন্টারপ্রাইজ ফিচার</summary>
      {data.enterprise.map(f=><Form key={f.id+String(f.enabled)} method="post"><input type="hidden" name="feature" value={f.id}/>
       <label>{f.label} · {f.enabled?"ON":"OFF"} <select name="mode" defaultValue="inherit"><option value="inherit">Use ISP default</option><option value="on">ON</option><option value="off">OFF</option></select></label> <button>Save</button></Form>)}</details>}
    {data.canManageLists && menuVisible("/settings/list-layout/clients") && <Link to="/settings/list-layout/clients" data-menu-key={token("/settings/list-layout/clients")?.key}>{t("Client List Settings")}</Link>}
    {data.canManageLists && menuVisible("/settings/list-layout/billing") && <Link to="/settings/list-layout/billing" data-menu-key={token("/settings/list-layout/billing")?.key}>{t("Billing List Settings")}</Link>}
    {data.canPostJournal&&menuVisible("/finance/journal")&&<Link to="/finance/journal">Accounting &amp; VAT journal</Link>}
    {data.canSetShifts&&menuVisible("/settings/attendance-shifts")&&<Link to="/settings/attendance-shifts">Attendance modes</Link>}
    {data.canUseField&&menuVisible("/field/tasks")&&<Link to="/field/tasks">Field dispatch</Link>}
    {data.canUseTurbo&&menuVisible("/customers/turbo-boost")&&<Link to="/customers/turbo-boost" data-menu-key="customers-turbo-boost">Turbo Boost</Link>}
    {data.canUseRetention&&menuVisible("/customer-retention")&&<Link to="/customer-retention" data-menu-key="customer-retention">Customer Retention &amp; Win-Back</Link>}
    {data.canConfigureWallets&&menuVisible("/finance/reseller-wallets")&&<Link to="/finance/reseller-wallets">POP &amp; reseller wallets</Link>}
    {data.canConfigureUpstream&&menuVisible("/settings/upstream-failover")&&<Link to="/settings/upstream-failover">Upstream traffic &amp; failover</Link>}
    {data.canConfigureMobile&&menuVisible("/settings/mobile-presentation")&&<Link to="/settings/mobile-presentation">Mobile app settings</Link>}
    {data.canConfigureConnectors&&menuVisible("/settings/network-connectors")&&<nav className="settings-workspace-tabs"><Link to="/settings/network-connectors">Network &amp; Connectors</Link></nav>}
    <UnifiedSearchBar value={query} onQuery={setQuery} placeholder={t("Search settings")}/>
    <section className="master-settings-grid">{sections.map(section=><Link key={section.title} to={section.to} className="master-settings-card" data-menu-key={token(section.to)?.key}><span><i aria-hidden="true">{token(section.to)?.icon}</i> {section.to === "/staff-permissions" ? rolesLabel : section.title}</span><p>{section.description}</p><b>Open section →</b></Link>)}</section>
    {!sections.length && <p role="status">{t("No matching sections")}</p>}
  </main>;
}

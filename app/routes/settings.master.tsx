import {enrollReferral} from "../lib/referral-credit.server";
import {exportPolicy,setExportPolicy} from "../lib/export-guard.server";
import {enterpriseFeatures,canManageFeatures,saveFeature} from "../lib/enterprise-controls.server";
import {isSameOrigin} from "../lib/auth.server";
import {Form,type ActionFunctionArgs} from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import { useState } from "react";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import type { LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { SettingsWorkspaceNav, useIspRolesLabel } from "../components/SettingsWorkspaceNav";

export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,request);
 if(!actor||request.method!=="POST"||!isSameOrigin(request))throw new Response("Unauthorized",{status:403});
 const form=await request.formData();if(form.get("intent")==="configure-bot"){await (await import("../lib/receipt-bot.server")).configureBot(env,actor,form);return {saved:true};}if(form.get("intent")==="enroll-referral"){await enrollReferral(env,actor,form);return {saved:true};}if(form.get("intent")==="export-policy"){await setExportPolicy(env,actor,String(form.get("mode")));return {saved:true};}await saveFeature(env,actor,String(form.get("feature")),String(form.get("mode")));
 return {saved:true};
}
export async function loader({context,request}:LoaderFunctionArgs) {
  const session=await getStaffSession(context.cloudflare.env as AuthEnv,request);
  if(!session) throw new Response("Staff login required",{status:401});
  const admin=session.role==="admin"||session.role==="super_admin"||session.permissions.includes("*");
  const may=(...permissions:string[])=>admin||permissions.some(permission=>hasPermission(session,permission));
  const head=await canManageFeatures(context.cloudflare.env,session);
  const exportSettings=head?await exportPolicy(context.cloudflare.env):null;
  const exportAlerts=exportSettings?.tenant?(await (context.cloudflare.env as AuthEnv).DB.prepare("SELECT actor_staff_id,created_at FROM erp_audit_logs WHERE action='export.owner_alert' AND entity_id=? ORDER BY id DESC LIMIT 10").bind(exportSettings.tenant).all<{actor_staff_id:number;created_at:string}>()).results:[];
  return {
    botOrigin:new URL(request.url).origin,exportSettings,exportAlerts,
    enterprise:await canManageFeatures(context.cloudflare.env,session)?(await enterpriseFeatures(context.cloudflare.env)).filter(f=>!f.locked):[],
    canPostJournal:hasPermission(session,"finance.journal.manage")&&!await context.cloudflare.env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first(),
    canSetShifts:["admin","super_admin"].includes(session.role)&&hasPermission(session,"hrm.devices.manage")&&!await context.cloudflare.env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first(),
    canUseField:hasPermission(session,"field.dispatch.manage")||hasPermission(session,"field.dispatch.work"),
    canConfigureWallets:(["admin","super_admin"].includes(session.role)&&hasPermission(session,"payments.settlement.settings"))||
      (hasPermission(session,"payments.branch_ledger.view")&&!!await context.cloudflare.env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first()),
    canConfigureUpstream:["admin","super_admin"].includes(session.role)&&hasPermission(session,"network.nms.devices.manage")&&!await context.cloudflare.env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first(),
    canConfigureMobile:["admin","super_admin"].includes(session.role)&&hasPermission(session,"ui.brand.assets")&&!await context.cloudflare.env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first(),
    canConfigureConnectors:session.role==="admin"||session.role==="super_admin",
    visibility:{
      payments:may("payment.view","payment.configure","payments.settlement.settings"),
      mfs:may("sms.manage","payment.configure"),
      roles:admin||may("staff.roles.manage","roles.manage","permissions.manage"),
      settlements:may("payments.settlement.view","payments.settlement.settings"),
    },
    sections:[
      {title:"General & Tenant Setup",description:"Core installation settings and ISP identity.",to:"/modules/settings",show:admin||may("settings.manage","settings.view")},
      {title:"Payment Gateways",description:"Gateway credentials, provider access and settlement controls.",to:"/settings/payments",show:may("payment.view","payment.configure")},
      {title:"MFS SMS",description:"Incoming provider messages and manual review.",to:"/settings/payments?tab=mfs",show:may("sms.manage","payment.configure")},
      {title:"My ISP & Roles",description:"Staff, roles and granular module permissions.",to:"/staff-permissions",show:admin||may("staff.roles.manage","roles.manage","permissions.manage")},
      {title:"Payment Settlements",description:"Review pending, automatic and rejected settlements.",to:"/billing/payment-settlements",show:may("payments.settlement.view","payments.settlement.settings")},
      {title:"Appearance & Display",description:"Brand, navigation visibility, icons, dashboard cards and theme.",to:"/settings/customizer",show:may("ui.customize","ui.publish")},
      {title:"Billing & Documents",description:"Invoice branding and billing grace-period settings.",to:"/settings/invoice-brand",show:may("billing.view","billing.manage","settings.billing.manage")},
      {title:"Storage & Compliance",description:"Backup, storage governance and BTRC collection settings.",to:"/storage-governance",show:admin||may("storage.view","storage.manage","btrc.log.view","btrc.log.manage")},
    ]
  };
}
export default function MasterSettings(){
  const data=useLoaderData<typeof loader>();
  const rolesLabel = useIspRolesLabel();
  const {t} = useUiLanguage();
  const [query,setQuery] = useState("");
  const sections = data.sections.filter(section => section.show && [section.to === "/staff-permissions" ? rolesLabel : section.title,section.description].some(text => text.toLowerCase().includes(query.trim().toLowerCase())));
  return <main className="master-settings">
    <SettingsWorkspaceNav visible={data.visibility}/>
    <header><p>Settings / Workspace</p><h1>Master Settings</h1><span>Eight focused sections for this tenant installation.</span></header>
    {data.exportSettings&&<details><summary>Report export controls</summary><Form method="post"><input type="hidden" name="intent" value="export-policy"/>
    <label>Mass export lock <select name="mode" defaultValue={data.exportSettings.locked?"on":"off"}><option value="off">OFF</option><option value="on">ON</option></select></label>
    <p>When enabled, staff need the bulk export permission for report and finance journal CSV downloads.</p><button>Save</button></Form>
    {data.exportAlerts.length>0&&<ul aria-label="Owner alerts">{data.exportAlerts.map((r,i)=><li key={i}>{r.created_at} · Blocked export by staff {r.actor_staff_id}</li>)}</ul>}</details>}
    {data.enterprise.some(f=>f.id==="receipt_bot"&&f.enabled)&&<details><summary>Receipt and bill-query bots</summary>
      {(["telegram_bot","meta_whatsapp_cloud"] as const).map(provider=><Form key={provider} method="post"><h3>{provider==="telegram_bot"?"Telegram":"WhatsApp"}</h3>
       <p>Provider webhook <code>{data.botOrigin+"/api/messaging/receipt-bot?provider="+provider}</code></p>
       <input type="hidden" name="intent" value="configure-bot"/><input type="hidden" name="provider" value={provider}/>
       <label>Current administrator password <input name="current_password" type="password" autoComplete="current-password" required/></label><label>Provider token <input type="password" name="apiKey" required autoComplete="new-password"/></label>
       {provider==="telegram_bot"?<label>Webhook secret (32+ characters) <input type="password" name="webhookSecret" required minLength={32}/></label>:<>
        <label>App secret <input name="appSecret" type="password" required/></label><label>Webhook verification token <input name="verifyToken" type="password" required/></label>
        <label>Phone number ID <input name="phoneNumberId" required/></label><label>Approved receipt template <input name="receiptTemplate"/></label>
        <label>Template language code <input name="templateLanguage"/></label><p>Use a utility template with amount and transaction reference as its two body parameters.</p></>}
       <button>Save provider credentials</button></Form>)}</details>}
    {data.enterprise.some(f=>f.id==="referral_cashback"&&f.enabled)&&<details><summary>Refer &amp; Earn · রেফারেল ক্যাশব্যাক</summary>
     <Form method="post"><input type="hidden" name="intent" value="enroll-referral"/>
      <label>New customer code <input name="customer_code" required/></label><label>Referring customer code <input name="sponsor_code" required/></label>
      <label>Cashback % <input type="number" name="percent" min=".01" max="100" step=".01" required/></label>
      <label>Maximum credit (BDT) <input type="number" name="ceiling" min=".01" max="1000000" step=".01" required/></label>
      <p>The first verified payment completing an invoice credits the sponsor once. প্রথম যাচাইকৃত পেমেন্টে বিল পরিশোধ হলে রেফারকারী একবার ক্যাশব্যাক পাবেন।</p><button>Register referral</button>
     </Form></details>}
    {data.enterprise.length>0&&<details><summary>Enterprise features / এন্টারপ্রাইজ ফিচার</summary>
      {data.enterprise.map(f=><Form key={f.id+String(f.enabled)} method="post"><input type="hidden" name="feature" value={f.id}/>
       <label>{f.label} · {f.enabled?"ON":"OFF"} <select name="mode" defaultValue="inherit"><option value="inherit">Use ISP default</option><option value="on">ON</option><option value="off">OFF</option></select></label> <button>Save</button></Form>)}</details>}
    {data.canPostJournal&&<Link to="/finance/journal">Accounting &amp; VAT journal</Link>}
    {data.canSetShifts&&<Link to="/settings/attendance-shifts">Attendance modes</Link>}
    {data.canUseField&&<Link to="/field/tasks">Field dispatch</Link>}
    {data.canConfigureWallets&&<Link to="/finance/reseller-wallets">POP &amp; reseller wallets</Link>}
    {data.canConfigureUpstream&&<Link to="/settings/upstream-failover">Upstream traffic &amp; failover</Link>}
    {data.canConfigureMobile&&<Link to="/settings/mobile-presentation">Mobile app settings</Link>}
    {data.canConfigureConnectors&&<nav className="settings-workspace-tabs"><Link to="/settings/network-connectors">Network &amp; Connectors</Link></nav>}
    <UnifiedSearchBar value={query} onQuery={setQuery} placeholder={t("Search settings")}/>
    <section className="master-settings-grid">{sections.map(section=><Link key={section.title} to={section.to} className="master-settings-card"><span>{section.to === "/staff-permissions" ? rolesLabel : section.title}</span><p>{section.description}</p><b>Open section →</b></Link>)}</section>
    {!sections.length && <p role="status">{t("No matching sections")}</p>}
  </main>;
}

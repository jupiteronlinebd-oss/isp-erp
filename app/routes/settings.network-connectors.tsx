import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { getStaffSession, isSameOrigin } from "../lib/auth.server";
import {
  assistantConfig, supportControlFlags, supportControlLimits, supportControlsKey, supportSafetyControlKeys, supportHeaders,
  supportTenant, supportError, validateSupportControls, type AssistantConfig, type SupportEnv
} from "../lib/support-assistant.server";
import { useUiLanguage } from "../lib/use-ui-language";

async function administrator(env:SupportEnv,request:Request) {
  const user=await getStaffSession(env,request,false,{throwOnError:true});
  if(!user || !["admin","super_admin"].includes(user.role))return supportError(user?403:401,"Administrator access required");
  return user;
}
export async function loader({context,request}:LoaderFunctionArgs){
  const env=context.cloudflare.env as SupportEnv;
  await administrator(env,request);
  const tenant=await supportTenant(env);
  const config=await assistantConfig(env.DB,tenant);
  // Staff belongs to the installation database verified by supportTenant.
  const technicians=await env.DB.prepare("SELECT id,name FROM staff WHERE is_active=1 AND lower(role)='technician' ORDER BY name,id").all<{id:number;name:string}>();
  return data({config,technicians:technicians.results,bindings:{acs:!!env.GENIEACS_WIFI,cpe:!!env.ONU_CPE_WIFI},controlLimits:supportControlLimits},{headers:supportHeaders});
}
export async function action({context,request}:ActionFunctionArgs){
  const env=context.cloudflare.env as SupportEnv;
  const staff=await administrator(env,request);
  if(request.method!=="POST"||!isSameOrigin(request))return supportError(403,"Invalid request");
  const tenant=await supportTenant(env),form=await request.formData(),previous=await assistantConfig(env.DB,tenant);
  const invalid=(error:string,status=400)=>data({saved:false,error},{status,headers:supportHeaders});
  const on=(key:string)=>form.get(key)==="on"?1:0;
  // Preserve an existing preference when its installation adapter is temporarily absent.
  if(on("acs")&&!env.GENIEACS_WIFI&&previous.acs_enabled!==1 || on("cpe")&&!env.ONU_CPE_WIFI&&previous.cpe_enabled!==1)
    return invalid("Connect the installation adapter before enabling it",409);
  const guide=String(form.get("guide")??"").trim(),rules=String(form.get("rules")??"").trim();
  if(guide.length>1600||rules.length>4000||rules.split("\n").some(line=>line.trim()&&!/^.{1,80}=>.{1,600}$/u.test(line)))
    return invalid("Check the guide and knowledge rules. Use one keyword => answer per line.");
  const tech=Number(form.get("technician")||0);
  if(!Number.isSafeInteger(tech)||tech<0||tech&&!await env.DB.prepare("SELECT id FROM staff WHERE id=? AND is_active=1 AND lower(role)='technician'").bind(tech).first())
    return invalid("Select an active technician");
  let controls;
  try{
    const version=form.get("controls_version");
    if(version!==null&&version!=="1")return invalid("Reload these settings before saving");
    // An older open form must not reset controls added after that form was loaded.
    const requested:Record<string,unknown>={...previous};
    if(version==="1"){
      for(const key of supportControlFlags){
        const values=form.getAll(key);
        if(values.length>1||values.length===1&&values[0]!=="on")return invalid("Invalid assistant ON/OFF control");
        requested[key]=on(key);
      }
      for(const key of Object.keys(supportControlLimits)){
        const values=form.getAll(key),value=values[0];
        if(values.length===0&&(supportSafetyControlKeys as readonly string[]).includes(key))continue;
        if(values.length!==1||typeof value!=="string"||!value.trim())return invalid("Complete the numeric controls before saving");
        requested[key]=Number(value);
      }
    }
    controls=validateSupportControls(requested);
  }catch(error){return invalid(error instanceof Error?error.message:"Invalid assistant controls");}
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO support_assistant_settings(tenant_id,portal_enabled,app_enabled,acs_enabled,cpe_enabled,technician_id,guide,knowledge_rules,notify_sms,notify_whatsapp) VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(tenant_id) DO UPDATE SET portal_enabled=excluded.portal_enabled,app_enabled=excluded.app_enabled,acs_enabled=excluded.acs_enabled,cpe_enabled=excluded.cpe_enabled,technician_id=excluded.technician_id,guide=excluded.guide,knowledge_rules=excluded.knowledge_rules,notify_sms=excluded.notify_sms,notify_whatsapp=excluded.notify_whatsapp`)
      .bind(tenant,on("portal"),on("app"),on("acs"),on("cpe"),tech||null,guide,rules,on("sms"),on("whatsapp")),
    env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .bind(supportControlsKey(tenant),JSON.stringify(controls)),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'support.connectors.update','support','tenant',?,?)")
      .bind(staff.staffId,tenant,JSON.stringify({controls,acs:on("acs"),cpe:on("cpe"),technician:tech||null,portal:on("portal"),app:on("app"),
        sms:on("sms"),whatsapp:on("whatsapp"),guide_changed:guide!==previous.guide,rules_changed:rules!==previous.knowledge_rules}))
  ]);
  return data({saved:true,error:null},{headers:supportHeaders});
}

type Flag = "master_enabled"|"staff_enabled"|"reports_enabled"|"customer_lookup_enabled"|"diagnostics_enabled"|"optical_automation_enabled"|
  "portal_enabled"|"app_enabled"|"acs_enabled"|"cpe_enabled"|"notify_sms"|"notify_whatsapp";
type NumberControl = "max_results"|"telemetry_max_age_seconds"|"low_rx_threshold_dbm"|"pon_outage_min_customers"|"pon_outage_window_seconds"|
  "message_rate_per_minute"|"revision_rate_per_minute"|"max_revisions_per_message";
type ControlDraft=Record<Flag,boolean>&Record<NumberControl,string>&{technician_id:string;guide:string;knowledge_rules:string};
function draftFromConfig(c:AssistantConfig):ControlDraft{
  return {master_enabled:c.master_enabled===1,staff_enabled:c.staff_enabled===1,reports_enabled:c.reports_enabled===1,
    customer_lookup_enabled:c.customer_lookup_enabled===1,diagnostics_enabled:c.diagnostics_enabled===1,optical_automation_enabled:c.optical_automation_enabled===1,
    portal_enabled:c.portal_enabled===1,app_enabled:c.app_enabled===1,acs_enabled:c.acs_enabled===1,cpe_enabled:c.cpe_enabled===1,
    notify_sms:c.notify_sms===1,notify_whatsapp:c.notify_whatsapp===1,max_results:String(c.max_results),
    telemetry_max_age_seconds:String(c.telemetry_max_age_seconds),low_rx_threshold_dbm:String(c.low_rx_threshold_dbm),
    pon_outage_min_customers:String(c.pon_outage_min_customers),pon_outage_window_seconds:String(c.pon_outage_window_seconds),
    message_rate_per_minute:String(c.message_rate_per_minute),revision_rate_per_minute:String(c.revision_rate_per_minute),max_revisions_per_message:String(c.max_revisions_per_message),
    technician_id:c.technician_id===null?"":String(c.technician_id),guide:c.guide,knowledge_rules:c.knowledge_rules};
}
export default function NetworkConnectors(){
  const loaded=useLoaderData<typeof loader>();
  return <ControlSettings key={JSON.stringify(loaded.config)} loaded={loaded}/>;
}
function ControlSettings({loaded}:{loaded:ReturnType<typeof useLoaderData<typeof loader>>}){
  const {config:c,technicians,bindings,controlLimits}=loaded;
  const result=useActionData<typeof action>(),navigation=useNavigation();
  const {language}=useUiLanguage(),bn=language==="bn";
  const [draft,setDraft]=useState(()=>draftFromConfig(c));
  const initial=draftFromConfig(c),dirty=JSON.stringify(draft)!==JSON.stringify(initial),busy=navigation.state!=="idle";
  const t=(en:string,bengali:string)=>bn?bengali:en;
  const set=<K extends keyof ControlDraft>(key:K,value:ControlDraft[K])=>setDraft(previous=>({...previous,[key]:value}));
  const staffVisible=draft.master_enabled&&draft.staff_enabled;
  const sections=[["general","General","সাধারণ"],["capabilities","Capabilities","সুবিধা"],["channels","Channels & WiFi","চ্যানেল ও WiFi"],
    ["knowledge","Knowledge rules","জ্ঞানভিত্তিক নিয়ম"],["safety","Conversation safety","কথোপকথনের নিয়ন্ত্রণ"],["notifications","Notifications","নোটিফিকেশন"],["permissions","Permissions","অনুমতি"]] as const;
  const toggle=(key:Flag,name:string,label:string,help:string,available=true)=><label className="noc-switch-row" data-ui-control={`noc.controls.${key}`} htmlFor={`noc-${key}`}>
    <span><strong>{label}</strong><small className="noc-help">{help}</small></span>
    <span className="noc-switch-control"><input id={`noc-${key}`} name={name} type="checkbox" role="switch" checked={draft[key]}
      disabled={!available&&!draft[key]} onChange={event=>set(key,event.target.checked)}/><span aria-hidden="true">{draft[key]?t("ON","চালু"):t("OFF","বন্ধ")}</span></span>
  </label>;
  const number=(key:NumberControl,label:string,help:string)=><label htmlFor={`noc-${key}`} data-ui-control={`noc.controls.${key}`}>
    <span>{label}</span><input id={`noc-${key}`} name={key} type="number" min={controlLimits[key].min} max={controlLimits[key].max}
      step={controlLimits[key].step} required value={draft[key]} onChange={event=>set(key,event.target.value)}/><small className="noc-help">{help}</small>
  </label>;
  return <main className="support-workspace support-controls" data-ui-control="noc.settings.workspace">
    <nav aria-label={t("Breadcrumb","অবস্থান")}><Link to="/settings">{t("Settings","সেটিংস")}</Link><span aria-hidden="true">/</span><span>{t("Smart NOC & Support","স্মার্ট NOC ও সাপোর্ট")}</span></nav>
    <header className="noc-workspace-heading"><div><p className="noc-eyebrow">{t("SMART NOC & SUPPORT","স্মার্ট NOC ও সাপোর্ট")}</p>
      <h1>{t("Control settings","কন্ট্রোল সেটিংস")}</h1><p className="noc-help">{t("Manage the assistant, reporting, monitoring and customer support from one place.","এক জায়গা থেকেই সহকারী, রিপোর্ট, মনিটরিং ও গ্রাহক সাপোর্ট পরিচালনা করুন।")}</p></div>
      <span className="noc-status-pill" data-state={c.master_enabled===1?"on":"off"}>{c.master_enabled===1?t("Currently enabled","বর্তমানে চালু"):t("Currently disabled","বর্তমানে বন্ধ")}</span>
    </header>
    <nav className="noc-tabs" aria-label={t("Smart NOC workspace","স্মার্ট NOC কর্মক্ষেত্র")}>
      {c.master_enabled===1&&c.staff_enabled===1&&<><Link to="/support/noc?view=assistant" data-menu-key="noc.nav.assistant" data-ui-control="noc.nav.assistant">{t("Assistant","সহকারী")}</Link>
        {c.reports_enabled===1&&<Link to="/support/noc?view=reports" data-menu-key="noc.nav.reports" data-ui-control="noc.nav.reports">{t("Reports","রিপোর্ট")}</Link>}
        {c.customer_lookup_enabled===1&&<Link to="/support/noc?view=customers" data-menu-key="noc.nav.customers" data-ui-control="noc.nav.customers">{t("Customer lookup","গ্রাহক খুঁজুন")}</Link>}
        {c.diagnostics_enabled===1&&<Link to="/support/noc?view=diagnostics" data-menu-key="noc.nav.diagnostics" data-ui-control="noc.nav.diagnostics">{t("Diagnostics","ডায়াগনস্টিকস")}</Link>}
        <Link to="/support/noc?view=desk" data-menu-key="noc.nav.desk" data-ui-control="noc.nav.desk">{t("Support desk","সাপোর্ট ডেস্ক")}</Link></>}
      <Link to="/settings/network-connectors" aria-current="page" data-menu-key="noc.nav.controls" data-ui-control="noc.nav.controls">{t("Control settings","কন্ট্রোল সেটিংস")}</Link>
    </nav>
    {c.controls_invalid&&<p role="alert" className="noc-feedback" data-state="error">{t("Saved controls could not be read safely. Assistant access and automation are paused. Review these settings and save to restore your chosen controls.","সেভ করা কন্ট্রোল নিরাপদভাবে পড়া যায়নি। সহকারী ও অটোমেশন বন্ধ রাখা হয়েছে। সেটিংস দেখে সেভ করুন।")}</p>}
    <nav className="noc-control-nav" aria-label={t("Control sections","কন্ট্রোল বিভাগ")}>{sections.map(([key,en,bengali])=><a key={key} href={`#noc-${key}`} data-menu-key={`noc.settings.section.${key}`}>{t(en,bengali)}</a>)}</nav>
    <Form method="post" className="noc-controls-form" aria-busy={busy}>
      <input type="hidden" name="controls_version" value="1"/>
      <div className="noc-control-grid"><div className="noc-control-sections">
        <section id="noc-general" className="noc-control-card" data-ui-control="noc.general"><div className="noc-section-heading"><h2>{t("General","সাধারণ")}</h2><span className="noc-status-pill">{t("Built-in engine","নিজস্ব ইঞ্জিন")}</span></div>
          {toggle("master_enabled","master_enabled",t("Smart NOC & Support","স্মার্ট NOC ও সাপোর্ট"),t("Master switch for staff and customer access, automatic monitoring and support notifications.","স্টাফ ও গ্রাহকের ব্যবহার, স্বয়ংক্রিয় মনিটরিং এবং সাপোর্ট নোটিফিকেশনের মূল সুইচ।"))}
          {toggle("staff_enabled","staff_enabled",t("Staff workspace","স্টাফ কর্মক্ষেত্র"),t("Show the assistant and support desk to staff with existing permissions.","বর্তমান অনুমতি অনুযায়ী স্টাফদের সহকারী ও সাপোর্ট ডেস্ক দেখান।"))}
          <div className="noc-field-pair">{number("max_results",t("Maximum results per view","প্রতি ভিউয়ে সর্বোচ্চ ফলাফল"),t("1–100 results. Applies to staff lookup and report lists.","১–১০০টি ফলাফল। স্টাফের অনুসন্ধান ও রিপোর্ট তালিকায় প্রযোজ্য।"))}
            {number("telemetry_max_age_seconds",t("Telemetry freshness · seconds","টেলিমেট্রির সতেজতা · সেকেন্ড"),t("30–3600 seconds. Older observations are shown as stale.","৩০–৩৬০০ সেকেন্ড। পুরোনো তথ্যকে মেয়াদোত্তীর্ণ দেখানো হবে।"))}</div>
        </section>
        <section id="noc-capabilities" className="noc-control-card" data-ui-control="noc.capabilities"><div className="noc-section-heading"><h2>{t("Capabilities","সুবিধা")}</h2></div>
          {toggle("reports_enabled","reports_enabled",t("Reports","রিপোর্ট"),t("Customer totals, collections and due invoice summaries.","গ্রাহকের সংখ্যা, কালেকশন ও বকেয়া ইনভয়েসের সারাংশ।"))}
          {toggle("customer_lookup_enabled","customer_lookup_enabled",t("Customer lookup","গ্রাহক অনুসন্ধান"),t("Find customers within the signed-in staff member’s permitted area.","লগইন করা স্টাফের অনুমোদিত এলাকার গ্রাহক খুঁজুন।"))}
          {toggle("diagnostics_enabled","diagnostics_enabled",t("Diagnostics view","ডায়াগনস্টিকস ভিউ"),t("Read network status and freshness without changing devices.","ডিভাইসে পরিবর্তন ছাড়াই নেটওয়ার্কের অবস্থা ও তথ্যের সময় দেখুন।"))}
          {toggle("optical_automation_enabled","optical_automation_enabled",t("NOC automatic monitoring","স্বয়ংক্রিয় NOC মনিটরিং"),t("Detect optical issues and create maintenance tickets using the rules below.","নিচের নিয়ম অনুযায়ী অপটিক্যাল সমস্যা শনাক্ত করে রক্ষণাবেক্ষণ টিকিট তৈরি করুন।"))}
          <div className="noc-field-pair">{number("low_rx_threshold_dbm",t("Low optical Rx threshold · dBm","কম অপটিক্যাল Rx সীমা · dBm"),t("−40 to −5 dBm. A lower reading can create a maintenance ticket.","−৪০ থেকে −৫ dBm। এর চেয়ে কম রিডিংয়ে রক্ষণাবেক্ষণ টিকিট হতে পারে।"))}
            {number("pon_outage_min_customers",t("PON outage threshold · customers","PON বিভ্রাটের সীমা · গ্রাহক"),t("2–500 verified affected customers on the same PON.","একই PON-এ যাচাইকৃত ২–৫০০ জন আক্রান্ত গ্রাহক।"))}
            {number("pon_outage_window_seconds",t("PON outage window · seconds","PON বিভ্রাট সময়সীমা · সেকেন্ড"),t("30–1800 seconds. Use recent verified observations.","৩০–১৮০০ সেকেন্ড। সাম্প্রতিক যাচাইকৃত তথ্য ব্যবহার হবে।"))}</div>
        </section>
        <section id="noc-channels" className="noc-control-card" data-ui-control="noc.channels"><div className="noc-section-heading"><h2>{t("Channels & WiFi","চ্যানেল ও WiFi")}</h2></div>
          {toggle("portal_enabled","portal",t("Customer portal","গ্রাহক পোর্টাল"),t("Show the existing support assistant inside the customer portal.","গ্রাহক পোর্টালে বিদ্যমান সাপোর্ট সহকারী দেখান।"))}
          {toggle("app_enabled","app",t("Customer app","গ্রাহক অ্যাপ"),t("Allow the existing authenticated customer app support channel.","লগইন করা গ্রাহকের অ্যাপ সাপোর্ট চ্যানেল চালু রাখুন।"))}
          {toggle("acs_enabled","acs","ACS / TR-069 · GenieACS",bindings.acs?t("Adapter connected. First choice for supported WiFi requests.","অ্যাডাপ্টার সংযুক্ত। সমর্থিত WiFi অনুরোধের প্রথম মাধ্যম।"):t("Adapter unconfigured. Connect it before enabling this route.","অ্যাডাপ্টার সংযুক্ত নয়। এটি চালুর আগে অ্যাডাপ্টার সংযোগ দিন।"),bindings.acs)}
          {toggle("cpe_enabled","cpe","ONU / CPE Management API",bindings.cpe?t("Adapter connected. Used after an unsupported ACS response.","অ্যাডাপ্টার সংযুক্ত। ACS সমর্থন না করলে এটি ব্যবহার হবে।"):t("Adapter unconfigured. Connect it before enabling this route.","অ্যাডাপ্টার সংযুক্ত নয়। এটি চালুর আগে অ্যাডাপ্টার সংযোগ দিন।"),bindings.cpe)}
          <p className="noc-help">{t("Unsupported or unconfigured devices continue to use the router guide and technician ticket.","ডিভাইস সমর্থিত বা কনফিগার করা না থাকলে রাউটার গাইড ও টেকনিশিয়ান টিকিট চালু থাকবে।")}</p>
          <label htmlFor="noc-technician" data-ui-control="noc.controls.technician"><span>{t("Preferred technician","অগ্রাধিকারপ্রাপ্ত টেকনিশিয়ান")}</span><select id="noc-technician" name="technician" value={draft.technician_id} onChange={event=>set("technician_id",event.target.value)}>
            <option value="">{t("Assign by branch and POP","শাখা ও POP অনুযায়ী অটো বরাদ্দ")}</option>{technicians.map(technician=><option key={technician.id} value={technician.id}>{technician.name}</option>)}</select></label>
          <label htmlFor="noc-guide" data-ui-control="noc.controls.guide"><span>{t("Additional router instructions","রাউটার গাইডের অতিরিক্ত নির্দেশনা")}</span><textarea id="noc-guide" name="guide" rows={4} maxLength={1600} value={draft.guide} onChange={event=>set("guide",event.target.value)}/><small className="noc-help">{draft.guide.length}/1600</small></label>
        </section>
        <section id="noc-knowledge" className="noc-control-card" data-ui-control="noc.knowledge"><div className="noc-section-heading"><h2>{t("Knowledge rules","জ্ঞানভিত্তিক নিয়ম")}</h2></div>
          <label htmlFor="noc-rules" data-ui-control="noc.controls.knowledge_rules"><span>{t("One keyword => answer per line","প্রতি লাইনে একটি শব্দ => উত্তর")}</span><textarea id="noc-rules" name="rules" rows={6} maxLength={4000} value={draft.knowledge_rules} onChange={event=>set("knowledge_rules",event.target.value)} aria-describedby="noc-rules-help"/>
            <small id="noc-rules-help" className="noc-help">{t("Up to 80 characters for a keyword and 600 for its answer. Existing billing and service actions take priority.","প্রতি শব্দে সর্বোচ্চ ৮০ এবং উত্তরে ৬০০ অক্ষর। বিদ্যমান বিলিং ও সার্ভিস অনুরোধ অগ্রাধিকার পায়।")} {draft.knowledge_rules.length}/4000</small></label>
        </section>
        <section id="noc-safety" className="noc-control-card" data-ui-control="noc.safety"><div className="noc-section-heading"><h2>{t("Conversation safety","কথোপকথনের নিয়ন্ত্রণ")}</h2></div>
          <p className="noc-help">{t("Limits apply to each customer across the portal and app. Waiting does not interrupt their account or Internet service.","পোর্টাল ও অ্যাপ মিলিয়ে প্রতি গ্রাহকের জন্য সীমা প্রযোজ্য। অপেক্ষার কারণে গ্রাহকের অ্যাকাউন্ট বা ইন্টারনেট বন্ধ হবে না।")}</p>
          <div className="noc-field-pair">{number("message_rate_per_minute",t("New messages · per minute","নতুন মেসেজ · প্রতি মিনিটে"),t("1–30 messages per customer. Re-sending the same request does not create a duplicate.","প্রতি গ্রাহকের জন্য ১–৩০টি মেসেজ। একই অনুরোধ আবার পাঠালে ডুপ্লিকেট হবে না।"))}
            {number("revision_rate_per_minute",t("Edits / removals · per minute","এডিট / সরানো · প্রতি মিনিটে"),t("1–30 revisions across all of the customer’s messages.","গ্রাহকের সব মেসেজ মিলিয়ে ১–৩০টি পরিবর্তন।"))}
            {number("max_revisions_per_message",t("Edits / removals · per message","এডিট / সরানো · প্রতি মেসেজে"),t("1–20 changes per message. The original and earlier revisions stay preserved.","প্রতি মেসেজে ১–২০টি পরিবর্তন। আসল মেসেজ ও আগের পরিবর্তনগুলো সংরক্ষিত থাকবে।"))}</div>
          <p className="noc-help">{t("Repeated identical edits or removals are ignored. Flagged abusive originals remain locked. Unsupported questions receive guidance for supported services.","একই পরিবর্তন বা একই মেসেজ বারবার সরালে নতুন রেকর্ড হবে না। আপত্তিকর মূল মেসেজ লক থাকবে। অপ্রাসঙ্গিক প্রশ্নে সমর্থিত সেবার নির্দেশনা দেখানো হবে।")}</p>
        </section>
        <section id="noc-notifications" className="noc-control-card" data-ui-control="noc.notifications"><div className="noc-section-heading"><h2>{t("Notifications","নোটিফিকেশন")}</h2></div>
          {toggle("notify_sms","sms",t("SMS · Android SIM relay","SMS · Android SIM রিলে"),t("Use the installation’s existing approved SMS relay.","ইনস্টলেশনের বিদ্যমান অনুমোদিত SMS রিলে ব্যবহার করুন।"))}
          {toggle("notify_whatsapp","whatsapp",t("WhatsApp · tenant relay","WhatsApp · টেন্যান্ট রিলে"),t("Use the tenant’s existing approved WhatsApp relay.","টেন্যান্টের বিদ্যমান অনুমোদিত WhatsApp রিলে ব্যবহার করুন।"))}
          <p className="noc-help">{t("Delivery uses the configured relay and credential controls. The master switch pauses support delivery while keeping queued messages.","ডেলিভারিতে কনফিগার করা রিলে ও ক্রেডেনশিয়াল নিয়ন্ত্রণ ব্যবহার হবে। মূল সুইচ বন্ধ থাকলে কিউতে থাকা মেসেজ রেখে ডেলিভারি বন্ধ থাকবে।")}</p>
        </section>
        <section id="noc-permissions" className="noc-control-card" data-ui-control="noc.permissions"><div className="noc-section-heading"><h2>{t("Permissions","অনুমতি")}</h2><span className="noc-status-pill">{t("Existing access rules","বিদ্যমান অনুমতির নিয়ম")}</span></div>
          <ul className="noc-permission-list"><li><strong>{t("Admin & Super Admin","অ্যাডমিন ও সুপার অ্যাডমিন")}</strong><span>{t("Manage these controls, including when the master switch is OFF.","মূল সুইচ বন্ধ থাকলেও এই কন্ট্রোল পরিচালনা করতে পারবেন।")}</span></li>
            <li><strong>{t("Staff","স্টাফ")}</strong><span>{t("Existing role permissions and assigned branch / POP scope continue to apply.","বর্তমান রোলের অনুমতি এবং নির্ধারিত শাখা / POP সীমা বহাল থাকবে।")}</span></li>
            <li><strong>{t("Customers","গ্রাহক")}</strong><span>{t("Authenticated customers can access only their own conversation and service requests.","লগইন করা গ্রাহক শুধু নিজের কথোপকথন ও সার্ভিস অনুরোধ দেখতে পারবেন।")}</span></li></ul>
        </section>
      </div>
      <aside className="noc-preview-panel" aria-label={t("Unsaved settings preview","সেভের আগের সেটিংস প্রিভিউ")} data-ui-control="noc.settings.preview">
        <p className="noc-eyebrow">{t("LIVE PREVIEW","লাইভ প্রিভিউ")}</p><h2>{t("What will be available","যা ব্যবহার করা যাবে")}</h2>
        <p className="noc-help">{t("This preview updates as you edit. Changes apply only after saving.","এডিটের সঙ্গে প্রিভিউ বদলাবে। সেভ করার পরই পরিবর্তন কার্যকর হবে।")}</p>
        <span className="noc-status-pill" data-state={draft.master_enabled?"on":"off"}>{draft.master_enabled?t("Master ON","মূল সুইচ চালু"):t("Master OFF","মূল সুইচ বন্ধ")}</span>
        <ul className="noc-preview-list">
          {[[t("Staff workspace","স্টাফ কর্মক্ষেত্র"),staffVisible],[t("Reports","রিপোর্ট"),staffVisible&&draft.reports_enabled],
            [t("Customer lookup","গ্রাহক অনুসন্ধান"),staffVisible&&draft.customer_lookup_enabled],[t("Diagnostics","ডায়াগনস্টিকস"),staffVisible&&draft.diagnostics_enabled],
            [t("Customer portal","গ্রাহক পোর্টাল"),draft.master_enabled&&draft.portal_enabled],[t("Customer app","গ্রাহক অ্যাপ"),draft.master_enabled&&draft.app_enabled],
            [t("Automatic monitoring","স্বয়ংক্রিয় মনিটরিং"),draft.master_enabled&&draft.optical_automation_enabled]].map(([label,enabled])=><li key={String(label)}><span>{label}</span><strong data-state={enabled?"on":"off"}>{enabled?t("ON","চালু"):t("OFF","বন্ধ")}</strong></li>)}
        </ul><dl className="noc-preview-values"><dt>{t("Result limit","ফলাফলের সীমা")}</dt><dd>{draft.max_results||"—"}</dd><dt>{t("Freshness","সতেজতা")}</dt><dd>{draft.telemetry_max_age_seconds||"—"} s</dd>
          <dt>{t("Low Rx","কম Rx")}</dt><dd>{draft.low_rx_threshold_dbm||"—"} dBm</dd><dt>{t("PON threshold","PON সীমা")}</dt><dd>{draft.pon_outage_min_customers||"—"} / {draft.pon_outage_window_seconds||"—"} s</dd>
          <dt>{t("Messages / minute","মেসেজ / মিনিট")}</dt><dd>{draft.message_rate_per_minute||"—"}</dd><dt>{t("Edits / minute","এডিট / মিনিট")}</dt><dd>{draft.revision_rate_per_minute||"—"}</dd><dt>{t("Edits / message","এডিট / মেসেজ")}</dt><dd>{draft.max_revisions_per_message||"—"}</dd></dl>
        <p className="noc-help">{t("Admin controls remain accessible even when every feature is OFF.","সব সুবিধা বন্ধ থাকলেও অ্যাডমিন কন্ট্রোল ব্যবহার করা যাবে।")}</p>
      </aside></div>
      <div className="noc-save-bar" data-ui-control="noc.settings.save"><div aria-live="polite">
        {result?.error?<p role="alert" className="noc-feedback" data-state="error">{result.error}</p>:result?.saved&&!dirty?<p role="status" className="noc-feedback" data-state="success">{t("Settings saved successfully.","সেটিংস সফলভাবে সেভ হয়েছে।")}</p>:<p className="noc-help">{dirty?t("Unsaved changes · review the preview before saving.","সেভ হয়নি · সেভ করার আগে প্রিভিউ দেখুন।"):c.controls_invalid?t("Review and save the recovered controls.","উদ্ধার করা কন্ট্রোল দেখে সেভ করুন।"):t("All changes are saved.","সব পরিবর্তন সেভ করা আছে।")}</p>}
      </div><div className="noc-save-actions"><button id="noc-settings-discard" data-menu-key="noc.settings.discard" type="button" className="noc-secondary" disabled={!dirty||busy} onClick={()=>setDraft(initial)}>{t("Discard changes","পরিবর্তন বাতিল")}</button>
        <button id="noc-settings-save" data-menu-key="noc.settings.save" type="submit" disabled={busy||!dirty&&!c.controls_invalid}>{busy?t("Saving…","সেভ হচ্ছে…"):t("Save changes","পরিবর্তন সেভ করুন")}</button></div></div>
    </Form>
  </main>;
}

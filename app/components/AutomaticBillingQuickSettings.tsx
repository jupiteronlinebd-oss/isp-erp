import { useEffect, useState } from "react";
import { Link, useFetcher } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";

type Mode="start_of_month"|"date_to_date";
type Snapshot={generation_mode:"monthly_fixed_date"|"client_billing_date";fixed_billing_day:number;updated_at:string;revision:string};
type Result={success:boolean;settings?:Snapshot;error?:string;saved?:true};
const endpoint="/api/monthly-billing-settings";
export default function AutomaticBillingQuickSettings(){
 const {language}=useUiLanguage(),bn=language==="bn";
 const fetcher=useFetcher<Result>();
 const [selected,setSelected]=useState<Mode|null>(null);
 const settings=fetcher.data?.settings, busy=fetcher.state!=="idle";
 const choice=settings?.generation_mode==="client_billing_date"?"date_to_date":settings?.fixed_billing_day===1?"start_of_month":null;
 useEffect(()=>{fetcher.load(endpoint)},[]); // mounted only when the menu section opens
 useEffect(()=>{if(fetcher.data?.success)setSelected(null)},[fetcher.data]);
 const active=selected??choice;
 return <section aria-label={bn?"অটো বিলিং":"Automatic billing"} style={{display:"grid",gap:10,padding:"12px 0"}}>
  <fieldset disabled={!settings||busy} style={{margin:0,border:0,padding:0,display:"grid",gap:6}}>
   <legend style={{fontWeight:700,paddingBottom:5}}>{bn?"বিল তৈরির সময়কাল":"Bill Generate Period"}</legend>
   {([["start_of_month",bn?"মাসের শুরু (১ তারিখ)":"Start of the Month"],
     ["date_to_date",bn?"ক্লায়েন্টের বিলিং তারিখ":"Date to Date"]] as const).map(([mode,label])=>
      <label key={mode} style={{display:"flex",justifyContent:"space-between",alignItems:"center",minHeight:42,padding:"0 9px",border:"1px solid color-mix(in srgb, currentColor 20%, transparent)",borderRadius:8}}>
       <span>{label}</span><input type="radio" name="dashboard-billing-period" checked={active===mode} onChange={()=>setSelected(mode)}/>
      </label>)}
  </fieldset>
  {settings&&!choice&&<small>{bn?"বর্তমানে নির্দিষ্ট দিন: ":"Current fixed day: "}{settings.fixed_billing_day}</small>}
  <small>{bn?"শুধু বিল তৈরির নিয়ম বদলাবে। আগে তৈরি বিল, সময় ও SMS/ইমেইল সেটিং বদলাবে না।":"Only the billing mode changes. Existing invoices, run time and SMS/email settings stay unchanged."}</small>
  {fetcher.data?.error&&<div role="alert">{fetcher.data.error}</div>}
  {fetcher.data?.saved&&!selected&&<small role="status">{bn?"বিল তৈরির নিয়ম সেভ হয়েছে।":"Billing period saved."}</small>}
  {!settings&&busy&&<small role="status">{bn?"লোড হচ্ছে…":"Loading…"}</small>}
  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}>
   <Link to="/billing/run">{bn?"বিস্তারিত সেটিং":"Advanced settings"}</Link>
   <button type="button" disabled={!settings||busy||!active||active===choice} onClick={()=>{
    if(settings&&active)fetcher.submit({intent:"quick-billing-mode",preset:active,expected:settings},{method:"post",action:endpoint,encType:"application/json"});
   }}>{busy?(bn?"অপেক্ষা করুন…":"Please wait…"):(bn?"সেভ":"Save")}</button>
  </div>
 </section>;
}

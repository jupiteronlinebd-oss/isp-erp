import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type FormEvent, type ReactNode } from "react";
import { useFetcher } from "react-router";
import { validCalendarDate, type CustomerBillingField, type CustomerBillingSettingsData, type CustomerBillingSettingsResult, type CustomerBillingValues } from "../lib/customer-grace";
import {GracePeriodInput} from "./GracePeriodInput";
import { publishCustomerUpdate } from "../lib/customer-updates";
import { useUiLanguage } from "../lib/use-ui-language";
import "../styles/customer-billing-settings.css";

type TriggerProps=ButtonHTMLAttributes<HTMLButtonElement>&{[key:`data-${string}`]:string|number|undefined};
export type CustomerBillingSettingsProps={
 customerId:number;customerName?:string;expiry?:string|null;isVip?:boolean|number;allowed:boolean;
 from?:"clients"|"billing"|"monitoring";variant?:"inline"|"menu";label?:string;
 focusField?:"expiry"|"grace"|"vip";children?:ReactNode;triggerProps?:TriggerProps;
 onSaved?:(data:CustomerBillingSettingsData)=>void;
};
const settingsPath=(id:number,from:string)=>`/customers/${id}/billing-date/settings?from=${encodeURIComponent(from)}&format=json`;
const fieldKeys:CustomerBillingField[]=["expiry","graceUntil","isVip","remarks"];

/** One lazy, customer-bound dialog for all roster entry points. */
export function CustomerBillingSettings(props:CustomerBillingSettingsProps){
 const [openId,setOpenId]=useState<number|null>(null),trigger=useRef<HTMLButtonElement>(null);
 const {language,t}=useUiLanguage(),bn=language==="bn";
 const open=openId===props.customerId&&props.allowed;
 useEffect(()=>setOpenId(null),[props.customerId,props.allowed]);
 const restorePending=useRef(false);
 const restoreFocus=()=>{
  const button=trigger.current,details=button?.closest("details");
  // Returning to a closed Action summary is stable across responsive menu layout
  // and avoids focusing an action that becomes hidden during a loader refresh.
  if(props.variant==="menu"&&details)details.open=false;
  const target=details&&!details.open?details.querySelector("summary"):button;
  if(target instanceof HTMLElement&&target.isConnected)target.focus({preventScroll:true});
 };
 const close=()=>{restorePending.current=true;setOpenId(null);restoreFocus();};
 useLayoutEffect(()=>{
  if(!open&&restorePending.current){restorePending.current=false;restoreFocus();}
 },[open]);
 const label=props.label||(props.variant==="menu"?(bn?"মেয়াদ / গ্রেস / VIP":"Expiry / Grace / VIP"):(props.expiry?String(props.expiry).slice(0,10):(bn?"মেয়াদ ঠিক করুন":"Set expiry")));
 if(!props.allowed)return <span className="customer-billing-settings-readonly">{props.children??label}{props.isVip===true||props.isVip===1?<small className="cbs-vip-badge">VIP</small>:null}</span>;
 return <span className={`customer-billing-settings-trigger is-${props.variant||"inline"}`}>
  <button {...props.triggerProps} ref={trigger} type="button" className={["cbs-trigger",props.triggerProps?.className].filter(Boolean).join(" ")}
   data-menu-key={props.triggerProps?.["data-menu-key"]||"customer-billing-settings"}
   title={props.triggerProps?.title??(props.variant==="inline"?t("Click to set"):undefined)}
   aria-label={props.triggerProps?.["aria-label"]||`${props.variant==="inline"?t("Expiry date")+" · ":""}${label}${props.customerName?": "+props.customerName:""}`} aria-haspopup="dialog"
   onClick={event=>{props.triggerProps?.onClick?.(event);if(!event.defaultPrevented)setOpenId(props.customerId);}}>
   {(!props.children||props.variant==="inline")&&<svg className="cbs-calendar" aria-hidden="true" viewBox="0 0 24 24" width="16" height="16"><rect x="3" y="5" width="18" height="16" rx="2" fill="none" stroke="currentColor" strokeWidth="1.8"/><path d="M7 2v6M17 2v6M3 11h18" fill="none" stroke="currentColor" strokeWidth="1.8"/></svg>}
   {props.children??<span>{label}</span>}
   {(props.isVip===true||props.isVip===1)&&<small className="cbs-vip-badge">VIP</small>}
  </button>
  {open&&<CustomerBillingSettingsDialog key={props.customerId} {...props} onClose={close}/>}
 </span>;
}

export function CustomerBillingSettingsDialog(props:CustomerBillingSettingsProps&{onClose:()=>void}){
 const {language,t}=useUiLanguage(),bn=language==="bn";
 const read=useFetcher<CustomerBillingSettingsResult>(),write=useFetcher<CustomerBillingSettingsResult>();
 const dialog=useRef<HTMLDialogElement>(null),firstField=useRef<HTMLInputElement>(null),posting=useRef(false),mounted=useRef(true),initialized=useRef<string|null>(null);
 const requestSequence=useRef(0),previousWrite=useRef<CustomerBillingSettingsResult|undefined>(undefined);
 const [completedRequest,setCompletedRequest]=useState(0);
 const [record,setRecord]=useState<CustomerBillingSettingsData|null>(null),[values,setValues]=useState<CustomerBillingValues>({});
 const [error,setError]=useState(""),[notice,setNotice]=useState(""),[saving,setSaving]=useState(false),[needsReload,setNeedsReload]=useState(false);
 const [duration,setDuration]=useState<{unit:"days"|"hours";quantity:number}|null>(null);
 const url=settingsPath(props.customerId,props.from||"clients");
 // Exit the native modal before returning focus to any element outside it.
 const dismiss=()=>{dialog.current?.close();props.onClose();};
 const load=()=>{setRecord(null);setDuration(null);setError("");setNotice("");setNeedsReload(false);initialized.current=null;void read.load(url).catch(()=>{if(mounted.current){setError(bn?"তথ্য লোড হয়নি। আবার লোড করুন।":"Settings could not be loaded. Reload to try again.");setNeedsReload(true);}});};
 useEffect(()=>{mounted.current=true;dialog.current?.showModal();load();return()=>{mounted.current=false;dialog.current?.close();};},[props.customerId,url]);
 useEffect(()=>{
  const data=read.data;
  if(read.state!=="idle"||!data)return;
  if(data.success!==true){setError(data.error);setNeedsReload(true);return;}
  if(data.customer_id!==props.customerId){setError("The returned settings belong to a different customer. Reload.");setNeedsReload(true);return;}
  if(initialized.current===data.version)return;
  initialized.current=data.version;setRecord(data);setDuration(null);setValues({...data.values});setError("");
 },[read.data,read.state,props.customerId]);
 // Focus when the freshly loaded fields mount. A deferred animation frame
 // could take focus away after the user already started typing a remark.
 useLayoutEffect(()=>{if(record)firstField.current?.focus();},[record]);
 useEffect(()=>{
  if(!posting.current||write.state!=="idle"||completedRequest!==requestSequence.current)return;
  posting.current=false;setSaving(false);
  const data=write.data;
  if(!data||data===previousWrite.current){setError("Save outcome is unknown. Reload before trying again.");setNeedsReload(true);return;}
  if(data.success!==true){setError(data.error);setNeedsReload(true);return;}
  if(data.customer_id!==props.customerId||!data.version){setError("Save could not be verified for this customer. Reload before trying again.");setNeedsReload(true);return;}
  initialized.current=data.version;setRecord(data);setDuration(null);setValues({...data.values});setError("");setNotice(bn?"মেয়াদ, গ্রেস ও VIP সেটিংস সংরক্ষিত হয়েছে।":"Customer billing settings saved.");
  publishCustomerUpdate(props.customerId,"billing-settings");props.onSaved?.(data);dismiss();
 },[write.data,write.state,completedRequest,props.customerId]);
 const change=(field:CustomerBillingField,value:string|boolean|null)=>{setValues(previous=>({...previous,[field]:value}));setNotice("");};
 const changes:CustomerBillingValues={};
 if(record)for(const key of fieldKeys){if(record.editable[key]&&values[key]!==record.values[key])Object.assign(changes,{[key]:values[key]});}
 const changed=Object.keys(changes).length>0||!!duration;
 const submit=(event:FormEvent)=>{
  event.preventDefault();if(!record||posting.current||needsReload||!changed)return;
  if(changes.expiry!==undefined&&(!changes.expiry||!validCalendarDate(changes.expiry)||changes.expiry<record.expiryMin)){
   setError(bn?"আজ বা বর্তমান মেয়াদের পরের বৈধ দিন বেছে নিন।":"Choose a valid extension date on or after the allowed date.");return;
  }
  if(duration&&(!Number.isSafeInteger(duration.quantity)||duration.quantity<1||
    (record.graceAllowance?.maxDays!=null&&duration.quantity>(duration.unit==="hours"?24:1)*record.graceAllowance.maxDays))){
    setError(bn?"অনুমোদিত সময়সীমা বেছে নিন।":"Choose a duration within your limit.");return;
  }
  if(!duration&&changes.graceUntil&&(!validCalendarDate(changes.graceUntil)||changes.graceUntil<record.today||
    (record.graceAllowance?.maxDate!=null&&changes.graceUntil>record.graceAllowance.maxDate))){
   setError(bn?"গ্রেসের জন্য আজ বা পরের বৈধ দিন বেছে নিন।":"Choose today or a later valid grace date.");return;
  }
  if(typeof changes.remarks==="string"&&changes.remarks.length>2000){setError(bn?"মন্তব্য সর্বোচ্চ ২০০০ অক্ষর হতে পারে।":"Remarks can contain up to 2,000 characters.");return;}
  posting.current=true;previousWrite.current=write.data;const sequence=++requestSequence.current;
  setSaving(true);setError("");setNotice("");
  void write.submit({customer_id:props.customerId,version:record.version,changes:duration?{...changes,graceUntil:duration}:changes} as any,{method:"post",action:url,encType:"application/json"}).then(()=>{
   if(mounted.current&&sequence===requestSequence.current)setCompletedRequest(sequence);
  }).catch(()=>{
   posting.current=false;if(!mounted.current)return;setSaving(false);setNeedsReload(true);setError(bn?"সংরক্ষণের ফল নিশ্চিত হয়নি। আবার চেষ্টা করার আগে লোড করুন।":"Save outcome is unknown. Reload before trying again.");
  });
 };
 const visible=(key:CustomerBillingField)=>record&&Object.prototype.hasOwnProperty.call(record.values,key);
 return <dialog ref={dialog} className="cbs-dialog" aria-labelledby={`cbs-heading-${props.customerId}`} onCancel={event=>{event.preventDefault();if(!posting.current)dismiss();}}>
  <form className="cbs-content" onSubmit={submit} noValidate data-customer-billing-dialog={props.customerId}>
   <header className="cbs-header"><h2 id={`cbs-heading-${props.customerId}`}>{t("Expiry Date & Billing Remarks Info")}</h2><button type="button" aria-label={bn?"বন্ধ করুন":"Close billing settings"} onClick={dismiss} disabled={saving} data-menu-key="close-billing-settings">×</button></header>
   {!record&&!error&&<p role="status">{bn?"নির্বাচিত গ্রাহকের তথ্য লোড হচ্ছে…":"Loading the selected customer…"}</p>}
   {record&&<>
    <div className="cbs-identity"><label>{bn?"ক্লায়েন্ট কোড":"Client Code"}<input readOnly value={record.customer.client_code||"—"} aria-label={t("Client code")}/></label><label>{bn?"PPPoE / ব্যবহারকারী ID":"PPPoE / User ID"}<input readOnly value={record.customer.username||"—"} aria-label={t("PPPoE username")}/></label></div>
    <p className="cbs-customer-name">{record.customer.name||`Customer #${props.customerId}`} <small>#{props.customerId}</small></p>
    <fieldset disabled={saving||needsReload}>
     {visible("remarks")&&<label>{bn?"মন্তব্য / নোট":"Remarks / Note"}<textarea name="remarks" value={values.remarks||""} onChange={event=>change("remarks",event.target.value)} readOnly={!record.editable.remarks} maxLength={Math.max(2000,record.values.remarks?.length||0)} rows={3} data-billing-setting="remarks"/></label>}
     <div className="cbs-grid">
      {visible("expiry")&&<label>{bn?"মেয়াদ শেষের তারিখ":"Expiry date"}<input ref={props.focusField!=="grace"&&props.focusField!=="vip"?firstField:undefined} name="expiry" type="date" value={values.expiry||""} min={record.expiryMin} onChange={event=>change("expiry",event.target.value)} readOnly={!record.editable.expiry} data-billing-setting="expiry"/><small>{bn?"মেয়াদ বাড়ালে বিল বা আদায় বদলায় না।":"Extending expiry leaves bills and payments unchanged."}</small></label>}
      {visible("graceUntil")&&record.editable.graceUntil&&<GracePeriodInput key={record.version} bn={bn} today={record.today} date={record.values.graceUntil||""} allowance={record.graceAllowance}
        name="graceUntil" focusRef={props.focusField==="grace"?firstField:undefined} onDate={value=>change("graceUntil",value||null)}
        onDuration={(unit,quantity)=>{setDuration(unit?{unit,quantity}:null);change("graceUntil",record.values.graceUntil??null);}}/>}
     </div>
     {visible("isVip")&&<label className="cbs-vip-option"><input ref={props.focusField==="vip"?firstField:undefined} name="isVip" type="checkbox" checked={values.isVip===true} disabled={!record.editable.isVip||saving||needsReload} onChange={event=>change("isVip",event.target.checked)} data-billing-setting="vip"/><span><strong>{bn?"VIP ক্লায়েন্ট":"VIP Client"}</strong><small>{bn?"বিল, বকেয়া ও আদায় চলবে। বকেয়া বা মেয়াদের কারণে স্বয়ংক্রিয়ভাবে ইন্টারনেট বন্ধ হবে না। ম্যানুয়াল ON/OFF কাজ করবে।":"Bills, dues and collections continue. VIP prevents automatic due/expiry disconnection; manual Internet ON/OFF still works."}</small></span></label>}
    </fieldset>
   </>}
   {error&&<p role="alert" className="cbs-error">{error}</p>}{notice&&<p role="status" className="cbs-success">{notice}</p>}
   <footer className="cbs-footer">{needsReload&&<button type="button" onClick={load} disabled={saving} data-menu-key="reload-billing-settings">{bn?"আবার লোড করুন":"Reload settings"}</button>}<button type="button" onClick={dismiss} disabled={saving} className="cbs-secondary">{bn?"বন্ধ করুন":"Close"}</button><button type="submit" disabled={!record||saving||needsReload||!changed} data-menu-key="save-billing-settings">{saving?(bn?"সংরক্ষণ হচ্ছে…":"Saving…"):(bn?"সংরক্ষণ করুন":"Save changes")}</button></footer>
  </form>
 </dialog>;
}

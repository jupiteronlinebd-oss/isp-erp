import { useEffect,useRef,useState } from "react";
import { firstBill,billQuoteKey,billableCustomer,activationBillingDay,type ActivationBillChoice } from "../lib/activation-invoice-plan";
import {useUiLanguage} from "../lib/use-ui-language";

type Settings={today:string;useClientDay:boolean;fixedDay:number|null;dueDay:number|null;allowCombined?:boolean;ready:boolean;enabled:boolean};
type Source={status:string;billingStatus:string;billingDay:string;expireDate?:string;bill:string;clientType:string};
export function FirstBillActivationReview({settings,initial,wasBillable,isNew=false,coveredThrough,unverifiedCoverage=false}:{settings:Settings;initial:Source;wasBillable:boolean;isNew?:boolean;coveredThrough?:string|null;unverifiedCoverage?:boolean}){
  const node=useRef<HTMLDivElement>(null);
  const [form,setForm]=useState(initial);
  const [choice,setChoice]=useState<""|ActivationBillChoice>("");
  const [end,setEnd]=useState("");
  const {t,language}=useUiLanguage();
  useEffect(()=>{
    const container=node.current?.closest("form");
    if(!container)return;
    const read=()=>{
      const get=(name:string,fallback:string)=>{
        const field=container.elements.namedItem(name);
        return field && "value" in field?String(field.value):fallback;
      };
      setForm({status:get("status",initial.status),billingStatus:get("billing_status",initial.billingStatus),
        clientType:get("client_type",initial.clientType),billingDay:get("billing_day",initial.billingDay),expireDate:get("expire_date",initial.expireDate??""),bill:get(isNew?"monthly_bill_override":"monthly_bill",initial.bill)});
    };
    let timer=0;
    const afterInput=()=>{window.clearTimeout(timer);timer=window.setTimeout(read,0);};
    read();container.addEventListener("input",afterInput);container.addEventListener("change",afterInput);
    return()=>{window.clearTimeout(timer);container.removeEventListener("input",afterInput);container.removeEventListener("change",afterInput);};
  },[initial.status,initial.billingStatus,initial.billingDay,initial.expireDate,initial.bill,initial.clientType,isNew]);
  const visible=!wasBillable&&billableCustomer(form.status,form.billingStatus,form.bill,form.clientType);
  const calc=(mode:ActivationBillChoice)=>{
    if(mode==="partial_full"&&!settings.allowCombined)return null;
    const day=activationBillingDay(settings.useClientDay,settings.fixedDay,form.billingDay,form.expireDate);
    if(!day)return null;
    try{return firstBill(settings.today,day,Math.round(Number(form.bill)*100),mode,end);}catch{return null;}
  };
  const selected=choice?calc(choice):null;
  const alreadyCovered=Boolean(coveredThrough&&coveredThrough>=settings.today);
  const blocked=unverifiedCoverage||!settings.ready||!settings.fixedDay||!settings.dueDay||(!alreadyCovered&&!settings.enabled);
  return <div ref={node}>{visible&&blocked&&<p role="status">{t(unverifiedCoverage?"An older invoice has no verified service dates. Reconcile coverage before activating.":!settings.enabled&&!alreadyCovered?"Automatic billing is paused. A new billable activation cannot be saved.":"First bill settings or storage are not ready.")}</p>}{visible&&!blocked&&alreadyCovered&&<p>{t("An existing bill covers this activation through")} {coveredThrough}. {t("No additional bill will be created.")}</p>}{visible&&!blocked&&!alreadyCovered&&<fieldset style={{display:"grid",gap:8,margin:"12px 0",padding:12}}>
    <legend>{t("First bill on activation")}</legend>
    {(["partial","full","partial_full","custom"] as const).map((mode)=>{
      const bill=calc(mode);
      if(mode==="partial_full"&&!bill)return null;
      const label={partial:t("Partial"),full:t("Full"),partial_full:language==="bn"?"খুচরা + পূর্ণ বিল":"Partial + Full",custom:t("Custom date")}[mode];
      return <label key={mode}><input name="first_bill_choice" type="radio" value={mode} required checked={choice===mode} onChange={()=>setChoice(mode)}/> {label}
        {bill&&!bill.breakdown&&<> · {bill.start} → {bill.end} · {bill.days} {t("days")} · ৳{(bill.poisha/100).toFixed(2)}</>}
        {bill?.breakdown&&<span style={{display:"grid",gap:4,paddingInlineStart:24}}>
          <span>{t("Partial")}: {bill.breakdown.partial.start} → {bill.breakdown.partial.end} · ৳{(bill.breakdown.partial.poisha/100).toFixed(2)}</span>
          <span>{t("Full")}: {bill.breakdown.full.start} → {bill.breakdown.full.end} · ৳{(bill.breakdown.full.poisha/100).toFixed(2)}</span>
          <strong>{language==="bn"?"এক ইনভয়েসে মোট":"Total in one invoice"}: ৳{(bill.poisha/100).toFixed(2)}</strong>
        </span>}
      </label>;
    })}
    {choice==="custom"&&<label>{t("Bill through date")} <input type="date" name="first_bill_end" min={settings.today} max="2100-12-31" required value={end} onChange={e=>setEnd(e.target.value)}/></label>}
    {selected&&settings.dueDay&&<input type="hidden" name="first_bill_review" value={billQuoteKey(selected,settings.dueDay)}/>}
  </fieldset>}</div>;
}

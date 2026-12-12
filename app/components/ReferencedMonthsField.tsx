import { useState } from "react";
import { PickerPanel, YearNavigation, monthOptions } from "./CompactPicker";
import { MAX_REFERENCED_MONTHS, normalizeReferencedMonths, formatReferencedMonth } from "../lib/payment-referenced-months";

export function ReferencedMonthsField({label, initialYear, months, onChange, bn, available}: {
  label: string; initialYear: number; months: string[]; onChange: (months:string[]) => void; bn: boolean; available: boolean;
}) {
  const [year, setYear] = useState(Math.min(2100, Math.max(2000, initialYear)));
  const [anchor,setAnchor] = useState<HTMLButtonElement | null>(null);
  const language = bn ? "bn" : "en";
  const monthName = (value: string) => formatReferencedMonth(value, language);
  const toggleMonth = (value: string, checked: boolean) => {
    if (!available) return;
    const next = normalizeReferencedMonths(checked ? [...months, value] : months.filter(item => item !== value));
    if (next) onChange(next);
  };
  return <div className="quick-collect-month-references" role="group" aria-label={label}>
    <strong>{label}</strong>
    <div className="quick-collect-reference-picker">
      {months.length>0 && <ul>{months.map(value=><li key={value}>{monthName(value)}
        <button type="button" aria-label={(bn ? "মাস সরান " : "Remove month ") + monthName(value)}
          onClick={()=>onChange(months.filter(item=>item!==value))}>×</button>
      </li>)}</ul>}
      {available ? <button type="button" aria-haspopup="dialog" aria-label={bn?"মাস নির্বাচন করুন":"Select months"}
        data-picker-trigger="" onClick={event=>setAnchor(anchor ? null : event.currentTarget)}>
        {!months.length && (bn?"মাস নির্বাচন করুন":"Select months")} <span aria-hidden="true">▾</span>
      </button> : <button type="button" data-collection-reference-month-disabled="" disabled>{bn?"মাস নির্বাচন করুন":"Select months"}</button>}
    </div>
    {available ? <PickerPanel anchor={anchor} label={label} close={()=>setAnchor(null)}>
      <YearNavigation year={year} setYear={setYear}/>
      <div role="group" className="compact-picker-options compact-picker-months" aria-label={bn?"উল্লেখিত মাসের তালিকা":"Reference month choices"}>
        {monthOptions(year,language,(value,title)=>{
          const checked=months.includes(value);
          return <label key={value}><input type="checkbox" data-collection-reference-month={value} checked={checked}
            disabled={!checked&&months.length>=MAX_REFERENCED_MONTHS} onChange={event=>toggleMonth(value,event.target.checked)}/>{title}</label>;
        })}
      </div>
      {months.length>=MAX_REFERENCED_MONTHS&&<small>{bn?"সর্বোচ্চ ১২টি মাস নির্বাচন করা যায়।":"Up to 12 months can be selected."}</small>}
    </PickerPanel> : <>
      {months.length>0
        ? <p role="alert">{bn?"উল্লেখিত মাস এখন সংরক্ষণ করা যাচ্ছে না। আবার চেষ্টা করুন অথবা নির্বাচিত মাসগুলো সরান।":"Referenced months are unavailable. Try again or remove the selected references before submitting."}</p>
        : <small aria-live="polite">{bn?"মাসের উল্লেখ সংরক্ষণ এখনো চালু হয়নি। নির্বাচিত ইনভয়েসের টাকা স্বাভাবিকভাবে জমা দিতে পারবেন।":"Saving reference months is not enabled yet. You can still collect this invoice."}</small>}
    </>}
    <small>{bn?"শুধু রসিদে ছাপা হবে। অন্য মাসের বিল পরিশোধ হবে না।":"Printed on the money receipt only. Other months' invoices are not paid."}</small>
  </div>;
}

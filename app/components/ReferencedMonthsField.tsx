import { useEffect, useRef, useState } from "react";
import { MAX_REFERENCED_MONTHS, normalizeReferencedMonths, formatReferencedMonth } from "../lib/payment-referenced-months";

export function ReferencedMonthsField({label, initialYear, months, onChange, bn, available}: {
  label: string; initialYear: number; months: string[]; onChange: (months:string[]) => void; bn: boolean; available: boolean;
}) {
  const [year, setYear] = useState(Math.min(2100, Math.max(2000, initialYear)));
  const picker = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const details = picker.current;
    if (!details) return;
    const ownerDocument = details.ownerDocument;
    function closeOutside(event: PointerEvent) {
      if (details?.open && event.target instanceof Node && !details.contains(event.target)) details.open = false;
    }
    ownerDocument.addEventListener("pointerdown", closeOutside, true);
    return () => ownerDocument.removeEventListener("pointerdown", closeOutside, true);
  }, [available]);
  function closePicker() {
    const details = picker.current;
    if (!details) return;
    details.open = false;
    details.querySelector("summary")?.focus();
  }
  const language = bn ? "bn" : "en";
  const monthName = (value: string) => formatReferencedMonth(value, language);
  const toggleMonth = (value: string, checked: boolean) => {
    if (!available) return;
    const next = normalizeReferencedMonths(checked ? [...months, value] : months.filter(item => item !== value));
    if (next) onChange(next);
  };
  return <div className="quick-collect-month-references" role="group" aria-label={label}>
    <strong>{label}</strong>
    {months.length > 0 && <ul>{months.map(value => <li key={value}>{monthName(value)} <button type="button"
      aria-label={(bn ? "মাস সরান " : "Remove month ") + monthName(value)} onClick={() => onChange(months.filter(item => item !== value))}>×</button></li>)}</ul>}
    {available ? <details ref={picker} className="quick-collect-reference-picker" onKeyDown={event => {
      if (event.key !== "Escape" || !event.currentTarget.open) return;
      event.preventDefault();
      event.stopPropagation();
      closePicker();
    }}>
      <summary>{bn?"মাস নির্বাচন করুন":"Select months"}</summary>
      <div className="quick-collect-reference-panel">
        <label>{bn?"বছর":"Year"} <select value={year} onChange={event => setYear(Number(event.target.value))}>
          {Array.from({length:101}, (_, index) => 2000+index).map(value => <option key={value} value={value}>{value.toLocaleString(language,{useGrouping:false})}</option>)}
        </select></label>
        <div role="group" className="quick-collect-month-list" aria-label={bn?"উল্লেখিত মাসের তালিকা":"Reference month choices"}>
          {Array.from({length:12}, (_,index) => {
            const value = year+"-"+String(index+1).padStart(2,"0");
            const checked = months.includes(value);
            return <label key={value}><input type="checkbox" data-collection-reference-month={value} checked={checked}
              disabled={!checked&&months.length>=MAX_REFERENCED_MONTHS} onChange={event => toggleMonth(value,event.target.checked)} />{monthName(value)}</label>;
          })}
        </div>
        {months.length>=MAX_REFERENCED_MONTHS&&<small>{bn?"সর্বোচ্চ ১২টি মাস নির্বাচন করা যায়।":"Up to 12 months can be selected."}</small>}
        <button type="button" onClick={closePicker}>{bn?"সম্পন্ন":"Done"}</button>
      </div>
    </details> : <>
      <button type="button" data-collection-reference-month-disabled="" disabled>{bn?"মাস নির্বাচন করুন":"Select months"}</button>
      {months.length>0
        ? <p role="alert">{bn?"উল্লেখিত মাস এখন সংরক্ষণ করা যাচ্ছে না। আবার চেষ্টা করুন অথবা নির্বাচিত মাসগুলো সরান।":"Referenced months are unavailable. Try again or remove the selected references before submitting."}</p>
        : <small aria-live="polite">{bn?"মাসের উল্লেখ সংরক্ষণ এখনো চালু হয়নি। নির্বাচিত ইনভয়েসের টাকা স্বাভাবিকভাবে জমা দিতে পারবেন।":"Saving reference months is not enabled yet. You can still collect this invoice."}</small>}
    </>}
    <small>{bn?"শুধু রসিদে ছাপা হবে। অন্য মাসের বিল পরিশোধ হবে না।":"Printed on the money receipt only. Other months' invoices are not paid."}</small>
  </div>;
}

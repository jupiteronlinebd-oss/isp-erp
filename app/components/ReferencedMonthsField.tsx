import { useState } from "react";
import { MAX_REFERENCED_MONTHS, normalizeReferencedMonths, formatReferencedMonth } from "../lib/payment-referenced-months";

export function ReferencedMonthsField({months, onChange, bn, available}: {months: string[]; onChange: (months:string[]) => void; bn: boolean; available: boolean}) {
  const [month, setMonth] = useState("");
  const next = normalizeReferencedMonths([...months, month]);
  const canAdd = Boolean(available && next && !months.includes(month));
  return <div className="quick-collect-month-references" role="group" aria-label={bn ? "উল্লেখিত মাস" : "Referenced months"}>
    <label>{bn ? "উল্লেখিত মাস (ঐচ্ছিক)" : "Referenced months (optional)"}
      <input type="month" disabled={!available} min="2000-01" max="2100-12" value={month} onChange={event => setMonth(event.target.value)} />
    </label>
    <button type="button" disabled={!canAdd} onClick={() => { if (next && canAdd) { onChange(next); setMonth(""); } }}>
      {bn ? "মাস যোগ করুন" : "Add month"}
    </button>
    {!available&&<p role="alert">{bn ? "উল্লেখিত মাস এখন সংরক্ষণ করা যাচ্ছে না। আবার চেষ্টা করুন অথবা মাসগুলো সরান।" : "Referenced months are unavailable. Try again or remove the selected references before submitting."}</p>}
    {months.length > 0 && <ul>{months.map(value => <li key={value}>{formatReferencedMonth(value,bn?"bn":"en")} <button type="button"
      aria-label={(bn ? "মাস সরান " : "Remove month ") + formatReferencedMonth(value,bn?"bn":"en")} onClick={() => onChange(months.filter(item => item !== value))}>×</button></li>)}</ul>}
    <small>{bn ? "শুধু উল্লেখের জন্য; অন্য মাসের ইনভয়েস পরিশোধ হবে না।" : "Reference tags only. Other months' invoices are not paid."}</small>
  </div>;
}

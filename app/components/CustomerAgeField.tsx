import { useEffect, useRef, useState } from "react";
import { customerCalendarAge, customerDobToday, formatCustomerAge } from "../lib/customer-calendar-age";
import { useUiLanguage } from "../lib/use-ui-language";
import { CustomerFieldMessage } from "./CustomerFieldIssues";

export default function CustomerAgeField({ required = false, label, initialValue = "" }: {
  required?: boolean;
  label: string;
  initialValue?: string | null;
}) {
  const { language } = useUiLanguage();
  const [dob, setDob] = useState(String(initialValue ?? "").slice(0, 10));
  const dobRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = dobRef.current;
    if (!input) return;
    // Also accept the native events dispatched by Smart KYC autofill.
    const sync = () => setDob(input.value);
    input.addEventListener("input", sync);
    input.addEventListener("change", sync);
    sync();
    return () => {
      input.removeEventListener("input", sync);
      input.removeEventListener("change", sync);
    };
  }, []);
  const today = customerDobToday();
  const age = customerCalendarAge(dob, today);

  return <label className="client-form-field">
    <span className="jos-field-caption">{label}{required && <em className="client-required"> *</em>}</span>
    <input required={required} ref={dobRef} type="date" name="date_of_birth" value={dob} max={today}
      onChange={e => setDob(e.target.value)}
      style={{width:"100%",minHeight:44,padding:9,border:"1px solid #cbd5e1",borderRadius:9,boxSizing:"border-box"}}/>
    {age && <span aria-live="polite" style={{color:"#15803d",fontWeight:700}}>{formatCustomerAge(age, language)}</span>}
    <CustomerFieldMessage name="date_of_birth"/>
  </label>;
}

import {useState,type RefObject} from "react";
import type {GraceAllowance} from "../lib/customer-grace";

type Props={date:string;today:string;allowance?:GraceAllowance;bn:boolean;
  onDate?:(date:string)=>void;onDuration?:(unit:"days"|"hours"|null,quantity:number)=>void;
  focusRef?:RefObject<HTMLInputElement|null>;name?:string};

export function GracePeriodInput({date,today,allowance,bn,onDate,onDuration,focusRef,name="date"}:Props){
  const [unit,setUnit]=useState<"date"|"days"|"hours">("date");
  const [quantity,setQuantity]=useState("");
  const max=allowance?.maxDays;
  const limit=max==null?undefined:unit==="hours"?max*24:max;
  const exhausted=allowance?.maxCount!=null&&allowance.used>=allowance.maxCount;
  const timed=date.includes("T");
  return <div className="cbs-grace-period">
    <label>{bn?"গ্রেস নির্ধারণ":"Grace period"}
      <select name="graceUnit" value={unit} onChange={e=>{
        const next=e.target.value as typeof unit;setUnit(next);setQuantity("");
        onDuration?.(next==="date"?null:next,0);
      }}>
        <option value="date">{bn?"ক্যালেন্ডারের তারিখ":"Calendar date"}</option>
        <option value="days">{bn?"দিন":"Days"}</option><option value="hours">{bn?"ঘণ্টা":"Hours"}</option>
      </select>
    </label>
    {unit==="date"?<label>{bn?"গ্রেস শেষের তারিখ":"Grace until"}
      <input ref={focusRef} type="date" name={name} min={today} max={allowance?.maxDate??undefined}
        defaultValue={timed?"":date} onChange={e=>onDate?.(e.target.value)} data-billing-setting="grace"/>
    </label>:<label>{unit==="days"?(bn?"দিন সংখ্যা":"Number of days"):(bn?"ঘণ্টা সংখ্যা":"Number of hours")}
      <input ref={focusRef} type="number" name="quantity" value={quantity} min="1" max={limit} step="1" required
        disabled={exhausted} onChange={e=>{setQuantity(e.target.value);onDuration?.(unit,Number(e.target.value));}}/>
    </label>}
    {timed&&<small>{bn?"বর্তমান গ্রেস শেষ":"Current grace ends"} · {new Intl.DateTimeFormat(bn?"bn-BD":"en-GB",
      {timeZone:"Asia/Dhaka",dateStyle:"medium",timeStyle:"short"}).format(new Date(date))} (Dhaka)</small>}
    {allowance&&<small>{bn?"এই বিলিং চক্রে ব্যবহৃত":"Used this billing cycle"} {allowance.used} / {allowance.maxCount??"∞"}</small>}
  </div>;
}

import { useRef, type ButtonHTMLAttributes, type InputHTMLAttributes } from "react";
import { useUiLanguage } from "../lib/use-ui-language";

export function SearchButton({ children, className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  const { t } = useUiLanguage();
  return <button type="submit" {...props} className={`erp-search-button ${className}`}>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>
    </svg>
    <span>{children ?? t("Search")}</span>
  </button>;
}

type SearchProps = InputHTMLAttributes<HTMLInputElement> & {
  onQuery?: (value: string) => void;
  separateButton?: boolean;
};

export function UnifiedSearchBar({ onQuery, separateButton, className = "", onKeyDown, ...props }: SearchProps) {
  const { t } = useUiLanguage();
  const input = useRef<HTMLInputElement>(null);
  const field = <input {...props} ref={input} type="search" className={`erp-search-input ${className}`}
    aria-label={props["aria-label"] ?? props.placeholder ?? t("Search")}
    onChange={onQuery ? event => onQuery(event.currentTarget.value) : props.onChange}
    onKeyDown={event => {
      onKeyDown?.(event);
      if (onQuery && !event.defaultPrevented && !event.nativeEvent.isComposing && event.key === "Enter") {
        event.preventDefault();
        onQuery(event.currentTarget.value);
      }
    }}/>;
  if (separateButton) return field;
  return <span className="erp-search-bar">{field}
    <SearchButton form={props.form} disabled={props.disabled} type={onQuery ? "button" : "submit"}
      onClick={onQuery ? () => onQuery(input.current?.value ?? "") : undefined}/>
  </span>;
}

// This shortcut only fills the existing date inputs. No extra query parameter,
// invoice period, submit or write is introduced by selecting a month.
export function MonthRangeFilter({from,to,change,style}: {
  from:string;to:string;change:(from:string,to:string)=>void;style?:React.CSSProperties
}) {
  function endOfMonth(period:string) {
    if(!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(period)) return "";
    const [year,month]=period.split("-").map(Number);
    return new Date(Date.UTC(year,month,0)).toISOString().slice(0,10);
  }
  const period=from?.slice(0,7) || "";
  return <input type="month" data-month-range="" style={style} min="1000-01" max="9999-12"
    value={from===period+"-01" && to===endOfMonth(period) ? period : ""}
    onChange={event=>{
      const next=event.target.value, last=endOfMonth(next);
      if(last) change(next+"-01",last);
      else if(!next) change("","");
    }}/>;
}

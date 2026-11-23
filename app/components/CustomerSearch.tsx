import { useEffect, useId, useState } from "react";
import { Link } from "react-router";

type CustomerMatch = { id:number; name:string; customer_code?:string; client_code?:string; phone?:string; username?:string };

export function CustomerSearch({t,initialQuery="",autoFocus=false,onSelect}:{t:(label:string)=>string;initialQuery?:string;autoFocus?:boolean;onSelect?:()=>void}) {
  const listId=useId();
  const [query,setQuery]=useState(initialQuery);
  const [focused,setFocused]=useState(autoFocus);
  const [matches,setMatches]=useState<CustomerMatch[]>([]);
  const [state,setState]=useState<"loading"|"ready"|"error">("loading");
  const term=query.trim();
  const open=focused && term.length>=2;

  useEffect(()=>{
    if(!open) return;
    setState("loading");
    const controller=new AbortController();
    const timer=window.setTimeout(async()=>{
      try {
        const params=new URLSearchParams({q:term,page:"1",limit:"8"});
        const response=await fetch("/api/customers?"+params,{credentials:"same-origin",headers:{Accept:"application/json"},signal:controller.signal});
        const result=await response.json() as {success?:boolean; data?:CustomerMatch[]};
        if(!response.ok || !result.success) throw Error("Search unavailable");
        if(!controller.signal.aborted) {
          setMatches(Array.isArray(result.data)?result.data:[]);
          setState("ready");
        }
      } catch { if(!controller.signal.aborted) setState("error"); }
    },250);
    return ()=>{window.clearTimeout(timer);controller.abort();};
  },[open,term]);

  return <div className="j-top-search-wrap" onBlur={event=>{
    if(!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
  }} onKeyDown={event=>{
    if(event.key==="Escape"){event.currentTarget.querySelector("input")?.focus();setFocused(false);}
  }}>
    <form action="/customers" method="get" className="j-top-search" role="search">
      <input name="q" autoFocus={autoFocus} value={query} placeholder={t("Search Customer")} aria-label={t("Search Customer")}
        autoComplete="off" role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={open?listId:undefined}
        onFocus={()=>setFocused(true)} onChange={event=>{
          setQuery(event.currentTarget.value);setFocused(true);
        }}/>
      {query && <button type="button" aria-label={t("Clear search")} onClick={event=>{setQuery("");setMatches([]);setFocused(true);event.currentTarget.form?.querySelector("input")?.focus();}}>×</button>}
      <button type="submit" aria-label={t("Search Customer")}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg>
      </button>
    </form>
    {open && <div className="j-search-results" id={listId} role="listbox" aria-label={t("Search Customer")}>
      {state==="loading"?<div className="j-search-state">{t("Searching customers…")}</div>:
        state==="error"?<div className="j-search-state">{t("Search unavailable. Press Enter to open the customer list.")}</div>:
        matches.length?<>{matches.map(customer=><Link onClick={onSelect} className="j-search-result" role="option" key={customer.id} to={"/customers/"+customer.id}>
          <strong>{customer.name}</strong><small>{[customer.client_code||customer.customer_code,customer.phone,customer.username].filter(Boolean).join(" · ")}</small>
        </Link>)}<Link onClick={onSelect} className="j-search-all" to={"/customers?q="+encodeURIComponent(term)}>{t("See all matching customers")}</Link></>:
        <div className="j-search-state">{t("No matching customers")}</div>}
    </div>}
  </div>;
}

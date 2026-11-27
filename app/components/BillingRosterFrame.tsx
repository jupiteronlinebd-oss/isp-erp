// Canonical subscriber-roster chrome. Callers supply only their already-scoped
// data and route actions. It does not request records or grant permissions.
import {Link} from "react-router";
import type {ReactNode,Ref} from "react";
import "./billing-roster-frame.css";

export function BillingRosterHeading({title,breadcrumb,subline,actions,children}:{
 title:string;breadcrumb:ReactNode;subline?:ReactNode;actions?:ReactNode;children?:ReactNode;
}){
 return <header className="bl-topbar bl-no-print">
   <div className="bl-head">
     <div><div className="bl-breadcrumb">{breadcrumb}</div><h1>{title}{children}</h1>{subline}</div>
     {actions&&<div className="bl-head-actions bl-reference-actions">{actions}</div>}
   </div>
 </header>;
}

export function BillingRosterSearchFields({label,placeholder,defaultValue,inputRef,maxLength=100,id}:{
 label:string;placeholder:string;defaultValue:string;inputRef?:Ref<HTMLInputElement>;maxLength?:number;id?:string;
}){
 return <>
  <div className="bl-search-box"><input ref={inputRef} id={id} data-list-search type="search" name="q" aria-label={label}
      maxLength={maxLength} defaultValue={defaultValue} placeholder={placeholder}/><kbd>Ctrl K</kbd></div>
  <button type="submit" className="bl-btn bl-blue bl-search-submit" aria-label={label} title={label}>
   <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
  </button>
 </>;
}

// Both screen sizes render this table mode; media queries change available
// width and wrapping, not the field order or available actions.
export const billingReferenceRoster=true;


type PresenceStatus = ""|"online"|"offline"|"unknown";
export function BillingRosterPresence({t,current,counts,allowDetails=true,href,menuPrefix,styleItem}:{
 t:(label:string)=>string;current:string;counts:Partial<Record<"total"|"online"|"offline"|"unknown",number>>;allowDetails?:boolean;
 href:(state:PresenceStatus)=>string;menuPrefix?:string;styleItem?:string;
}){
 return <nav className="roster-presence-nav" aria-label={t("Connection status")} data-erp-style={styleItem}>{([
    ["Total Clients","total",""],["Online Clients","online","online"],["Offline Clients","offline","offline"],["Unknown / Stale Clients","unknown","unknown"]
  ] as const).filter(([,key])=>key==="total"||allowDetails).map(([label,key,state])=>
   <Link key={key} data-status={key} data-menu-key={menuPrefix?menuPrefix+(state||"all"):undefined}
    aria-current={current===state?"page":undefined} to={href(state)}>{t(label)} <b>{counts[key]?.toLocaleString("en-BD")??"—"}</b></Link>
 )}</nav>;
}

export function BillingRosterFilterToggle({label,target,open,onToggle,children}:{
 label:string;target:string;open:boolean;onToggle:()=>void;children?:ReactNode;
}){
 return <button type="button" className="bl-btn bl-advanced-toggle" aria-label={label} title={label} aria-expanded={open} aria-controls={target} onClick={onToggle}>
   <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.5" fill="var(--jos-paper,#fff)"/><circle cx="15" cy="17" r="2.5" fill="var(--jos-paper,#fff)"/></svg>{children}
 </button>;
}

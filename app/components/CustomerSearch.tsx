// Reuse the existing ERP search launcher, with a shared result panel in the shell.
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { normalizeErpSearch, type ErpSearchKey, type ErpSearchResponse } from "../lib/erp-search.shared";

const eventName="jupiterbd:erp-search";
type SearchTrigger={q:string;local?:string;source?:HTMLElement|null};
function openSearch(detail:SearchTrigger){
  document.dispatchEvent(new CustomEvent<SearchTrigger>(eventName,{detail}));
}
export function CustomerSearch({t,initialQuery="",autoFocus=false,onSelect}:{t:(s:string)=>string;initialQuery?:string;autoFocus?:boolean;onSelect?:()=>void}){
  const label=t("Search")==="Search"?"ERP Search":"ERP "+t("Search");
  return <div className="j-top-search-wrap"><form className="j-top-search" method="get" action="/customers" role="search"
    onSubmit={e=>{e.preventDefault();const source=e.currentTarget.querySelector<HTMLInputElement>('input[name="q"]');openSearch({q:source?.value||"",source});onSelect?.();}}>
    <input name="q" type="search" maxLength={100} autoFocus={autoFocus} defaultValue={initialQuery} placeholder={label} aria-label={label} autoComplete="off"/>
    <button type="submit" aria-label={label}><SearchGlyph/></button>
  </form></div>;
}
function SearchGlyph(){return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg>;}
const groups:Record<ErpSearchKey,[string,string]>={
 customers:["Clients","ক্লায়েন্ট"],invoices:["Invoices","ইনভয়েস"],payments:["Payments","পেমেন্ট"],tickets:["Support tickets","সাপোর্ট টিকিট"],
 staff:["Staff","কর্মী"],routers:["MikroTik routers","MikroTik রাউটার"],connections:["Verified connections","যাচাইকৃত সংযোগ"],olt:["OLT","OLT"],switches:["Switches","সুইচ"],inventory:["Inventory","ইনভেন্টরি"]
};
const routes=new Set(["/customers","/billing/list","/network/online-clients"]);
const formSelector='form.roster-table-search,form.list-search,form.client-list-search';
function listSearch(form:HTMLElement,pathname:string){
 if(!routes.has(pathname)||!(form instanceof HTMLFormElement)||!form.matches(formSelector)&&!form.querySelector('[data-list-search]'))return null;
 const target=new URL(form.action,window.location.origin);
 if(target.origin!==window.location.origin||target.pathname!==pathname||form.method.toLowerCase()!=="get")return null;
 const field=form.querySelector<HTMLInputElement>('input[name="q"]:not([type="hidden"])');
 return field ? {form,field} : null;
}
export function ErpSearchPanel({lang,pathname}:{lang:string;pathname:string}){
 const b=lang==="bn",tr=(en:string,bn:string)=>b?bn:en;
 const title=useId(),inputId=useId();
 const dialog=useRef<HTMLDialogElement>(null),input=useRef<HTMLInputElement>(null);
 const source=useRef<HTMLElement|null>(null);
 const [open,setOpen]=useState(false),[q,setQ]=useState(""),[local,setLocal]=useState<string|undefined>();
 const [category,setCategory]=useState<ErpSearchKey|undefined>(),[request,setRequest]=useState(0),[composing,setComposing]=useState(false);
 const recent=useRef({q:"",category:undefined as ErpSearchKey|undefined});
 const [result,setResult]=useState<ErpSearchResponse|null>(null),[state,setState]=useState<"idle"|"loading"|"ready"|"error">("idle");
 const term=normalizeErpSearch(q);
 const invalid=[...term].length<2;
 useEffect(()=>{
  const launched=(event:Event)=>{
   const target=(event as CustomEvent<SearchTrigger>).detail;
   source.current=target.source||document.activeElement as HTMLElement|null;
   setQ(target.q);setLocal(target.local);setCategory(undefined);setResult(null);setRequest(n=>n+1);setOpen(true);
  };
  const submit=(event:Event)=>{
   const form=event.target as HTMLElement|null;
   if(!form)return;
   const match=listSearch(form,pathname.replace(/\/$/,""));if(!match)return;
   const value=normalizeErpSearch(match.field.value);
   if(!value)return; // The existing filter can still be cleared.
   event.preventDefault();event.stopPropagation();
   const target=new URL(match.form.action,window.location.origin);
   const params=new URLSearchParams();
   for(const [name,v] of new FormData(match.form)){if(typeof v==="string"&&name!=="page"&&name!=="q")params.append(name,v);}
   target.search=params.toString();
   openSearch({q:value,local:target.pathname+target.search,source:match.field});
  };
  const hotkey=(event:KeyboardEvent)=>{
   if(event.defaultPrevented||event.altKey||event.isComposing||!(event.ctrlKey||event.metaKey)||event.key.toLowerCase()!=="k")return;
   event.preventDefault();event.stopPropagation();
   if(dialog.current?.open){input.current?.focus();input.current?.select();return;}
   openSearch({q:"",source:document.activeElement as HTMLElement|null});
  };
  document.addEventListener(eventName,launched);
  document.addEventListener("submit",submit,true);
  document.addEventListener("keydown",hotkey,true);
  return()=>{document.removeEventListener(eventName,launched);document.removeEventListener("submit",submit,true);document.removeEventListener("keydown",hotkey,true);};
 },[pathname]);
 useEffect(()=>{
  if(open&&!dialog.current?.open){dialog.current?.showModal();input.current?.focus();input.current?.select();}
  else if(!open&&dialog.current?.open)dialog.current.close();
 },[open]);
 useEffect(()=>{
  if(!open||composing||invalid){setResult(null);setState("idle");return;}
  setResult(null);setState("loading");
  const controller=new AbortController();
  const timer=window.setTimeout(async()=>{
   try{
    const response=await fetch("/api/erp-search",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json","Accept":"application/json"},
     signal:controller.signal,body:JSON.stringify({q:term,category})});
    if(!response.ok)throw Error("Unavailable");
    const data=await response.json() as ErpSearchResponse;
    if(!Array.isArray(data.groups)||!Array.isArray(data.unavailable))throw Error("Invalid response");
    if(!controller.signal.aborted){recent.current={q:term,category};setResult(data);setState("ready");}
   }catch{if(!controller.signal.aborted)setState("error");}
  },350);
  return()=>{window.clearTimeout(timer);controller.abort();};
 },[open,term,category,request,composing,invalid]);
 const close=(restore=true)=>{
  if(dialog.current?.open)dialog.current.close();
  setOpen(false);setComposing(false);setResult(null);setState("idle");
  if(restore&&source.current?.isConnected)source.current.focus({preventScroll:true});
 };
 const ready=result&&recent.current.q===term&&recent.current.category===category?result:null;
 const hrefForLocal=local&&term?local+(local.includes("?")?"&":"?")+new URLSearchParams({q:term}):null;
 return <dialog ref={dialog} aria-labelledby={title} className="j-global-search"
  onClick={e=>{if(e.target===e.currentTarget)close();}} onKeyDown={e=>{if(e.key==="Escape"){e.preventDefault();e.stopPropagation();close();}}} onCancel={e=>{e.preventDefault();close();}}>
  <div className="j-global-surface">
   <header><h2 id={title}>{tr("ERP Search","ERP সার্চ")}</h2><button type="button" onClick={()=>close()} aria-label={tr("Close search","সার্চ বন্ধ করুন")}>×</button></header>
   <form role="search" onSubmit={e=>{e.preventDefault();if(!composing&&!invalid)setRequest(n=>n+1);}}>
    <label className="j-global-visually-hidden" htmlFor={inputId}>{tr("Search ERP","ERP-তে খুঁজুন")}</label>
    <input id={inputId} ref={input} type="search" value={q} onChange={e=>{setQ(e.currentTarget.value);setCategory(undefined);}}
      onCompositionStart={()=>setComposing(true)} onCompositionEnd={()=>setComposing(false)} maxLength={100} autoComplete="off"
      placeholder={tr("Name, client code, PPPoE, invoice, transaction…","নাম, ক্লায়েন্ট কোড, PPPoE, ইনভয়েস, লেনদেন…")}/>
    <button type="submit" aria-label={tr("Search ERP","ERP-তে খুঁজুন")}><SearchGlyph/></button>
   </form>
   {hrefForLocal&&<Link className="j-global-local" to={hrefForLocal} onClick={()=>close(false)}>{tr("Filter this list instead","শুধু এই লিস্টে খুঁজুন")}</Link>}
   {category&&<button type="button" className="j-global-category" onClick={()=>setCategory(undefined)}>{tr("Back to all modules","সব মডিউলে ফিরুন")}</button>}
   <div className="j-global-results" aria-busy={state==="loading"}>
    {invalid?<p role="status">{tr("Enter at least 2 characters.","অন্তত ২টি অক্ষর লিখুন।")}</p>:
     state==="error"?<p role="alert">{tr("Search unavailable. Try again.","এখন সার্চ করা যাচ্ছে না। আবার চেষ্টা করুন।")}</p>:
     state==="loading"||!ready?<p role="status">{tr("Finding matches…","মিল খোঁজা হচ্ছে…")}</p>:<>
       {ready.unavailable.length>0&&<p role="status">{tr("Some modules could not be searched: ","কিছু মডিউলে খোঁজা যায়নি: ")}{ready.unavailable.map(key=>groups[key]?.[b?1:0]).filter(Boolean).join(", ")}</p>}
       {!ready.groups.some(g=>g.hits.length)&&<p role="status">{tr("No matches in the available modules.","যে মডিউলগুলো খোঁজা গেছে, সেখানে কোনো মিল নেই।")}</p>}
       {ready.groups.filter(g=>g.hits.length).map(group=><section key={group.key}>
        <h3>{groups[group.key][b?1:0]}</h3>
        <ul>{group.hits.map(hit=><li key={hit.id}><Link to={hit.href} onClick={()=>close(false)}><strong>{hit.label}</strong>{hit.detail&&<span>{hit.detail}</span>}</Link></li>)}</ul>
        {group.more&&!category&&<button className="j-global-more" type="button" onClick={()=>setCategory(group.key)}>{tr("More matches","আরও মিল দেখুন")}</button>}
        {group.more&&category&&<small>{tr("Refine the search to see other results.","অন্য ফল দেখতে আরও নির্দিষ্ট করে লিখুন।")}</small>}
       </section>)}
     </>}
   </div>
  </div>
 </dialog>;
}

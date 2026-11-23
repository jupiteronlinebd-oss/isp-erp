import { useEffect, useRef, useState } from "react";
import { CustomerSearch } from "./CustomerSearch";
import "../styles/page-global-search.css";

const searchWords=/\b(search|find|lookup)\b|সার্চ|অনুসন্ধান|খুঁজ|খোঁজ/i;
const controls="input,button,input[type=submit],a[role=button]";
function searchInput(input:HTMLInputElement){
  if(!["text","search"].includes(input.type))return false;
  return input.type==="search" || /^(q|query|search|keyword|searchTerm)$/i.test(input.name) ||
    searchWords.test([input.placeholder,input.getAttribute("aria-label"),input.title,input.labels?.[0]?.textContent].join(" "));
}

export function PageGlobalSearch({language,t}:{language:string;t:(text:string)=>string}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [request,setRequest]=useState<{query:string}|null>(null);
  const label=language==="bn"?"সব গ্রাহকে খুঁজুন":"Search all customers";
  useEffect(()=>{
    const area=document.querySelector("main.j-content");
    if(!area)return;
    const excluded=".j-top-search-wrap,.page-global-dialog,.page-global-launch,[data-page-help],.page-help-dialog,[data-global-search-ignore],[inert],[hidden]";
    const button=document.createElement("button");
    button.type="button";
    button.className="page-global-launch";
    button.title=label;
    button.setAttribute("aria-label",label);
    button.setAttribute("aria-haspopup","dialog");
    const icon=document.createElementNS("http://www.w3.org/2000/svg","svg");
    icon.setAttribute("viewBox","0 0 24 24");
    icon.setAttribute("aria-hidden","true");
    const lens=document.createElementNS(icon.namespaceURI,"path");
    lens.setAttribute("d","M20 20l-5-5m2-5a7 7 0 1 1-14 0 7 7 0 0 1 14 0");
    icon.append(lens);
    button.append(icon);
    let active:HTMLElement|null=null;
    const qualifies=(el:HTMLElement)=>{
      if(el.closest(excluded)||el.matches(":disabled")||!el.getClientRects().length)return false;
      if(el instanceof HTMLInputElement&&searchInput(el))return true;
      if(!el.matches('button,input[type=submit],input[type=button],a[role=button]'))return false;
      const caption=el.getAttribute("aria-label")||el.title||(el instanceof HTMLInputElement?el.value:el.textContent)||"";
      return searchWords.test(caption);
    };
    function place(el:HTMLElement){
      const field=el instanceof HTMLInputElement&&searchInput(el)?el:el.closest("form")?.querySelector<HTMLInputElement>('input[type=search],input[name=q],input[name=search]');
      active=field||el;
      const anchor=active.closest("label")||active;
      if(anchor.nextElementSibling!==button)anchor.insertAdjacentElement("afterend",button);
    }
    function sync(){
      if(active?.isConnected&&qualifies(active)){place(active);return;}
      const first=Array.from(area!.querySelectorAll<HTMLElement>(controls)).find(qualifies);
      if(first)place(first);else{button.remove();active=null;}
    }
    function onFocus(event:Event){
      const el=event.target;
      if(el instanceof HTMLElement&&el.matches(controls)&&qualifies(el))place(el);
    }
    button.onclick=()=>setRequest({query:active instanceof HTMLInputElement&&searchInput(active)?active.value.trim():""});
    sync();
    area.addEventListener("focusin",onFocus);
    const observer=new MutationObserver(sync);
    observer.observe(area,{childList:true,subtree:true,attributes:true,attributeFilter:["open","hidden","aria-expanded","placeholder"]});
    return ()=>{observer.disconnect();area.removeEventListener("focusin",onFocus);button.remove();};
  },[label]);
  useEffect(()=>{if(request&&dialog.current&&!dialog.current.open){dialog.current.showModal();dialog.current.querySelector("input")?.focus();}},[request]);
  return <dialog ref={dialog} className="page-global-dialog" aria-label={label}
    onClose={()=>setRequest(null)} onClick={event=>{if(event.target===dialog.current)dialog.current.close();}}>
    {request&&<section><header><strong>{label}</strong><button type="button" aria-label={t("Close")} onClick={()=>dialog.current?.close()}>×</button></header>
      <CustomerSearch t={t} initialQuery={request.query} autoFocus onSelect={()=>dialog.current?.close()}/></section>}
  </dialog>;
}


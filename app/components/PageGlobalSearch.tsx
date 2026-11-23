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
    const launchers=new Map<Element,HTMLButtonElement>();
    function attach(){
      if(!area)return;
      for(const [element,launcher] of launchers)if(!area.contains(element)){launcher.remove();launchers.delete(element);}
      for(const element of area.querySelectorAll<HTMLElement>(controls)){
        if(launchers.get(element)?.isConnected||element.closest(".j-top-search-wrap,.page-global-dialog,.page-global-launch,[data-global-search-ignore]"))continue;
        const input=element instanceof HTMLInputElement&&searchInput(element)?element:null;
        if(!input){
          if(element instanceof HTMLInputElement&&!["button","submit"].includes(element.type))continue;
          if(!searchWords.test([element.getAttribute("aria-label"),element.title,element.textContent,element instanceof HTMLInputElement?element.value:""].join(" ")))continue;
          if(element.closest("form")&&Array.from(element.closest("form")!.querySelectorAll("input")).some(searchInput))continue;
        }
        const button=document.createElement("button");
        button.type="button";button.className="page-global-launch";button.title=label;
        button.setAttribute("aria-label",label);button.setAttribute("aria-haspopup","dialog");
        button.textContent="◎";
        button.onclick=()=>setRequest({query:input?.value.trim()||""});
        (element.closest("label")||element).insertAdjacentElement("afterend",button);
        launchers.set(element,button);
      }
    }
    attach();
    const observer=new MutationObserver(attach);
    observer.observe(area,{childList:true,subtree:true});
    return ()=>{observer.disconnect();for(const button of launchers.values())button.remove();};
  },[label]);
  useEffect(()=>{if(request&&dialog.current&&!dialog.current.open){dialog.current.showModal();dialog.current.querySelector("input")?.focus();}},[request]);
  return <dialog ref={dialog} className="page-global-dialog" aria-label={label}
    onClose={()=>setRequest(null)} onClick={event=>{if(event.target===dialog.current)dialog.current.close();}}>
    {request&&<section><header><strong>{label}</strong><button type="button" aria-label={t("Close")} onClick={()=>dialog.current?.close()}>×</button></header>
      <CustomerSearch t={t} initialQuery={request.query} autoFocus onSelect={()=>dialog.current?.close()}/></section>}
  </dialog>;
}


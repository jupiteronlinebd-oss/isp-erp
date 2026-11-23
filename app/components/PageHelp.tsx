import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { guideIntro, optionHelp, type HelpKind } from "../lib/page-help";
import { translateText, type UiLanguage } from "../locales";

type Option = { label:string; key:string; kind:HelpKind; required:boolean };
type ScopeType = "page"|"menu"|"form"|"section"|"dialog";
type HelpTarget = {host:HTMLElement;scope:HTMLElement;type:ScopeType;title:string};
type Guide = { title:string; receive:boolean; type:ScopeType; actions:Option[]; fields:Option[]; columns:string[] };
const tidy = (text:string) => text.replace(/\s+/g," ").trim();
const modalSelector = "dialog[open]:not(.page-help-dialog),[role=dialog]:not(.page-help-dialog)";
const visible = (element:HTMLElement) => element.getClientRects().length>0 && getComputedStyle(element).visibility==="visible";

function labelText(element:Element|null|undefined) {
  if(!element)return "";
  const copy=element.cloneNode(true) as Element;
  copy.querySelectorAll("input,select,textarea,option,button,svg,small,.total-badge,.j-nav-icon,[data-page-help]").forEach(child=>child.remove());
  return tidy(copy.textContent||"").replace(/^[^\p{L}\p{N}]+/u,"");
}
function collectGuide(scope:HTMLElement,type:ScopeType,title:string):Guide {
  const actions:Option[]=[], fields:Option[]=[], seen=new Set<string>();
  const controls=scope.querySelectorAll<HTMLElement>("button,summary,a[href],input:not([type=hidden]),select,textarea,[role=tab]");
  for(const el of controls){
    if(el.closest("[data-page-help],[hidden],[inert],[aria-hidden=true]")||(el.matches(":disabled,[aria-disabled=true]")&&!el.hasAttribute("data-help-with-selection")))continue;
    if(type==="menu" && el.closest(".j-subnav")!==scope)continue;
    const menuKey=el.getAttribute("data-menu-key")||"";
    const field=el.matches("input,select,textarea");
    // Table rows contain customer data. Only named row commands belong in a guide.
    if(el.closest("tbody") && !menuKey && !el.matches("button[aria-label^='Approve payment'],button[aria-label^='Reject payment']"))continue;
    if(!visible(el)){
      const collapsed=el.closest("details:not([open])");
      const summary=collapsed?.querySelector<HTMLElement>(":scope > summary");
      if(!summary||!visible(summary)||(!menuKey&&!field))continue;
      if(getComputedStyle(el).display==="none")continue;
    }
    const input=el as HTMLInputElement;
    const previous=el.previousElementSibling;
    const label=field ? (el.getAttribute("aria-label") || labelText(input.labels?.[0]) ||
      (previous?.tagName==="LABEL"?labelText(previous):"") || el.getAttribute("placeholder") || el.getAttribute("name") || "") :
      (el.closest("tbody")&&!menuKey?el.textContent:el.getAttribute("aria-label")||(type==="menu"?labelText(el):el.textContent))||"";
    const name=tidy(label).replace(/^[^\p{L}\p{N}]+/u,"").replace(/\s*\(\d+\)\s*$/,"").trim();
    if(!name||name.length>95||/^\d+$/.test(name)||seen.has((field?"field":"action")+name))continue;
    const kind:HelpKind=el.matches("select")?"select":el.matches("summary")?"summary":field?
      (["date","file","checkbox"].includes(input.type)?input.type as HelpKind:"field"):el.matches("a")?"link":"button";
    const key=[menuKey,el.getAttribute("name"),translateText(name,"en")].filter(Boolean).join(" ");
    seen.add((field?"field":"action")+name);
    (field?fields:actions).push({label:name,kind,key,required:field&&(input.required||el.getAttribute("aria-required")==="true")});
  }
  const columns=[...new Set(Array.from(scope.querySelectorAll<HTMLElement>("thead th")).filter(visible).map(el=>tidy(el.textContent||"")).filter(s=>s.length>0&&s.length<80))];
  return {title,type,receive:!!scope.closest("[data-bill-receive]"),fields,actions,columns};
}

function helpTargets(root:HTMLElement):HelpTarget[]{
  const targets:HelpTarget[]=[];
  const heading=(el:HTMLElement)=>Array.from(el.querySelectorAll<HTMLElement>("h1,h2,h3,[role=heading]")).find(h=>!h.closest("[data-page-help]")&&visible(h));
  const pageHeading=heading(root);
  if(pageHeading)targets.push({host:pageHeading,scope:root,type:"page",title:labelText(pageHeading)});
  const modals=Array.from(root.querySelectorAll<HTMLElement>(modalSelector)).filter(visible);
  for(const scope of modals){
    const h=heading(scope);
    targets.push({scope,host:h||scope,type:"dialog",title:labelText(h)||scope.getAttribute("aria-label")||"Form"});
  }
  for(const scope of root.querySelectorAll<HTMLElement>("form,[data-help-section]")){
    if(!visible(scope)||scope.closest("[data-page-help],[inert],.j-top-search-wrap"))continue;
    // Search, filter and page-size forms are covered by the page guide. Adding
    // another toolbar child shifts their controls, especially on narrow screens.
    // An explicitly marked help section can still opt into its own guide.
    if(scope.matches("form") && (scope.getAttribute("method")||"get").toLowerCase()==="get" && !scope.hasAttribute("data-help-section"))continue;
    if(scope.matches("form")&&(!scope.querySelector("input:not([type=hidden]),select,textarea")||scope.querySelector("[data-help-section]")))continue;
    if(scope.matches("form") && (scope.closest(modalSelector)?.querySelectorAll("form").length===1||(!root.matches(".j-content")&&root.querySelectorAll("form").length===1)))continue;
    const h=heading(scope), type=scope.matches("form")?"form":"section";
    const field=scope.querySelector<HTMLInputElement>("input:not([type=hidden]),select,textarea");
    const title=scope.getAttribute("aria-label")||labelText(h)||labelText(scope.querySelector("legend"))||scope.querySelector("button[type=submit]")?.textContent||
      field?.getAttribute("aria-label")||field?.getAttribute("placeholder")||labelText(field?.labels?.[0])||labelText(pageHeading);
    if(!targets.some(t=>t.host===(h||scope)))targets.push({scope,host:h||scope,type,title:tidy(title||"Form")});
  }
  for(const scope of root.closest(".j-shell")?.querySelectorAll<HTMLElement>(".j-sidebar details[open] > .j-subnav")||[]){
    if(visible(scope))targets.push({scope,host:scope,type:"menu",title:labelText(scope.parentElement?.querySelector("summary")).replace(/⌄/g,"").trim()});
  }
  return targets;
}

function HelpPlacement({host,children}:{host:HTMLElement;children:ReactNode}){
  const [slot]=useState(()=>document.createElement("span"));
  useLayoutEffect(()=>{
    slot.setAttribute("data-page-help","");
    function attach(){if(slot.parentNode!==host)host.appendChild(slot);}
    attach();
    // React replaces plain heading text when the page changes language.
    const observer=new MutationObserver(attach);
    observer.observe(host,{childList:true});
    return ()=>{observer.disconnect();slot.remove();};
  },[host,slot]);
  return createPortal(children,slot);
}

export function PageHelp({path,language}:{path:string;language:UiLanguage}) {
  const anchor=useRef<HTMLSpanElement>(null), trigger=useRef<HTMLButtonElement|null>(null), dialog=useRef<HTMLDialogElement>(null);
  const [targets,setTargets]=useState<HelpTarget[]>([]), [guide,setGuide]=useState<Guide|null>(null);
  const [lang,setLang]=useState<UiLanguage>(language);
  useEffect(()=>{
    const root=anchor.current?.closest<HTMLElement>("[data-help-page]");
    if(!root)return;
    function findHost(){
      if(!root)return;
      const next=helpTargets(root);
      setTargets(old=>old.length===next.length&&next.every((x,i)=>x.host===old[i].host&&x.scope===old[i].scope&&x.title===old[i].title)?old:next);
    }
    findHost();
    let frame=0;
    const observer=new MutationObserver(changes=>{
      if(changes.every(c=>(c.target as Element).closest?.("[data-page-help]")))return;
      if(!frame)frame=requestAnimationFrame(()=>{frame=0;findHost();});
    });
    observer.observe(root,{childList:true,characterData:true,subtree:true,attributes:true,attributeFilter:["hidden","open","aria-hidden"]});
    const nav=root.closest(".j-shell")?.querySelector(".j-sidebar");
    if(nav)observer.observe(nav,{subtree:true,attributes:true,attributeFilter:["open","class"]});
    return ()=>{observer.disconnect();cancelAnimationFrame(frame);};
  },[path,language]);
  useEffect(()=>{if(guide && !dialog.current?.open)dialog.current?.showModal();},[guide]);
  const bn=lang==="bn", idx=bn?1:0;
  function locationKey(target?:HelpTarget) {
    const page=path.split("?")[0].replace(/\/\d+(?=\/|$)/g,"/:id").replace(/\/[0-9a-f]{32,}(?=\/|$)/gi,"/:token");
    if(!target||target.type==="page")return "page:"+page;
    const {scope,type}=target;
    const token=(s:string)=>encodeURIComponent(s).replace(/[!'()*~]/g,c=>"%"+c.charCodeAt(0).toString(16)).slice(0,200);
    if(type==="menu")return "menu:"+token(scope.parentElement?.querySelector("summary")?.getAttribute("data-menu-key") || scope.querySelector("a")?.getAttribute("href") || translateText(target.title,"en"));
    const controls=Array.from(scope.querySelectorAll("[name]"),el=>el.getAttribute("name")).filter(Boolean).join("-");
    const identity=scope.dataset.tone||scope.id||controls||translateText(target.title,"en");
    const siblings=Array.from(scope.parentElement?.children||[]).filter(el=>el.tagName===scope.tagName);
    return type+":"+page+"#"+token(identity)+"-"+siblings.indexOf(scope);
  }
  function button(target?:HelpTarget){
    const caption=language==="bn"?"সহায়তা":"Help";
    return <button data-page-help="" data-help-location={locationKey(target)} data-menu-key="page-help" type="button" className="page-help-button" aria-haspopup="dialog"
      aria-label={target?.title?caption+" · "+target.title:caption} onClick={event=>{
        const scope=target?.scope||anchor.current?.closest<HTMLElement>("[data-help-page]");
        if(!scope)return;
        trigger.current=event.currentTarget;setGuide(collectGuide(scope,target?.type||"page",target?.title||""));setLang(language);
      }}><span aria-hidden="true">?</span>{caption}</button>;
  }
  function section(label:string,rows:Option[]){
    return rows.length>0&&<section><h3>{label}</h3><dl>{rows.map(row=><div key={row.label}><dt>{translateText(row.label,lang)}{row.required&&!row.label.includes("*")?" *":""}</dt><dd>{optionHelp(row.key,row.kind)[idx]}</dd></div>)}</dl></section>;
  }
  return <><span ref={anchor} data-page-help="">{!targets.some(t=>t.type==="page")&&button()}</span>
    {targets.map((target,i)=><HelpPlacement key={i} host={target.host}>{button(target)}</HelpPlacement>)}
    {guide&&<dialog ref={dialog} className="page-help-dialog" data-page-help="" aria-labelledby="page-guide-title" lang={lang}
      onClose={()=>{setGuide(null);trigger.current?.focus();}}
      onClick={event=>{if(event.target===event.currentTarget)dialog.current?.close();}}>
      <article><header><h2 id="page-guide-title">{translateText(guide.title,lang)|| (bn?"এই পেজ":"This page")} · {bn?"সহায়তা":"Help"}</h2>
        <div className="page-help-controls"><button type="button" aria-pressed={!bn} onClick={()=>setLang("en")}>EN</button><button type="button" aria-pressed={bn} onClick={()=>setLang("bn")}>বাংলা</button>
        <button type="button" aria-label={bn?"বন্ধ করুন":"Close"} onClick={()=>dialog.current?.close()}>×</button></div></header>
        <div className="page-help-body"><p>{guide.type==="menu"?(bn?"এই মেনুর অধীনে আপনার জন্য যে পেজগুলো আছে, নিচে সেগুলো দেখুন।":"These are the pages available to you in this menu."):guideIntro(path,guide.receive)[idx]}</p>
        {section(bn?"বোতাম ও মেনু":"Buttons and menus",guide.actions)}
        {section(bn?"ফিল্টার ও ফর্মের ঘর":"Filters and fields",guide.fields)}
        {guide.columns.length>0&&<section><h3>{bn?"তালিকার কলাম":"Table columns"}</h3><p>{guide.columns.map(c=>translateText(c,lang)).join(" · ")}</p></section>}</div>
      </article></dialog>}
  </>;
}

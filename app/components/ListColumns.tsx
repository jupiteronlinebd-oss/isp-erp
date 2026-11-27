import { Children, Fragment, cloneElement, isValidElement, useEffect, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { Link } from "react-router";
import { createPortal } from "react-dom";
import { columnNames,rosterActionIds,type ListLayout,type ListName,type ListItem,type Place } from "../lib/list-layout";
import { useUiLanguage } from "../lib/use-ui-language";
import { BillReceiveButton } from "./BillReceiveButton";
import { ApprovedReceiptLink } from "./BillingStatusAction";
import { ClientNetworkDetails } from "./ClientNetworkDetails";
import { BrandIcon } from "./BrandIcon";
import { CustomerBillsPanel } from "./CustomerBillsPanel";
import { CustomerBillingSettings } from "./CustomerBillingSettings";
import { subscribeCustomerUpdates } from "../lib/customer-updates";
import "../styles/client-roster.css";


// Shared status-only sync for client, billing and monitoring lists. It never
// changes desired Internet state or billing. All-client mode is server-scoped.
type SyncResult={success?:boolean;error?:string;processed?:number;synced?:number;online?:number;offline?:number;unmapped?:number;failed_customers?:number;live_updated?:number;agent_verified?:number;errors?:Array<{router?:string;error?:string}>;next_after_id?:number;upper_id?:number;done?:boolean};
type RosterSyncTarget={kind:"all"|"selected"|"row";id?:number};
type RosterSyncPhase="checking"|"complete"|"partial"|"error";
export function useRosterStatusSync(allowed:boolean,onUpdated:()=>void|Promise<void>){
 const {language}=useUiLanguage();
 const [target,setTarget]=useState<RosterSyncTarget|null>(null);
 const [report,setReport]=useState<{phase:RosterSyncPhase;text:string}|null>(null);
 const current=useRef<AbortController|null>(null);
 useEffect(()=>()=>{current.current?.abort();},[]);
 const bn=language==="bn";
 const run=async(ids?:number[],fromRow=false)=>{
  if(!allowed||current.current||(ids!==undefined&&(!ids.length||ids.length>100)))return;
  const controller=new AbortController();current.current=controller;
  setTarget(ids===undefined?{kind:"all"}:fromRow?{kind:"row",id:ids[0]}:{kind:"selected"});
  setReport({phase:"checking",text:bn?"লাইভ স্ট্যাটাস যাচাই হচ্ছে…":"Checking live status…"});
  let processed=0,synced=0,online=0,offline=0,unmapped=0,failed=0,agentVerified=0,liveUpdated=0,after=0,upper:number|undefined;
  const warnings=new Set<string>();
  const summary=()=> (bn?`যাচাই: ${processed} · নিশ্চিত: ${synced} · অনলাইন: ${online} · অফলাইন: ${offline} · ম্যাপিং নেই: ${unmapped} · যাচাই হয়নি: ${failed} · Agent: ${agentVerified} · Live API: ${liveUpdated}`:`Checked: ${processed} · Verified: ${synced} · Online: ${online} · Offline: ${offline} · Unmapped: ${unmapped} · Unverified: ${failed} · Agent: ${agentVerified} · Live API: ${liveUpdated}`)+([...warnings].length?" · "+[...warnings].slice(0,4).join(" · "):"");
  let failure="";
  try{
   for(;;){
    if(controller.signal.aborted)break;
    const response=await fetch("/api/mikrotik/sync-selected-clients",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify(ids===undefined?{mode:"all",after_id:after,...(upper===undefined?{}:{upper_id:upper})}:{mode:"selected",ids}),signal:controller.signal});
    if(response.redirected||!(response.headers.get("content-type")||"").includes("application/json"))throw new Error(response.redirected||response.status===401?(bn?"সেশন যাচাই করুন, তারপর আবার সিঙ্ক করুন।":"Check your session and retry sync."):(bn?"সিঙ্ক সার্ভার প্রত্যাশিত ফলাফল দেয়নি।":"Sync server returned an unexpected response.")+" (HTTP "+response.status+")");
    let result:SyncResult;try{result=await response.json() as SyncResult;}catch{throw new Error(bn?"সিঙ্ক ফলাফল পড়া যায়নি।":"Could not read the sync response.");}
    const count=(value:unknown)=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0?value:0;
    processed+=count(result.processed);synced+=count(result.synced);online+=count(result.online);offline+=count(result.offline);unmapped+=count(result.unmapped);failed+=count(result.failed_customers);agentVerified+=count(result.agent_verified);liveUpdated+=count(result.live_updated);
    if(Array.isArray(result.errors))for(const item of result.errors)if(item?.error)warnings.add((item.router?item.router+": ":"")+item.error);
    if(!response.ok||!result.success)throw new Error(result.error||"Status sync failed.");
    if(controller.signal.aborted)break;
    setReport({phase:"checking",text:summary()});
    if(ids!==undefined||result.done===true)break;
    if(!Number.isSafeInteger(result.next_after_id)||!Number.isSafeInteger(result.upper_id)||Number(result.next_after_id)<=after||Number(result.next_after_id)>Number(result.upper_id)||(upper!==undefined&&upper!==result.upper_id))throw new Error("Invalid sync progress.");
    after=Number(result.next_after_id);upper=Number(result.upper_id);
   }
  }catch(error){
   failure=error instanceof Error?error.message:(bn?"অনুরোধ ব্যর্থ":"Request failed");
  }finally{
   if(current.current===controller){
    if(!controller.signal.aborted){
     try{await onUpdated();}catch{
      failure=[failure,bn?"লিস্ট আপডেট হয়নি":"The list could not refresh"].filter(Boolean).join(" · ");
     }
    }
    if(current.current===controller){current.current=null;if(!controller.signal.aborted){
     const phase=failure?"error":failed>0||unmapped>0||synced!==processed||warnings.size>0?"partial":"complete";
     setReport({phase,text:summary()+(failure?" · "+failure:"")});
     setTarget(null);
    }}
   }
  }
 };
 return {busy:target!==null,target,report,run,runRow:(id:number)=>run([id],true)};
}
function RosterSyncIcon({spinning}:{spinning:boolean}){
 return <span aria-hidden="true" className="roster-sync-icon" data-spinning={spinning?"true":undefined}>↻</span>;
}
export function RosterRowSync({label,active,disabled,onSync}:{label:string;active:boolean;disabled:boolean;onSync:()=>void}){
 const {language}=useUiLanguage();
 const title=(language==="bn"?"স্ট্যাটাস সিঙ্ক করুন":"Sync client status")+": "+label;
 return <button type="button" className="roster-phone-row-sync" data-menu-key="client-sync-row" aria-label={title} title={title} aria-busy={active||undefined} disabled={disabled||active} onClick={onSync}><RosterSyncIcon spinning={active}/></button>;
}
export function RosterSyncToolbar({allowed,selected,target,report,onAll,onSelected,blocked=false}:{allowed:boolean;selected:number;target:RosterSyncTarget|null;report:{phase:RosterSyncPhase;text:string}|null;onAll:()=>void;onSelected:()=>void;blocked?:boolean}){
 const {language}=useUiLanguage();const bn=language==="bn";
 if(!allowed)return null;
 const heading=report?.phase==="complete"?(bn?"সিঙ্ক সম্পন্ন":"Sync complete"):report?.phase==="partial"?(bn?"সিঙ্ক শেষ, কিছু স্ট্যাটাস যাচাই হয়নি":"Sync finished with unverified results"):report?.phase==="error"?(bn?"সিঙ্ক অসম্পূর্ণ":"Sync incomplete"):"";
 return <section className="roster-sync-toolbar" aria-label={bn?"ক্লায়েন্ট সিঙ্ক":"Client sync"} data-roster-sync-toolbar="">
  <div className="roster-sync-buttons"><button type="button" className="roster-sync-primary" data-menu-key="sync-selected-clients" disabled={!!target||blocked||selected===0} aria-busy={target?.kind==="selected"||undefined} onClick={onSelected}><RosterSyncIcon spinning={target?.kind==="selected"}/> {bn?"নির্বাচিত ক্লায়েন্ট সিঙ্ক":"Sync Selected"} ({selected})</button>
  <button type="button" data-menu-key="sync-all-clients" disabled={!!target||blocked} aria-busy={target?.kind==="all"||undefined} onClick={onAll}><RosterSyncIcon spinning={target?.kind==="all"}/> {bn?"সব ক্লায়েন্ট সিঙ্ক":"Sync All Clients"}</button>
  <span className="roster-sync-scope">{bn?"শুধু সংযোগের স্ট্যাটাস":"Connection status only"}</span></div>
  <p role="status" aria-live="polite" aria-atomic="true" data-phase={report?.phase}>{heading&&<strong>{heading}: </strong>}{report?.text}</p>
 </section>;
}

// Selection belongs to the visible result set, not a previous filter or page.
export function useScopedRosterSelection(scopeKey:string,visibleIds:number[]){
 const [state,setState]=useState<{scope:string;ids:number[]}>({scope:scopeKey,ids:[]});
 const visible=new Set(visibleIds);
 const selected=state.scope===scopeKey?state.ids.filter(id=>visible.has(id)):[];
 const visibleKey=visibleIds.join(",");
 useEffect(()=>{
  setState(previous=>{
   if(previous.scope!==scopeKey)return {scope:scopeKey,ids:[]};
   const ids=previous.ids.filter(id=>visible.has(id));
   return ids.length===previous.ids.length?previous:{scope:scopeKey,ids};
  });
 },[scopeKey,visibleKey]);
 const setSelected=(value:number[]|((previous:number[])=>number[]))=>setState(previous=>{
  const before=previous.scope===scopeKey?previous.ids.filter(id=>visible.has(id)):[];
  const ids=typeof value==="function"?value(before):value;
  return {scope:scopeKey,ids:[...new Set(ids.filter(id=>visible.has(id)))].slice(0,100)};
 });
 return [selected,setSelected] as const;
}

// Private customer photo, opened in an in-page native dialog (no navigation).
export function RosterCustomerPhoto({id,name,hasPhoto,className="roster-avatar",children}:{id:number;name?:string;hasPhoto?:boolean;className?:string;children?:ReactNode}){
 const {language}=useUiLanguage(),bn=language==="bn";
 const dialog=useRef<HTMLDialogElement>(null),trigger=useRef<HTMLButtonElement>(null),photo=useRef<HTMLDivElement>(null);
 const [zoom,setZoom]=useState(100);
 const changeZoom=(step:number)=>setZoom(value=>Math.max(100,Math.min(400,value+step)));
 const [open,setOpen]=useState(false),[unavailable,setUnavailable]=useState(false),[previewFailed,setPreviewFailed]=useState(false);
 const permitted=Boolean(hasPhoto&&Number.isSafeInteger(id)&&id>0),label=bn?"ক্লায়েন্টের ছবি":"Customer photo";
 const fallback=className.includes("roster-avatar")?(String(name||"?").trim().split(/\s+/).slice(0,2).map(word=>Array.from(word)[0]).join("").toUpperCase()||"?"):(Array.from(String(name||"?").trim())[0]||"?");
 useEffect(()=>{setUnavailable(false);setPreviewFailed(false);},[id,hasPhoto]);
 useEffect(()=>{if(open&&dialog.current&&!dialog.current.open)dialog.current.showModal();},[open]);
 useEffect(()=>{
  const target=photo.current;
  if(!open||previewFailed||!target)return;
  const wheel=(event:WheelEvent)=>{
   if(event.ctrlKey||event.metaKey||!event.deltaY)return;
   event.preventDefault();
   const delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?120:1);
   changeZoom(-Math.sign(delta)*Math.min(25,Math.max(1,Math.round(Math.abs(delta)/4))));
  };
  let pinchDistance=0;
  const pinch=(event:TouchEvent)=>{
   const [first,second]=Array.from(event.touches);
   if(!first||!second){pinchDistance=0;return;}
   if(event.cancelable)event.preventDefault();
   const distance=Math.hypot(first.clientX-second.clientX,first.clientY-second.clientY);
   if(pinchDistance>0&&distance>0){
    const ratio=distance/pinchDistance;
    setZoom(value=>Math.max(100,Math.min(400,value*ratio)));
   }
   pinchDistance=distance;
  };
  target.addEventListener("wheel",wheel,{passive:false});
  target.addEventListener("touchstart",pinch,{passive:false});
  target.addEventListener("touchmove",pinch,{passive:false});
  target.addEventListener("touchend",pinch);
  target.addEventListener("touchcancel",pinch);
  return()=>{
   target.removeEventListener("wheel",wheel);
   target.removeEventListener("touchstart",pinch);
   target.removeEventListener("touchmove",pinch);
   target.removeEventListener("touchend",pinch);
   target.removeEventListener("touchcancel",pinch);
  };
 },[open,previewFailed]);
 const close=()=>{dialog.current?.close();setOpen(false);trigger.current?.focus();};
 if(!permitted||unavailable)return <span className={className} data-customer-number={id} aria-hidden="true"><span>{fallback}</span>{children}</span>;
 const src="/api/customer-documents/"+id+"/photo";
 return <><button ref={trigger} type="button" className={className+" roster-photo-trigger"} data-customer-number={id} aria-label={label+": "+(name||id)} aria-haspopup="dialog" title={label} onClick={()=>{setZoom(100);setPreviewFailed(false);setOpen(true);}}>
  <span aria-hidden="true">{fallback}</span><img src={src} loading="lazy" decoding="async" alt="" onError={()=>setUnavailable(true)}/>{children}</button>
  {open&&typeof document!=="undefined"&&createPortal(<dialog ref={dialog} className="roster-photo-dialog" aria-label={label} onClose={()=>{setOpen(false);trigger.current?.focus();}} onClick={event=>{if(event.target===event.currentTarget)close();}}>
   <section>
   {previewFailed?<p role="status">{bn?"ছবি দেখা যাচ্ছে না।":"Photo is unavailable."}</p>:<><div ref={photo} className="roster-photo-stage" tabIndex={0} autoFocus aria-label={label+(name?": "+name:"")} onKeyDown={event=>{if(["+","=","-","0"].includes(event.key)){event.preventDefault();if(event.key==="0")setZoom(100);else changeZoom(event.key==="-"?-25:25);}}}><img className="roster-photo-full" src={src} alt={label+(name?": "+name:"")} style={{transform:`scale(${zoom/100})`}} onError={()=>setPreviewFailed(true)}/></div><div className="roster-photo-controls" role="group" aria-label={bn?"ছবির জুম":"Photo zoom"}><button type="button" aria-label={bn?"ছোট করুন":"Zoom out"} onClick={()=>changeZoom(-25)} disabled={zoom<=100}>−</button><button type="button" aria-label={bn?"জুম রিসেট":"Reset zoom"} onClick={()=>setZoom(100)}>{Math.round(zoom)}%</button><button type="button" aria-label={bn?"বড় করুন":"Zoom in"} onClick={()=>changeZoom(25)} disabled={zoom>=400}>+</button><button type="button" aria-label={bn?"বন্ধ করুন":"Close photo"} onClick={close}>×</button></div></>}</section>
  </dialog>,document.body)}</>;
}

export type ListView=ListLayout & {canManage:boolean};
export type ListCommands=Record<string,ReactElement<any>|undefined|false>;
export type ListGroup={id:string;label:string;columns:number[];secondary?:number[];labels?:number[]};
const paint=(i:ListItem):CSSProperties=>({color:i.text||undefined,background:i.background||undefined});

const phoneRosterColumns:Record<ListName,Record<string,{label:string;group?:string;field?:string}>>={
  clients:{c0:{label:"Code",field:"code"},c1:{label:"PPPoE / IP",field:"pppoe"},c2:{label:"Client",field:"name"},c3:{label:"Mobile"},c4:{label:"Zone / Area"},c8:{label:"Package",group:"package"},c18:{label:"Server",group:"network"},c20:{label:"Live status",group:"presence"},c22:{label:"Billing",group:"status"},c23:{label:"ON / OFF",group:"control"},c24:{label:"Action",group:"actions"}},
  billing:{c0:{label:"Code",field:"code"},c1:{label:"PPPoE / IP",field:"pppoe"},c2:{label:"Client",field:"name"},c3:{label:"Mobile"},c4:{label:"Zone / Area"},c8:{label:"Package",group:"package"},c11:{label:"Invoice Amount"},c17:{label:"Server",group:"network"},c18:{label:"ON / OFF",group:"control"},c19:{label:"Billing / Live",group:"status"}},
};
type PhoneRosterColumn={key:string;label:string;after:string;value?:ReactNode};
const phoneColumnId=(key:string)=>"phone_"+key;
const phoneExtraColumns:Record<ListName,PhoneRosterColumn[]>={
  clients:[{key:"speed",label:"Speed",after:"c8"},{key:"vip",label:"VIP",after:"c11"}],
  billing:[{key:"vip",label:"VIP",after:"c10"},{key:"plan-fee",label:"Monthly Bill",after:"c11"}],
};
export function ListCells({list,view,row,children,phoneRoster=false,phoneColumns=[],phoneOptical,phoneAction,phoneIdentityTools}:{list:ListName;view:ListView;row?:any;children:ReactNode;phoneRoster?:boolean;phoneColumns?:PhoneRosterColumn[];phoneOptical?:ReactNode;phoneAction?:ReactNode;phoneIdentityTools?:ReactNode}) {
  const {t,language}=useUiLanguage(), cells=Children.toArray(children);
  const allowed=view.items.filter(i=>i.place==="column");
  const controls=list==="clients"?["c23","c20","c22","c24"]:["c18","c19"];
  const starts=["c0","c1","c2","c3","c4"];
  const ordered=phoneRoster?[...starts.flatMap(id=>allowed.filter(item=>item.id===id)),
    ...allowed.filter(item=>!starts.includes(item.id)&&!controls.includes(item.id)),
    ...controls.flatMap(id=>allowed.filter(item=>item.id===id))]:allowed;
  const identityFields=phoneRoster?ordered.filter(i=>i.id==="c0"||i.id==="c1"):[];
  const bundles=!phoneRoster?[]:list==="billing"?[
    {id:"ref-contact",label:"Client & Contact",fields:["c2","c3","c4","c5","c7"],labels:[]},
    {id:"ref-package",label:"Package & Expiry",fields:["c8","c9","c6","c10"],labels:[]},
    {id:"ref-billing",label:"Billing Details",fields:["c11","c12","c14","c13","c15","c16"],labels:["c12","c13","c15","c16"]},
    {id:"ref-optical",label:"Server / IP & OLT / ONU",fields:["c17"],labels:[]},
    {id:"ref-control",label:"ON / OFF",fields:["c18"],labels:[]},
    {id:"ref-status",label:"Status & Action",fields:["c19"],labels:[]},
  ]:[
    {id:"ref-contact",label:"Client & Contact",fields:["c2","c3","c4","c5","c7"],labels:[]},
    {id:"ref-package",label:"Package & Expiry",fields:["c8","c11","c6","c9","c21"],labels:[]},
    {id:"ref-billing",label:"Billing Details",fields:["c12","c13","c15","c14","c16","c17"],labels:["c12","c13","c14","c15","c16","c17"]},
    {id:"ref-optical",label:"Server / IP & OLT / ONU",fields:["c18","c10","c19"],labels:[]},
    {id:"ref-control",label:"ON / OFF",fields:["c23"],labels:[]},
    {id:"ref-status",label:"Status & Action",fields:["c22","c20","c24"],labels:[]},
  ];
  const displayOrder=bundles.length?[...identityFields,...bundles.flatMap(g=>g.fields.flatMap(id=>ordered.filter(f=>f.id===id))),...ordered.filter(f=>!identityFields.includes(f)&&!bundles.some(g=>g.fields.includes(f.id)))]:ordered;
  const hasStatus=bundles.some(g=>g.id==="ref-status"&&ordered.some(f=>g.fields.includes(f.id)));
  return <>{displayOrder.map(i=>{
    if(identityFields.includes(i)){
      if(i!==identityFields[0])return null;
      const attrs={"data-phone-field":"code-pppoe","data-roster-list":list,"data-roster-fields":identityFields.map(f=>f.id).join(" ")};
      return row?<td key="phone-code-pppoe" {...attrs}><div className="roster-phone-id-stack">
       {ordered.some(f=>f.id==="c2")&&(phoneIdentityTools?<div className="roster-phone-avatar-tools">
        <RosterCustomerPhoto id={Number(row.id)} name={row.name} hasPhoto={Number(row.roster_has_photo)===1} className="bl-code-avatar"/>
        <div className="roster-phone-avatar-tools-row">{phoneIdentityTools}</div>
       </div>:<RosterCustomerPhoto id={Number(row.id)} name={row.name} hasPhoto={Number(row.roster_has_photo)===1} className="bl-code-avatar"/>)}
       {identityFields.map(f=><div key={f.id} data-list-col={f.id} className={f.id==="c0"?"roster-phone-id-code":"roster-phone-id-ppp"}>{(cells[Number(f.id.slice(1))] as ReactElement<{children:ReactNode}> | undefined)?.props.children}</div>)}
       {list==="billing"&&ordered.some(f=>f.id==="c18")&&<div data-billing-sync-slot="" data-list-col="c18"/>}
      </div></td>:<th key="phone-code-pppoe" scope="col" {...attrs}>{t(i.id!=="c0"?"PPPoE / IP":identityFields.length===1?"Code":"Code & PPPoE")}</th>;
    }
    const bundle=bundles.find(g=>g.fields.includes(i.id));
    if(bundle){
      const members=bundle.fields.flatMap(id=>ordered.filter(field=>field.id===id));
      if(i!==members[0])return null;
      const extras=phoneColumns.filter(x=>members.some(f=>f.id===x.after));
      const attrs={"data-phone-field":bundle.id,"data-roster-list":list,"data-roster-fields":[...members.map(f=>f.id),...extras.map(x=>phoneColumnId(x.key))].join(" ")};
      const optical=bundle.id==="ref-optical"?phoneOptical:null;
      const bundleLabel=list==="billing"&&bundle.id==="ref-optical"&&!optical?"Server & IP":bundle.label;
      const cellAttrs=optical?{...attrs,"data-optical-combined":"true"}:bundle.id==="ref-status"&&phoneAction?{"data-phone-field":bundle.id}:attrs;
      if(!row){
        const links=members.flatMap(f=>{
         const cell=cells[Number(f.id.slice(1))],child=isValidElement(cell)?(cell.props as {children?:unknown}).children:null;
         return isValidElement<any>(child)&&child.props?.to?[cloneElement(child,{key:f.id,"data-list-col":f.id},t(f.label))]:[];
        });
        return <Fragment key={bundle.id}><th {...cellAttrs} scope="col">{links.length?<details className="roster-sort"><summary>{t(bundleLabel)} ↕</summary><nav aria-label={t("Sort")}>{links}</nav></details>:t(bundleLabel)}</th></Fragment>;
      }
      const lines=members.flatMap(f=>{
        const node=cells[Number(f.id.slice(1))];
        if(!isValidElement(node))return [];
        const label=list==="billing"?(f.id==="c11"?"Invoice":f.id==="c16"?"Last Paid":f.label):f.id==="c17"?"Last Paid":f.label;
        return [<div key={f.id} data-list-col={f.id} className="roster-phone-ref-line" style={list==="clients"?paint(f):undefined}>{bundle.labels.includes(f.id)&&<small>{t(label)}: </small>}{(node.props as {children:ReactNode}).children}</div>,
          ...extras.filter(x=>x.after===f.id).map(x=><div key={x.key} data-list-col={phoneColumnId(x.key)} className="roster-phone-ref-line">{x.key!=="vip"&&<small>{t(x.label)}: </small>}<span className="roster-phone-extra-value">{x.value??"—"}</span></div>)];
      });
      return <Fragment key={bundle.id}><td {...cellAttrs}><div className="roster-phone-ref-content">{lines}{optical}{bundle.id==="ref-status"&&phoneAction}</div></td></Fragment>;
    }
    const mobile=phoneRoster?phoneRosterColumns[list][i.id]:undefined;
    const tone={"--list-text":i.text||undefined,"--list-background":i.background||undefined} as CSSProperties;
    const attrs={"data-list-col":i.id,"data-list-ink":i.text||undefined,"data-list-paper":i.background||undefined,
      ...(mobile?.group?{"data-roster-group":mobile.group}:{}),
      ...(mobile?.field?{"data-phone-field":mobile.field}:{}),style:tone};
    if(i.id.startsWith("custom_"))return row?<td {...attrs} key={i.id}>{row.listFields?.[i.id]||"—"}</td>:<th {...attrs} key={i.id}>{i.label}</th>;
    const index=Number(i.id.slice(1)),node=cells[index];
    if(!isValidElement(node))return null;
    const cell=node as ReactElement<{children:ReactNode;style?:CSSProperties}>;
    let content=cell.props.children;
    if(!row && (i.label!==columnNames[list][index]||language==="bn"&&i.labelBn||mobile?.label)){
      const label=language==="bn"&&i.labelBn||t(i.label===columnNames[list][index]&&mobile?.label?mobile.label:i.label);
      content=isValidElement<any>(content)?cloneElement(content,{},label):label;
    }
    const main=cloneElement(cell,{...attrs,key:i.id,style:{...cell.props.style,...tone}},content);
    const extras=phoneRoster?phoneColumns.filter(column=>column.after===i.id):[];
    if(!extras.length)return main;
    return <Fragment key={i.id}>{main}{extras.map(column=>row
      ?<td key={column.key} data-list-col={phoneColumnId(column.key)} data-phone-field={column.key}>{column.value??"—"}</td>
      :<th key={column.key} data-list-col={phoneColumnId(column.key)} data-phone-field={column.key} scope="col">{t(column.label)}</th>)}</Fragment>;
  })}{!hasStatus&&phoneAction&&(row?<td>{phoneAction}</td>:<th scope="col">{t("Action")}</th>)}</>;
}

// Reuse the original field IDs and the server-filtered layout. Grouping changes
// presentation only: denied fields never enter a group, and user visibility,
// custom fields, labels and appearance overrides keep their existing contract.
export function GroupedListCells({list,view,row,children,groups,phoneRoster=false,phoneColumns,phoneOptical,phoneAction,phoneIdentityTools}:{list:ListName;view:ListView;row?:any;children:ReactNode;groups:ListGroup[];phoneRoster?:boolean;phoneColumns?:PhoneRosterColumn[];phoneOptical?:ReactNode;phoneAction?:ReactNode;phoneIdentityTools?:ReactNode}) {
  const {t,language}=useUiLanguage(), cells=Children.toArray(children);
  if(phoneRoster)return <ListCells list={list} view={view} row={row} phoneRoster phoneColumns={phoneColumns} phoneOptical={phoneOptical} phoneAction={phoneAction} phoneIdentityTools={phoneIdentityTools}>{children}</ListCells>;
  const referenceOrder=view.rosterOrder==="reference"||(!view.rosterOrder&&view.revision===0);
  const fields=view.items.filter(i=>i.place==="column");
  const fieldLabel=(item:ListItem)=>language==="bn"&&item.labelBn||t(item.label);
  const renderField=(item:ListItem,label=false)=>{
    const index=Number(item.id.slice(1));
    const node=cells[index];
    const cell=isValidElement(node)?node as ReactElement<{children:ReactNode}>:null;
    if(!cell&&!item.id.startsWith("custom_"))return null;
    return <div key={item.id} className="roster-field" data-list-col={item.id} data-list-ink={item.text||undefined} data-list-paper={item.background||undefined}
      style={{"--list-text":item.text||undefined,"--list-background":item.background||undefined} as CSSProperties}>
      {label&&<span className="roster-field-label">{fieldLabel(item)}</span>}
      <div className="roster-field-value">{item.id.startsWith("custom_")?row?.listFields?.[item.id]||"—":cell?.props.children}</div>
    </div>;
  };
  const custom=fields.filter(item=>item.id.startsWith("custom_"));
  const allGroups=[...groups,...(custom.length?[{id:"custom",label:t("More details"),columns:[],secondary:[]}]:[])];
  if(!referenceOrder)allGroups.sort((a,b)=>{
    const position=(group:ListGroup)=>fields.findIndex(item=>group.id==="custom"?item.id.startsWith("custom_"):[...group.columns,...group.secondary||[]].includes(Number(item.id.slice(1))));
    const first=position(a),second=position(b);return (first<0?Infinity:first)-(second<0?Infinity:second);
  });
  return <>{allGroups.map(group=>{
    const ordered=(indices:number[])=>!referenceOrder?fields.filter(item=>indices.includes(Number(item.id.slice(1)))):indices.map(index=>fields.find(item=>item.id==="c"+index)).filter((item):item is ListItem=>Boolean(item));
    const primary=group.id==="custom"?custom:ordered(group.columns);
    const secondary=ordered(group.secondary||[]);
    if(!primary.length&&!secondary.length)return null;
    // Include only this group's permitted source fields, not nested copies used
    // by presence/optical badges. Headers and rows share the same visibility map.
    const groupAttrs={"data-roster-list":list,"data-roster-fields":[...primary,...secondary].map(item=>item.id).join(" "),"data-roster-order":referenceOrder?"default":"custom"};
    if(!row){
      const links=[...primary,...secondary].map(item=>({item,node:cells[Number(item.id.slice(1))]})).filter(({node})=>isValidElement(node)&&isValidElement((node as ReactElement<any>).props.children)&&(node as ReactElement<any>).props.children.props?.to);
      return <th {...groupAttrs} key={group.id} className="roster-group" data-roster-group={group.id} scope="col">
        {links.length?<details className="roster-sort"><summary>{t(group.label)} <span aria-hidden="true">↕</span></summary><nav aria-label={t("Sort")}>{links.map(({item,node})=>cloneElement((node as ReactElement<any>).props.children,{key:item.id,"data-list-col":item.id},fieldLabel(item)))}</nav></details>:t(group.label)}
      </th>;
    }
    return <td {...groupAttrs} key={group.id} className="roster-group" data-roster-group={group.id} data-roster-label={t(group.label)}>
      <div className="roster-group-content">{primary.map(item=>renderField(item,group.labels?.includes(Number(item.id.slice(1)))))}
        {secondary.length>0&&<details className="roster-extra"><summary>{t("Details")}</summary><div>{secondary.map(item=>renderField(item,true))}</div></details>}
      </div>
    </td>;
  })}</>;
}

const billingOpticalDisplayFields=[{id:"phone_olt",label:"OLT"},{id:"phone_vlan",label:"VLAN"},{id:"phone_pon",label:"PON Port / ONU"},{id:"phone_power",label:"Power"}];
export function ListColumns({list,view,phoneRoster=false,billingOptical=false}:{list:ListName;view:ListView;phoneRoster?:boolean;billingOptical?:boolean}) {
  const {t}=useUiLanguage();
  const legacyKey="jupiter-list-columns:v4:"+list+":"+view.revision;
  const key=legacyKey+(phoneRoster?":phone":"");
  const directPhoneFields=list==="clients"?["c17"]:["c9","c16"];
  const allowed=view.items.filter(i=>i.place==="column");
  const fields:Array<Pick<ListItem,"id"|"label"|"showByDefault">>=phoneRoster?[
    ...allowed.map(item=>({...item,label:item.label===columnNames[list][Number(item.id.slice(1))]?
      phoneRosterColumns[list][item.id]?.label??item.label:item.label})),
    ...phoneExtraColumns[list].filter(column=>allowed.some(item=>item.id===column.after))
      .map(column=>({id:phoneColumnId(column.key),label:column.label,showByDefault:true})),
    ...(list==="billing"&&billingOptical&&allowed.some(item=>item.id==="c17")?billingOpticalDisplayFields:[])
  ]:allowed;
  const base=fields.filter(i=>i.showByDefault===false&&(!phoneRoster||!directPhoneFields.includes(i.id))).map(i=>i.id);
  const [hidden,setHidden]=useState(base);
  useEffect(()=>{try{const value:unknown=JSON.parse(localStorage.getItem(key)||(phoneRoster?localStorage.getItem(legacyKey):null)||"null");setHidden(Array.isArray(value)?value.filter(v=>typeof v==="string"):base);}catch{setHidden(base);}},[key,legacyKey,phoneRoster]);
  function update(next:string[]){setHidden(next);try{localStorage.setItem(key,JSON.stringify(next));}catch{}}
  const hiddenFields=fields.filter(i=>hidden.includes(i.id));
  const hiddenSelector=hiddenFields.map(i=>`[data-list-col="${i.id}"]`).join(",");
  const visibleGroups=fields.filter(i=>!hidden.includes(i.id)).map(i=>`[data-roster-fields~="${i.id}"]`).join(",");
  const groupScope=`.client-roster-table [data-roster-list="${list}"][data-roster-fields]`;
  const visibilityCss=[
    hiddenFields.map(i=>`[data-list-col="${i.id}"]{display:none!important}`).join("\n"),
    list==="billing"&&billingOptical&&billingOpticalDisplayFields.every(field=>hidden.includes(field.id))?'.client-roster-table [data-optical-details]{display:none!important}':"",
    hiddenFields.map(i=>`.client-remote-username[data-remote-columns~="${i.id}"]>.client-remote-fallback{display:inline!important}`).join("\n"),
    hiddenSelector?`.client-roster-table .roster-extra:not(:has(.roster-field:not(:is(${hiddenSelector})))){display:none}`:"",
    `${groupScope}${visibleGroups?`:not(:is(${visibleGroups}))`:""}{display:none!important}`,
  ].filter(Boolean).join("\n");
  return <RosterColumnsMenu menuKey={list+"-columns"} fields={fields} hidden={hidden}
    onToggleField={(id,visible)=>update(visible?hidden.filter(key=>key!==id):[...hidden,id])}
    onReset={()=>update(base)} rules={visibilityCss}/>;
}

export function RosterColumnsMenu({menuKey,fields,hidden,onToggleField,onReset,rules,className="",a11yLabel}:{
 menuKey:string;fields:ReadonlyArray<{id:string;label:string}>;hidden:readonly string[];
 onToggleField:(id:string,visible:boolean)=>void;onReset:()=>void;rules?:string;className?:string;a11yLabel?:string;
}){
 const {t}=useUiLanguage();
  const visibilityMenu=useRef<HTMLDetailsElement>(null);
  const closeVisibility=()=>{
   const menu=visibilityMenu.current;if(!menu)return;menu.open=false;menu.querySelector("summary")?.focus({preventScroll:true});
  };
  useEffect(()=>{
   const dismiss=(event:Event)=>{
    const menu=visibilityMenu.current;
    if(menu?.open&&!event.composedPath().includes(menu))menu.open=false;
   };
   const types=["pointerdown","touchstart","click","focusin"];
   for(const type of types)document.addEventListener(type,dismiss,{capture:true,passive:true});
   return()=>{for(const type of types)document.removeEventListener(type,dismiss,true);};
  },[]);
 return <details ref={visibilityMenu} className={`list-menu list-columns roster-columns-menu ${className}`.trim()}
   onKeyDown={event=>{if(event.key==="Escape"&&visibilityMenu.current?.open){event.preventDefault();event.stopPropagation();closeVisibility();}}}>
  <summary data-menu-key={menuKey} aria-label={a11yLabel}>{t("Column Visibility")}</summary>
  <div className="list-column-options">
   {fields.map(i=><label key={i.id}><input type="checkbox" checked={!hidden.includes(i.id)} onChange={event=>onToggleField(i.id,event.currentTarget.checked)}/>{t(i.label)}</label>)}
   <button type="button" onClick={()=>{onReset();closeVisibility();}}>{t("Reset")}</button>
   <button type="button" onClick={closeVisibility}>{t("Done")}</button>
  </div>
  {rules&&<style>{rules}</style>}
 </details>;
}

type ListActionDisclosureProps={
  summary:ReactNode;
  summaryProps?:ComponentPropsWithoutRef<"summary">;
  className?:string;
  panelClassName?:string;
  onToggle?:(open:boolean)=>void;
  children:ReactNode;
};

/** Portalled dialogs close their native menu; return to its visible summary. */
export function restoreDisclosureFocus(target:HTMLElement|null){
  const owner=target?.closest("details"),visible=owner&&!owner.open?owner.querySelector("summary"):target;
  if(visible instanceof HTMLElement&&visible.isConnected)visible.focus();
}

/** One native disclosure for Action and Paid menus; opening never executes an action. */
export function ListActionDisclosure({summary,summaryProps,className="list-row-actions",panelClassName="",onToggle,children}:ListActionDisclosureProps){
  const root=useRef<HTMLDetailsElement>(null),trigger=useRef<HTMLElement>(null),panel=useRef<HTMLElement>(null);
  const [open,setOpen]=useState(false);
  function position(){
    const anchor=trigger.current,menu=panel.current;
    if(!root.current?.open||!anchor||!menu)return;
    const bounds=anchor.getBoundingClientRect(),viewport=window.visualViewport,gap=6;
    // Fixed coordinates and DOMRects use the layout viewport. Pinch zoom
    // exposes a smaller, potentially panned region within that viewport.
    const x=viewport?.offsetLeft??0,y=viewport?.offsetTop??0;
    const viewWidth=viewport?.width??window.innerWidth,viewHeight=viewport?.height??window.innerHeight;
    const gutter=Math.min(12,viewWidth/4,viewHeight/4);
    const leftEdge=x+gutter,rightEdge=x+viewWidth-gutter;
    const topEdge=y+gutter,bottomEdge=y+viewHeight-gutter;
    const width=Math.max(1,Math.min(240,rightEdge-leftEdge));
    const visible=bounds.width>0&&bounds.height>0&&bounds.right>x&&bounds.left<x+viewWidth&&bounds.bottom>y&&bounds.top<y+viewHeight;
    menu.style.setProperty("--roster-menu-width",`${width}px`);
    menu.toggleAttribute("data-anchor-outside",!visible);
    if(!visible)return;
    const wanted=Math.min(menu.scrollHeight+2,440,bottomEdge-topEdge);
    const below=Math.max(0,bottomEdge-bounds.bottom-gap),above=Math.max(0,bounds.top-gap-topEdge);
    // Prefer the row immediately below the trigger when there is room to
    // show one whole action. Overflow scrolls internally rather than flipping
    // the whole list over the trigger merely because not every item fits.
    const row=className.split(/\s+/).includes("list-row-actions");
    const minimum=Math.min(wanted,row?58:wanted);
    const upwards=below<minimum&&above>below;
    const height=Math.max(0,Math.min(wanted,upwards?above:below));
    const top=upwards?bounds.top-gap-height:bounds.bottom+gap;
    const left=Math.max(leftEdge,Math.min(bounds.right-width,rightEdge-width));
    menu.toggleAttribute("data-anchor-outside",height<1);
    menu.dataset.placement=upwards?"above":"below";
    menu.style.setProperty("--roster-menu-left",`${left}px`);
    menu.style.setProperty("--roster-menu-top",`${top}px`);
    menu.style.setProperty("--roster-menu-height",`${height}px`);
  }
  function close(restoreFocus=false){if(root.current)root.current.open=false;if(restoreFocus)trigger.current?.focus({preventScroll:true});}
  useEffect(()=>{
    if(!open)return;
    const outside=(event:PointerEvent)=>{if(event.target instanceof Node&&!root.current?.contains(event.target))close();};
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=="Escape"||event.target instanceof Element&&event.target.closest("dialog[open]"))return;
      event.stopPropagation();close(true);
    };
    document.addEventListener("pointerdown",outside);document.addEventListener("keydown",escape);
    const viewport=window.visualViewport;
    let frame=0;
    const refresh=(event?:Event)=>{
      if(event?.target instanceof Node&&panel.current?.contains(event.target))return;
      if(!frame)frame=requestAnimationFrame(()=>{frame=0;position();});
    };
    window.addEventListener("resize",refresh);document.addEventListener("scroll",refresh,true);
    viewport?.addEventListener("resize",refresh);viewport?.addEventListener("scroll",refresh);
    return()=>{
      if(frame)cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown",outside);document.removeEventListener("keydown",escape);
      window.removeEventListener("resize",refresh);document.removeEventListener("scroll",refresh,true);
      viewport?.removeEventListener("resize",refresh);viewport?.removeEventListener("scroll",refresh);
    };
  },[open]);
  useEffect(()=>{if(open)position();},[open,children]);
  return <details className={className} ref={root} onToggle={()=>{const next=Boolean(root.current?.open);setOpen(next);if(next)position();onToggle?.(next);}}
    onBlur={event=>{if(event.relatedTarget instanceof Node&&!event.currentTarget.contains(event.relatedTarget))close();}}>
    <summary {...summaryProps} ref={trigger}>{summary}</summary>
    <nav className={`roster-menu-panel ${panelClassName}`.trim()} ref={panel}>{children}</nav>
  </details>;
}

function actionFace(item:ListItem, label:string) {
  if (!item.display || item.display==="text") return label;
  return <><span className={item.image?"list-action-image":"list-action-symbol"} data-action-icon={item.id} aria-hidden="true">{item.image?null:item.symbol||"◆"}</span>
    <span className={item.display==="icon"?"list-action-caption":undefined}>{label}</span></>;
}

function rowActionFace(item:ListItem,label:string){
  if(item.image||(item.symbol&&item.symbol!=="◆"))return actionFace(item,label);
  const paths:Record<string,ReactNode>={
    profile:<><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></>,
    "extend-date":<><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18m-9 3v4m-2-2h4"/></>,
    history:<><path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 8h6m-6 4h6"/></>,
    edit:<><path d="m15 4 5 5M4 20l1-6L16 3a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L10 19l-6 1Z"/></>,
    message:<><path d="M4 4h16v12H9l-5 4V4Z"/><path d="M8 8h8m-8 4h5"/></>,
    "package-scheduler":<><path d="m12 2 9 5v10l-9 5-9-5V7l9-5Zm-9 5 9 5 9-5M12 12v10"/><path d="m8 4 9 5"/></>,
    "status-scheduler":<><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 3"/></>,
    laser:<><path d="M2 12h5l3-8 4 16 3-8h5"/></>,
  };
  const path=paths[item.id];
  return path?<span className="roster-action-face"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{path}</svg><span>{label}</span></span>:label;
}

function CustomerProfileBody({customerId}:{customerId:number}){
  const {t}=useUiLanguage(),[data,setData]=useState<Record<string,any>|null>(null),[error,setError]=useState(false);
  const [tab,setTab]=useState<"details"|"invoices">("details"),[revision,setRevision]=useState(0);
  useEffect(()=>{const controller=new AbortController();setError(false);
    void fetch(`/api/customers?view=profile&customer_id=${customerId}`,{credentials:"same-origin",cache:"no-store",signal:controller.signal})
      .then(async response=>{const result=await response.json();if(!response.ok||!result.success||result.customer_id!==customerId)throw Error();setData({...result.customer,can_view_bills:result.canViewBilling===true});})
      .catch(()=>{if(!controller.signal.aborted)setError(true);});return()=>controller.abort();
  },[customerId,revision]);
  useEffect(()=>subscribeCustomerUpdates(update=>{if(update.customerId===customerId)setRevision(value=>value+1);}),[customerId]);
  if(error&&!data)return <p role="alert">{t("Customer details unavailable. Open the full profile or try again.")}</p>;
  if(!data)return <p role="status">{t("Loading…")}</p>;
  const fields:[[string,string],...[string,string][]]=[["name","Customer Name"],["client_code","Customer Code"],["username","PPPoE ID"],["phone","Mobile Number"],["address","Registered Address"],["package_name","Package"],["speed_mbps","Speed"],["monthly_bill","Monthly Bill"],["expire_date","Expire Date"],["billing_status","Billing Status"]];
  return <><nav className="roster-profile-tabs" aria-label={t("Client Profile")}><button type="button" aria-current={tab==="details"?"page":undefined} onClick={()=>setTab("details")}>{t("Service Information")}</button>{data.can_view_bills&&<button type="button" data-menu-key="profile-generated-bills-tab" aria-current={tab==="invoices"?"page":undefined} onClick={()=>setTab("invoices")}>{t("Generated Bills")}</button>}</nav>
    {tab==="invoices"&&data.can_view_bills?<CustomerBillsPanel customerId={customerId} compact/>:<dl className="roster-profile-fields">{fields.filter(([key])=>data[key]!==undefined).map(([key,label])=><div key={key}><dt>{t(label)}</dt><dd>{data[key]===null||data[key]===""?"—":key==="monthly_bill"?"৳"+Number(data[key]).toLocaleString("en-BD"):String(data[key])}</dd></div>)}</dl>}</>;
}

function CustomerMessageBody({customerId}:{customerId:number}){
  const {t,language}=useUiLanguage(),bn=language==="bn";
  const [data,setData]=useState<{customer_id:number;name?:string;client_code?:string;phone:string|null;can_send:boolean;gateway_ready:boolean}|null>(null);
  const [message,setMessage]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[status,setStatus]=useState("");
  const requestId=useRef(crypto.randomUUID()),lock=useRef(false),mounted=useRef(true);
  useEffect(()=>{const controller=new AbortController();mounted.current=true;
    void fetch(`/api/sms-send?customer_id=${customerId}`,{credentials:"same-origin",cache:"no-store",signal:controller.signal}).then(async response=>{
      const result=await response.json();if(!response.ok||!result.success||result.customer_id!==customerId)throw Error(result.error||"Customer unavailable.");setData(result);
    }).catch(error=>{if(!controller.signal.aborted)setError(error.message||"Customer unavailable.");});return()=>{mounted.current=false;controller.abort();};
  },[customerId]);
  async function send(){
    if(lock.current||status||!data?.can_send||!data.gateway_ready||!data.phone||!message.trim())return;
    lock.current=true;setBusy(true);setError("");
    try{const response=await fetch("/api/sms-send",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({customer_id:customerId,message:message.trim(),request_id:requestId.current})});
      const result=await response.json();if(!mounted.current)return;
      if(response.ok&&result.success&&result.customer_id===customerId){setStatus("accepted");}
      else{setError(result.error||"Message could not be submitted.");if(response.status>=500||result.status)setStatus(result.status||"unknown");}
    }catch{if(mounted.current){setStatus("unknown");setError("Delivery could not be confirmed. Check the gateway before sending again.");}}
    finally{lock.current=false;if(mounted.current)setBusy(false);}
  }
  return <div className="roster-message-compose">
    {!data&&!error&&<p role="status">{t("Loading…")}</p>}
    {data&&<><p><strong>{data.name||data.client_code}</strong><span>{data.phone?"+"+data.phone:t("Valid mobile number unavailable")}</span></p>
      <label>{t("Message")}<textarea rows={5} maxLength={640} value={message} disabled={busy||Boolean(status)} onChange={event=>setMessage(event.target.value)} placeholder={bn?"গ্রাহকের জন্য বার্তা লিখুন…":"Write a message for this client…"}/></label>
      <small>{message.length}/640</small>
      {data.phone&&<div className="roster-message-links"><a data-menu-key="client-message-whatsapp" href={`https://wa.me/${data.phone}?text=${encodeURIComponent(message)}`} target="_blank" rel="noopener noreferrer"><BrandIcon brand="whatsapp"/> WhatsApp</a>
        <a data-menu-key="client-message-sms-app" href={`sms:+${data.phone}?body=${encodeURIComponent(message)}`}>{t("Open SMS app")}</a></div>}
      {data.can_send&&data.gateway_ready?<button type="button" className="roster-primary" data-menu-key="client-message-send" disabled={busy||Boolean(status)||!data.phone||!message.trim()} onClick={()=>void send()}>{t(busy?"Sending…":"Send SMS")}</button>
        :<small>{t(!data.can_send?"Invoice notification permission is required to send through the SMS gateway.":"SMS gateway is not configured. WhatsApp and your SMS app remain available.")}</small>}
    </>}
    {status==="accepted"&&<p role="status">{t("Message submitted to the SMS gateway.")}</p>}
    {error&&<p role="alert">{t(error)}</p>}
  </div>;
}

function CustomerRowDialogAction({kind,customerId,customerName,href,label,face,style,menuKey}:{kind:"profile"|"message"|"history";customerId:number;customerName:string;href:string;label:string;face:ReactNode;style:CSSProperties;menuKey:string}){
  const {t}=useUiLanguage();const [open,setOpen]=useState(false);const dialog=useRef<HTMLDialogElement>(null),trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{if(!open)return;const previous=document.activeElement as HTMLElement|null;dialog.current?.showModal();return()=>restoreDisclosureFocus(previous);},[open]);
  useEffect(()=>setOpen(false),[customerId]);
  return <><button ref={trigger} type="button" data-menu-key={menuKey} data-roster-action={kind} style={style} onClick={()=>setOpen(true)}>{face}</button>{open&&createPortal(<dialog ref={dialog} data-roster-dialog={kind} className={kind==="profile"?"client-profile-drawer":"roster-action-dialog"} aria-label={label} onCancel={()=>setOpen(false)} onClose={()=>setOpen(false)}>
    <header><div><strong>{label}</strong><small>{customerName}</small></div><button type="button" aria-label={t("Close")} onClick={()=>setOpen(false)}>×</button></header>
    <section className="roster-action-body">{kind==="profile"?<CustomerProfileBody customerId={customerId}/>:kind==="message"?<CustomerMessageBody customerId={customerId}/>:<><ApprovedReceiptLink customerId={customerId}/><p>{t("Only approved payments have printable receipts.")}</p></>}</section>
    {kind!=="message"&&<footer><Link to={href}>{t(kind==="history"?"Payment History":"Open full page")} ↗</Link></footer>}
  </dialog>,trigger.current?.closest(".j-shell")||document.body)}</>;
}
export function ListActions({list,view,commands,selected=0,row,mode,compact=false,exclude=[],receiveAllowed=false,receivePeriod,returnTo}:{list:ListName;view:ListView;commands:ListCommands;selected?:number;row?:any;mode:"page"|"row";compact?:boolean;exclude?:string[];receiveAllowed?:boolean;receivePeriod?:string;returnTo?:"clients"|"billing"|"monitoring"}) {
  const {t,language}=useUiLanguage();
  const referenceRow=view.rosterActionsVersion===1||view.rosterOrder==="reference"||view.revision===0;
  function render(i:ListItem):ReactNode {
    if(i.id==="receive" && row){
      const paid=row.list_payment_status==="paid";
      const defaultLabel=t(paid?"Paid":row.list_payment_status==="partial"?"Partially paid":row.list_payment_status==="unpaid"?"Unpaid":"Receive Bill");
      return <BillReceiveButton key={i.id} id={Number(row.id)} paid={paid} allowed={receiveAllowed} period={receivePeriod} customerName={row.name} customerCode={row.client_code} phone={row.mobile_number||row.phone} label={i.label==="Receive Bill"?defaultLabel:t(i.label)} face={actionFace(i,i.label==="Receive Bill"?defaultLabel:t(i.label))} style={paint(i)}/>;
    }
    if(i.href){
      let href=i.href.replaceAll("{id}",encodeURIComponent(String(row?.id||row?.customer_id||""))).replaceAll("{code}",encodeURIComponent(row?.client_code||row?.username||""));
      if(mode==="row"&&["package-scheduler","status-scheduler"].includes(i.id))href+="&from="+(returnTo||list);
      if(mode==="row"&&i.id==="extend-date"&&returnTo==="monitoring")href=href.replace(/from=(?:clients|billing)/,"from=monitoring");
      const defaultLabels:Record<string,string>={"Extend Date":"Extend Expire Date","Received Bill History":"Money Receipt","Edit":"Edit Client"};
      const label=t(mode==="row"&&referenceRow?defaultLabels[i.label]||i.label:i.label);
      const face=mode==="row"&&referenceRow?rowActionFace(i,label):actionFace(i,label);
      if(mode==="row"&&i.id==="extend-date")return <CustomerBillingSettings key={i.id} customerId={Number(row?.id||row?.customer_id)} customerName={row?.name||row?.client_code||""} allowed variant="menu" from={returnTo||list} label={label} focusField="expiry" triggerProps={{"data-roster-action":"extend-date","data-menu-key":list+"-extend-date",style:paint(i)}}>{face}</CustomerBillingSettings>;
      if(mode==="row"&&["profile","message","history"].includes(i.id))return <CustomerRowDialogAction key={i.id} kind={i.id as "profile"|"message"|"history"} customerId={Number(row?.id||row?.customer_id)} customerName={row?.name||row?.client_code||""} menuKey={list+"-"+i.id} href={href} label={label} face={face} style={paint(i)}/>;
      if(mode==="row"&&i.id==="laser")return <ClientNetworkDetails key={i.id} customerId={Number(row?.id||row?.customer_id)} allowed label={face} modal triggerProps={{"data-roster-action":"laser","data-menu-key":list+"-laser",style:paint(i)}}/>;
      return <Link key={i.id} data-menu-key={list+"-"+i.id} data-roster-action={mode==="row"?i.id:undefined} style={paint(i)} title={i.display==="icon"?label:undefined} to={href}>{face}</Link>;
    }
    const control=commands[i.id];
    if(!control)return null;
    if(i.id==="status" && i.display && i.display!=="text") {
      const face=actionFace(i,t(i.label));
      return control.type==="button"
        ? cloneElement(control,{key:i.id,title:t(i.label),style:{...control.props.style,...paint(i)}},face)
        : cloneElement(control,{key:i.id,face,title:t(i.label),style:paint(i)});
    }
    if(i.id==="status")return <span key={i.id} style={paint(i)}>{i.label!=="Customer Status"&&t(i.label)} {control}</span>;
    return cloneElement(control,{key:i.id,"data-menu-key":list+"-"+i.id,style:{...control.props.style,...paint(i)}},actionFace(i,t(i.label)));
  }
  const at=(place:Place)=>view.items.filter(i=>i.place===place&&!exclude.includes(i.id)).map(render).filter(Boolean);
  const menu=(items:ReactNode[],label:string,perRow=false)=>items.length>0&&(perRow
    ?<ListActionDisclosure summary={label} summaryProps={{"data-menu-key":list+"-row-actions"} as ComponentPropsWithoutRef<"summary">}>{items}</ListActionDisclosure>
    :<details className="list-menu"><summary data-menu-key={list+"-tools"}>{label}</summary><nav className="list-menu-items">{items}</nav></details>);
  if(mode==="row"){
    if(referenceRow){
      const order:readonly string[]=rosterActionIds;
      const items=view.items.filter(item=>["row","row-button"].includes(item.place)&&item.id!=="receive"&&!exclude.includes(item.id)).sort((a,b)=>{
        const priority=(id:string)=>{const index=order.indexOf(id);return index<0?order.length:index;};
        return priority(a.id)-priority(b.id);
      }).map(render).filter(Boolean);
      return <div className="list-row-tools">{menu(items,t("Action"),true)}</div>;
    }
    return <div className="list-row-tools">{at("row-button")}{menu(at("row"),t("Action"),true)}</div>;
  }
  const referenceToolbar=compact&&list==="clients";
  const available=(id:string)=>view.items.find(item=>item.id===id&&!exclude.includes(id));
  const create=available("new"),importAction=available("import");
  const exports=[available("excel"),available("csv")].filter((item):item is ListItem=>Boolean(item)).map(render).filter(Boolean);
  const defaultMore=view.items.filter(item=>["toolbar","menu"].includes(item.place)&&!["new","import","excel","csv"].includes(item.id)&&!exclude.includes(item.id)).map(render).filter(Boolean);
  const customization=view.canManage?<><Link data-menu-key={list+"-settings"} to={"/settings/list-layout/"+list}>{t("Customize list")}</Link><Link data-menu-key={list+"-action-settings"} to={"/settings/list-layout/"+list+"?tab=row-actions"}>{t("Customize actions")}</Link></>:null;
  return <div className="list-tools" role="toolbar" aria-label={t(list==="billing"?"Billing list actions":"Client list actions")}>
    <style>{view.items.filter(i=>i.image&&i.display!=="text").map(i=>
      '[data-action-icon="'+i.id+'"]{background-image:url("'+i.image+'")}').join("\n")}</style>
    {referenceToolbar?<>
      {create&&render({...create,label:create.label==="Add Customer"?"Add Client":create.label})}
      {importAction&&render({...importAction,label:importAction.label==="Bulk Import Preview"?"Import":importAction.label})}
      {exports.length>0&&<ListActionDisclosure className="list-menu roster-page-export" summary={t("Export")} summaryProps={{"data-menu-key":"clients-export"} as ComponentPropsWithoutRef<"summary">}>{exports}</ListActionDisclosure>}
      {(defaultMore.length>0||customization)&&<ListActionDisclosure className="list-menu roster-page-more" summary="⋯" summaryProps={{"data-menu-key":"clients-tools","aria-label":t("Tools"),title:t("Tools")} as ComponentPropsWithoutRef<"summary">}>{defaultMore}{customization}</ListActionDisclosure>}
    </>:<>{at("toolbar")}{menu(at("menu"),t("Tools"))}</>}
    {selected>0&&menu(at("selected"),t("Selected clients")+" ("+selected+")")}
    {!referenceToolbar&&view.canManage&&(compact?<details className="list-menu roster-customize"><summary data-menu-key={list+"-customize"} aria-label={t("Customize list")}>⚙</summary><nav className="list-menu-items">{customization}</nav></details>:<><Link data-menu-key={list+"-settings"} className="list-config-link" to={"/settings/list-layout/"+list}>⚙ {t("Customize list")}</Link><Link data-menu-key={list+"-action-settings"} to={"/settings/list-layout/"+list+"?tab=row-actions"}>{language==="bn"?"Action মেনু সাজান":"Customize actions"}</Link></>)}
  </div>;
}

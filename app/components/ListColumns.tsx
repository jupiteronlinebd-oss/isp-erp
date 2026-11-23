import { Children, cloneElement, isValidElement, useEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { Link } from "react-router";
import { columnNames,type ListLayout,type ListName,type ListItem,type Place } from "../lib/list-layout";
import { useUiLanguage } from "../lib/use-ui-language";
import { BillReceiveButton } from "./BillReceiveButton";
import "../styles/client-roster.css";

export type ListView=ListLayout & {canManage:boolean};
export type ListCommands=Record<string,ReactElement<any>|undefined|false>;
export type ListGroup={id:string;label:string;columns:number[];secondary?:number[];labels?:number[]};
const paint=(i:ListItem):CSSProperties=>({color:i.text||undefined,background:i.background||undefined});

export function ListCells({list,view,row,children}:{list:ListName;view:ListView;row?:any;children:ReactNode}) {
  const {t,language}=useUiLanguage(), cells=Children.toArray(children);
  return <>{view.items.filter(i=>i.place==="column").map(i=>{
    const tone={"--list-text":i.text||undefined,"--list-background":i.background||undefined} as CSSProperties;
    const attrs={"data-list-col":i.id,"data-list-ink":i.text||undefined,"data-list-paper":i.background||undefined,style:tone};
    if(i.id.startsWith("custom_"))return row?<td {...attrs} key={i.id}>{row.listFields?.[i.id]||"—"}</td>:<th {...attrs} key={i.id}>{i.label}</th>;
    const index=Number(i.id.slice(1)),node=cells[index];
    if(!isValidElement(node))return null;
    const cell=node as ReactElement<{children:ReactNode;style?:CSSProperties}>;
    let content=cell.props.children;
    if(!row && (i.label!==columnNames[list][index]||language==="bn"&&i.labelBn)){
      content=isValidElement<any>(content)?cloneElement(content,{},language==="bn"&&i.labelBn||t(i.label)):language==="bn"&&i.labelBn||t(i.label);
    }
    return cloneElement(cell,{...attrs,key:i.id,style:{...cell.props.style,...tone}},content);
  })}</>;
}

// Reuse the original field IDs and the server-filtered layout. Grouping changes
// presentation only: denied fields never enter a group, and user visibility,
// custom fields, labels and appearance overrides keep their existing contract.
export function GroupedListCells({list,view,row,children,groups}:{list:ListName;view:ListView;row?:any;children:ReactNode;groups:ListGroup[]}) {
  const {t,language}=useUiLanguage(), cells=Children.toArray(children);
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
  if(view.revision>0)allGroups.sort((a,b)=>{
    const position=(group:ListGroup)=>fields.findIndex(item=>group.id==="custom"?item.id.startsWith("custom_"):[...group.columns,...group.secondary||[]].includes(Number(item.id.slice(1))));
    const first=position(a),second=position(b);return (first<0?Infinity:first)-(second<0?Infinity:second);
  });
  return <>{allGroups.map(group=>{
    const ordered=(indices:number[])=>view.revision>0?fields.filter(item=>indices.includes(Number(item.id.slice(1)))):indices.map(index=>fields.find(item=>item.id==="c"+index)).filter((item):item is ListItem=>Boolean(item));
    const primary=group.id==="custom"?custom:ordered(group.columns);
    const secondary=ordered(group.secondary||[]);
    if(!primary.length&&!secondary.length)return null;
    if(!row){
      const links=[...primary,...secondary].map(item=>({item,node:cells[Number(item.id.slice(1))]})).filter(({node})=>isValidElement(node)&&isValidElement((node as ReactElement<any>).props.children)&&(node as ReactElement<any>).props.children.props?.to);
      return <th key={group.id} className="roster-group" data-roster-group={group.id} scope="col">
        {links.length?<details className="roster-sort"><summary>{t(group.label)} <span aria-hidden="true">↕</span></summary><nav aria-label={t("Sort")}>{links.map(({item,node})=>cloneElement((node as ReactElement<any>).props.children,{key:item.id},fieldLabel(item)))}</nav></details>:t(group.label)}
      </th>;
    }
    return <td key={group.id} className="roster-group" data-roster-group={group.id} data-roster-label={t(group.label)}>
      <div className="roster-group-content">{primary.map(item=>renderField(item,group.labels?.includes(Number(item.id.slice(1)))))}</div>
      {secondary.length>0&&<details className="roster-extra"><summary>{t("Details")}</summary><div>{secondary.map(item=>renderField(item,true))}</div></details>}
    </td>;
  })}</>;
}

export function ListColumns({list,view}:{list:ListName;view:ListView}) {
  const {t}=useUiLanguage();
  const key="jupiter-list-columns:"+list+":"+view.revision;
  const base=view.items.filter(i=>i.place==="column"&&i.showByDefault===false).map(i=>i.id);
  const [hidden,setHidden]=useState(base);
  useEffect(()=>{try{const value:unknown=JSON.parse(localStorage.getItem(key)||"null");setHidden(Array.isArray(value)?value.filter(v=>typeof v==="string"):base);}catch{setHidden(base);}},[key]);
  function update(next:string[]){setHidden(next);try{localStorage.setItem(key,JSON.stringify(next));}catch{}}
  const fields=view.items.filter(i=>i.place==="column");
  const hiddenFields=fields.filter(i=>hidden.includes(i.id));
  const hiddenSelector=hiddenFields.map(i=>`[data-list-col="${i.id}"]`).join(",");
  return <details className="list-menu list-columns"><summary data-menu-key={list+"-columns"}>{t("Column Visibility")}</summary>
    <div className="list-column-options">{fields.map(i=><label key={i.id}><input type="checkbox" checked={!hidden.includes(i.id)} onChange={e=>update(e.target.checked?hidden.filter(k=>k!==i.id):[...hidden,i.id])}/>{t(i.label)}</label>)}<button type="button" onClick={()=>update(base)}>{t("Reset")}</button></div>
    <style>{hiddenFields.map(i=>`[data-list-col="${i.id}"]{display:none!important}`).join("\n")}
      {hiddenSelector&&`.client-roster-table .roster-extra:not(:has(.roster-field:not(:is(${hiddenSelector})))){display:none}`}
    </style>
  </details>;
}

function actionFace(item:ListItem, label:string) {
  if (!item.display || item.display==="text") return label;
  return <><span className={item.image?"list-action-image":"list-action-symbol"} data-action-icon={item.id} aria-hidden="true">{item.image?null:item.symbol||"◆"}</span>
    <span className={item.display==="icon"?"list-action-caption":undefined}>{label}</span></>;
}

function ClientProfileAction({href,label,face,style}:{href:string;label:string;face:ReactNode;style:CSSProperties}){
  const {t}=useUiLanguage();const [open,setOpen]=useState(false);const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{if(!open)return;const previous=document.activeElement as HTMLElement|null;dialog.current?.showModal();return()=>previous?.focus();},[open]);
  return <><button type="button" style={style} onClick={()=>setOpen(true)}>{face}</button>{open&&<dialog ref={dialog} className="client-profile-drawer" aria-label={label} onCancel={()=>setOpen(false)} onClose={()=>setOpen(false)}>
    <header><strong>{label}</strong><a href={href} target="_blank" rel="noreferrer">{t("Open full page")} ↗</a><button type="button" aria-label={t("Close")} onClick={()=>setOpen(false)}>×</button></header>
    <iframe src={href} title={label}/>
  </dialog>}</>;
}
export function ListActions({list,view,commands,selected=0,row,mode,compact=false,exclude=[]}:{list:ListName;view:ListView;commands:ListCommands;selected?:number;row?:any;mode:"page"|"row";compact?:boolean;exclude?:string[]}) {
  const {t,language}=useUiLanguage();
  function render(i:ListItem):ReactNode {
    if(i.id==="receive" && row){
      const paid=row.list_payment_status==="paid";
      const defaultLabel=t(paid?"Paid":row.list_payment_status==="partial"?"Partially paid":row.list_payment_status==="unpaid"?"Unpaid":"Receive Bill");
      return <BillReceiveButton key={i.id} id={row.id} paid={paid} label={i.label==="Receive Bill"?defaultLabel:t(i.label)} face={actionFace(i,i.label==="Receive Bill"?defaultLabel:t(i.label))} style={paint(i)}/>;
    }
    if(i.href){
      const href=i.href.replaceAll("{id}",encodeURIComponent(String(row?.id||""))).replaceAll("{code}",encodeURIComponent(row?.client_code||row?.username||""));
      if(mode==="row"&&i.id==="profile")return <ClientProfileAction key={i.id} href={href} label={t(i.label)} face={actionFace(i,t(i.label))} style={paint(i)}/>;
      return <Link key={i.id} data-menu-key={list+"-"+i.id} style={paint(i)} title={i.display==="icon"?t(i.label):undefined} to={href}>{actionFace(i,t(i.label))}</Link>;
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
  const menu=(items:ReactNode[],label:string,perRow=false)=>items.length>0&&<details className={perRow?"list-row-actions":"list-menu"}><summary data-menu-key={list+"-"+(perRow?"row-actions":"tools")}>{label}</summary><nav className={perRow?undefined:"list-menu-items"}>{items}</nav></details>;
  if(mode==="row")return <div className="list-row-tools">{at("row-button")}{menu(at("row"),t("Action"),true)}</div>;
  return <div className="list-tools" role="toolbar" aria-label={t(list==="billing"?"Billing list actions":"Client list actions")}>
    <style>{view.items.filter(i=>i.image&&i.display!=="text").map(i=>
      '[data-action-icon="'+i.id+'"]{background-image:url("'+i.image+'")}').join("\n")}</style>
    {at("toolbar")}{menu(at("menu"),t("Tools"))}{selected>0&&menu(at("selected"),t("Selected clients")+" ("+selected+")")}
    {view.canManage&&(compact?<details className="list-menu roster-customize"><summary data-menu-key={list+"-customize"} aria-label={t("Customize list")}>⚙</summary><nav className="list-menu-items"><Link data-menu-key={list+"-settings"} to={"/settings/list-layout/"+list}>{t("Customize list")}</Link><Link data-menu-key={list+"-action-settings"} to={"/settings/list-layout/"+list+"?tab=row-actions"}>{t("Customize actions")}</Link></nav></details>:<><Link data-menu-key={list+"-settings"} className="list-config-link" to={"/settings/list-layout/"+list}>⚙ {t("Customize list")}</Link><Link data-menu-key={list+"-action-settings"} to={"/settings/list-layout/"+list+"?tab=row-actions"}>{language==="bn"?"Action মেনু সাজান":"Customize actions"}</Link></>)}
  </div>;
}

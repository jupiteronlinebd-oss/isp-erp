import {useEffect,useRef,useState,type ReactNode} from "react";
import "./searchable-multi-picker.css";

export type PickerOption={value:string;label:string;detail?:string;disabled?:boolean};
type Props={
 label:string;placeholder:string;options:PickerOption[];values:string[];
 onChange:(values:string[])=>void;name?:string;bn?:boolean;required?:boolean;validationField?:string;
 canAdd?:(next:string[])=>boolean;selectAll?:boolean;disabled?:boolean;extra?:ReactNode;
};
export function SearchableMultiPicker({label,placeholder,options,values,onChange,name,bn,required,validationField,canAdd,selectAll,disabled,extra}:Props){
 const [query,setQuery]=useState(""),[invalid,setInvalid]=useState(false);
 const control=useRef<HTMLDivElement>(null),picker=useRef<HTMLDetailsElement>(null),search=useRef<HTMLInputElement>(null);
 const entries=new Map(options.map(x=>[x.value,x]));
 const matches=options.filter(x=>x.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
 const change=(next:string[])=>{onChange(next);if(next.length)setInvalid(false);};
 const toggle=(item:PickerOption)=>{if(disabled)return;const already=values.includes(item.value);const next=already?values.filter(x=>x!==item.value):[...values,item.value];if(already||(!item.disabled&&(!canAdd||canAdd(next))))change(next);};
 const enabled=options.filter(x=>!x.disabled).map(x=>x.value);
 useEffect(()=>{
  const dismiss=(event:PointerEvent)=>{if(picker.current?.open&&event.target instanceof Node&&!control.current?.contains(event.target))picker.current.open=false;};
  document.addEventListener("pointerdown",dismiss);
  return()=>document.removeEventListener("pointerdown",dismiss);
 },[]);
 return <div className="erp-multi-picker" ref={control} role="group" aria-label={label}>
  {values.map(value=>{const item=entries.get(value)??{value,label:value};return <button key={value} type="button" className="erp-multi-chip" aria-label={(bn?"বাদ দিন: ":"Remove ")+item.label} disabled={disabled} onClick={()=>toggle(item)}>× {item.label}</button>;})}
  <details ref={picker} className="erp-multi-detail" onToggle={()=>{if(picker.current?.open){setQuery("");search.current?.focus({preventScroll:true});}}}>
   <summary data-validation-field={validationField} aria-label={label} aria-disabled={disabled||undefined} aria-invalid={invalid||undefined} onClick={event=>{if(disabled)event.preventDefault();}}>{values.length?"":placeholder}</summary>
   <div className="erp-multi-options" onKeyDown={e=>{if(e.key==="Escape"&&picker.current){e.preventDefault();picker.current.open=false;picker.current.querySelector("summary")?.focus();}}}>
    {extra}
    <input ref={search} type="text" role="searchbox" inputMode="search" className="erp-multi-search" aria-label={bn?"নাম খুঁজুন":"Search choices"} placeholder={bn?"খুঁজুন":"Search"} value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault();}}/>
    <div className="erp-multi-results" role="group" aria-label={label}>
     {selectAll&&enabled.length>0&&(!canAdd||canAdd([...new Set([...values,...enabled])]))&&<button type="button" disabled={disabled} onClick={()=>change([...new Set([...values,...enabled])])}>{bn?"সব বাছুন":"Select all"}</button>}
     {matches.map(item=>{const checked=values.includes(item.value);return <button type="button" key={item.value} aria-pressed={checked} disabled={disabled||(!checked&&(item.disabled||Boolean(canAdd&&!canAdd([...values,item.value]))))} onClick={()=>toggle(item)}><span>{item.label}{item.detail&&<small>{item.detail}</small>}</span>{checked&&<small aria-hidden="true">✓</small>}</button>;})}
     {!matches.length&&<small role="status">{bn?"কিছু পাওয়া যায়নি":"No matches"}</small>}
    </div>
    {values.length>0&&!disabled&&<button type="button" onClick={()=>change([])}>{bn?"বাছাই মুছুন":"Clear selection"}</button>}
   </div>
  </details>
  {name&&!disabled&&values.map(value=><input key={value} type="hidden" name={name} value={value}/>)}
  {required&&!disabled&&<input className="erp-multi-validity" aria-label={label} type="text" required tabIndex={-1} value={values.length?"1":""} onChange={()=>{}} onInvalid={e=>{e.preventDefault();setInvalid(true);picker.current?.querySelector("summary")?.focus();}}/>}
  {invalid&&<small role="alert">{bn?"কমপক্ষে একটি বেছে নিন।":"Choose at least one option."}</small>}
 </div>;
}

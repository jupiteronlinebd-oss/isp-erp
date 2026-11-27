import {SearchableMultiPicker} from "./SearchableMultiPicker";
import { createContext,useCallback,useContext,useEffect,useRef,useState,type ReactNode } from "react";
import { useUiLanguage } from "../lib/use-ui-language";

type Issue={field:string;error:string};
type Control=HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement;
const Issues=createContext<{errors:Record<string,string>;clear:(field:string)=>void}>({errors:{},clear:()=>{}});

function controlFor(target:EventTarget|null):Control|null {
  return target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement ? target : null;
}
const keyFor=(el:Control)=>el.dataset.validationField || el.name;

export function CustomerFieldMessage({name,value}:{name:string;value?:unknown}) {
  const {errors,clear}=useContext(Issues);
  const previous=useRef(value);
  useEffect(()=>{
    if(previous.current!==value) {previous.current=value;clear(name);}
  },[value,name,clear]);
  const error=errors[name];
  return error?<small id={"client-error-"+name} className="client-field-error" role="alert">{error}</small>:null;
}

export function CustomerFieldIssues({issue,children}:{issue:Issue|null;children:ReactNode}) {
  const {language,t}=useUiLanguage();
  const [errors,setErrors]=useState<Record<string,string>>({});
  const wrapper=useRef<HTMLDivElement>(null);
  function message(el:Control) {
    if(el.validity.valueMissing) return language==="bn"?"এই ঘরটি পূরণ করুন।":"This field is required.";
    if(el.validity.typeMismatch && el instanceof HTMLInputElement && el.type==="email") return language==="bn"?"সঠিক ইমেইল ঠিকানা লিখুন।":"Enter a valid email address.";
    if(language==="bn" && el instanceof HTMLInputElement) {
      if(el.validity.rangeUnderflow) return "সর্বনিম্ন মান "+el.min+"।";
      if(el.validity.rangeOverflow) return "সর্বোচ্চ মান "+el.max+"।";
      if(el.validity.badInput) return "সঠিক মান লিখুন।";
    }
    return el.validationMessage;
  }
  const update=useCallback((name:string,error:string)=>{
    if(!name) return;
    setErrors(current=>{
      if((current[name]||"")===error) return current;
      const next={...current};
      if(error) next[name]=error; else delete next[name];
      return next;
    });
  },[]);
  const clear=useCallback((field:string)=>update(field,""),[update]);
  useEffect(()=>{
    if(!issue) return;
    update(issue.field,t(issue.error));
    const form=wrapper.current?.querySelector("form");
    const target=form?.querySelector<HTMLElement>(`[data-validation-field="${issue.field}"]:not([type="hidden"]),[name="${issue.field}"]:not([type="hidden"])`);
    if(target?.offsetWidth && !target.matches(":disabled")) target.focus();
    else requestAnimationFrame(()=>document.getElementById("client-error-"+issue.field)?.scrollIntoView({block:"center"}));
  },[issue,language]);
  useEffect(()=>{
    const root=wrapper.current;
    if(!root) return;
    const marked:HTMLElement[]=[];
    for(const [field] of Object.entries(errors)) {
      const target=root.querySelector<HTMLElement>(`[data-validation-field="${field}"],[name="${field}"]:not([type="hidden"])`);
      if(!target) continue;
      target.setAttribute("aria-invalid","true");
      target.setAttribute("aria-errormessage","client-error-"+field);
      marked.push(target);
    }
    return ()=>{for(const el of marked) { el.removeAttribute("aria-errormessage");el.removeAttribute("aria-invalid"); }};
  },[errors]);
  return <Issues.Provider value={{errors,clear}}><div ref={wrapper} onInvalidCapture={event=>{
    const el=controlFor(event.target);
    if(!el || !keyFor(el)) return;
    // NID image pickers already render their custom validation beside the upload.
    if(el.validity.customError && ["nid_photo","nid_back_photo"].includes(el.name)) return;
    event.preventDefault();
    update(keyFor(el),message(el));
    if(el===el.form?.querySelector("input:invalid,textarea:invalid,select:invalid")) el.focus();
  }} onBlur={event=>{
    const el=controlFor(event.target);
    if(el && !el.validity.valid && !el.validity.customError) update(keyFor(el),message(el));
  }} onChange={event=>{
    const el=controlFor(event.target);
    if(el && errors[keyFor(el)]) update(keyFor(el),message(el));
  }} onInput={event=>{
    const el=controlFor(event.target);
    if(el && errors[keyFor(el)] && el.validity.valid) update(keyFor(el),"");
  }}>{children}</div></Issues.Provider>;
}

export function EmployeeChoice({name,label,staff,selectLabel,required,initial=[]}:{initial?:string[];required:boolean;name:string;label:string;staff:string[];selectLabel:string}) {
  const [selected,setSelected]=useState<string[]>(initial);
  const {language}=useUiLanguage();
  return <fieldset className="client-employees client-erp-picker"><legend>{label}{required&&<em className="client-required"> *</em>}</legend>
   <SearchableMultiPicker name={name} label={label} placeholder={selectLabel} options={staff.map(value=>({value,label:value}))} values={selected} onChange={setSelected}
    validationField={name} canAdd={values=>values.length<=10&&values.join("; ").length<=150} selectAll required={required} bn={language==="bn"}/>
   <CustomerFieldMessage name={name} value={selected}/></fieldset>;
}

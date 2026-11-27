import { useState } from "react";
import { SearchableMultiPicker, type PickerOption } from "./SearchableMultiPicker";
import {useUiLanguage} from "../lib/use-ui-language";
import type {UiSection} from "../lib/ui-types";
export function PublishedFields({sections,values={}}:{sections:UiSection[];values?:Record<string,unknown>}){
 const {language}=useUiLanguage();
 return <>{sections.map(s=><fieldset key={s.key} className="ui-fields"><legend>{s.label[language]}</legend>{s.fields.map(f=>{
 const id="ui_field."+f.key,v=values[f.key]??f.default??"",p={name:id,required:f.required,defaultValue:String(v)},options=f.options?.filter(o=>o.active!==false);
 if(f.type==="multiChoice")return <div key={f.key} style={{gridColumn:"span "+f.width}} data-erp-style={f.key}><span>{f.label[language]} {f.required&&<b aria-hidden="true">*</b>}</span><PublishedMultiChoice name={id} label={f.label[language]} options={options?.map(o=>({value:o.key,label:o.label[language]}))??[]} initial={Array.isArray(v)?v.map(String):[]} required={f.required} bn={language==="bn"}/></div>;
 return <label key={f.key} style={{gridColumn:"span "+f.width}} data-erp-style={f.key}><span>{f.label[language]} {f.required&&<b aria-hidden="true">*</b>}</span>
 {f.type==="choice"?<select {...p}><option value="">—</option>{options?.map(o=><option key={o.key} value={o.key}>{o.label[language]}</option>)}</select>:
 f.type==="boolean"?<select {...p}><option value="">—</option><option value="true">{language==="bn"?"হ্যাঁ":"Yes"}</option><option value="false">{language==="bn"?"না":"No"}</option></select>:
 f.type==="multiline"?<textarea {...p} maxLength={f.rules?.maxLength||4000}/>:<input {...p} step={f.type==="number"?"any":undefined} type={["number","date"].includes(f.type)?f.type:f.rules?.format==="email"?"email":"text"} min={f.rules?.min??undefined} max={f.rules?.max??undefined} maxLength={f.rules?.maxLength||4000}/>}</label>;})}</fieldset>)}</>;
}

function PublishedMultiChoice({name,label,options,initial,required,bn}:{name:string;label:string;options:PickerOption[];initial:string[];required?:boolean;bn:boolean}){
 const [values,setValues]=useState(()=>initial.filter(id=>options.some(option=>option.value===id)));
 return <SearchableMultiPicker name={name} label={label} placeholder={bn?"বাছুন":"Select"} options={options} values={values} onChange={setValues} required={required} bn={bn}/>;
}

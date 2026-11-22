import {useUiLanguage} from "../lib/use-ui-language";
import type {UiSection} from "../lib/ui-types";
export function PublishedFields({sections,values={}}:{sections:UiSection[];values?:Record<string,unknown>}){
 const {language}=useUiLanguage();
 return <>{sections.map(s=><fieldset key={s.key} className="ui-fields"><legend>{s.label[language]}</legend>{s.fields.map(f=>{
 const id="ui_field."+f.key,v=values[f.key]??f.default??"",p={name:id,required:f.required,defaultValue:String(v)},options=f.options?.filter(o=>o.active!==false);
 return <label key={f.key} style={{gridColumn:"span "+f.width}} data-erp-style={f.key}><span>{f.label[language]} {f.required&&<b aria-hidden="true">*</b>}</span>
 {f.type==="choice"||f.type==="multiChoice"?<select {...p} multiple={f.type==="multiChoice"} defaultValue={f.type==="multiChoice"?(Array.isArray(v)?v.map(String):[]):String(v)}>{f.type==="choice"&&<option value="">—</option>}{options?.map(o=><option key={o.key} value={o.key}>{o.label[language]}</option>)}</select>:
 f.type==="boolean"?<select {...p}><option value="">—</option><option value="true">{language==="bn"?"হ্যাঁ":"Yes"}</option><option value="false">{language==="bn"?"না":"No"}</option></select>:
 f.type==="multiline"?<textarea {...p} maxLength={f.rules?.maxLength||4000}/>:<input {...p} step={f.type==="number"?"any":undefined} type={["number","date"].includes(f.type)?f.type:f.rules?.format==="email"?"email":"text"} min={f.rules?.min??undefined} max={f.rules?.max??undefined} maxLength={f.rules?.maxLength||4000}/>}</label>;})}</fieldset>)}</>;
}

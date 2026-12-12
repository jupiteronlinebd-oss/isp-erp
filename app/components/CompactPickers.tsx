import {useEffect, useState} from "react";
import {createPortal} from "react-dom";
import {useUiLanguage} from "../lib/use-ui-language";
import {EmployeeOptions, PickerPanel, YearNavigation, monthOptions} from "./CompactPicker";

type Field = HTMLInputElement | HTMLSelectElement;
// Native controls remain the single value source. Their names, option values,
// form reset/validation, loader callbacks and scoped option lists stay intact.
const employeeFields = ["staff","staff_id","assigned","assigned_to","assigned_staff_id","technician",
  "creator","received_by","recovered_by","approved_by","entry_by"].map(name=>'select[name="'+name+'"]');
const fields = ["input[type=month]","select[name=month]","select[data-collection-receiver]",
  "select[data-employee-picker]", ...employeeFields].join(",");
function eligible(element: EventTarget | null): element is Field {
  return (element instanceof HTMLInputElement || element instanceof HTMLSelectElement)
    && element.matches(fields) && !element.matches(":disabled,[readonly],[multiple]");
}

// Open only on deliberate interaction. Keyboard date editing, real form
// submission and native controls before hydration remain available.
export function CompactPickers() {
  const [field, setField] = useState<Field | null>(null);
  useEffect(()=>{
    function preventNative(event: MouseEvent) {
      if (event.button===0 && eligible(event.target)) event.preventDefault();
    }
    function open(event: MouseEvent | KeyboardEvent) {
      const target = event.target;
      if (!eligible(target)) return;
      if (event instanceof KeyboardEvent && (event.isComposing || !["Enter"," ","ArrowDown","F4"].includes(event.key))) return;
      if (event instanceof MouseEvent && event.button!==0) return;
      event.preventDefault();
      target.focus({preventScroll:true});
      setField(previous=>previous===target ? null : target);
    }
    document.addEventListener("mousedown",preventNative,true);
    document.addEventListener("click",open,true);
    document.addEventListener("keydown",open,true);
    return ()=>{
      document.removeEventListener("mousedown",preventNative,true);
      document.removeEventListener("click",open,true);
      document.removeEventListener("keydown",open,true);
    };
  },[]);
  if (!field || !field.isConnected) return null;
  const host = field.closest("dialog[open],.j-shell") ?? document.body;
  return createPortal(<NativeOptions field={field} close={()=>setField(null)}/>,host);
}

function NativeOptions({field,close}: {field:Field;close:()=>void}) {
  const {language,t} = useUiLanguage();
  const employee = field instanceof HTMLSelectElement && field.name!=="month";
  const options = field instanceof HTMLSelectElement ? [...field.options].filter(o=>!o.hidden) : [];
  const available = new Map(options.map(o=>[o.value,o]));
  const min = field instanceof HTMLInputElement ? field.min : "";
  const max = field instanceof HTMLInputElement ? field.max : "";
  const first = Number(min.slice(0,4)) || 1, last = Number(max.slice(0,4)) || 9999;
  const [year,setYear] = useState(()=>Math.min(last,Math.max(first, Number((field.value || options.find(o=>o.value)?.value || "").split("-")[0]) || new Date().getFullYear())));
  function change(value:string) {
    if (!field.isConnected || !eligible(field)) { close(); return; }
    if (field instanceof HTMLSelectElement && ![...field.options].some(o=>o.value===value && !o.hidden && !o.matches(":disabled"))) return;
    if (field.value!==value) {
      // Use the native setter so React sees a genuine value transition.
      const prototype = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype,"value")!.set!.call(field,value);
      field.dispatchEvent(new Event(field instanceof HTMLSelectElement?"change":"input",{bubbles:true}));
    }
    close();field.focus({preventScroll:true});
  }
  // Worker Element.remove and DOM HTMLSelectElement.remove have conflicting return types.
  return <PickerPanel anchor={field as HTMLElement} label={field.getAttribute("aria-label") || t(employee ? "Select employee" : "Select month")}
      close={close} clear={!employee && !field.required && field.value && (field instanceof HTMLInputElement || available.has("")) ? ()=>change("") : undefined}>
    {employee ? <EmployeeOptions change={change} items={options.map(o=>({
      value:o.value,label:o.label,selected:o.selected,disabled:o.matches(":disabled")
    }))}/> : <>
      <YearNavigation year={year} setYear={setYear} first={first} last={last}/>
      <div className="compact-picker-options compact-picker-months">
        {monthOptions(year,language,(value,label)=>{
          const option = available.get(value);
          const disabled = Boolean((min && value<min) || (max && value>max) ||
            (field instanceof HTMLSelectElement && (!option || option.matches(":disabled"))));
          return <button key={value} type="button" data-month-option={value} aria-pressed={field.value===value}
            disabled={disabled} onClick={()=>change(value)}>{option ? option.label.replace(value,label) : label}</button>;
        })}
      </div>
    </>}
  </PickerPanel>;
}

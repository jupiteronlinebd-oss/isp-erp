import { useEffect, useRef, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import { ClientFieldIcon } from "./ClientFormPresentation";
import { CustomerFieldMessage } from "./CustomerFieldIssues";

export function EmployeeChoice({name, label, staff, selectLabel, required, initial = []}: {
  name: string;
  label: string;
  staff: string[];
  selectLabel: string;
  required: boolean;
  initial?: string[];
}) {
  const {t} = useUiLanguage();
  const [selected, setSelected] = useState(initial);
  const [query, setQuery] = useState("");
  const picker = useRef<HTMLDetailsElement>(null);
  const term = query.trim().toLocaleLowerCase();
  const canSelectAll = staff.length > 0 && staff.length <= 10 && staff.join("; ").length <= 150;

  useEffect(() => {
    const details = picker.current;
    if (!details) return;
    function closeOutside(event: PointerEvent) {
      if (details?.open && event.target instanceof Node && !details.contains(event.target)) details.open = false;
    }
    const doc = details.ownerDocument;
    function placePicker() {
      if (!details?.open) return;
      const rect = details.querySelector("summary")?.getBoundingClientRect();
      const panel = details.querySelector<HTMLElement>(".client-employee-panel");
      if (!rect || !panel) return;
      const viewport = doc.defaultView?.innerHeight ?? 0;
      details.dataset.placement = viewport - rect.bottom < panel.offsetHeight && rect.top > viewport - rect.bottom ? "above" : "below";
    }
    details.addEventListener("toggle", placePicker);
    doc.defaultView?.addEventListener("resize", placePicker);
    doc.addEventListener("scroll", placePicker, true);
    doc.addEventListener("pointerdown", closeOutside, true);
    return () => {
      details.removeEventListener("toggle", placePicker);
      doc.defaultView?.removeEventListener("resize", placePicker);
      doc.removeEventListener("scroll", placePicker, true);
      doc.removeEventListener("pointerdown", closeOutside, true);
    };
  }, []);

  function closePicker() {
    if (!picker.current) return;
    picker.current.open = false;
    picker.current.querySelector("summary")?.focus();
  }

  return <fieldset className="client-employees">
    <legend><ClientFieldIcon field={name}/>{label}{required && <em className="client-required"> *</em>}</legend>
    <details ref={picker} onToggle={event => {
      if (!event.currentTarget.open) setQuery("");
    }} onKeyDown={event => {
      if (event.key === "Escape" && event.currentTarget.open) {
        event.preventDefault();
        event.stopPropagation();
        closePicker();
      }
      if (event.key === "Enter" && event.target instanceof HTMLInputElement && event.target.type === "search") {
        event.preventDefault();
      }
    }}>
      <summary aria-label={label} data-validation-field={name}>
        {selected.length ? selected.map(person => <span className="client-employee-chip" key={person}><button type="button" className="client-employee-remove" aria-label={t("Remove") + " " + person} onClick={event => {event.preventDefault();event.stopPropagation();setSelected(values=>values.filter(value=>value!==person));}}>×</button>{person}</span>) : selectLabel}
      </summary>
      <div className="client-employee-panel">
        <input type="search" aria-label={t("Search staff")} placeholder={t("Search staff")} value={query}
          onChange={event => setQuery(event.currentTarget.value)}/>
        <div className="client-employee-options">
          {!staff.some(person => person.toLocaleLowerCase().includes(term)) && <small>{t("No available employees")}</small>}
          {!term && canSelectAll && <label><input type="checkbox"
            checked={staff.every(person => selected.includes(person))}
            onChange={event => setSelected(event.currentTarget.checked ? [...staff] : [])}/>{t("Select All")}</label>}
          {staff.map(person => <label key={person} hidden={!person.toLocaleLowerCase().includes(term)}>
            <input type="checkbox" name={name} value={person} checked={selected.includes(person)}
              disabled={!selected.includes(person) && (selected.length >= 10 || [...selected, person].join("; ").length > 150)}
              onChange={event => setSelected(event.target.checked ? [...selected, person] : selected.filter(value => value !== person))}/>
            {person}
          </label>)}
        </div>
        <button type="button" onClick={closePicker}>{t("Done")}</button>
      </div>
    </details>
    <CustomerFieldMessage name={name} value={selected}/>
  </fieldset>;
}

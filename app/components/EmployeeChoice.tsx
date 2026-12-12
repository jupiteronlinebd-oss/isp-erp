import { useEffect, useRef, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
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
    doc.addEventListener("pointerdown", closeOutside, true);
    return () => doc.removeEventListener("pointerdown", closeOutside, true);
  }, []);

  function closePicker() {
    if (!picker.current) return;
    picker.current.open = false;
    picker.current.querySelector("summary")?.focus();
  }

  return <fieldset className="client-employees">
    <legend>{label}{required && <em className="client-required"> *</em>}</legend>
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
        {selected.length ? selected.map(person => <span className="client-employee-chip" key={person}>{person}</span>) : selectLabel}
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

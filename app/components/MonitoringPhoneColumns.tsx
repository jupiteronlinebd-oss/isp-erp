import { useEffect, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";

type Column = { key: string; label: string };
const preferenceKey = "jupiter-list-columns:v4:monitoring-phone:1";

export function MonitoringPhoneColumns({ columns }: { columns: Column[] }) {
  const { t } = useUiLanguage();
  const [hidden, setHidden] = useState<string[]>([]);
  useEffect(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(preferenceKey) || "null");
      if (Array.isArray(stored)) setHidden(stored.filter(key => typeof key === "string"));
    } catch { /* preferences must not block the roster */ }
  }, []);
  function save(next: string[]) {
    setHidden(next);
    try { localStorage.setItem(preferenceKey, JSON.stringify(next)); } catch { /* UI remains usable */ }
  }
  // Only the loader-permitted, literal column keys are interpolated.
  const rules = columns.filter(c => hidden.includes(c.key)).map(c => (
    '.ocm-page .roster-phone-table [data-ocm-phone-col="' + c.key + '"]{display:none!important}'
  )).concat(hidden.includes("code")&&hidden.includes("pppoe")?[".ocm-page .roster-phone-table [data-ocm-phone-identity]{display:none!important}"]:[]).join("\n");
  return <details className="list-menu list-columns ocm-phone-columns">
    <summary>{t("Column Visibility")}</summary>
    <div className="list-column-options">{columns.map(c =>
      <label key={c.key}><input type="checkbox" checked={!hidden.includes(c.key)}
        onChange={event => save(event.target.checked ? hidden.filter(key => key !== c.key) : [...hidden, c.key])}/>{t(c.label)}</label>
    )}<button type="button" onClick={() => save([])}>{t("Reset")}</button></div>
    <style>{rules}</style>
  </details>;
}

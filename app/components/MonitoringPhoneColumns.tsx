import { useEffect, useState } from "react";
import { RosterColumnsMenu } from "./ListColumns";

type Column = { key: string; label: string };
const preferenceKey = "jupiter-list-columns:v4:monitoring-phone:1";

export function MonitoringPhoneColumns({ columns }: { columns: Column[] }) {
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
  return <RosterColumnsMenu menuKey="monitoring-columns" className="ocm-phone-columns"
    fields={columns.map(c=>({id:c.key,label:c.label}))} hidden={hidden}
    onToggleField={(key,visible)=>save(visible?hidden.filter(id=>id!==key):[...hidden,key])}
    onReset={()=>save([])} rules={rules}/>;
}

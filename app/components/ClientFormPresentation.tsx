import { useUiLanguage } from "../lib/use-ui-language";

// Decorative line icons are keyed by field identity, never by translated labels.
const paths = {
  person: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z",
  location: "M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z M12 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  calendar: "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z M7 3v4 M17 3v4 M3 10h18",
  phone: "M8 3H5a2 2 0 0 0-2 2c0 9 7 16 16 16a2 2 0 0 0 2-2v-3l-5-2-2 2a12 12 0 0 1-6-6l2-2-2-5Z",
  lock: "M6 11h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Z M8 11V7a4 4 0 1 1 8 0v4",
  mail: "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z M2 7l10 7L22 7",
  network: "M12 19h.01 M8 15a6 6 0 0 1 8 0 M5 11a10 10 0 0 1 14 0 M2 7a15 15 0 0 1 20 0",
  package: "M3 7l9-4 9 4-9 4-9-4Z M3 7v10l9 4 9-4V7 M12 11v10",
  money: "M3 6h18v12H3z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z M6 12h.01 M18 12h.01",
  field: "M4 5h16v14H4z M7 9h10 M7 13h7",
} as const;
function iconFor(field: string): keyof typeof paths {
  if (/(date|month|day|expiry)/.test(field)) return "calendar";
  if (/(zone|district|thana|upazila|address|location|latitude|longitude|road|house|box)/.test(field)) return "location";
  if (/(mobile|phone)/.test(field)) return "phone";
  if (/(password|secret)/.test(field)) return "lock";
  if (/email/.test(field)) return "mail";
  if (/(server|protocol|profile|network|connection_type|fiber|router)/.test(field)) return "network";
  if (/(package|product|service)/.test(field)) return "package";
  if (/(bill|price|amount)/.test(field)) return "money";
  if (/(name|user|client_type|connected|assigned|reference|affiliate|personal)/.test(field)) return "person";
  return "field";
}
export function ClientFieldIcon({field}: {field: string}) {
  return <svg className="client-field-icon" aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={paths[iconFor(field)]}/></svg>;
}
export function ClientSectionHeader({title, tone}: {title: string; tone: string}) {
  const {t} = useUiLanguage();
  return <header className="client-section-heading"><span className="client-section-icon"><ClientFieldIcon field={tone === "contact" ? "location" : tone === "network" ? "network" : tone === "service" ? "service" : "personal"}/></span><div><h2>{title}</h2><small>{t("Required fields")} <em className="client-required" aria-hidden="true">*</em></small></div></header>;
}

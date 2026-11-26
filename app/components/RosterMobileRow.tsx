import { useState, type ReactNode } from "react";
import { useUiLanguage } from "../lib/use-ui-language";

type SummaryField = { text: string; column?: string; tone?: string };
type Props = {
  clientId: string | number;
  name?: SummaryField;
  code?: SummaryField;
  plan?: SummaryField;
  presence?: SummaryField;
  payment?: SummaryField;
  children: ReactNode;
};

// Keep one row per client. The detail cells retain their original components,
// permissions, actions and desktop layout; only the phone presentation folds.
export function RosterMobileRow({ clientId, name, code, plan, presence, payment, children }: Props) {
  const [expanded, setExpanded] = useState(false);
  const { language } = useUiLanguage();
  const toggle = language === "bn" ? (expanded ? "বিস্তারিত বন্ধ করুন" : "বিস্তারিত দেখুন") : (expanded ? "Hide details" : "Show details");
  const field = (value: SummaryField | undefined, className: string) => value?.text
    ? <span className={className} data-list-col={value.column} data-tone={value.tone} title={value.text}>{value.text}</span> : null;
  return <tr data-client-id={clientId} data-roster-expanded={expanded ? "true" : "false"}>
    <td className="roster-phone-summary">
      <button type="button" className="roster-phone-toggle" aria-expanded={expanded}
        onClick={() => setExpanded(open => !open)}>
        <span className="roster-phone-copy">
          <span className="roster-phone-line">
            {field(name, "roster-phone-name")}
            {field(code, "roster-phone-code")}
          </span>
          <span className="roster-phone-line">
            {field(plan, "roster-phone-plan")}
            {field(presence, "roster-phone-presence")}
            {field(payment, "roster-phone-payment")}
          </span>
        </span>
        <span className="roster-phone-chevron" aria-hidden="true">⌄</span>
        <span className="roster-phone-screen-reader">{toggle}</span>
      </button>
    </td>
    {children}
  </tr>;
}

// Keep the same accessible text and original desktop label. Phone rosters
// display only the short form while the graph itself keeps its existing title.
export function RosterBandwidthLabel({ children }: { children: ReactNode }) {
  const { language } = useUiLanguage();
  return <>
    <span className="roster-bandwidth-full">{children}</span>
    <span className="roster-bandwidth-short" aria-hidden="true">{language === "bn" ? "গতি" : "BW"}</span>
  </>;
}

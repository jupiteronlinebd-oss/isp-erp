import { type CSSProperties } from "react";
import { billReceiveDefaults, billReceiveLabels, billReceiveTextLimit, billReceiveTokens, billReceiveVars,
  safeBillReceiveDesign, type BillReceiveDesign, type BillReceiveMode, type BillReceiveTextKey } from "../lib/bill-receive-design";

const groups = [
  ["Header and actions", "শিরোনাম ও অ্যাকশন", ["title","subtitle","customerHeading","submit","cancel"]],
  ["Customer and collection details", "গ্রাহক ও সংগ্রহের বিবরণ", ["receivedDate","userName","clientCode","mobile","package","receiveFrom","monthlyBill","dueAmount","receivedBy","method"]],
  ["Month reference", "মাসের রেফারেন্স", ["billingMonth","monthSelect","monthSelectHelp"]],
  ["Amounts and notes", "টাকা ও মন্তব্য", ["payableAmount","discount","amount","amountHelp","vat","totalReceived","reference","balanceDue","remarks","remarksHelp","nextBillingDate","sms"]],
] as const;
const styles = { preview: {border:"1px solid var(--bill-receive-border)",background:"var(--bill-receive-surface)",color:"var(--bill-receive-ink)",borderRadius:14,padding:14},
  grid: {display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(125px,1fr))",gap:6},
  field: {border:"1px solid var(--bill-receive-border)",borderRadius:8,padding:7,minWidth:0,overflowWrap:"anywhere"},
  action: {background:"var(--bill-receive-accent)",color:"var(--bill-receive-accent-ink)",display:"inline-block",borderRadius:8,padding:"7px 12px",fontWeight:700},
} satisfies Record<string,CSSProperties>;

export function BillReceiveDesignEditor({ config, bn, night, lang, onLanguage, onChange }: {
  config: BillReceiveDesign; bn: boolean; night: boolean; lang:"en"|"bn"; onLanguage(lang:"en"|"bn"):void; onChange(next: BillReceiveDesign): void;
}) {
  const mode: BillReceiveMode = night?"dark":"light";
  const l=(en:string,bd:string)=>bn?bd:en;
  const active = config.palette?.[mode];
  const edit=(key:BillReceiveTextKey, value:string)=>{
    const words={...config.text?.[lang]};
    if(value) words[key]=value; else delete words[key];
    onChange({...config,text:{...config.text,[lang]:words}});
  };
  return <>
    <p>{l("Edit labels, help and colors only. Payment fields, approval rules and actions stay unchanged.","শুধু লেখা, সহায়তা ও রং বদলান। পেমেন্ট ফিল্ড, অনুমোদন ও অ্যাকশন অপরিবর্তিত থাকবে।")}</p>
    <div className="uc-tools" aria-label={l("Label language","লেখার ভাষা")}>
      <button type="button" aria-pressed={lang==="en"} onClick={()=>onLanguage("en")}>English</button>
      <button type="button" aria-pressed={lang==="bn"} onClick={()=>onLanguage("bn")}>বাংলা</button>
    </div>
    {groups.map(([en,bd,keys])=><details key={en} open={en==="Header and actions"||undefined}><summary>{l(en,bd)}</summary>
      {keys.map(key=><label key={key} className="uc-field">{billReceiveLabels[key][bn?1:0]}
        <input value={config.text?.[lang]?.[key]??""} maxLength={billReceiveTextLimit(key)} placeholder={billReceiveLabels[key][lang==="bn"?1:0]}
          onChange={event=>edit(key,event.currentTarget.value)} />
      </label>)}
    </details>)}
    <fieldset className="uc-field"><legend>{night?l("Dark palette","ডার্ক রং"):l("Normal palette","স্বাভাবিক রং")}</legend>
      <p>{l("Use the Preview toggle to switch modes. Leave colors at the approved defaults if you prefer.","প্রিভিউ দিয়ে মোড বদলান। চাইলে অনুমোদিত রং অপরিবর্তিত রাখুন।")}</p>
      {billReceiveTokens.map((token,i)=><label className="uc-field" key={token}>{([
        l("Accent","অ্যাকসেন্ট"),l("Text on accent","অ্যাকসেন্টের লেখা"),l("Surface","পটভূমি"),l("Text","লেখা"),l("Outline","বর্ডার"),
      ])[i]} <input type="color" value={(active??billReceiveDefaults[mode])[token]}
        onChange={event=>onChange({...config,palette:{...config.palette,[mode]:{...(active??billReceiveDefaults[mode]),[token]:event.currentTarget.value}}})}/></label>)}
      {active&&<button type="button" onClick={()=>{const palette={...config.palette};delete palette[mode];onChange({...config,palette});}}>
        {l("Restore this mode’s defaults","এই মোডের রং ফিরিয়ে আনুন")}
      </button>}
    </fieldset>
    <p>{l("Enter plain text only; do not include account or customer details.","শুধু সাধারণ লেখা দিন; অ্যাকাউন্ট বা গ্রাহকের তথ্য দেবেন না।")}</p>
  </>;
}
export function BillReceiveDesignPreview({config,bn,night}:{config:BillReceiveDesign;bn:boolean;night:boolean}){
  const mode=night?"dark":"light";
  const design=safeBillReceiveDesign(config);
  const palette=design?.palette?.[mode]??billReceiveDefaults[mode];
  const w=(key:BillReceiveTextKey)=>design?.text?.[bn?"bn":"en"]?.[key]?.trim() || billReceiveLabels[key][bn?1:0];
  return <article aria-label={bn?"নমুনা বিল গ্রহণ ফর্ম":"Sample Bill Receive form"} style={{...styles.preview,...billReceiveVars(palette)} as CSSProperties}>
    <h3 style={{color:"var(--bill-receive-accent)",overflowWrap:"anywhere"}}>{w("title")}</h3>
    <p>{w("subtitle")}</p>
    <div style={styles.grid}>
      {([["receivedDate","24 Nov 2026"],["userName","demo-client"],["clientCode","SAMPLE-1042"],["package","Demo Fiber"],
        ["dueAmount","৳ 600"],["method",bn?"নগদ":"Cash"]] as const).map(([key,val])=><div key={key} style={styles.field}><small>{w(key)}</small><br/><b>{val}</b></div>)}
    </div>
    <p><strong>{w("billingMonth")}</strong> · Nov 2026<br/><small>{w("monthSelectHelp")}</small></p>
    <div style={styles.grid}>
      {([["payableAmount","৳ 600"],["amount","৳ 600"],["balanceDue","৳ 0"],["remarks",bn?"নমুনা":"Sample only"]] as const).map(([key,val])=> <div key={key} style={styles.field}><small>{w(key)}</small><br/><b>{val}</b></div>)}
    </div>
    <p><small>{w("amountHelp")}</small></p>
    <span style={styles.action}>{w("submit")}</span>
  </article>;
}

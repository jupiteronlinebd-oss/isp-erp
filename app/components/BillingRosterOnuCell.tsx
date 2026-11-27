import type { BillingRosterOnu } from "../lib/billing-roster-onu.server";

export function BillingRosterOnuCell({sample,available,t}:{sample?:BillingRosterOnu|null;available:boolean;t:(text:string)=>string}){
  const missing=!available?"Optical data unavailable":"No verified mapping";
  if(!sample)return <span data-optical-details title={t(missing)}>{t(!available?"Unavailable":"Unmapped")}</span>;
  const raw=sample.last_seen_at?.trim().replace(" ","T")||"";
  const time=Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(raw)?raw:raw+"Z"),now=Date.now();
  const state=time<=now&&time>=now-300_000?sample.state:"stale";
  const rx=state==="online"&&typeof sample.rx_power_dbm==="number"&&Number.isFinite(sample.rx_power_dbm)?"RX "+sample.rx_power_dbm.toFixed(1):"";
  const tx=state==="online"&&typeof sample.tx_power_dbm==="number"&&Number.isFinite(sample.tx_power_dbm)?"TX "+sample.tx_power_dbm.toFixed(1):"";
  const reading=[rx,tx].filter(Boolean).join(" / ");
  const status=state==="stale"?t("Stale / unknown"):state==="offline"?t("Offline"):state==="online"?t("Online"):state==="los"?"LOS":t("Unknown");
  const location=[sample.pon_port_key,sample.onu_key].filter(Boolean).join(" / ");
  const vlan=Number.isInteger(sample.router_vlan_id)&&Number(sample.router_vlan_id)>=1&&Number(sample.router_vlan_id)<=4094?sample.router_vlan_id:null;
  return <div className="roster-phone-onu" data-optical-details>
    <strong data-list-col="phone_olt" title={sample.olt_name}>{sample.olt_name||"—"}</strong>
    <span data-list-col="phone_vlan" title={t("Recorded router VLAN")}>{t("VLAN")}: {vlan??"—"}</span>
    <span data-list-col="phone_pon" title={"PON / ONU: "+location}>{location||"—"}</span>
    <span data-list-col="phone_power" data-onu-state={state} title={[status,Number.isFinite(time)?new Date(time).toISOString():""].filter(Boolean).join(" · ")}>{reading?reading+" dBm":status+(state==="online"?" · —":"")}</span>
  </div>;
}

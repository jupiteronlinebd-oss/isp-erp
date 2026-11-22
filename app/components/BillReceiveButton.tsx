import type { CSSProperties } from "react";
import { useUiLanguage } from "../lib/use-ui-language";

export function BillReceiveButton({id, paid, label, style}: {id:number; paid:boolean; label?:string; style?:CSSProperties}) {
  const {t}=useUiLanguage();
  return <a className={"bill-receive-button "+(paid?"paid":"pay")} style={style} data-menu-key="receive-bill"
    href={"/billing/collections?customer_id="+encodeURIComponent(String(id))}
    title={t("Bill Receive")}>{label || t(paid ? "Paid" : "Pay")}</a>;
}

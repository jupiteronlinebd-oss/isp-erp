import { useState, type CSSProperties, type ReactNode } from "react";
import { useRevalidator } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import { QuickCollectDialog } from "./BillingStatusAction";

export function BillReceiveButton({id,paid,label,face,style,period,allowed=false,customerName="",customerCode="",phone}:
 {id:number;paid:boolean;label?:string;face?:ReactNode;style?:CSSProperties;period?:string;allowed?:boolean;customerName?:string;customerCode?:string;phone?:string}) {
  const {t}=useUiLanguage();
  const revalidator=useRevalidator();
  const [open,setOpen]=useState(false);
  return <><button type="button" className={"bill-receive-button "+(paid?"paid":"pay")} style={style} data-menu-key="receive-bill"
    disabled={!allowed} onClick={()=>setOpen(true)} title={label||t("Bill Receive")}>{face || label || t(paid ? "Paid" : "Pay")}</button>
    {allowed&&open&&<QuickCollectDialog key={id+":"+(period||"all")} customerId={id} customerName={customerName} customerCode={customerCode}
      phone={phone} period={period} status={paid?"paid":"unpaid"} allowed={allowed} canViewPayments
      onClose={()=>setOpen(false)} onSubmitted={()=>revalidator.revalidate()} />}</>;
}

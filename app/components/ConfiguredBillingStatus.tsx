import {Link} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";

// A shortcut opens the normal Edit confirmation flow. Billing and service changes retain its checks.
export function ConfiguredBillingStatus({options,value,customerId,canEdit}:{options:{value:string;label:string}[];value:unknown;customerId:number;canEdit:boolean}){
 const {t}=useUiLanguage(),current=options?.find(o=>o.value===String(value??"").toLowerCase());
 if(!options?.length)return null;
 if(!canEdit)return current?<span className="customer-status">{current.label}</span>:null;
 return <details className="configured-billing-status"><summary>{current?.label||t("Billing Status")}</summary>
 {options.filter(o=>o!==current).map(o=><div key={o.value}><Link to={"/customers/"+customerId+"/edit?billing_status="+encodeURIComponent(o.value)+"#edit-billing_status"}>{o.label}</Link></div>)}</details>;
}

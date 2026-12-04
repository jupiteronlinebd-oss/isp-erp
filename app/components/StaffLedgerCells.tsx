import {Link} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import {columnNames} from "../lib/list-layout";
import type {ListView} from "./ListColumns";

export const ledgerColumns=[
 ["code","C.Code",0,0],["username","ID/IP",1,1],["name","Cus. Name",2,2],["phone","MobileNumber",3,3],["zone","Zone",4,4],
 ["clientType","Cus. Type",5,5],["connectionType","Conn. Type",6,6],["package","Package",8,8],["speed","Speed",8,9],["expire","Ex.Date",11,10],
 ["monthly","M.Bill",12,11],["received","Received",13,12],["vat","VAT",14,13],["due","BalanceDue",15,14],["advance","Advance",16,15],
 ["paymentDate","PaymentDate",17,16],["server","Server",18,17],
] as const;
export const ledgerOrder=["select",...ledgerColumns.map(([key])=>"ledger-"+key),"control","status","actions"];
const money=(v:unknown)=>v==null||v===""||!Number.isFinite(Number(v))?"—":Number(v).toLocaleString("en-BD",{minimumFractionDigits:2,maximumFractionDigits:2});
const text=(v:unknown)=>v==null||v===""?"—":String(v);
const ledgerDate=(v:unknown,day=false)=>{const s=text(v),m=/^(\d{4})-(\d{2})-(\d{2})/.exec(s);if(!m)return s;const month=Number(m[2]);if(month<1||month>12)return s;return day?String(Number(m[3])):["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][month-1]+"-"+m[3]+"-"+m[1]};
export function StaffLedgerCells({list,view,row,fields}:{list:"clients"|"billing"|"monitoring",view?:ListView,row?:Record<string,any>,fields?:Record<string,boolean>}){
 const {t}=useUiLanguage(),bill=list==="billing",r=row||{},value:Record<string,unknown>={code:r.client_code,username:r.username||r.network?.live_pppoe_ip,name:r.name,phone:r.mobile_number||r.phone,zone:r.zone_name,clientType:r.client_type,connectionType:r.connection_type,package:r.package_name||r.mikrotik_profile,speed:r.speed_label||(r.speed_mbps==null?undefined:String(r.speed_mbps)+" Mbps"),expire:ledgerDate(r.expire_date,true),monthly:money(r.monthly_bill),received:money(bill?r.period_received:r.received),vat:money(r.customer_vat),due:money(bill?r.period_due:r.due),advance:money(r.advance),paymentDate:ledgerDate(bill?r.period_last_payment:r.last_payment||r.payment_date),server:r.server_name};
 return <>{ledgerColumns.map(([key,label,clientId,billId])=>{const field="c"+(bill?billId:clientId),item=view?.items.find(x=>x.place==="column"&&x.id===field);if((view&&(!item||item.enabled===false))||fields?.[key]===false)return null;
 const attr={"data-list-col":field,"data-ledger-key":key,className:"staff-ledger-cell","data-list-ink":item?.text||undefined,"data-list-paper":item?.background||undefined};
 return row?<td {...attr} key={key} title={key==="expire"?text(r.expire_date):text(value[key])}>{key==="name"&&row.id?<Link className="staff-ledger-name" to={"/customers/"+row.id}>{text(value[key])}</Link>:text(value[key])}</td>:<th {...attr} key={key} scope="col">{item&&item.label!==columnNames[bill?"billing":"clients"][bill?billId:clientId]?t(item.label):t(label)}</th>})}</>
}

import {Form} from "react-router";
import {useState} from "react";
import type {packageAdministration} from "../lib/package-tariff.server";
import {networkFieldNames,protocolNames} from "../lib/package-network";
type Data=NonNullable<Awaited<ReturnType<typeof packageAdministration>>>;
export function PackageAdministration({data,packages,tariffOnly=false}:{tariffOnly?:boolean;data:Data;packages:{operational_id:number;name:string;price:number}[]}){
 const [pkg,setPkg]=useState(String(packages[0]?.operational_id??"")), [scope,setScope]=useState("global");
 const global=data.rates.find(r=>String(r.package_id)===pkg&&r.scope==="global");
 const custom=data.rates.find(r=>String(r.package_id)===pkg&&r.scope===scope);
 const rate=custom&&!custom.use_global?custom:global;
 return <section className="package-admin" data-erp-style="package-administration"><h2>{tariffOnly?"Package tariff matrix":"Client network settings & package tariffs"}</h2>
 {!tariffOnly&&
 <Form method="post"><fieldset><legend>Client form mode</legend><select name="mode" defaultValue={data.policy?.mode??"selectable"}><option value="selectable">Option 1 · Form Selectable</option><option value="package">Option 2 · Package Auto-Bind</option></select>
 <p>Enabled protocols</p>{Object.entries(protocolNames).map(([id,name])=><label key={id}><input type="checkbox" name="protocols" value={id} defaultChecked={data.policy?data.policy.protocols.some(x=>x===id):true}/>{name} </label>)}
 <p>Show in selectable mode</p>{Object.entries(networkFieldNames).map(([id,name])=><label key={id}><input type="checkbox" name="fields" value={id} defaultChecked={data.policy?data.policy.fields.some(x=>x===id):true}/>{name} </label>)}
 <label><input type="checkbox" name="require_connected" defaultChecked={data.policy?.requireConnected===true}/> Require Connected Router / সংযুক্ত রাউটার আবশ্যক</label>
 <button name="intent" value="network-policy">Save network policy</button></fieldset></Form>}
 {data.tariffsReady?<Form method="post"><fieldset><legend>Global default rate & custom override · BDT</legend><label>Package <select name="package_id" value={pkg} onChange={e=>setPkg(e.target.value)}>{packages.map(p=><option key={p.operational_id} value={p.operational_id}>{p.name}</option>)}</select></label>
 <label> Applies to <select name="scope" value={scope} onChange={e=>setScope(e.target.value)}><option value="global">Global default</option>{data.branches.map(b=><option key={b.id} value={"branch:"+b.id}>Branch · {b.name}</option>)}{data.pops.map(p=><option key={p.id} value={"pop:"+p.id}>POP · {p.name}</option>)}</select></label>
 <div key={[pkg,scope,rate?.monthly_minor,rate?.buy_minor,rate?.sell_minor].join("/")}>{(["monthly","buy","sell"] as const).map((field,i)=><label key={field}>{["Main ISP monthly bill","Reseller buy rate","Reseller sell price"][i]} <input name={field} type="number" required min="0" step=".01" defaultValue={rate?rate[(field+"_minor") as "monthly_minor"|"buy_minor"|"sell_minor"]/100:field==="buy"?"":packages.find(p=>String(p.operational_id)===pkg)?.price}/></label>)}</div>
 <button name="intent" value="tariff-save">Save rate</button>{scope!=="global"&&<button formNoValidate name="intent" value="tariff-reset">Reset to global default</button>}{global&&<button formNoValidate name="intent" value="tariff-default-all">Apply default to all</button>}</fieldset></Form>:<p role="status">Package tariff setup is pending.</p>}
 <h3>Dual-flow bKash / Nagad auto-settlement</h3><p>Main ISP collections credit the retail margin. Branch or POP collections debit the wholesale rate. / মূল ISP পেমেন্ট পেলে মুনাফা জমা হয়। শাখা বা POP পেলে পাইকারি মূল্য কাটা হয়।</p>
 {!data.merchants.length&&<p>Configure a Pay Bill merchant in Payment Gateways to assign its settlement flow.</p>}
 {data.merchants.map(m=><Form method="post" key={m.id}><input type="hidden" name="merchant" value={m.id}/><label>{m.provider} #{m.id} <select name="owner" defaultValue={m.owner??"legacy"}><option value="legacy">Existing settlement</option><option value="main">Main ISP merchant · credit retail margin</option><option value="local">Branch / POP merchant · debit wholesale</option></select></label>{m.pop_id===null&&data.pops.filter(p=>p.branch_id===null).map(p=><label key={p.id}><input type="checkbox" name="direct_pop" value={p.id} defaultChecked={m.direct_pops?.split(",").includes(String(p.id))??false}/>Direct POP · {p.name}</label>)}<button name="intent" value="tariff-merchant">Save merchant flow</button></Form>)}</section>;
}

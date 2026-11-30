import {useState} from "react";
import {Form} from "react-router";
import type {returnWorkspace} from "../lib/wallet-return.server";
import {refundQuote} from "../lib/wallet-return";
export function WalletReturns({data,scopes}:{data:Awaited<ReturnType<typeof returnWorkspace>>;scopes:string[]}){
 const [scope,setScope]=useState("direct");
 const terms=data.service.find(r=>r.scope===scope);
 const current=data.policies.find(p=>p.scope===scope);
 return <section><h2>Unused Client Balance Return Policy / অব্যবহৃত টাকার ফেরত</h2>
 <label>Account / হিসাব <select value={scope} onChange={e=>setScope(e.target.value)}>{["direct",...scopes].map(s=><option key={s}>{s}</option>)}</select></label>
 <Form method="post" key={scope+":"+current?.revision}><input type="hidden" name="scope" value={scope}/><input type="hidden" name="revision" value={current?.revision||0}/>
 <label>Return policy / ফেরত নীতি <select name="policy" defaultValue={current?.policy||"approval"}>
 <option value="approval">Admin approval required / দ্বিতীয় অ্যাডমিনের অনুমোদন</option><option value="grace">Grace window full refund / শুরুর সময়ে সম্পূর্ণ ফেরত</option>
 <option value="prorated">Daily prorated unused return / অব্যবহৃত দিনের অনুপাতে</option><option value="none">No refund / ফেরত বন্ধ</option></select></label>
 <label>Destination / গন্তব্য <select name="destination" defaultValue={current?.destination||"customer"}><option value="customer">Customer advance / গ্রাহকের অগ্রিম</option>
 {scope!=="direct"&&<><option value="wallet">Branch or POP wallet / শাখা বা পপ</option><option value="split">Split return / ভাগ করে ফেরত</option></>}</select></label>
 <label>Grace window (days) / পূর্ণ ফেরতের দিন <input type="number" min="0" max="31" name="days" defaultValue={current?.grace_days||0}/></label>
 <label>Wallet share for split (%) / ভাগে ওয়ালেটের অংশ <input type="number" name="percent" min="0" max="100" defaultValue={(current?.wallet_bps??5000)/100}/></label>
 <button name="intent" value="save-return-policy">Save terms / নীতি সংরক্ষণ</button></Form>
 <Form method="post" key={scope+"-terms-"+terms?.revision}><fieldset><legend>Client service limits / গ্রাহক সেবার সীমা</legend>
 <input type="hidden" name="scope" value={scope}/><input type="hidden" name="revision" value={terms?.revision||0}/>
 {scope==="direct"&&<><label>Direct clients / নিজস্ব গ্রাহক <select name="direct_mode" defaultValue={terms?.direct_mode||"prepaid"}><option value="prepaid">Prepaid</option><option value="postpaid">Postpaid</option></select></label>
 <label>Maximum negative balance / ঋণের সর্বোচ্চ সীমা <input name="limit" type="number" min="0" step=".01" defaultValue={(terms?.direct_limit_minor||0)/100}/></label></>}
 <label><input type="checkbox" name="minus_create" defaultChecked={!!terms?.minus_create}/>Allow client creation in minus / ঋণ থাকলে গ্রাহক খোলা</label>
 <label><input type="checkbox" name="minus_renew" defaultChecked={!!terms?.minus_renew}/>Allow enable or renewal in minus / ঋণ থাকলে নবায়ন</label>
 <label><input type="checkbox" name="may_suspend" defaultChecked={terms?!!terms.may_suspend:true}/>Allow staff suspension / কর্মী সংযোগ বন্ধ করতে পারবেন</label>
 <p>The postpaid limit still applies when a permission is on. / অনুমতি চালু থাকলেও ঋণসীমা প্রযোজ্য।</p><button name="intent" value="service-terms">Save service terms</button></fieldset></Form>
 <ReturnRequest key={scope+":"+current?.revision} scope={scope} policy={current?.policy||"approval"} days={current?.grace_days||0} bps={current?.wallet_bps||0}/>
 <table><caption>Returns and approvals / ফেরত ও অনুমোদন</caption><thead><tr>{["Invoice","Scope","Wallet","Customer advance","Approval"].map(c=><th key={c}>{c}</th>)}</tr></thead>
 <tbody>{data.rows.map(r=><tr key={r.id}><td>{r.invoice_id}</td><td>{r.scope}</td><td>{(r.wallet_minor/100).toFixed(2)}</td><td>{(r.customer_minor/100).toFixed(2)}</td><td>{r.approved_by??<Form method="post"><input type="hidden" name="id" value={r.id}/><button name="intent" value="approve-return">Approve / অনুমোদন</button></Form>}</td></tr>)}</tbody></table></section>;
}
function ReturnRequest({scope,policy,days,bps}:{scope:string;policy:string;days:number;bps:number}){
 const [amount,setAmount]=useState(""),[dates,setDates]=useState({start:"",end:"",stop:""});
 const quote=refundQuote(policy,Math.round(Number(amount)*100),dates.start,dates.end,dates.stop,days,bps);
 return <Form method="post"><input type="hidden" name="scope" value={scope}/><label>Paid invoice ID / পরিশোধিত ইনভয়েস <input name="invoice" type="number" min="1" required/></label>
 {([["start","Service start / সেবা শুরু"],["end","Last paid service day / সেবার শেষ দিন"],["stop","First unused day / প্রথম অব্যবহৃত দিন"]] as const).map(([key,label])=><label key={key}>{label}<input type="date" name={key} value={dates[key]} onChange={e=>setDates({...dates,[key]:e.target.value})} required/></label>)}
 <label>Example paid amount / হিসাব দেখার জন্য টাকা <input type="number" step=".01" min=".01" value={amount} onChange={e=>setAmount(e.target.value)}/></label>
 <output aria-live="polite">{quote?"Wallet "+(quote.wallet/100).toFixed(2)+" + customer advance "+(quote.customer/100).toFixed(2):"Enter service dates and a paid amount to preview."}</output>
 <p>The ledger uses the verified payment amount. / প্রকৃত ফেরত পরিশোধের রেকর্ড থেকে হিসাব হবে।</p>
 <label>Reason / কারণ <input required maxLength={500} name="reason"/></label><button name="intent" value="request-return" disabled={policy==="none"}>Request return / ফেরতের আবেদন</button></Form>;
}

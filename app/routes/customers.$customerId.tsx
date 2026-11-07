import { Form, Link, useActionData, useLoaderData, useSearchParams } from "react-router";\nimport { useEffect, useRef } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

export async function loader({ context, params }: LoaderFunctionArgs) {
 const id=Number(params.customerId);
 if(!Number.isSafeInteger(id)||id<=0) throw new Response("Customer not found",{status:404});
 const db=(context.cloudflare.env as Env).DB;
 const customer=await db.prepare(`
 SELECT c.*,p.name AS package_name,p.speed_mbps,b.name AS box_name,sz.name AS sub_zone_name,z.name AS zone_name
 FROM customers c LEFT JOIN packages p ON p.id=c.package_id
 LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box'
 LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone'
 LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' WHERE c.id=?`).bind(id).first<any>();
 if(!customer) throw new Response("Customer not found",{status:404});
 const [invoices,payments,tickets,usage,sessions,audit,messages,remarks,billingSummary]=await Promise.all([
 db.prepare("SELECT id,invoice_number,amount,status,issue_date,due_date,paid_date FROM invoices WHERE customer_id=? ORDER BY id DESC LIMIT 50").bind(id).all(),
 db.prepare("SELECT id,invoice_id,amount,payment_method,transaction_id,payment_date FROM payments WHERE customer_id=? ORDER BY payment_date DESC,id DESC LIMIT 50").bind(id).all(),
 db.prepare("SELECT id,ticket_number,subject,priority,status,created_at,updated_at FROM tickets WHERE customer_id=? ORDER BY id DESC LIMIT 50").bind(id).all(),
 db.prepare("SELECT date,download_bytes,upload_bytes,total_bytes,peak_download_mbps,online_hours,ip_address FROM bandwidth_usage WHERE customer_id=? ORDER BY date DESC LIMIT 30").bind(id).all(),
 db.prepare("SELECT session_start,session_end,duration_sec,download_bytes,upload_bytes,ip_address,status FROM bandwidth_sessions WHERE customer_id=? ORDER BY session_start DESC LIMIT 30").bind(id).all(),
 db.prepare("SELECT id,action,changes_json,created_at FROM customer_audit_logs WHERE customer_id=? ORDER BY created_at DESC,id DESC LIMIT 100").bind(id).all(),
 db.prepare("SELECT n.id,n.channel,n.recipient,n.status,n.detail,n.created_at,i.invoice_number FROM invoice_notifications n JOIN invoices i ON i.id=n.invoice_id WHERE i.customer_id=? ORDER BY n.created_at DESC,n.id DESC LIMIT 100").bind(id).all(),
 db.prepare("SELECT id,remark,created_by,created_at FROM customer_remarks WHERE customer_id=? ORDER BY created_at DESC,id DESC LIMIT 100").bind(id).all(),
 db.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN lower(status) IN ('unpaid','pending','overdue','partial') THEN 1 ELSE 0 END) AS due_count, SUM(CASE WHEN lower(status)='paid' THEN 1 ELSE 0 END) AS paid_count FROM invoices WHERE customer_id=?").bind(id).first<any>()
 ]);
 const billingStatus=Number(billingSummary?.due_count||0)>0?"Due":Number(billingSummary?.paid_count||0)>0?"Paid":(customer.billing_status||"Pending");
 return {customer,billingStatus,invoices:invoices.results,payments:payments.results,tickets:tickets.results,usage:usage.results,sessions:sessions.results,audit:audit.results,messages:messages.results,remarks:remarks.results};
}
export async function action({ context, params, request }: ActionFunctionArgs) {
 const id=Number(params.customerId);
 if(!Number.isSafeInteger(id)||id<=0) throw new Response("Customer not found",{status:404});
 const form=await request.formData();
 const remark=String(form.get("remark")||"").trim();
 if(!remark||remark.length>2000) return {remarkError:"Remark is required and must be 2,000 characters or fewer."};
 const db=(context.cloudflare.env as Env).DB;
 const exists=await db.prepare("SELECT id FROM customers WHERE id=?").bind(id).first();
 if(!exists) throw new Response("Customer not found",{status:404});
 await db.prepare("INSERT INTO customer_remarks (customer_id,remark) VALUES (?,?)").bind(id,remark).run();
 return {remarkSaved:true};
}
const money=(v:any)=>"৳"+Number(v||0).toLocaleString("en-BD");
const date=(v:any)=>v?String(v).replace("T"," ").slice(0,19):"—";
const safeChanges=(value:any)=>{try{const parsed=JSON.parse(String(value||"{}"));return parsed&&typeof parsed==="object"&&!Array.isArray(parsed)?parsed:{}}catch{return {}};};
const bytes=(v:any)=>{let n=Number(v||0);if(n<1024)return n+" B";const u=["KB","MB","GB","TB"];let i=0;n/=1024;while(n>=1024&&i<3){n/=1024;i++;}return n.toFixed(2)+" "+u[i];};
const th:any={padding:10,background:"#24465e",color:"#fff",fontSize:11,textAlign:"left",whiteSpace:"nowrap"};
const td:any={padding:10,borderBottom:"1px solid #edf1f5",fontSize:12,verticalAlign:"top"};
function Info({items}:any){return <div className="cp-info">{items.map(([k,v]:any)=><div key={k}><small>{k}</small><b>{v==null||v===""?"—":String(v)}</b></div>)}</div>}
function Table({headers,rows,empty}:any){return <div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:600,borderCollapse:"collapse"}}><thead><tr>{headers.map((x:string)=><th key={x} style={th}>{x}</th>)}</tr></thead><tbody>{rows.length?rows.map((r:any)=><tr key={r.id}>{r.cells.map((v:any,i:number)=><td key={i} style={td}>{v??"—"}</td>)}</tr>):<tr><td colSpan={headers.length} style={{...td,textAlign:"center",color:"#64748b"}}>{empty||"No records found."}</td></tr>}</tbody></table></div>}
export default function CustomerProfile(){
 const {customer:c,billingStatus,invoices,payments,tickets,usage,sessions,audit,messages,remarks}=useLoaderData<typeof loader>();\n const actionData=useActionData<typeof action>();
 const [params,setParams]=useSearchParams();\n const tabsContainerRef=useRef<HTMLElement|null>(null);\n const activeTabRef=useRef<HTMLAnchorElement|null>(null);
 const tabs=[["service","Service Information"],["network","Network & Product Information"],["personal","Personal Information"],["invoices","Generated & Updated Bill/Invoices"],["payments","Received Bill History"],["tickets","Complain History"],["remarks","Remarks History"],["messages","Message History"],["changelog","Customer Change Log"],["statuslog","Customer Enable/Disable Log"],["sales","Product & Service Sales Invoices"],["usage","Usage & Sessions"]];
 const active=params.get("tab")||"service";
 const title=tabs.find(([k])=>k===active)?.[1]||"Service Information";
 const setTab=(k:string)=>setParams(k==="service"?{}:{tab:k});\n useEffect(()=>{activeTabRef.current?.scrollIntoView({block:"nearest",inline:"center",behavior:"smooth"});},[active]);
 const info=(items:any)=><Info items={items}/>;
 const section=(name:string,body:any)=><section style={{marginBottom:18}}><h2 className="cp-bar">{name}</h2>{body}</section>;
 const invoiceRows=invoices.map((i:any)=>({id:i.id,cells:[i.invoice_number,money(i.amount),i.status,date(i.issue_date),date(i.due_date),date(i.paid_date)]}));
 const paymentRows=payments.map((p:any)=>({id:p.id,cells:[date(p.payment_date),money(p.amount),p.payment_method,p.transaction_id,p.invoice_id]}));
 const ticketRows=tickets.map((t:any)=>({id:t.id,cells:[t.ticket_number,t.subject,t.priority,t.status,date(t.created_at),date(t.updated_at)]}));
 const usageRows=usage.map((u:any)=>({id:u.date,cells:[u.date,bytes(u.download_bytes),bytes(u.upload_bytes),bytes(u.total_bytes),u.peak_download_mbps,u.online_hours,u.ip_address]}));
 const sessionRows=sessions.map((s:any,i:number)=>({id:i,cells:[date(s.session_start),date(s.session_end),s.duration_sec,bytes(s.download_bytes),bytes(s.upload_bytes),s.ip_address,s.status]}));
 return <main className="customer-profile"><style>{`
 .customer-profile{max-width:1280px;margin:auto;color:#243448;min-width:0}.cp-layout{display:grid;grid-template-columns:225px minmax(0,1fr);gap:15px;align-items:start}.cp-side,.cp-main{background:white;border:1px solid #dfe5eb;border-radius:9px;overflow:hidden}.cp-cover{height:70px;background:#21465e}.cp-avatar{width:92px;height:92px;border-radius:50%;border:5px solid white;background:#e3e9ee;color:#21465e;display:grid;place-items:center;font-size:30px;font-weight:800;margin:-43px auto 10px;position:relative}.cp-name{text-align:center;font-size:18px;margin:0 8px 12px}.cp-summary{padding:0 13px 14px}.cp-summary div{display:flex;justify-content:space-between;gap:8px;padding:8px 0;border-bottom:1px solid #edf1f5;font-size:11px}.cp-summary b{text-align:right;overflow-wrap:anywhere}.cp-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin-top:12px}.cp-summary .cp-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));width:100%;justify-content:stretch;align-items:stretch}.cp-actions a{background:#21465e;color:white;text-align:center;padding:10px 5px;border-radius:5px;font-size:11px;font-weight:700;min-width:0;overflow-wrap:anywhere}.cp-tabs{display:flex;flex-wrap:wrap;gap:0 17px;padding:12px 15px 0;border-bottom:1px solid #e5eaf0}.cp-tabs a{font-size:11px;color:#64748b;padding:9px 0;border-bottom:2px solid transparent}.cp-tabs a.active{color:#21465e;border-color:#159cc1;font-weight:800}.cp-content{padding:15px}.cp-bar{background:#21465e;color:white;border-radius:7px;padding:9px 12px;font-size:12px;margin:0 0 12px}.cp-info{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));border:1px solid #edf1f5}.cp-info>div{display:flex;justify-content:space-between;gap:10px;padding:11px;background:#f6f8fa;border-bottom:1px solid white;font-size:11px}.cp-info>div:nth-child(4n+2),.cp-info>div:nth-child(4n+3){background:#e9eef2}.cp-info small{color:#536273}.cp-info b{text-align:right;overflow-wrap:anywhere;font-weight:600}.cp-muted{font-size:11px;color:#64748b;line-height:1.5}
 @media(max-width:1100px){
  .customer-profile .cp-layout{grid-template-columns:minmax(0,1fr)!important;gap:12px}
  .customer-profile .cp-side{display:block;width:100%;min-width:0}
  .customer-profile .cp-cover{display:block;height:48px}
  .customer-profile .cp-avatar{width:68px;height:68px;margin:-32px auto 8px;font-size:23px}
  .customer-profile .cp-name{text-align:center;margin:0 8px 10px;font-size:17px}
  .customer-profile .cp-summary{padding:0 12px 12px}
  .customer-profile .cp-summary>div:not(.cp-actions){display:flex;justify-content:space-between;gap:12px}
  .customer-profile .cp-actions{display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:7px;width:100%;margin-top:12px}
  .customer-profile .cp-actions a{display:flex;align-items:center;justify-content:center;min-height:42px;padding:8px 5px;font-size:11px;white-space:normal;overflow-wrap:anywhere}
  .customer-profile .cp-main{width:100%;min-width:0}
  .customer-profile .cp-tabs{display:flex;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;gap:0 18px;padding:8px 12px 0;white-space:nowrap;scrollbar-width:thin;-webkit-overflow-scrolling:touch}
  .customer-profile .cp-tabs a{flex:0 0 auto;white-space:nowrap;padding:11px 0}
  .customer-profile .cp-content{padding:12px;min-width:0}
  .customer-profile .cp-info{grid-template-columns:repeat(2,minmax(0,1fr))}
 }
 @media(max-width:600px){
  .customer-profile .cp-info{grid-template-columns:minmax(0,1fr)}
  .customer-profile .cp-info>div{min-width:0;gap:8px}
  .customer-profile .cp-info small{max-width:48%;overflow-wrap:anywhere}
  .customer-profile .cp-info b{max-width:52%;overflow-wrap:anywhere}
  .customer-profile .cp-bar{font-size:12px}
  .customer-profile .cp-content{padding:10px}
  .customer-profile .cp-actions{grid-template-columns:repeat(2,minmax(0,1fr))!important}
 }
 @media(min-width:1101px){.customer-profile .cp-layout{grid-template-columns:225px minmax(0,1fr)}}
 `}</style>
 <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",marginBottom:12}}><div><Link to="/customers" style={{fontSize:12,color:"#2563eb"}}>← Client List</Link><div className="cp-muted">Client &gt; Client List &gt; Profile</div></div><Link to={`/customers/${c.id}/edit`} style={{background:"#21465e",color:"#fff",padding:"9px 12px",borderRadius:6,fontSize:11,fontWeight:700}}>Edit Customer</Link></div>
 <div className="cp-layout"><aside className="cp-side"><div className="cp-cover"/><div className="cp-avatar">{String(c.name||"C").trim().split(/\\s+/).slice(0,2).map((x:string)=>x[0]).join("").toUpperCase()}</div><div><h1 className="cp-name">{c.name}</h1><div className="cp-summary"><div><span>Customer Code</span><b>{c.client_code||"—"}</b></div><div><span>Client ID / PPPoE</span><b>{c.username||"—"}</b></div><div><span>Billing Status</span><b>{billingStatus||"—"}</b></div><div><span>Client Status</span><b>{c.status||"—"}</b></div><div><span>Creation Date</span><b>{date(c.created_at)}</b></div><div className="cp-actions"><a href={`tel:${encodeURIComponent(c.phone||"")}`}>Call</a><a href={`sms:${encodeURIComponent(c.phone||"")}`}>Send SMS</a><Link to="/billing">Invoice Management</Link><Link to="/billing/list">Billing List</Link><Link to="/support">Support Tickets</Link><Link to="/customers">Client List</Link></div></div></div></aside>
 <section className="cp-main"><nav className="cp-tabs" ref={tabsContainerRef}>{tabs.map(([k,label])=><a key={k} href={k==="service"?"?":"?tab="+k} ref={active===k?activeTabRef:null} className={active===k?"active":""} onClick={e=>{e.preventDefault();setTab(k);}}>{label}</a>)}</nav><div className="cp-content">
 {active==="service"&&<>{section("Internet Service Information",info([["Package",c.package_name],["Profile",c.client_profile],["Joining Date",date(c.connection_date)],["Client Type",c.client_type],["Billing Start Month",c.billing_start_month],["Username / IP",c.username],["Expire Date",c.expire_date],["Monthly Bill",money(c.monthly_bill)],["Balance Due",money(c.balance)],["Reference By",c.reference_by],["Connection Setup By",c.connected_by],["Assigned To Employees",c.assigned_to],["Server",c.server_name],["Protocol",c.protocol_type],["Connection Type",c.connection_type]]))}{section("Installation Charge Information",<p className="cp-muted">Installation-charge fields are not currently available in the customer database. No amounts are assumed.</p>)}</>}
 {active==="network"&&<>{section("Network & Product Information",info([["Zone",c.zone_name],["Sub Zone",c.sub_zone_name],["Box",c.box_name],["Server",c.server_name],["Protocol",c.protocol_type],["Connection",c.connection_type],["Device Type",c.device_type],["Vendor",c.vendor],["Device Serial",c.device_serial],["Fiber Code",c.fiber_code],["Core Number",c.core_number],["Core Color",c.core_color],["Cable Requirement (m)",c.cable_requirement_m],["Latitude",c.latitude],["Longitude",c.longitude]]))}<p className="cp-muted">Live ONU / MikroTik status will appear after the router and OLT integrations are connected.</p></>}
 {active==="personal"&&section("Personal Information",info([["Name",c.name],["Phone",c.phone],["Mobile",c.mobile_number],["Email",c.email],["Gender",c.gender],["Date of Birth",c.date_of_birth],["NID",c.nid_number],["Registration Form",c.registration_form_no],["Occupation",c.occupation],["Father",c.father_name],["Mother",c.mother_name],["District",c.district],["Upazila",c.upazila],["Present Address",c.present_address||c.address],["Permanent Address",c.permanent_address],["Road",c.road_number],["House",c.house_number],["Special Note",c.special_note]]))}
 {active==="invoices"&&section("Generated & Updated Bill / Invoices",<Table headers={["Invoice","Amount","Status","Issue Date","Due Date","Paid Date"]} rows={invoiceRows}/>)}
 {active==="payments"&&section("Received Bill History",<Table headers={["Date","Amount","Method","Transaction ID","Invoice ID"]} rows={paymentRows}/>)}
 {active==="tickets"&&section("Complain History",<Table headers={["Ticket","Subject","Priority","Status","Created","Updated"]} rows={ticketRows}/>)}
 {active==="usage"&&<>{section("Daily Data Usage",<Table headers={["Date","Download","Upload","Total","Peak Mbps","Online Hours","IP"]} rows={usageRows}/>)}{section("Session History",<Table headers={["Start","End","Duration (sec)","Download","Upload","IP","Status"]} rows={sessionRows}/>)}</>}
 {active==="remarks"&&section("Remarks History",<><Form method="post" style={{display:"grid",gap:8,marginBottom:14}}><label htmlFor="customer-remark" style={{fontSize:12,fontWeight:700}}>Add New Remark</label><textarea id="customer-remark" name="remark" maxLength={2000} required rows={3} placeholder="Write a customer remark..." style={{width:"100%",boxSizing:"border-box",padding:10,border:"1px solid #cbd5e1",borderRadius:7,font:"inherit",fontSize:12}}/>{actionData?.remarkError&&<p role="alert" style={{color:"#b91c1c",fontSize:12}}>{actionData.remarkError}</p>}{actionData?.remarkSaved&&<p role="status" style={{color:"#047857",fontSize:12}}>Remark saved.</p>}<div><button type="submit" style={{background:"#21465e",color:"#fff",border:0,borderRadius:6,padding:"9px 14px",fontWeight:700}}>Save Remark</button></div></Form><h3 style={{fontSize:12,margin:"12px 0 8px"}}>Remark History</h3><Table headers={["Date","Remark","Added By"]} rows={remarks.map((r:any)=>({id:r.id,cells:[date(r.created_at),r.remark,r.created_by||"—"]}))} empty="No historical remarks recorded yet."/><p className="cp-muted" style={{marginTop:8}}>Existing current remark is retained in Customer Information; new entries are stored as separate history records.</p></>)}
 {active==="messages"&&section("Message History",<Table headers={["Date","Channel","Recipient","Status","Invoice","Details"]} rows={messages.map((m:any)=>({id:m.id,cells:[date(m.created_at),m.channel,m.recipient,m.status,m.invoice_number,m.detail]}))} empty="No SMS or email delivery records found."/>) }
 {active==="changelog"&&section("Customer Change Log",<Table headers={["Date","Action","Changed Fields"]} rows={audit.map((a:any)=>({id:a.id,cells:[date(a.created_at),a.action,Object.entries(safeChanges(a.changes_json)).map(([k,v]:any)=>`${k}: ${v.from??"—"} → ${v.to??"—"}`).join("; ")]}))}/>) }
 {active==="statuslog"&&section("Customer Enable/Disable Log",<Table headers={["Date","Status Change"]} rows={audit.filter((a:any)=>{const changes=safeChanges(a.changes_json);return Object.keys(changes).some(k=>["status","billing_status"].includes(k));}).map((a:any)=>({id:a.id,cells:[date(a.created_at),Object.entries(safeChanges(a.changes_json)).filter(([k])=>["status","billing_status"].includes(k)).map(([k,v]:any)=>`${k}: ${v.from??"—"} → ${v.to??"—"}`).join("; ")]}))} empty="No customer enable/disable changes recorded."/>) }
 {active==="sales"&&section("Product & Service Sales Invoices",<p className="cp-muted">A separate product/service sales invoice source is not yet available in the database. Billing invoices are shown in the Generated & Updated Bill/Invoices tab and are not duplicated here.</p>)}
 </div></section></div></main>;
}

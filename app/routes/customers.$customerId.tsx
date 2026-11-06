import { Link, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";

export async function loader({ context, params }: LoaderFunctionArgs) {
  const id = Number(params.customerId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Response("Customer not found", { status: 404 });
  const db = (context.cloudflare.env as Env).DB;
  const customer = await db.prepare(`
    SELECT c.*, p.name AS package_name, p.speed_mbps,
      b.name AS box_name, sz.name AS sub_zone_name, z.name AS zone_name
    FROM customers c
    LEFT JOIN packages p ON p.id=c.package_id
    LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box'
    LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone'
    LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'
    WHERE c.id=?
  `).bind(id).first<any>();
  if (!customer) throw new Response("Customer not found", { status: 404 });
  const invoices = await db.prepare(`
    SELECT id, invoice_number, amount, status, issue_date, due_date, paid_date
    FROM invoices WHERE customer_id=? ORDER BY id DESC LIMIT 10
  `).bind(id).all();
  const tickets = await db.prepare(`
    SELECT id, ticket_number, subject, priority, status, created_at
    FROM tickets WHERE customer_id=? ORDER BY id DESC LIMIT 5
  `).bind(id).all();
  return { customer, invoices: invoices.results, tickets: tickets.results };
}

const money=(v:any)=>"৳"+Number(v||0).toLocaleString("en-BD");
function Info({label,value}:any){return <div style={{padding:"10px 0",borderBottom:"1px solid #edf1f5"}}><div style={{fontSize:11,color:"#64748b",marginBottom:4}}>{label}</div><div style={{fontSize:13,fontWeight:600,overflowWrap:"anywhere"}}>{value==null||value===""?"—":String(value)}</div></div>}
export default function CustomerProfile(){
 const {customer:c,invoices,tickets}=useLoaderData<typeof loader>();
 const sections=[
  ["Personal Information",[["Name",c.name],["Gender",c.gender],["Date of Birth",c.date_of_birth],["NID",c.nid_number],["Registration Form",c.registration_form_no],["Occupation",c.occupation],["Father",c.father_name],["Mother",c.mother_name],["Note",c.special_note]]],
  ["Contact Information",[["Phone",c.phone],["Mobile",c.mobile_number],["Email",c.email],["District",c.district],["Upazila",c.upazila],["Present Address",c.present_address],["Permanent Address",c.permanent_address],["Latitude",c.latitude],["Longitude",c.longitude]]],
  ["Network & Service",[["Zone",c.zone_name],["Sub Zone",c.sub_zone_name],["Box",c.box_name],["Server",c.server_name],["Protocol",c.protocol_type],["Connection",c.connection_type],["Username",c.username],["Client Code",c.client_code],["Device",c.device_type],["Device Serial",c.device_serial],["Fiber Code",c.fiber_code]]],
  ["Billing",[["Package",c.package_name],["Monthly Bill",money(c.monthly_bill)],["Balance",money(c.balance)],["Billing Status",c.billing_status],["Client Status",c.status],["Billing Start",c.billing_start_month],["Expiry",c.expire_date]]]
 ];
 return <main style={{maxWidth:1100,margin:"0 auto",color:"#243448"}}>
  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap",marginBottom:18}}>
   <div><Link to="/customers" style={{color:"#2563eb",fontSize:12}}>← Client List</Link><h1 style={{fontSize:24,margin:"8px 0 3px"}}>{c.name}</h1><div style={{fontSize:12,color:"#64748b"}}>Customer #{c.id} · {c.phone}</div></div>
   <Link to={`/customers/${c.id}/edit`} style={{padding:"10px 15px",background:"#2563eb",color:"#fff",borderRadius:8,fontSize:13,fontWeight:600}}>Edit Client</Link><span style={{padding:"6px 12px",borderRadius:20,background:c.status==="active"?"#dcfce7":"#e2e8f0",color:c.status==="active"?"#166534":"#475569",fontSize:12}}>{c.status||"Unknown"}</span>
  </div>
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(260px,1fr))",gap:14}}>
   {sections.map(([title,items]:any)=><section key={title} style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:"14px 18px"}}><h2 style={{fontSize:15,margin:"0 0 8px"}}>{title}</h2><div style={{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))",gap:"0 16px"}}>{items.map(([label,value]:any)=><Info key={label} label={label} value={value}/>)}</div></section>)}
  </div>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:16,marginTop:15,overflowX:"auto"}}><h2 style={{fontSize:15,marginTop:0}}>Recent Invoices</h2><table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:500}}><thead><tr>{["Invoice","Amount","Status","Issue Date","Due Date"].map(x=><th key={x} style={{textAlign:"left",padding:9,background:"#f8fafc"}}>{x}</th>)}</tr></thead><tbody>{invoices.map((i:any)=><tr key={i.id}>{[i.invoice_number,money(i.amount),i.status,i.issue_date,i.due_date].map((v:any,n)=><td key={n} style={{padding:9,borderBottom:"1px solid #edf1f5"}}>{v||"—"}</td>)}</tr>)}{!invoices.length&&<tr><td colSpan={5} style={{padding:14,color:"#64748b"}}>No invoices recorded.</td></tr>}</tbody></table></section>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:16,marginTop:15}}><h2 style={{fontSize:15,marginTop:0}}>Recent Support Tickets</h2>{tickets.length?tickets.map((t:any)=><div key={t.id} style={{padding:"9px 0",borderBottom:"1px solid #edf1f5",fontSize:13}}><strong>{t.ticket_number}</strong> · {t.subject} <span style={{color:"#64748b"}}>({t.status})</span></div>):<div style={{fontSize:13,color:"#64748b"}}>No support tickets recorded.</div>}</section>
  <p style={{fontSize:11,color:"#64748b",marginTop:14}}>This is a read-only customer profile. Changes to financial balances and payment records must be made through verified billing workflows.</p>
 </main>;
}

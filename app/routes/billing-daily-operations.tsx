import { Link, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { readDailyBillingPreflight } from "../lib/daily-billing-preflight";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session)throw new Response("Authentication required",{status:401});
  if(session.role!=="admin"&&session.role!=="super_admin"&&!hasPermission(session,"billing.view"))
    throw new Response("Billing view permission required",{status:403});
  return readDailyBillingPreflight(env.DB,new Date());
}

export default function DailyBillingOperations(){
  const data=useLoaderData<typeof loader>();
  const cards=[
    ["Active PPPoE subscribers",data.active_pppoe,"#e6f1ff","#164e91"],
    ["Expired (review first)",data.expired_candidates,"#fff1ef","#a62d35"],
    ["Expire today",data.expiring_today,"#fff6de","#8e6000"],
    ["Expiry in three days",data.three_day_warning_candidates,"#e6f7ed","#126443"],
    ["VIP exempt",data.exempt_vip,"#eef2f7","#40516b"]
  ] as const;
  return <main style={{margin:"0 auto",maxWidth:1040,padding:"20px 16px",color:"#163252"}}>
    <Link to="/billing" style={{color:"#1167a0",fontSize:13}}>← Billing</Link>
    <h1 style={{fontSize:25,margin:"12px 0 4px"}}>Daily Billing & Expiry Preview</h1>
    <p style={{fontSize:13,color:"#52657e",margin:"0 0 18px"}}>
      Asia/Dhaka: {data.date_dhaka} · Scheduled daily preflight at 12:05 AM (UTC 18:05)
    </p>
    <section aria-label="Daily billing candidates" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:12}}>
      {cards.map(([label,value,bg,fg])=><div key={label} style={{background:bg,color:fg,borderRadius:12,padding:16,border:"1px solid #d9e5ee"}}>
        <div style={{fontSize:13,fontWeight:700}}>{label}</div>
        <strong style={{display:"block",fontSize:30,marginTop:10}}>{value.toLocaleString("en-BD")}</strong>
      </div>)}
    </section>
    <section style={{marginTop:16,background:"#fff",border:"1px solid #dbe5f0",borderRadius:12,padding:16}}>
      <h2 style={{fontSize:17,margin:"0 0 8px"}}>Safety controls</h2>
      <p style={{fontSize:13,margin:0,color:"#40516b"}}>
        Read-only preview. Expiring subscribers for the 3-day warning are calculated for {data.expiry_warning_date}.
        No customer is disabled, no SMS is sent, no invoice is generated and no BTRC, session,
        payment or audit history is deleted by this preflight.
      </p>
      <p style={{fontSize:13,margin:"10px 0 0",color:"#40516b"}}>
        Existing five-minute invoice schedule, grace periods, VIP protections, payments and Router Agent commands are unchanged.
      </p>
    </section>
  </main>;
}

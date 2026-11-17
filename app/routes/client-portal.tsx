import { useUiLanguage } from "../lib/use-ui-language";
import { useEffect, useState } from "react";
import { redirect, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { type AuthEnv } from "../lib/auth.server";
import { getClientSession } from "../lib/client-auth.server";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getClientSession(env,request);
  if(!session) throw redirect("/client/login");
  const customer=await env.DB.prepare(`
    SELECT c.id,c.name,c.client_code,c.pppoe_username,c.phone,c.email,c.address,c.status,
      c.connection_date,c.created_at,c.monthly_bill,c.expire_date,c.billing_status,
      c.client_type,c.reference_by,c.customer_photo_key,p.name AS package_name,p.display_on_profile
    FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=? LIMIT 1
  `).bind(session.customerId).first<any>();
  if(!customer) throw redirect("/client/login");
  let audit:any[]=[];
  try {
    const rows=await env.DB.prepare(`
      SELECT a.id,a.action,a.changes_json,a.created_at,s.name AS staff_name
      FROM customer_audit_logs a
      LEFT JOIN staff s ON s.id=CAST(json_extract(a.changes_json,'$.created_by_staff_id') AS INTEGER)
      WHERE a.customer_id=? ORDER BY a.created_at DESC,a.id DESC LIMIT 50
    `).bind(session.customerId).all();
    audit=Array.isArray(rows.results)?rows.results:[];
  } catch(error) { console.error("Client portal change log unavailable",error); }
  const hasCreated=audit.some((a:any)=>a.action==="customer_created");
  if(!hasCreated && customer.created_at) audit.unshift({id:"created-fallback",action:"customer_created",created_at:customer.created_at,staff_name:null,changes_json:"{}"});
  const graphAccess=await env.DB.prepare("SELECT is_enabled FROM customer_usage_graph_access WHERE customer_id=?").bind(session.customerId).first<{is_enabled:number}>();
  return {customer,audit,canViewUsageGraph:!graphAccess||Number(graphAccess.is_enabled)===1};
}
export default function ClientPortalPage() {
    const { t } = useUiLanguage();
const {customer,audit,canViewUsageGraph}=useLoaderData<typeof loader>();
  const [busy,setBusy]=useState(false);
  const [nid,setNid]=useState("Loading…");
  const [nidAvailable,setNidAvailable]=useState(false);
  const [password,setPassword]=useState("");
  const [revealed,setRevealed]=useState(false);
  const [nidError,setNidError]=useState("");
  const [locationStatus,setLocationStatus]=useState("");
  const [locationBusy,setLocationBusy]=useState(false);
  useEffect(()=>{
    let active=true;
    fetch("/api/client/nid",{credentials:"same-origin",cache:"no-store"})
      .then(async response=>({ok:response.ok,data:await response.json()}))
      .then(({ok,data})=>{if(!active)return;if(!ok||!data.success){setNid("Unavailable");setNidError(data.error||"NID unavailable");return;}setNidAvailable(Boolean(data.available));setNid(data.maskedNid||"Not added yet");})
      .catch(()=>{if(active){setNid("Unavailable");setNidError("Could not load NID details.");}});
    return ()=>{active=false;};
  },[]);
  function updateMyLocation(){
    setLocationStatus("");
    if(!navigator.geolocation){setLocationStatus(t("GPS and location services are not available in this browser."));return;}
    setLocationBusy(true);
    setLocationStatus(t("Requesting GPS permission… Please allow it."));
    navigator.geolocation.getCurrentPosition(async position=>{
      try{
        const response=await fetch("/api/client/location",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({latitude:position.coords.latitude,longitude:position.coords.longitude,accuracy:position.coords.accuracy})});
        const data=await response.json();
        setLocationStatus(response.ok&&data.success?t("Your PPPoE connection was verified. Your location was updated securely."):(data.error||t("Could not update the location.")));
      }catch{setLocationStatus(t("Could not connect to the server. Please try again."));}
      finally{setLocationBusy(false);}
    },error=>{
      setLocationBusy(false);
      setLocationStatus(error.code===1?t("Location permission is required. Allow it in your browser settings."):error.code===2?t("Turn on your phone's location/GPS and try again."):t("GPS location timed out. Please try again."));
    },{enableHighAccuracy:true,maximumAge:0,timeout:20000});
  }
  async function logout() {
    setBusy(true);
    try { await fetch("/api/client/logout",{method:"POST",credentials:"same-origin"}); }
    finally { window.location.assign("/client/login"); }
  }
  async function revealNid(){
    setNidError("");
    if(!password){setNidError("Enter your portal password to verify your identity.");return;}
    setBusy(true);
    try{
      const response=await fetch("/api/client/nid",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({password})});
      const data=await response.json();
      if(!response.ok||!data.success){setNidError(data.error||"NID verification failed.");return;}
      setNid(String(data.nid));setRevealed(true);setPassword("");
    }catch{setNidError("Could not verify your identity. Please try again.");}
    finally{setBusy(false);}
  }
  return <main style={{maxWidth:900,margin:"40px auto",padding:20,color:"#243448"}}>
    <header style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"center",flexWrap:"wrap"}}>
      <div><h1 style={{fontSize:24,margin:0}}>{t("Customer Portal")}</h1><p style={{color:"#64748b"}}>Welcome, {customer.name}</p></div>
      <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}><a href="/mobile-app/android.apk" style={{padding:"9px 14px",borderRadius:6,background:"#e8f3f8",color:"#21465e",fontWeight:700,textDecoration:"none"}}>{t("Download Android App")}<//a><button onClick={logout} disabled={busy} style={{padding:"9px 14px",border:0,borderRadius:6,background:"#21465e",color:"#fff"}}>{busy?"Please wait…":"Logout"}</button></div>
    </header>
    <section style={{marginTop:18,display:"grid",gridTemplateColumns:"minmax(220px,300px) minmax(0,1fr)",gap:16,alignItems:"start"}}>
      <aside style={{background:"#fff",border:"1px solid #dbe3eb",borderRadius:10,overflow:"hidden",boxShadow:"0 2px 8px #0f172a0d"}}>
        <div style={{height:76,background:"#21465e"}}/>
        <div style={{padding:"0 18px 18px",marginTop:-34}}>
          <div style={{width:72,height:72,borderRadius:"50%",border:"3px solid #fff",background:"#e8eef3",display:"grid",placeItems:"center",fontSize:28,color:"#21465e",fontWeight:800}}>{String(customer.name||"C").trim().charAt(0).toUpperCase()}</div>
          <h2 style={{fontSize:19,fontWeight:600,margin:"12px 0 4px"}}>{customer.name}</h2>
          <div style={{fontSize:12,color:"#64748b",marginBottom:14}}>{t("Customer Profile")}<//div>
          {[["Client Code",customer.client_code],["Client ID / PPPoE",customer.pppoe_username],["Billing Status",customer.billing_status||customer.status],["Creation Date",customer.created_at]].map(([label,value])=><div key={label} style={{display:"flex",justifyContent:"space-between",gap:8,padding:"9px 0",borderTop:"1px solid #edf0f3",fontSize:12}}><b>{label}</b><span style={{textAlign:"right",overflowWrap:"anywhere"}}>{value?String(value).replace("T"," ").slice(0,19):"—"}</span></div>)}
        </div>
      </aside>
      <div style={{display:"grid",gap:14,minWidth:0}}>
        <section style={{background:"#fff",border:"1px solid #dbe3eb",borderRadius:10,overflow:"hidden"}}>
          <h2 style={{margin:0,padding:"12px 15px",background:"#21465e",color:"#fff",fontSize:14}}>{t("Internet Service Information")}<//h2>
          <div style={{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))"}}>
            {[
              ["Package",customer.package_name],["Joining Date",customer.connection_date],
              ...(customer.display_on_profile===0?[]:[["Profile",customer.package_name]]),["Client Type",customer.client_type],
              ["Username / IP",customer.pppoe_username],["Expire Date",customer.expire_date],
              ["Monthly Bill",customer.monthly_bill==null?"—":"৳"+Number(customer.monthly_bill).toLocaleString("en-BD")],
              ["Phone",customer.phone],["Email",customer.email],["Address",customer.address]
            ].map(([label,value],i)=><div key={label} style={{padding:"12px 14px",background:i%4<2?"#f0f3f6":"#fff",borderBottom:"1px solid #e7ebef",fontSize:12,minWidth:0}}><div style={{color:"#64748b",marginBottom:4}}>{label}</div><b style={{overflowWrap:"anywhere"}}>{value?String(value):"—"}</b></div>)}
          </div>
          <p style={{fontSize:11,color:"#64748b",padding:"0 14px"}}>{t("Creation Date/Time is system-generated and cannot be edited from Customer Portal. Joining Date is the service activation date.")}<//p>
        </section>
        <section style={{background:"#fff",border:"1px solid #dbe3eb",borderRadius:10,overflow:"hidden"}}>
          <h2 style={{margin:0,padding:"12px 15px",background:"#21465e",color:"#fff",fontSize:14}}>{t("Customer Change Log")}<//h2>
          <div style={{padding:14,display:"grid",gap:10}}>
            {audit.length?audit.map((entry:any)=><div key={entry.id} style={{borderBottom:"1px solid #edf0f3",paddingBottom:9,fontSize:12}}>
              <b>{entry.action==="customer_created"?"Customer Created":String(entry.action||"Customer Updated").replaceAll("_"," ")}</b>
              <div style={{color:"#64748b",marginTop:4}}>{entry.created_at?String(entry.created_at).replace("T"," ").slice(0,19):"—"}</div>
              {entry.action==="customer_created"&&<div style={{marginTop:4}}>Created by: {entry.staff_name||"Historical creator information unavailable"}</div>}
            </div>):<div style={{fontSize:12,color:"#64748b"}}>{t("No change history available.")}<//div>}
          </div>
        </section>
      </div>
    </section>
    <section style={{marginTop:16,padding:20,border:"1px solid #dbe7ef",borderRadius:10}}><h2 style={{fontSize:16,marginTop:0}}>{t("Jos AI Help")}</h2><p style={{fontSize:13,color:"#64748b"}}>{t("Ask Jos AI for help with bills and general use of the Customer Portal.")}</p><a href="/client/jos-ai" style={{display:"inline-block",padding:"9px 14px",borderRadius:7,background:"#21465e",color:"#fff"}}>{t("Open Jos AI")}</a></section>
    {canViewUsageGraph?<section style={{marginTop:16,padding:20,border:"1px solid #dbe7ef",borderRadius:10}}>
      <h2 style={{fontSize:16,marginTop:0}}>{t("My Internet Usage Graph")}<//h2>
      <p style={{fontSize:13,color:"#64748b"}}>{t("View your download and upload usage history. Other customers' or network devices' data are not shown here.")}</p>
      <a href="/client/usage" style={{display:"inline-block",padding:"10px 15px",borderRadius:8,background:"#21465e",color:"#fff",fontSize:13,fontWeight:700}}>{t("View My Usage Graph")}<//a>
    </section>:null}
    <section style={{marginTop:16,padding:20,border:"1px solid #dbe7ef",borderRadius:10}}>
      <h2 style={{fontSize:16,marginTop:0}}>{t("My Internet Connection Location")}</h2>
      <p style={{fontSize:13,color:"#64748b"}}>{t("GPS permission is required to update your location. For security, your location is saved only when your PPPoE username is found in a live MikroTik active session.")}</p>
      <button type="button" onClick={updateMyLocation} disabled={locationBusy||busy} style={{padding:"10px 14px",border:0,borderRadius:7,background:"#21465e",color:"#fff"}}>{locationBusy?t("Checking…"):t("Verify & Update My Location")}</button>
      {locationStatus&&<p role="status" style={{fontSize:13,color:"#475569",marginBottom:0}}>{locationStatus}</p>}
    </section>
    <section style={{marginTop:24,padding:20,border:"1px solid #e2e8f0",borderRadius:10}}>
      <h2 style={{fontSize:16,marginTop:0}}>{t("Account")}</h2>
      <p>Customer Code: <strong>{customer.customerCode}</strong></p>
    </section>
    <section style={{marginTop:16,padding:20,border:"1px solid #e2e8f0",borderRadius:10}}>
      <h2 style={{fontSize:16,marginTop:0}}>{t("My National ID (NID)")}</h2>
      <p style={{fontSize:13,color:"#64748b"}}>Only the NID attached to your authenticated customer account can be shown. Re-enter your portal password to reveal the full number. Each full reveal is recorded.</p>
      <p style={{fontSize:18,fontWeight:700,letterSpacing:1,margin:"14px 0"}}>{nid}</p>
      {nidAvailable&&!revealed&&<div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
        <input type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete="current-password" placeholder={t("Re-enter portal password")} style={{flex:"1 1 220px",padding:10,border:"1px solid #cbd5e1",borderRadius:6}}/>
        <button type="button" onClick={revealNid} disabled={busy} style={{padding:"10px 14px",border:0,borderRadius:6,background:"#21465e",color:"#fff"}}>{t("Verify & Reveal")}</button>
      </div>}
      {revealed&&<button type="button" onClick={()=>{setRevealed(false);setNid(nid.replace(/\d(?=\d{4})/g,"•"));}} style={{marginTop:8,padding:"8px 12px",border:"1px solid #cbd5e1",borderRadius:6,background:"#fff"}}>{t("Hide NID")}</button>}
      {nidError&&<p role="alert" style={{fontSize:12,color:"#b91c1c"}}>{nidError}</p>}
      {!nidAvailable&&!revealed&&<p style={{fontSize:12,color:"#64748b"}}>{t("Your NID has not yet been securely added to the portal.")}<//p>}
    </section>
  </main>;
}

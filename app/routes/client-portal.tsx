import { useEffect, useState } from "react";
import { redirect, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { type AuthEnv } from "../lib/auth.server";
import { getClientSession } from "../lib/client-auth.server";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const session=await getClientSession(context.cloudflare.env as AuthEnv,request);
  if(!session) throw redirect("/client/login");
  return {customer:{name:session.name,customerCode:session.clientCode}};
}
export default function ClientPortalPage() {
  const {customer}=useLoaderData<typeof loader>();
  const [busy,setBusy]=useState(false);
  const [nid,setNid]=useState("Loading…");
  const [nidAvailable,setNidAvailable]=useState(false);
  const [password,setPassword]=useState("");
  const [revealed,setRevealed]=useState(false);
  const [nidError,setNidError]=useState("");
  useEffect(()=>{
    let active=true;
    fetch("/api/client/nid",{credentials:"same-origin",cache:"no-store"})
      .then(async response=>({ok:response.ok,data:await response.json()}))
      .then(({ok,data})=>{if(!active)return;if(!ok||!data.success){setNid("Unavailable");setNidError(data.error||"NID unavailable");return;}setNidAvailable(Boolean(data.available));setNid(data.maskedNid||"Not added yet");})
      .catch(()=>{if(active){setNid("Unavailable");setNidError("Could not load NID details.");}});
    return ()=>{active=false;};
  },[]);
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
      <div><h1 style={{fontSize:24,margin:0}}>Customer Portal</h1><p style={{color:"#64748b"}}>Welcome, {customer.name}</p></div>
      <button onClick={logout} disabled={busy} style={{padding:"9px 14px",border:0,borderRadius:6,background:"#21465e",color:"#fff"}}>{busy?"Please wait…":"Logout"}</button>
    </header>
    <section style={{marginTop:16,padding:20,border:"1px solid #dbe7ef",borderRadius:10}}><h2 style={{fontSize:16,marginTop:0}}>Jos AI সহায়তা</h2><p style={{fontSize:13,color:"#64748b"}}>বিল ও Customer Portal ব্যবহারের সাধারণ নিয়ম জানতে Jos AI-কে প্রশ্ন করুন।</p><a href="/client/jos-ai" style={{display:"inline-block",padding:"9px 14px",borderRadius:7,background:"#21465e",color:"#fff"}}>Jos AI খুলুন</a></section>
    <section style={{marginTop:24,padding:20,border:"1px solid #e2e8f0",borderRadius:10}}>
      <h2 style={{fontSize:16,marginTop:0}}>Account</h2>
      <p>Customer Code: <strong>{customer.customerCode}</strong></p>
    </section>
    <section style={{marginTop:16,padding:20,border:"1px solid #e2e8f0",borderRadius:10}}>
      <h2 style={{fontSize:16,marginTop:0}}>My National ID (NID)</h2>
      <p style={{fontSize:13,color:"#64748b"}}>Only the NID attached to your authenticated customer account can be shown. Re-enter your portal password to reveal the full number. Each full reveal is recorded.</p>
      <p style={{fontSize:18,fontWeight:700,letterSpacing:1,margin:"14px 0"}}>{nid}</p>
      {nidAvailable&&!revealed&&<div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
        <input type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete="current-password" placeholder="Re-enter portal password" style={{flex:"1 1 220px",padding:10,border:"1px solid #cbd5e1",borderRadius:6}}/>
        <button type="button" onClick={revealNid} disabled={busy} style={{padding:"10px 14px",border:0,borderRadius:6,background:"#21465e",color:"#fff"}}>Verify & Reveal</button>
      </div>}
      {revealed&&<button type="button" onClick={()=>{setRevealed(false);setNid(nid.replace(/\d(?=\d{4})/g,"•"));}} style={{marginTop:8,padding:"8px 12px",border:"1px solid #cbd5e1",borderRadius:6,background:"#fff"}}>Hide NID</button>}
      {nidError&&<p role="alert" style={{fontSize:12,color:"#b91c1c"}}>{nidError}</p>}
      {!nidAvailable&&!revealed&&<p style={{fontSize:12,color:"#64748b"}}>Your NID has not yet been securely added to the portal.</p>}
    </section>
  </main>;
}

import { useState, type FormEvent } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
export default function ClientLoginPage() {
  const {language,t,toggle}=useUiLanguage();
  const [busy,setBusy]=useState(false); const [error,setError]=useState("");
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError("");
    const form=new FormData(event.currentTarget);
    if (!navigator.geolocation) { setBusy(false); setError("এই ব্রাউজারে Location Verification নেই। GPS সমর্থিত ব্রাউজার ব্যবহার করুন।"); return; }
    navigator.geolocation.getCurrentPosition(async position => {
      try {
        const response=await fetch("/api/client/login",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({customerCode:String(form.get("customerCode")||""),password:String(form.get("password")||""),latitude:position.coords.latitude,longitude:position.coords.longitude,accuracy:position.coords.accuracy})});
        const result=await response.json() as {success?:boolean;error?:string};
        if(!response.ok||!result.success){setError(result.error||"Login failed");return;}
        window.location.assign("/client");
      } catch { setError("Server connection failed. Please try again."); }
      finally { setBusy(false); }
    }, locationError => {
      setBusy(false);
      setError(locationError.code===1?"Login করতে Location Permission Allow করতে হবে।":locationError.code===2?"GPS Location পাওয়া যায়নি। Device Location চালু করে আবার চেষ্টা করুন।":"Location Verification-এর সময় শেষ হয়েছে। আবার চেষ্টা করুন।");
    }, {enableHighAccuracy:true,maximumAge:0,timeout:15000});
  }
  return <main style={{minHeight:"100vh",display:"grid",placeItems:"center",padding:20,background:"#f1f5f9"}}>
    <form onSubmit={submit} style={{width:"min(100%,420px)",background:"#fff",padding:28,borderRadius:12,boxShadow:"0 10px 35px #0f172a12"}}>
      <div role="group" aria-label={t("Select interface language")} style={{float:"right",display:"inline-flex",border:"1px solid #d6dded",borderRadius:999,overflow:"hidden",background:"#fff",marginBottom:8}}><button type="button" aria-pressed={language==="en"} onClick={()=>language!=="en"&&toggle()} style={{border:0,background:language==="en"?"#6536bd":"transparent",color:language==="en"?"#fff":"#475569",padding:"8px 12px",fontWeight:800,cursor:"pointer"}}>EN</button><button type="button" aria-pressed={language==="bn"} onClick={()=>language!=="bn"&&toggle()} style={{border:0,background:language==="bn"?"#6536bd":"transparent",color:language==="bn"?"#fff":"#475569",padding:"8px 12px",fontWeight:800,cursor:"pointer"}}>বাংলা</button></div><h1 style={{fontSize:24,color:"#21465e",margin:"0 0 8px"}}>{t("JupiterBD Customer Portal")}</h1>
      <p style={{fontSize:13,color:"#64748b",marginBottom:22}}>{t("Sign in with your Customer Code and password. Location permission is required to log in.")}</p>
      {error&&<p role="alert" style={{color:"#b91c1c",fontSize:13}}>{error}</p>}
      <label style={{display:"block",fontSize:13,fontWeight:700,marginBottom:6}}>{t("Customer Code")}</label>
      <input name="customerCode" required maxLength={40} autoComplete="username" style={{width:"100%",padding:12,border:"1px solid #cbd5e1",borderRadius:6,marginBottom:16}}/>
      <label style={{display:"block",fontSize:13,fontWeight:700,marginBottom:6}}>{t("Password")}</label>
      <input name="password" type="password" required maxLength={256} autoComplete="current-password" style={{width:"100%",padding:12,border:"1px solid #cbd5e1",borderRadius:6,marginBottom:18}}/>
      <button disabled={busy} style={{width:"100%",padding:12,border:0,borderRadius:6,background:"var(--erp-primary,#852780)",color:"#fff",fontWeight:700}}>{busy?t("Please wait…"):t("Login")}</button>
      <a href="/client/register" style={{display:"block",textAlign:"center",marginTop:12,color:"#762474"}}>{language==="bn"?"ক্লায়েন্ট রেজিস্ট্রেশন":"Client registration"}</a>
      <a href="/mobile-app/android.apk" style={{display:"block",marginTop:16,textAlign:"center",fontSize:13,color:"#176b8b",fontWeight:700}}>{t("Download JupiterBD Android App")}</a>
    </form>
  </main>;
}

import "../styles/staff-entry.css";
import {useRouteLoaderData} from "react-router";
import {imageUrl} from "../lib/ui-catalog";
import type {UiBrand} from "../lib/ui-types";
import { useState, type FormEvent } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
type Notice = { text: string; error: boolean } | null;
export default function LoginPage() {
 const brand=useRouteLoaderData<{brand:UiBrand|null}>("root")?.brand;
 const brandLogo=brand?imageUrl(brand.logoMode,brand.logoAsset,"/jupiter-logo.svg?v=20261122-ref"):"/jupiter-logo.svg?v=20261122-ref";

  const {language,t,toggle}=useUiLanguage();
 const [notice,setNotice]=useState<Notice>(null);const [busy,setBusy]=useState(false);
 async function submit(path:string,payload:Record<string,string|boolean|number>){setBusy(true);setNotice(null);try{const response=await fetch(path,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});const result=await response.json() as {success?:boolean;error?:string};if(!response.ok||!result.success){setNotice({text:result.error||"Request failed. Please try again.",error:true});return;}window.location.assign("/");}catch{setNotice({text:"Could not connect to the server. Please try again.",error:true});}finally{setBusy(false);}}
 function login(event:FormEvent<HTMLFormElement>){event.preventDefault();const form=new FormData(event.currentTarget);if(!navigator.geolocation){setNotice({text:"This browser does not support location verification. Please use a supported browser.",error:true});return;}setBusy(true);setNotice({text:"Please allow location access to securely sign in…",error:false});const sendLogin=(latitude:number,longitude:number,accuracy:number)=>void submit("/api/login",{email:String(form.get("email")||""),password:String(form.get("password")||""),rememberMe:form.get("rememberMe")==="on",latitude,longitude,accuracy});navigator.geolocation.getCurrentPosition(position=>{sendLogin(position.coords.latitude,position.coords.longitude,position.coords.accuracy);},error=>{setBusy(false);const message=error.code===1?"Location permission is required. Allow location access in your browser settings, then try again.":error.code===2?"Your location could not be determined. Enable device location and try again.":"Location verification timed out. Please try again.";setNotice({text:message,error:true});},{enableHighAccuracy:false,maximumAge:60000,timeout:5000});}
 const bn=language==="bn";
 return <main className="staff-entry">
   <aside className="staff-entry-brand" data-erp-style="login-brand">
     {brand?.bannerMode==="uploaded"&&<img className="banner" src={imageUrl(brand.bannerMode,brand.bannerAsset,"")} alt=""/>}
     {brandLogo&&<div className="entry-logo"><img src={brandLogo} alt={brand?.companyName||"Jupiter Online Services"}/></div>}
     <strong>{brand?.companyName||"Jupiter Online Services"}</strong>
     {brand?.tagline[language]&&<small>{brand.tagline[language]}</small>}
   </aside>
   <section className="entry-main">
     <nav className="entry-nav" aria-label={bn?"গ্রাহক সেবা":"Customer services"}>
       <a data-menu-key="new-connection" href="https://jupiterbd.net/#cta">{bn?"নতুন সংযোগের আবেদন":"Request New Connection"}</a>
       <a data-menu-key="client-registration" href="/client/register">{bn?"ক্লায়েন্ট রেজিস্ট্রেশন":"Client Registration"}</a>
       <div className="entry-lang" role="group" aria-label={bn?"ভাষা":"Language"}>
         <button type="button" aria-pressed={!bn} onClick={()=>bn&&toggle()}>EN</button>
         <button type="button" aria-pressed={bn} onClick={()=>!bn&&toggle()}>বাংলা</button>
       </div>
     </nav>
     <div className="entry-center"><section className="entry-card" data-erp-style="staff-login">
       <h1>{bn?"স্টাফ লগইন":"Staff sign in"}</h1>
       {notice&&<p className={"entry-message"+(notice.error?" error":"")} role={notice.error?"alert":"status"}>{t(notice.text)}</p>}
       <form id="j-staff-login" onSubmit={login}>
         <label htmlFor="j-login-email">{t("Email or username")}</label><input id="j-login-email" name="email" autoComplete="username" required maxLength={254}/>
         <label htmlFor="j-login-password">{t("Password")}</label><input id="j-login-password" name="password" type="password" autoComplete="current-password" required maxLength={256}/>
         <div className="entry-options"><label><input type="checkbox" name="rememberMe"/>{t("Remember me")}</label><a href="/forgot-password">{t("Forgot password?")}</a></div>
         <button data-erp-style="staff-login-submit" className="entry-submit" type="submit" disabled={busy}>{busy?t("Signing in…"):(bn?"লগইন করুন":"Sign in")}</button>
       </form>
       <details className="entry-note"><summary>{bn?"লগইনে লোকেশন কেন লাগে?":"Why is location used?"}</summary>
         <p>{bn?"লগইনের সময় অফিস বা কর্মস্থল যাচাইয়ের জন্য লোকেশন চাওয়া হয়। সেশন চলাকালে লোকেশন যাচাই ও সেশন বন্ধের নিয়ম আপনার স্টাফ অ্যাকাউন্টের নীতির ওপর নির্ভর করে।":"Sign-in requests your location to verify your office or duty area. Your staff policy determines how location is checked during a session and when access expires."}</p>
       </details>
     </section></div>
   </section>
 </main>;
}

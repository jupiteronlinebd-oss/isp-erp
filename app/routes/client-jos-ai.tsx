import { useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import { useLoaderData } from "react-router";
import type { FormEvent } from "react";
import { redirect } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getClientSession } from "../lib/client-auth.server";
import { type AuthEnv } from "../lib/auth.server";
export async function loader({context,request}:LoaderFunctionArgs){
 const session=await getClientSession(context.cloudflare.env as AuthEnv,request);
 if(!session) throw redirect("/client/login");
 return {customerName:session.name};
}
export default function ClientJosAiPage(){
 const {t}=useUiLanguage();
 const {customerName}=useLoaderData<typeof loader>();
 const [prompt,setPrompt]=useState("");const [answer,setAnswer]=useState("");const [error,setError]=useState("");const [busy,setBusy]=useState(false);
 async function submit(e:FormEvent){e.preventDefault();if(busy||!prompt.trim())return;setBusy(true);setError("");setAnswer("");try{const r=await fetch("/api/jos-ai",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify({prompt})});const d=await r.json() as any;if(!r.ok||!d.success)throw new Error(d.error||"Jos AI unavailable");setAnswer(d.answer||"");setPrompt("");}catch(e){setError(e instanceof Error?e.message:"Jos AI unavailable");}finally{setBusy(false);}}
 return <main style={{maxWidth:850,margin:"28px auto",padding:18,color:"#243448",display:"grid",gap:14}}>
 <header><a href="/client" style={{color:"#1e5b7a",fontSize:13}}>← {t("Customer Portal")}</a><h1 style={{margin:"12px 0 4px"}}>{t("Jos AI Help")}</h1><p style={{color:"#64748b",fontSize:14}}>{t("Welcome,")} {customerName}. {t("Ask questions about bills, packages, and general use of the Customer Portal.")}</p></header>
 <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}>
 <form onSubmit={submit} style={{display:"grid",gap:12}}><label htmlFor="client-jos-prompt" style={{fontWeight:700,fontSize:13}}>{t("Your question")}</label><textarea id="client-jos-prompt" value={prompt} onChange={e=>setPrompt(e.target.value)} maxLength={3000} rows={4} placeholder={t("Example: How do I view my bill online?")} style={{width:"100%",padding:12,border:"1px solid #cbd5e1",borderRadius:9,resize:"vertical"}}/><button disabled={busy||!prompt.trim()} style={{justifySelf:"start",border:0,borderRadius:8,padding:"11px 18px",background:"#1e415c",color:"#fff",fontWeight:700}}>{busy?t("Generating answer…"):t("Send question")}</button></form>
 {error&&<p role="alert" style={{color:"#a12626",fontSize:13}}>{error}</p>}
 {answer&&<div style={{marginTop:16,padding:14,borderRadius:9,background:"#f3f7fa",whiteSpace:"pre-wrap",lineHeight:1.7}}><strong>{t("Jos AI")}</strong><div style={{marginTop:8}}>{answer}</div></div>}
 </section><p style={{fontSize:12,color:"#64748b"}}>{t("For your security, do not enter passwords, OTPs, NID numbers, bKash/Nagad PINs, or bank details here. Jos AI cannot change your personal bill or account.")}</p>
 </main>;
}

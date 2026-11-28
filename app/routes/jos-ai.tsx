import { useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import type { FormEvent } from "react";
export default function JosAiPage(){
 const {t}=useUiLanguage();
 const [prompt,setPrompt]=useState("");const [answer,setAnswer]=useState("");const [error,setError]=useState("");const [busy,setBusy]=useState(false);
 async function submit(e:FormEvent){e.preventDefault();if(busy||!prompt.trim())return;setBusy(true);setError("");setAnswer("");try{const r=await fetch("/api/jos-ai",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify({prompt})});const d=await r.json() as any;if(!r.ok||!d.success)throw new Error(d.error||"Jos AI unavailable");setAnswer(d.answer||"");setPrompt("");}catch(e){setError(e instanceof Error?e.message:"Jos AI unavailable");}finally{setBusy(false);}}
 return <main style={{maxWidth:900,margin:"0 auto",padding:20,display:"grid",gap:16}}>
 <header><div style={{fontSize:12,color:"#64748b",fontWeight:700}}>{t("JUPITERBD ERP ASSISTANT")}</div><h1 style={{margin:"5px 0",color:"#173047"}}>{t("Jos AI")}</h1><p style={{margin:0,color:"#64748b",fontSize:14}}>{t("Ask questions about using the ERP. Jos AI cannot act outside your authorized role.")}</p></header>
 <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}>
 <form onSubmit={submit} style={{display:"grid",gap:12}}><label htmlFor="jos-prompt" style={{fontWeight:700,fontSize:13}}>{t("Your question or instruction")}</label><textarea id="jos-prompt" value={prompt} onChange={e=>setPrompt(e.target.value)} maxLength={4000} rows={4} placeholder={t("Example: How do I use Daily Bill Collection?")} style={{width:"100%",padding:12,border:"1px solid #cbd5e1",borderRadius:9,resize:"vertical"}}/><button disabled={busy||!prompt.trim()} style={{justifySelf:"start",border:0,borderRadius:8,padding:"11px 18px",background:busy?"#94a3b8":"#1e415c",color:"#fff",fontWeight:700,cursor:busy?"wait":"pointer"}}>{busy?t("Jos AI is preparing an answer…"):t("Send question")}</button></form>
 {error&&<p role="alert" style={{color:"#a12626",fontSize:13,marginTop:12}}>{error}</p>}
 {answer&&<div style={{marginTop:18,padding:14,borderRadius:9,background:"#f3f7fa",whiteSpace:"pre-wrap",lineHeight:1.7}}><strong>{t("Jos AI")}</strong><div style={{marginTop:8}}>{answer}</div></div>}
 </section><p style={{fontSize:12,color:"#64748b"}}>{t("Jos AI does not execute ERP actions. Even a Super Admin instruction is treated as a proposal first; no change is made without a separately approved workflow.")}</p>
 </main>;
}

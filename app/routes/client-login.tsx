import { useState, type FormEvent } from "react";
export default function ClientLoginPage() {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError("");
    const form=new FormData(event.currentTarget);
    try {
      const response=await fetch("/api/client/login",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({customerCode:String(form.get("customerCode")||""),password:String(form.get("password")||"")})});
      const result=await response.json() as {success?:boolean;error?:string};
      if(!response.ok||!result.success){setError(result.error||"Login failed");return;}
      window.location.assign("/client");
    } catch { setError("Server connection failed. Please try again."); }
    finally { setBusy(false); }
  }
  return <main style={{minHeight:"100vh",display:"grid",placeItems:"center",padding:20,background:"#f1f5f9"}}>
    <form onSubmit={submit} style={{width:"min(100%,420px)",background:"#fff",padding:28,borderRadius:12,boxShadow:"0 10px 35px #0f172a12"}}>
      <h1 style={{fontSize:24,color:"#21465e",margin:"0 0 8px"}}>JupiterBD Customer Portal</h1>
      <p style={{fontSize:13,color:"#64748b",marginBottom:22}}>Sign in with your Customer Code and password.</p>
      {error&&<p role="alert" style={{color:"#b91c1c",fontSize:13}}>{error}</p>}
      <label style={{display:"block",fontSize:13,fontWeight:700,marginBottom:6}}>Customer Code</label>
      <input name="customerCode" required maxLength={40} autoComplete="username" style={{width:"100%",padding:12,border:"1px solid #cbd5e1",borderRadius:6,marginBottom:16}}/>
      <label style={{display:"block",fontSize:13,fontWeight:700,marginBottom:6}}>Password</label>
      <input name="password" type="password" required maxLength={256} autoComplete="current-password" style={{width:"100%",padding:12,border:"1px solid #cbd5e1",borderRadius:6,marginBottom:18}}/>
      <button disabled={busy} style={{width:"100%",padding:12,border:0,borderRadius:6,background:"#21465e",color:"#fff",fontWeight:700}}>{busy?"Please wait…":"Login"}</button>
    </form>
  </main>;
}

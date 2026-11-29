import {useEffect,useState} from "react";
type Grant={grant_id:string;expires_at_ms:number};
export function SupportConsentPanel(){
 const [grant,setGrant]=useState<Grant|null>(null),[ready,setReady]=useState(false),[busy,setBusy]=useState(false),[consent,setConsent]=useState(false),[token,setToken]=useState(""),[error,setError]=useState("");
 useEffect(()=>{const c=new AbortController();fetch("/api/support/consent",{credentials:"same-origin",cache:"no-store",signal:c.signal}).then(async r=>{if(!r.ok)return;const j=await r.json() as {success?:boolean;grant?:Grant|null};if(j.success){setReady(true);setGrant(j.grant??null);}}).catch(()=>{});return()=>c.abort();},[]);
 async function send(action:"issue"|"revoke"){
  if(busy||action==="issue"&&!consent||action==="revoke"&&!grant)return;
  setBusy(true);setError("");setToken("");
  try{
   const r=await fetch("/api/support/consent",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(action==="issue"?{action,consent:true}:{action,grant_id:grant?.grant_id})});
   const j=await r.json() as {success?:boolean;grant?:Grant;token?:string;error?:string};
   if(!r.ok||!j.success)throw Error(j.error||"Support consent unavailable.");
   setGrant(j.grant??null);setToken(j.token??"");setConsent(false);
  }catch(e){setError(e instanceof Error?e.message:"Support consent unavailable.");}
  finally{setBusy(false);}
 }
 if(!ready)return null;
 return <section aria-label="Temporary support consent">
  <h2>Temporary support diagnostics</h2><p>Authorize installation readiness checks for at most two hours. This grant does not permit staff login, customer data, remote commands, updates or database changes.</p>
  {grant?<><p>Expires: {new Date(grant.expires_at_ms).toISOString()}</p><button type="button" disabled={busy} onClick={()=>send("revoke")}>Revoke support token</button></>:<><label><input type="checkbox" checked={consent} onChange={e=>setConsent(e.currentTarget.checked)}/>I authorize temporary read-only diagnostics.</label><button type="button" disabled={busy||!consent} onClick={()=>send("issue")}>Generate 2-hour support token</button></>}
  {token&&<div><label>Copy once — this token will not be shown again<textarea readOnly value={token}/></label><p>Provide only through your approved secure support channel. Use Authorization: Bearer on /api/support/consent-diagnostics.</p><button type="button" onClick={()=>setToken("")}>Hide token</button></div>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}

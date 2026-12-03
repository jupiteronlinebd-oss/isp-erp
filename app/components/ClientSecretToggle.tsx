import { useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";

/** Explicit, short-lived reveal through the existing audited admin action.
 * The list loader never receives a secret and rendering/scrolling fetches none. */
export function ClientSecretToggle({ customerId, allowed }: { customerId:number; allowed:boolean }) {
  const {t}=useUiLanguage();
  const fetcher=useFetcher<{revealedSecret?:string;error?:string}>();
  const [open,setOpen]=useState(false);
  const current=useRef(fetcher);current.current=fetcher;
  const pending=useRef(false);
  function conceal(){
    pending.current=false;
    if(current.current.data)delete current.current.data.revealedSecret;
    current.current.reset();setOpen(false);
  }
  useEffect(()=>{
    if(!open)return;
    const timer=window.setTimeout(conceal,30_000);
    const hidden=()=>{if(document.visibilityState!=="visible")conceal();};
    document.addEventListener("visibilitychange",hidden);
    return()=>{window.clearTimeout(timer);document.removeEventListener("visibilitychange",hidden);};
  },[open]);
  useEffect(()=>{
    if(!allowed)conceal();
    return()=>{if(current.current.data)delete current.current.data.revealedSecret;current.current.reset();pending.current=false;};
  },[customerId,allowed]);
  // A response may finish after focus/visibility concealed a pending reveal.
  // Discard it as soon as it arrives; reopening always needs a fresh audit.
  useEffect(()=>{
    if(!open&&fetcher.data?.revealedSecret){delete fetcher.data.revealedSecret;fetcher.reset();}
  },[open,fetcher.data]);
  if(!allowed)return null;
  const busy=open&&fetcher.state!=="idle";
  return <span className="client-secret" data-erp-style="item:client-secret" onBlur={event=>{
    if(!event.currentTarget.contains(event.relatedTarget as Node|null))conceal();
  }}>
    <button type="button" name="client_secret_reveal" data-menu-key="client-secret-reveal" aria-pressed={open}
      aria-label={t(open?"Hide PPPoE Secret":"Show PPPoE Secret")} title={t(open?"Hide PPPoE Secret":"Show PPPoE Secret")}
      aria-disabled={busy||undefined} aria-busy={busy||undefined} onClick={()=>{
        // Disabling a focused native button blurs it and would immediately
        // conceal this request. Keep focus while guarding pending activation.
        if(busy)return;
        if(open){conceal();return;}
        if(pending.current)return;
        pending.current=true;current.current.reset();setOpen(true);
        void fetcher.submit({intent:"reveal-secret"},{method:"post",action:`/customers/${customerId}/edit`});
      }}>
      {busy?<span aria-hidden="true" className="client-secret-spinner"/>:<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>{open&&<path d="m3 3 18 18"/>}</svg>}
    </button>
    {open&&fetcher.state==="idle"&&fetcher.data?.revealedSecret&&<code className="client-secret-value">{fetcher.data.revealedSecret}</code>}
    {open&&fetcher.data?.error&&<span className="client-secret-error" role="alert">{t(fetcher.data.error)}</span>}
  </span>;
}

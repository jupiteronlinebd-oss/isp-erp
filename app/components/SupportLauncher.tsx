import { useEffect,useState } from "react";
import { Link, useLocation } from "react-router";
export function SupportLauncher({company}:{company?:string}) {
  const [show,setShow]=useState(false);
  const location=useLocation();
  useEffect(()=>{
    let controller:AbortController|undefined;
    const refresh=()=>{
      controller?.abort();
      const current=new AbortController();controller=current;
      fetch("/api/client/support-assistant?availability=1",{cache:"no-store",signal:current.signal})
        .then(async r=>r.ok && (await r.json() as {enabled?:boolean}).enabled===true)
        .then(enabled=>{if(!current.signal.aborted)setShow(enabled);})
        .catch(()=>{if(!current.signal.aborted)setShow(false);});
    };
    const visible=()=>{if(!document.hidden)refresh();};
    setShow(false);refresh();
    window.addEventListener("focus",visible);document.addEventListener("visibilitychange",visible);
    return ()=>{controller?.abort();window.removeEventListener("focus",visible);document.removeEventListener("visibilitychange",visible);};
  },[location.pathname,location.search]);
  return show?<Link className="support-launcher" to="/client/jos-ai">{[company,"Support Assistant"].filter(Boolean).join(" ")}</Link>:null;
}

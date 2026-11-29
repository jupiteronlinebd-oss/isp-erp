import { useEffect,useState } from "react";
import { Link } from "react-router";
export function SupportLauncher({company}:{company?:string}) {
  const [show,setShow]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    fetch("/api/client/support-assistant?availability=1",{cache:"no-store",signal:controller.signal})
      .then(async r=>r.ok && (await r.json() as {enabled?:boolean}).enabled===true)
      .then(enabled=>{if(!controller.signal.aborted)setShow(enabled);}).catch(()=>{});
    return ()=>controller.abort();
  },[]);
  return show?<Link className="support-launcher" to="/client/jos-ai">{[company,"Support Assistant"].filter(Boolean).join(" ")}</Link>:null;
}

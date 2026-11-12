import {useEffect} from "react";
/**
 * ERP-session-only location security: no hidden browser-wide monitoring.
 * Browser/OS GPS permission is respected. Background tabs may throttle this monitor,
 * so the server independently rejects expired location-verification sessions.
 */
export default function SessionLocationGuard(){
 useEffect(()=>{
  let mounted=true,inFlight=false,probing=false,required:boolean|null=null,expired=false,lastVerified=Date.now();
  const expire=()=>{
   if(expired||!mounted)return;
   expired=true;
   // Navigation must not wait for a failing or offline network request.
   void fetch("/api/logout?reason=geo_timeout",{method:"POST",credentials:"same-origin",keepalive:true}).catch(()=>{});
   window.location.assign("/login?reason=location_timeout");
  };
  const probe=async()=>{
   if(!mounted||expired||probing)return;
   probing=true;
   try{
    const r=await fetch("/api/session-location",{method:"GET",credentials:"same-origin",cache:"no-store"});
    const data=await r.json() as {success?:boolean;required?:boolean};
    if(!mounted||expired)return;
    if(r.status===401){expire();return;}
    if(r.ok&&data.success){
     required=data.required===true;
     if(required)tick();
    }
   }catch{ /* retry status lookup on next cycle */ }
   finally{probing=false;}
  };
  const tick=()=>{
   if(!mounted||expired)return;
   if(required===null){void probe();return;}
   if(required===false)return;
   if(Date.now()-lastVerified>=60_000){expire();return;}
   if(inFlight)return;
   if(!navigator.geolocation)return;
   inFlight=true;
   navigator.geolocation.getCurrentPosition(async position=>{
    try{
     const r=await fetch("/api/session-location",{
      method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({
       latitude:position.coords.latitude,
       longitude:position.coords.longitude,
       accuracy:position.coords.accuracy,
       captured_at:position.timestamp
      })
     });
     const data=await r.json() as {success?:boolean;required?:boolean;should_logout?:boolean};
     if(!mounted||expired)return;
     if(data.should_logout||r.status===401||r.status===403){expire();return;}
     if(r.ok&&data.success){
      if(data.required===false){required=false;return;}
      lastVerified=Date.now();
     }
    }catch{ /* no verified response, the 60-second clock continues */ }
    finally{inFlight=false}
   },()=>{inFlight=false},{enableHighAccuracy:true,maximumAge:0,timeout:8000});
  };
  // A fresh fix and server acknowledgement must arrive within 60 seconds.
  tick();
  const retry=window.setInterval(tick,20_000);
  const deadline=window.setInterval(()=>{if(required===true&&Date.now()-lastVerified>=60_000)expire()},5000);
  const onVisible=()=>{if(document.visibilityState==="visible")tick()};
  document.addEventListener("visibilitychange",onVisible);
  return()=>{
   mounted=false;
   window.clearInterval(retry);window.clearInterval(deadline);
   document.removeEventListener("visibilitychange",onVisible);
  };
 },[]);
 return null;
}

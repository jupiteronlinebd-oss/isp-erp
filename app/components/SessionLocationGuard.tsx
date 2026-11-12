import {useEffect} from "react";
/**
 * ERP-session-only location security: no hidden browser-wide monitoring.
 * Browser/OS GPS permission is respected. Background tabs may throttle this monitor,
 * so the server independently rejects expired location-verification sessions.
 */
export default function SessionLocationGuard(){
 useEffect(()=>{
  let mounted=true,inFlight=false,required=true,expired=false,lastVerified=Date.now();
  const expire=async()=>{
   if(expired||!mounted)return;
   expired=true;
   try{await fetch("/api/logout?reason=geo_timeout",{method:"POST",credentials:"same-origin"});}
   catch{ /* server-side geo expiry rejects the session on the next request */ }
   if(mounted)window.location.assign("/login?reason=location_timeout");
  };
  const tick=()=>{
   if(!mounted||expired||!required)return;
   if(Date.now()-lastVerified>=60_000){void expire();return;}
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
     if(data.should_logout||r.status===401||r.status===403){void expire();return;}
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
  const deadline=window.setInterval(()=>{if(required&&Date.now()-lastVerified>=60_000)void expire()},5000);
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

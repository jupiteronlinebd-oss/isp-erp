import {useEffect,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
/**
 * ERP-session-only location monitoring. The server owns session validity and
 * explicit geofence policy; a delayed GPS fix or background tab is not logout.
 */
export default function SessionLocationGuard(){
 const {language}=useUiLanguage();
 const [unavailable,setUnavailable]=useState(false);
 useEffect(()=>{
  let mounted=true,inFlight=false,probing=false,required:boolean|null=null,expired=false;
  type Status={success?:boolean;required?:boolean;should_logout?:boolean};
  const notice=(value:boolean)=>{if(mounted&&!expired)setUnavailable(value);};
  const observe=(response:Response,data:Status,locationVerified=false)=>{
   // Never turn an origin/validation error, offline request or browser timer
   // into a destructive logout. Explicit server revocation remains enforced.
   if((response.status===401||response.status===403)&&data.should_logout===true){
    if(mounted&&!expired){
     expired=true;
     window.location.assign("/login?reason=session_expired");
    }
    return false;
   }
   if(!response.ok||data.success!==true||typeof data.required!=="boolean"){
    notice(true);
    return false;
   }
   required=data.required;
   if(!required||locationVerified)notice(false);
   return true;
  };
  const probe=async(retryLocation=false)=>{
   if(!mounted||expired||probing)return;
   probing=true;
   try{
    const response=await fetch("/api/session-location",{method:"GET",credentials:"same-origin",cache:"no-store"});
    const data=await response.json() as Status;
    if(!mounted||expired)return;
    if(observe(response,data)&&required&&retryLocation)tick();
   }catch{notice(true);}
   finally{probing=false;}
  };
  const tick=async()=>{
   if(!mounted||expired||document.visibilityState==="hidden")return;
   if(required===null){void probe(true);return;}
   if(required===false||inFlight)return;
   if(!navigator.geolocation){notice(true);void probe();return;}
   inFlight=true;
   if(navigator.permissions?.query){
    try{
     const permission=await navigator.permissions.query({name:"geolocation"});
     if(!mounted||expired||document.visibilityState==="hidden"){inFlight=false;return;}
     if(permission.state==="denied"){inFlight=false;notice(true);void probe();return;}
    }catch{
     // Some browsers reject Permissions API queries even when geolocation works.
     // The normal GPS callback remains authoritative; never infer revocation.
    }
   }
   if(!mounted||expired||document.visibilityState==="hidden"){inFlight=false;return;}
   try{
   navigator.geolocation.getCurrentPosition(async position=>{
    if(!mounted||expired){inFlight=false;return;}
    try{
     const response=await fetch("/api/session-location",{
      method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({
       latitude:position.coords.latitude,
       longitude:position.coords.longitude,
       accuracy:position.coords.accuracy,
       captured_at:position.timestamp
      })
     });
     const data=await response.json() as Status;
     if(mounted&&!expired)observe(response,data,true);
    }catch{notice(true);}
    finally{inFlight=false;}
   },()=>{
    inFlight=false;
    notice(true);
    // Ask the server about validity instead of inferring expiry from a missing fix.
    void probe();
   },{enableHighAccuracy:true,maximumAge:20_000,timeout:8000});
   }catch{
    // Some embedded browsers throw synchronously before invoking either GPS callback.
    // Do not leave inFlight stuck, and do not mistake a browser API failure for logout.
    inFlight=false;
    notice(true);
    // Defer the status probe until any outer in-progress probe has released its lock.
    void Promise.resolve().then(()=>probe());
   }
  };
  tick();
  const retry=window.setInterval(tick,20_000);
  const onVisible=()=>{
   if(document.visibilityState==="visible"){
    required=null;
    void probe(true);
   }
  };
  document.addEventListener("visibilitychange",onVisible);
  return()=>{
   mounted=false;
   window.clearInterval(retry);
   document.removeEventListener("visibilitychange",onVisible);
  };
 },[]);
 return unavailable?<div role="status" style={{padding:"9px 14px",background:"#fffbeb",color:"#92400e",fontSize:13,borderBottom:"1px solid #fde68a"}}>
  {language==="bn"?"লোকেশন যাচাই সাময়িকভাবে করা যাচ্ছে না। GPS ও ইন্টারনেট সংযোগ দেখুন; আবার চেষ্টা চলছে।":"Location verification is temporarily unavailable. Check GPS and your connection; retrying."}
 </div>:null;
}

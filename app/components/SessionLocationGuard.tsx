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
  let gpsAttempt=0,gpsStartedAt=0,probeAttempt=0,probeStartedAt=0,verifiedLocationRevision=0;
  const permissionTimers=new Set<number>();
  type Status={success?:boolean;required?:boolean;should_logout?:boolean};
  const notice=(value:boolean)=>{if(mounted&&!expired)setUnavailable(value);};
  const observe=(response:Response,data:Status,locationVerified=false,reportFailure=true)=>{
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
    if(reportFailure)notice(true);
    return false;
   }
   required=data.required;
   if(!required||locationVerified)notice(false);
   return true;
  };
  const probe=async(retryLocation=false)=>{
   if(!mounted||expired)return;
   // A stalled GET must not freeze GPS policy checks indefinitely. Invalidate
   // the older response before re-probing, just as we do for stalled GPS fixes.
   if(probing){
    if(Date.now()-probeStartedAt<40_000)return;
    probeAttempt++;
    probing=false;
    notice(true);
   }
   probing=true;
   probeStartedAt=Date.now();
   const attempt=++probeAttempt;
   // An older transient GET failure must not erase a newer verified GPS result.
   // Successful policy reads and explicit server revocation remain authoritative.
   const verifiedAtStart=verifiedLocationRevision;
   const current=()=>mounted&&!expired&&probeAttempt===attempt;
   try{
    const response=await fetch("/api/session-location",{method:"GET",credentials:"same-origin",cache:"no-store"});
    const data=await response.json() as Status;
    if(!current())return;
    if(observe(response,data,false,verifiedAtStart===verifiedLocationRevision)&&required&&retryLocation)tick();
   }catch{if(current()&&verifiedAtStart===verifiedLocationRevision)notice(true);}
   finally{if(current())probing=false;}
  };
  const tick=async()=>{
   if(!mounted||expired||document.visibilityState==="hidden")return;
   if(required===null){void probe(true);return;}
   if(required===false)return;
   // Embedded browsers can leave a permission request or GPS callback pending
   // indefinitely despite getCurrentPosition's timeout. Retry after two normal
   // polling intervals, but invalidate the previous attempt before doing so.
   if(inFlight){
    if(Date.now()-gpsStartedAt<40_000)return;
    gpsAttempt++;
    inFlight=false;
    notice(true);
    void probe();
   }
   let geolocation:Geolocation|undefined;
   try{geolocation=navigator.geolocation;}catch{
    notice(true);void probe();return;
   }
   if(!geolocation){notice(true);void probe();return;}
   inFlight=true;
   gpsStartedAt=Date.now();
   const attempt=++gpsAttempt;
   const current=()=>mounted&&!expired&&gpsAttempt===attempt&&document.visibilityState!=="hidden";
   const release=()=>{if(gpsAttempt===attempt)inFlight=false;};
   let timeout:number|undefined;
   try{
    // Optional browser API property access may itself throw in a WebView.
    const permissions=navigator.permissions;
    if(permissions?.query){
     // Some embedded Android browsers never settle permissions.query(); do not
     // let that optional preflight prevent a fresh, server-verified GPS sample.
     const permission=await Promise.race([
      permissions.query({name:"geolocation"}),
      new Promise<null>(resolve=>{
       timeout=window.setTimeout(()=>resolve(null),3_000);
       permissionTimers.add(timeout);
      })
     ]);
     if(!current()){release();return;}
     if(permission?.state==="denied"){release();notice(true);void probe();return;}
    }
   }catch{
    // A failed optional Permissions API preflight is not session revocation.
   }finally{
    if(timeout!==undefined){
     window.clearTimeout(timeout);
     permissionTimers.delete(timeout);
    }
   }
   if(!current()){release();return;}
   try{
    geolocation.getCurrentPosition(async position=>{
     if(!current())return;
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
      if(current()&&observe(response,data,true))verifiedLocationRevision++;
     }catch{if(current())notice(true);}
     finally{release();}
    },()=>{
     if(!current())return;
     release();
     notice(true);
     // Check session validity, never infer logout from an unavailable GPS fix.
     void probe();
    },{enableHighAccuracy:true,maximumAge:20_000,timeout:8000});
   }catch{
    if(!current())return;
    release();
    notice(true);
    void Promise.resolve().then(()=>probe());
   }
  };
  tick();
  const retry=window.setInterval(tick,20_000);
  const onVisible=()=>{
   if(document.visibilityState==="visible"){
    // Discard callbacks started in a previous foreground session.
    gpsAttempt++;
    inFlight=false;
    // The previous tab's slow GET must not overwrite foreground policy state
    // or prevent a fresh session check after returning from the background.
    probeAttempt++;
    probing=false;
    required=null;
    void probe(true);
   }
  };
  document.addEventListener("visibilitychange",onVisible);
  return()=>{
   mounted=false;
   window.clearInterval(retry);
   for(const id of permissionTimers)window.clearTimeout(id);
   permissionTimers.clear();
   document.removeEventListener("visibilitychange",onVisible);
  };
 },[]);
 return unavailable?<div role="status" style={{padding:"9px 14px",background:"#fffbeb",color:"#92400e",fontSize:13,borderBottom:"1px solid #fde68a"}}>
  {language==="bn"?"লোকেশন যাচাই সাময়িকভাবে করা যাচ্ছে না। GPS ও ইন্টারনেট সংযোগ দেখুন; আবার চেষ্টা চলছে।":"Location verification is temporarily unavailable. Check GPS and your connection; retrying."}
 </div>:null;
}

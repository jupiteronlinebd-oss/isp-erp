import {useEffect,useRef,useState} from "react";

export function useCollectorAutomation<T>(view:"backups"|"alerts",isp?:string){
 const [data,setData]=useState<T|null>(null),[error,setError]=useState(""),[notice,setNotice]=useState(""),[version,refresh]=useState(0),[busy,setBusy]=useState(false);
 const inFlight=useRef(false),url="/api/collector/automation?view="+view+(isp?"&isp="+encodeURIComponent(isp):"");
 useEffect(()=>{const controller=new AbortController();
  void fetch(url,{cache:"no-store",signal:controller.signal}).then(async response=>{const body=await response.json() as T&{error?:string};if(!response.ok)throw Error(body.error||"Collector automation unavailable.");if(!controller.signal.aborted){setData(body);setError("");}})
   .catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?error.message:"Collector automation unavailable.");});
  return()=>controller.abort();
 },[url,version]);
 async function save(body:Record<string,unknown>){
  if(inFlight.current)return;inFlight.current=true;setBusy(true);setNotice("");setError("");
  try{const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...body,...(isp?{isp}:{})})});
   const result=await response.json() as {success?:boolean;error?:string;message?:string};if(!response.ok||!result.success)throw Error(result.error||"Settings could not be saved.");
   setNotice(result.message||"Settings saved.");refresh(n=>n+1);
  }catch(error){setError(error instanceof Error?error.message:"Settings could not be saved.");}
  finally{inFlight.current=false;setBusy(false);}
 }
 return {data,error,notice,busy,save};
}

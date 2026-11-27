import {useEffect,useRef,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";

type Router={id:number;name:string;connection_mode:string};
type Pool={router_id:number;enabled:boolean;upload_bps:number;download_bps:number;targets:string[];
 revision:number;apply_state:"pending"|"applying"|"verified"|"failed"|"unconfirmed";
 applied_revision:number|null;applied_enabled:boolean|null;result_code:string|null};
type RecordView={success:true;pop:{id:number;name:string;status:string};routers:Router[];pool:Pool|null;can_manage:boolean};
type Draft={router:string;on:boolean;up:string;down:string;targets:string};
const empty:Draft={router:"",on:false,up:"",down:"",targets:""};
function asDraft(pool:Pool|null):Draft{
 return pool?{router:String(pool.router_id),on:pool.enabled,up:String(pool.upload_bps/1e6),down:String(pool.download_bps/1e6),targets:pool.targets.join("\n")}:{...empty};
}
const endpoint="/api/network/pop-bandwidth-pool";
const message:Record<string,[string,string]>={
 NO_PERMISSION:["এই POP-এর সেটিং বদলানোর অনুমতি নেই।","You do not have permission to change this POP."],
 POP_NOT_FOUND:["নির্ধারিত POP খুঁজে পাওয়া যায়নি।","This POP is unavailable in your scope."],
 INVALID_POOL_SETTINGS:["রাউটার, গতি ও সঠিক IPv4 নেটওয়ার্ক CIDR দিন।","Choose a router, valid rates, and exact IPv4 network CIDRs."],
 STALE_POOL_REVISION:["সেটিং বদলেছে। নতুন অবস্থা দেখে আবার চেষ্টা করুন।","The configuration changed. Reload before trying again."],
 ROUTER_NOT_IN_POP:["নির্বাচিত রাউটার এই POP-তে সক্রিয় নেই।","The selected router is not active in this POP."],
 DISABLE_AND_VERIFY_OLD_ROUTER_FIRST:["রাউটার বদলানোর আগে পুরোনো রাউটারে Pool বন্ধ করে যাচাই করুন।","Disable and verify the old router pool before switching routers."],
 SYNC_IN_PROGRESS:["আগের Sync এখনো চলছে।","An earlier sync is still in progress."],
 RECONCILE_REQUIRED:["আরেকবার চালানোর আগে রাউটারের বর্তমান অবস্থা যাচাই করুন।","Check the router before submitting another change."],
 OVERLAPPING_QUEUE:["ওভারল্যাপিং বা অজানা RouterOS Queue আছে। কোনো পরিবর্তন পাঠানো হয়নি।","An overlapping or unrecognized RouterOS queue was found. No change was sent."],
 FASTTRACK_MAY_BYPASS_POOL:["বর্তমান FastTrack নিয়ম Queue এড়িয়ে যেতে পারে। Pool চালু করা হয়নি।","An existing FastTrack rule may bypass the pool. The pool was not enabled."],
 PCQ_TYPE_UNVERIFIED:["রাউটারের PCQ ধরন যাচাই হয়নি।","The router's PCQ types did not match the required setup."],
 POOL_UNSUPPORTED_BY_AGENT:["বর্তমান Router Agent Pool Sync সমর্থন করে না। সংরক্ষিত API-SSL বা HTTPS REST ব্যবহার করুন।","This Router Agent has no pool-sync capability. Use a configured API-SSL or HTTPS REST route."],
 POOL_TRANSPORT_UNAVAILABLE:["Pool Sync-এর জন্য সমর্থিত সুরক্ষিত রাউটার সংযোগ নেই।","There is no supported secure router route for pool sync."],
 ROUTER_READBACK_MISMATCH:["রাউটার থেকে পরিবর্তন নিশ্চিত হয়নি। আবার পাঠানোর আগে যাচাই করুন।","The router did not confirm the change. Check it before retrying."],
 DESIRED_STATE_NOT_VERIFIED:["রাউটারের বর্তমান অবস্থা সংরক্ষিত সেটিংয়ের সঙ্গে মেলেনি। এই যাচাই কোনো পরিবর্তন করেনি।","Router state differs from the saved setting. This check did not change the router."],
};
export function PopBandwidthPoolControl({popId}:{popId:number}){
 const {language}=useUiLanguage(),bn=language==="bn";
 const words=(local:string,en:string)=>bn?local:en;
 const [open,setOpen]=useState(false),[view,setView]=useState<RecordView|null>(null),[draft,setDraft]=useState<Draft>(empty);
 const [loading,setLoading]=useState(false),[reload,setReload]=useState(0),[busy,setBusy]=useState(false);
 const [confirm,setConfirm]=useState<"apply"|"save-sync"|null>(null),[note,setNote]=useState<{kind:"ok"|"error";text:string}|null>(null);
 const epoch=useRef(0),busyRef=useRef(false);
 const set=(key:keyof Draft,value:string|boolean)=>{setDraft(d=>({...d,[key]:value}));setConfirm(null);};
 const describe=(code:unknown)=>typeof code==="string"&&message[code]?message[code][bn?0:1]:words("অবস্থা যাচাই করা যায়নি। রাউটার বা ক্লায়েন্টকে আবার কমান্ড পাঠানো হয়নি।","Could not verify the state. The request was not automatically retried.");
 useEffect(()=>{
  const generation=++epoch.current;
  if(!open){setBusy(false);busyRef.current=false;return;}
  const abort=new AbortController();
  setLoading(true);setView(null);setNote(null);setConfirm(null);setDraft(empty);setBusy(false);busyRef.current=false;
  void fetch(endpoint+"?"+new URLSearchParams({pop_id:String(popId)}),{credentials:"same-origin",cache:"no-store",signal:abort.signal})
   .then(async raw=>{const data=await raw.json();if(generation!==epoch.current)return;
    if(!raw.ok||data.success!==true||!Array.isArray(data.routers)||data.pop?.id!==popId){setNote({kind:"error",text:describe(data.code)});return;}
    setView(data);setDraft(asDraft(data.pool));
   }).catch(()=>{if(generation===epoch.current&&!abort.signal.aborted)setNote({kind:"error",text:describe(null)});})
   .finally(()=>{if(generation===epoch.current)setLoading(false);});
  return()=>{abort.abort();epoch.current++;};
 },[open,popId,reload,language]);
 const pool=view?.pool??null,dirty=JSON.stringify(draft)!==JSON.stringify(asDraft(pool));
 const needsReadback=pool?.apply_state==="unconfirmed"||pool?.apply_state==="applying";
 const router=view?.routers.find(item=>String(item.id)===draft.router),inactive=String(view?.pop.status||"").toLowerCase()!=="active";
 async function send(action:"save"|"sync"|"reconcile",syncAfterSave=false){
  if(busyRef.current||!view?.can_manage||inactive||action!=="save"&&!pool||syncAfterSave&&action!=="save")return;
  busyRef.current=true;setBusy(true);setConfirm(null);setNote(null);
  const generation=epoch.current,originalRevision=pool?.revision??0;
  const fields=action==="save"?{router_id:Number(draft.router),enabled:draft.on,upload_bps:Math.round(Number(draft.up)*1e6),download_bps:Math.round(Number(draft.down)*1e6),
     targets:draft.targets.split(/[\n,]+/).map(v=>v.trim()).filter(Boolean)}:{};
  const submit=async(operation:"save"|"sync"|"reconcile",revision:number,body:typeof fields={})=>{
   const raw=await fetch(endpoint,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({action:operation,pop_id:popId,expected_revision:revision,...body})});
   return {ok:raw.ok,data:await raw.json()};
  };
  const show=(pool:Pool)=>{setView(prior=>prior?{...prior,pool}:prior);setDraft(asDraft(pool));};
  let saved=false;
  try{
   let result=await submit(action,originalRevision,fields);
   if(generation!==epoch.current)return;
   if(result.data.pool)show(result.data.pool);
   if(syncAfterSave&&result.ok&&result.data.success===true){
    saved=true;
    const next:Pool|undefined=result.data.pool;
    const exact=next&&(next.revision===originalRevision+1||result.data.unchanged===true&&next.revision===originalRevision)
      &&next.router_id===fields.router_id&&next.enabled===fields.enabled&&next.upload_bps===fields.upload_bps&&next.download_bps===fields.download_bps
      &&Array.isArray(next.targets)&&JSON.stringify([...next.targets].sort())===JSON.stringify([...(fields.targets||[])].sort());
    if(!exact){
     setNote({kind:"error",text:words("খসড়া সংরক্ষিত, কিন্তু সংস্করণ যাচাই হয়নি। Sync পাঠানো হয়নি।","Draft saved, but its revision could not be verified. No sync was sent.")});return;
    }
    result=await submit("sync",next.revision);
    if(generation!==epoch.current)return;
    if(result.data.pool)show(result.data.pool);
   }
   setNote(result.ok&&result.data.success===true?{kind:"ok",text:
     action==="save"&&!syncAfterSave?words("খসড়া সংরক্ষিত। রাউটারে এখনো কোনো পরিবর্তন হয়নি।","Draft saved. The router has not changed."):
     words("রাউটার থেকে পড়ে অবস্থা যাচাই হয়েছে।","The router state was verified by readback.")}:{kind:"error",text:
      (saved?words("খসড়া সংরক্ষিত। ","Draft saved. "):"")+describe(result.data.code)});
  }catch{if(generation===epoch.current)setNote({kind:"error",text:(saved?words("খসড়া সংরক্ষিত। ","Draft saved. "):"")+describe(null)});}
  finally{if(generation===epoch.current){busyRef.current=false;setBusy(false);}}
 }
 const canSave=!busy&&dirty&&!needsReadback&&Boolean(router&&draft.up&&draft.down&&draft.targets.trim());
 return <details className="pop-bandwidth-pool" data-menu-key="pop-bandwidth-pool" onToggle={event=>setOpen(event.currentTarget.open)}>
  <summary>{words("শেয়ারড ব্যান্ডউইথ পুল","Shared bandwidth pool")}</summary>
  {open&&<div className="pop-bandwidth-pool__body">
   <p>{words("এই POP-এর নির্ধারিত রাউটারে একটি Parent Queue ও PCQ আপলোড এবং ডাউনলোডের মোট সীমা ভাগ করে। খসড়া শুধু ERP-তে থাকে যতক্ষণ না আপনি Apply করেন।","One Parent Queue with PCQ shares this POP's configured upload and download limits on its assigned router. A saved draft does not change the router until you apply it.")}</p>
   {loading&&<p role="status">{words("সেটিং পড়া হচ্ছে…","Loading pool settings…")}</p>}
   {note&&<p role={note.kind==="error"?"alert":"status"}>{note.text}</p>}
   {view&&<><dl><div><dt>{words("রাউটারে যাচাইকৃত অবস্থা","Verified router state")}</dt><dd>{pool?.applied_enabled===true?words("চালু","Enabled"):pool?.applied_enabled===false?words("বন্ধ","Disabled"):words("অজানা","Unknown")}{pool?.applied_revision!=null?" · "+words("সংস্করণ","Revision")+" "+pool.applied_revision:""}</dd></div>
    <div><dt>{words("খসড়া ও Sync","Draft and sync")}</dt><dd>{pool?words(({pending:"Apply বাকি",applying:"Sync চলছে",verified:"যাচাই হয়েছে",failed:"ব্যর্থ",unconfirmed:"যাচাই দরকার"})[pool.apply_state],({pending:"Pending apply",applying:"Sync in progress",verified:"Verified",failed:"Failed",unconfirmed:"Needs readback"})[pool.apply_state]):words("সেট করা নেই","Not configured")}</dd></div></dl>
    {pool?.result_code&&!note&&<p>{describe(pool.result_code)}</p>}
    <fieldset disabled={!view.can_manage||busy||inactive||needsReadback}>
     <legend>{words("পুল সেটিং","Pool settings")}</legend>
     <label>{words("এই POP-এর রাউটার","Router in this POP")} <select value={draft.router} onChange={e=>set("router",e.currentTarget.value)}><option value="">{words("নির্বাচন করুন","Choose a router")}</option>{view.routers.map(item=><option key={item.id} value={item.id}>{item.name} · {item.connection_mode}</option>)}</select></label>
     <label><input type="checkbox" checked={draft.on} onChange={e=>set("on",e.currentTarget.checked)}/> {words("পুল চালু (খসড়া)","Enable pool (draft)")}</label>
     <label>{words("মোট আপলোড Mbps","Total upload Mbps")} <input type="number" min=".001" max="100000" step=".001" value={draft.up} onChange={e=>set("up",e.currentTarget.value)}/></label>
     <label>{words("মোট ডাউনলোড Mbps","Total download Mbps")} <input type="number" min=".001" max="100000" step=".001" value={draft.down} onChange={e=>set("down",e.currentTarget.value)}/></label>
     <label>{words("এই POP-এর IPv4 নেটওয়ার্ক CIDR","IPv4 network CIDRs belonging to this POP")}
      <textarea rows={3} maxLength={528} value={draft.targets} onChange={e=>set("targets",e.currentTarget.value)}/></label>
     <small>{words("প্রতি লাইনে একটি নেটওয়ার্ক; /16 থেকে /32 পর্যন্ত, সর্বোচ্চ ১৬টি।","One network per line; /16 to /32, at most 16.")}</small>
    </fieldset>
    {view.can_manage&&!inactive&&<div className="pop-bandwidth-pool__actions">
      <button type="button" disabled={!canSave} onClick={()=>void send("save")}>{words("খসড়া সংরক্ষণ","Save draft")}</button>
      <button type="button" disabled={!canSave} onClick={()=>setConfirm("save-sync")}>{words("সংরক্ষণ ও Sync","Save & Sync")}</button>
      <button type="button" disabled={busy||!pool||dirty||needsReadback} onClick={()=>setConfirm("apply")}>{words("রাউটারে Apply","Apply to router")}</button>
      <button type="button" disabled={busy||!pool||dirty} onClick={()=>void send("reconcile")}>{words("শুধু অবস্থা যাচাই","Read back only")}</button>
    </div>}
    {confirm&&<div className="pop-bandwidth-pool__confirm">
     <p>{confirm==="save-sync"?words("খসড়া সংরক্ষণের পর এই সংস্করণটিই রাউটারে Sync হবে।","Save these settings and sync this exact revision to the selected router."):words("সংরক্ষিত সীমা এই POP-এর নির্বাচিত রাউটারে প্রয়োগ হবে।","Apply the saved pool limits on this POP's selected router.")}</p>
     <button type="button" disabled={busy} onClick={()=>void (confirm==="save-sync"?send("save",true):send("sync"))}>{confirm==="save-sync"?words("নিশ্চিত করে সংরক্ষণ ও Sync","Confirm Save & Sync"):words("নিশ্চিত করে Apply","Confirm and apply")}</button>
     <button type="button" onClick={()=>setConfirm(null)}>{words("বাতিল","Cancel")}</button>
    </div>}
   </>}
   <button type="button" disabled={busy||loading} onClick={()=>setReload(value=>value+1)}>{words("আবার পড়ুন","Reload settings")}</button>
  </div>}
 </details>;
}

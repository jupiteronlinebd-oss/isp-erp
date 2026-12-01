import { useEffect, useRef, useState } from "react";
import { Link, useLoaderData, useRouteLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import type { loader as rootLoader } from "../root";
import { assistantAccess } from "../lib/support-conversation.server";
import {useUiLanguage} from "../lib/use-ui-language";

export async function loader({context,request}:LoaderFunctionArgs){
  await assistantAccess(context.cloudflare.env,request,"portal");
  return null;
}
type Message={request_id:string;sender:string;original_message:string;flagged:number;created_at:string;revision?:number;edited_message?:string|null};
type SpeechInput={lang:string;interimResults:boolean;onresult:((event:{results:ArrayLike<ArrayLike<{transcript:string}>>})=>void)|null;
  onerror:(()=>void)|null;onend:(()=>void)|null;start():void;abort():void};
export default function ClientSupportAssistant(){
  useLoaderData<typeof loader>();
  const root=useRouteLoaderData<typeof rootLoader>("root"),{language}=useUiLanguage(),bn=language==="bn";
  const name=[root?.brand?.companyName,"Support Assistant"].filter(Boolean).join(" ");
  const [messages,setMessages]=useState<Message[]>([]),[draft,setDraft]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false);
  const [moving,setMoving]=useState(false),[address,setAddress]=useState(""),[coords,setCoords]=useState<{lat:number;lon:number}|null>(null);
  const [speech,setSpeech]=useState(false),[listen,setListen]=useState(false),[recording,setRecording]=useState(false);
  const recognition=useRef<SpeechInput|null>(null),key=useRef<{id:string;text:string}|null>(null),inFlight=useRef(false);
  useEffect(()=>{
    const w=window as Window & {SpeechRecognition?:new()=>SpeechInput;webkitSpeechRecognition?:new()=>SpeechInput};
    const Engine=w.SpeechRecognition??w.webkitSpeechRecognition;
    if(Engine){recognition.current=new Engine();setSpeech(true);}
    setListen(!!window.speechSynthesis);
    const controller=new AbortController();
    const refresh=async()=>{if(document.hidden)return;try{
      const r=await fetch("/api/client/support-assistant",{cache:"no-store",signal:controller.signal});
      if(!r.ok)throw Error();const data=await r.json() as {messages:Message[]};if(!controller.signal.aborted)setMessages(data.messages);
    }catch{if(!controller.signal.aborted)setNotice(bn?"চ্যাট লোড করা যায়নি।":"Chat could not be loaded.");}};
    void refresh();const timer=window.setInterval(refresh,30000);
    return ()=>{controller.abort();clearInterval(timer);recognition.current?.abort();window.speechSynthesis?.cancel();};
  },[bn]);
  async function send(text:string){
    if(inFlight.current||!text.trim())return;
    inFlight.current=true;setBusy(true);setNotice("");
    if(key.current?.text!==text)key.current={id:crypto.randomUUID(),text};
    const id=key.current.id;
    try{
      const r=await fetch("/api/client/support-assistant",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({requestId:id,message:text,language,address,...coords})});
      const result=await r.json() as {answer?:string;error?:string;needsAddress?:boolean;pending?:boolean;flagged?:boolean};
      if(!r.ok)throw Error(result.error || (bn?"অনুরোধ ব্যর্থ হয়েছে।":"Request failed."));
      if(result.needsAddress){setMoving(true);setDraft(text);setNotice(result.answer??"");return;}
      if(result.pending){setNotice(result.answer??"");setDraft(text);return;}
      const time=new Date().toISOString();
      setMessages(old=>[...old.filter(m=>m.request_id!==id),{request_id:id,sender:"customer",original_message:text,flagged:result.flagged?1:0,created_at:time},{request_id:id,sender:"system",original_message:result.answer??"",flagged:0,created_at:time}]);
      setDraft("");setMoving(false);setCoords(null);setAddress("");key.current=null;
    }catch(e){setNotice(e instanceof Error?e.message:"Request failed");}finally{inFlight.current=false;setBusy(false);}
  }
  const [editing,setEditing]=useState<string|null>(null),[revision,setRevision]=useState("");
  async function revise(id:string,hide=false){
    if(inFlight.current)return;
    inFlight.current=true;setBusy(true);
    try{
      const r=await fetch("/api/client/support-assistant",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({op:hide?"hide":"edit",requestId:id,message:revision,language})});
      const result=await r.json() as {error?:string};
      if(!r.ok)throw Error(result.error||(bn?"মেসেজটি পরিবর্তন করা যায়নি।":"Message could not be changed."));
      setMessages(old=>old.map(m=>m.sender==="customer"&&m.request_id===id?{...m,revision:1,edited_message:hide?null:revision}:m));
      setEditing(null);
    }catch(e){setNotice(e instanceof Error?e.message:"Request failed");}finally{inFlight.current=false;setBusy(false);}
  }
  function dictate(){
    const rec=recognition.current;if(!rec)return;if(recording){rec.abort();return;}
    rec.lang=bn?"bn-BD":"en";rec.interimResults=false;
    rec.onresult=e=>setDraft(old=>[old,e.results[0]?.[0]?.transcript].filter(Boolean).join(" ").slice(0,1600));
    rec.onerror=()=>{setRecording(false);setNotice(bn?"মাইক্রোফোন পাওয়া যায়নি।":"Microphone unavailable.");};rec.onend=()=>setRecording(false);
    try{rec.start();setRecording(true);}catch{setRecording(false);}
  }
  return <main className="support-workspace"><nav><Link to="/client">{bn?"গ্রাহক পোর্টাল":"Client Portal"}</Link> / <Link aria-current="page" to="/client/jos-ai">{name}</Link></nav><h1>{name}</h1>
    <div className="support-pills">{(bn?["বিল ও মেয়াদ","সংযোগ স্ট্যাটাস","WiFi পাসওয়ার্ড বদল","ইঁদুরে তার কাটা","রুম বদল","বাসা বদল"]:["Bill and expiry","Network status","WiFi Password Change","Fiber cable cut","Room shifting","Home shifting"]).map(label=><button key={label} type="button" disabled={busy} onClick={()=>void send(label)}>{label}</button>)}</div>
    <ol className="support-chat" aria-live="polite">{messages.map(m=><li key={m.request_id+m.sender} data-sender={m.sender}><strong>{m.sender==="customer"?(bn?"আপনি":"You"):m.sender==="staff"?(bn?"সাপোর্ট টিম":"Support team"):name}</strong><p>{m.revision?(m.edited_message??(bn?"মেসেজ সরানো হয়েছে":"Message removed")):m.original_message}</p>
      {!!m.revision&&<details><summary>{bn?"সম্পাদিত · আসল মেসেজ":"Edited (View Original)"}</summary><p>{m.original_message}</p></details>}
      {m.sender==="customer"&&!m.flagged&&<div className="support-pills">{editing===m.request_id?<><input value={revision} maxLength={1600} onChange={e=>setRevision(e.target.value)}/><button disabled={busy||!revision.trim()} onClick={()=>void revise(m.request_id)}>{bn?"সেভ":"Save"}</button></>:<button onClick={()=>{setEditing(m.request_id);setRevision(m.edited_message??m.original_message);}}>{bn?"সম্পাদনা":"Edit"}</button>}<button disabled={busy} onClick={()=>void revise(m.request_id,true)}>{bn?"সরান":"Delete"}</button></div>}
      {listen && m.sender!=="customer"&&<button type="button" onClick={()=>{speechSynthesis.cancel();const utterance=new SpeechSynthesisUtterance(m.original_message);utterance.lang=bn?"bn-BD":"en";speechSynthesis.speak(utterance);}}>{bn?"শুনুন":"Listen"}</button>}
    </li>)}</ol>
    <form onSubmit={e=>{e.preventDefault();void send(draft);}}><label>{bn?"আপনার মেসেজ":"Your message"}<textarea value={draft} maxLength={1600} required onChange={e=>{setDraft(e.target.value);setMoving(false);}} placeholder={bn?"পাসওয়ার্ড বা OTP লিখবেন না":"Keep passwords and OTPs out of chat"}/></label>
    {moving&&<fieldset><legend>{bn?"নতুন সংযোগের ঠিকানা":"New service address"}</legend><label>{bn?"ঠিকানা":"Address"}<input required maxLength={400} value={address} onChange={e=>setAddress(e.target.value)}/></label>
      <button type="button" onClick={()=>navigator.geolocation?.getCurrentPosition(p=>setCoords({lat:p.coords.latitude,lon:p.coords.longitude}),()=>setNotice(bn?"অবস্থানের অনুমতি দিন।":"Allow location access."))}>{bn?"GPS অবস্থান দিন":"Share GPS location"}</button>{coords&&<output>{coords.lat.toFixed(5)}, {coords.lon.toFixed(5)}</output>}
    </fieldset>}
    <div className="support-pills">{speech&&<button type="button" aria-pressed={recording} onClick={dictate}>{recording?(bn?"থামান":"Stop"):(bn?"মাইক্রোফোন":"Microphone")}</button>}<button type="submit" disabled={busy||!draft.trim()||moving&&!coords}>{bn?"পাঠান":"Send"}</button></div></form>
    {notice&&<p role="status">{notice}</p>}
  </main>;
}

import {Form,useActionData,useLoaderData,useRevalidator} from "react-router";
import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {useEffect,useRef,useState} from "react";
import {fieldBoard,fieldChange} from "../lib/field-dispatch.server";
import "../components/expired-portal.css";
export async function loader({context,request}:LoaderFunctionArgs){return fieldBoard(context.cloudflare.env,request)}
export async function action({context,request}:ActionFunctionArgs){return fieldChange(context.cloudflare.env,request,Object.fromEntries(await request.formData()))}
export default function FieldTasks(){
 const d=useLoaderData<typeof loader>(),out=useActionData<typeof action>(),r=useRevalidator(),[kind,setKind]=useState("support"),[sharing,setSharing]=useState(false),[notice,setNotice]=useState("");
 const watch=useRef<number|null>(null);
 useEffect(()=>{const timer=setInterval(()=>{if(document.visibilityState==="visible"&&r.state==="idle")void r.revalidate()},30000);return()=>clearInterval(timer)},[r]);
 useEffect(()=>{
  if(!sharing)return;
  let active=true;
  const send=async(data:Record<string,unknown>)=>{const response=await fetch("/api/field-tasks",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data),keepalive:data.op==="stop"});if(!response.ok)throw Error("Location sharing unavailable");return response.json() as Promise<{share?:string}>};
  const stop=()=>{if(document.hidden)setSharing(false)};
  void send({op:"start"}).then(({share})=>{if(!active){void send({op:"stop"}).catch(()=>{});return}watch.current=navigator.geolocation.watchPosition(p=>{if(active)void send({op:"position",share,latitude:p.coords.latitude,longitude:p.coords.longitude,accuracy:p.coords.accuracy,stamp:p.timestamp}).catch(()=>{setSharing(false);setNotice("Location update unavailable")})},()=>{setNotice("Location permission or signal unavailable");setSharing(false)},{enableHighAccuracy:true,maximumAge:0,timeout:20000})}).catch(()=>{setNotice("Location sharing unavailable");setSharing(false)});
  document.addEventListener("visibilitychange",stop);
  return ()=>{active=false;document.removeEventListener("visibilitychange",stop);if(watch.current!==null)navigator.geolocation.clearWatch(watch.current);void send({op:"stop"}).catch(()=>{})};
 },[sharing]);
 return <main className="support-workspace"><h1>Field dispatch</h1>{(out?.message||notice)&&<p role="status">{notice||out?.message}</p>}
 {d.manage&&<section className="expired-editor"><h2>Assign field work</h2><Form method="post" className="expired-grid"><input type="hidden" name="op" value="assign"/><input type="hidden" name="ref" value={d.ref}/><label>Visit<select name="kind" value={kind} onChange={e=>setKind(e.target.value)}><option value="support">Support ticket</option><option value="connection">New connection</option></select></label><label>Customer code<input name="customer" required/></label>{kind==="support"&&<label>Ticket number<input name="ticket" required/></label>}<label>Technician<select name="staff" required>{d.staff.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label><button>Assign</button></Form></section>}
 {d.work&&d.tasks.some(t=>!t.completed_at&&t.assigned_to===d.staffId)&&<button onClick={()=>setSharing(!sharing)}>{sharing?"Stop sharing location":"Share my location during this visit"}</button>}
 {d.manage&&d.positions.length>0&&<section><h2>Technicians sharing location</h2>{d.positions.map(p=><p key={p.name+p.observed_ms}>{p.name} · {p.latitude.toFixed(5)}, {p.longitude.toFixed(5)} · ±{Math.round(p.accuracy)} m · {new Date(p.observed_ms).toLocaleTimeString()}</p>)}</section>}
 {d.tasks.map(task=><article key={task.id} className="expired-editor"><h2>{task.customer} · {task.ticket_number||"New connection"}</h2><p>{task.technician} · {task.client_code} · {task.completed_at||"Assigned"}</p>{!task.completed_at&&task.assigned_to===d.staffId&&d.work&&d.otpAvailable&&<Form method="post"><input type="hidden" name="task" value={task.id}/><button name="op" value="send" formNoValidate>Send completion code</button> <label>Customer code from SMS <input name="code" inputMode="numeric" pattern="[0-9]{6}" autoComplete="off" required/></label><button name="op" value="complete">Confirm completion</button></Form>}</article>)}</main>
}

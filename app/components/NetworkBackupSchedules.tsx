import {useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
import {useCollectorAutomation} from "./CollectorAutomation";
import type {backupScheduleBoard} from "../lib/network-backup-schedule.server";
type Board=Awaited<ReturnType<typeof backupScheduleBoard>>;
export default function NetworkBackupSchedules({isp}:{isp?:string}){
 const {language}=useUiLanguage(),tr=(en:string,bn:string)=>language==="bn"?bn:en;
 const state=useCollectorAutomation<Board>("backups",isp),[selected,select]=useState(""),[newEnabled,setNewEnabled]=useState(false);
 const board=state.data?.available?state.data:null,key=(d:{family:string;device_id:number})=>d.family+":"+d.device_id;
 const chosen=board?.devices.find(d=>key(d)===selected),saved=board?.schedules.find(d=>key(d)===selected);
 return <section className="network-backups" data-erp-style="collector.backup-schedules" data-section-key="collector-backup-schedules">
  <h3>{tr("Automatic device backups","স্বয়ংক্রিয় ডিভাইস ব্যাকআপ")}</h3>
  <p>{tr("Schedules start OFF. Eligible routers and OLT/switch collector profiles must already have a verified encrypted capture. Paused collection also pauses automatic capture.","Schedule শুরুতে বন্ধ থাকে। রাউটার এবং OLT/সুইচের কালেক্টর প্রোফাইলে আগে যাচাইকৃত encrypted capture থাকতে হবে। Collection বন্ধ থাকলে স্বয়ংক্রিয় capture-ও বন্ধ থাকবে।")}</p>
  <p>{tr("Checked every five minutes. A queued request is complete only after its stored backup receipt appears in history.","প্রতি পাঁচ মিনিটে যাচাই হয়। ইতিহাসে সংরক্ষিত ব্যাকআপের রসিদ এলে অনুরোধ সম্পন্ন হয়েছে।")}</p>
  {state.error&&<p role="alert">{state.error}</p>}{state.notice&&<p role="status">{state.notice}</p>}
  {!state.data&&!state.error&&<p>{tr("Loading schedules…","Schedule লোড হচ্ছে…")}</p>}
  {state.data&&!state.data.available&&<p>{state.data.message}</p>}
  {board?.canManage&&<><label>{tr("Device","ডিভাইস")}<select data-menu-key="backup.schedule.device" value={selected} onChange={e=>{select(e.target.value);setNewEnabled(false);}}><option value="">{tr("Choose a verified device","যাচাইকৃত ডিভাইস বাছুন")}</option>
   {board.devices.map(d=><option key={key(d)} value={key(d)}>{d.name} · {d.kind}</option>)}
   {board.schedules.filter(d=>!board.devices.some(v=>key(v)===key(d))).map(d=><option key={key(d)} value={key(d)}>{key(d)} · {tr("capture unavailable","capture প্রস্তুত নয়")}</option>)}
  </select></label>
  {selected&&<form key={selected+":"+(saved?.revision??0)} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget),target=chosen??saved;if(!target)return;
   void state.save({operation:"backup-schedule",family:target.family,device_id:target.device_id,enabled:f.has("enabled"),interval_minutes:Number(f.get("interval_minutes")),respect_collection_pause:true,revision:saved?.revision??0});}}>
   <fieldset disabled={state.busy}><legend>{tr("Schedule settings","Schedule সেটিংস")}</legend>
    <label className="network-backup-toggle"><input name="enabled" type="checkbox" defaultChecked={saved?.enabled===1} onChange={e=>setNewEnabled(e.target.checked)}/>{tr("Enable automatic capture","স্বয়ংক্রিয় capture চালু করুন")}</label>
    <label>{tr("Capture interval (minutes)","Capture-এর বিরতি (মিনিট)")}<input data-menu-key="backup.schedule.interval" name="interval_minutes" type="number" min={60} max={10080} step={1} required defaultValue={saved?.interval_minutes??1440}/></label>
    <button data-menu-key="backup.schedule.save" disabled={!saved&&!newEnabled}>{tr("Save schedule","Schedule সংরক্ষণ করুন")}</button>
   </fieldset>
  </form>}</>}
  {board&&!board.devices.length&&<p>{tr("No verified automatic capture adapter is ready. Complete an on-demand capture using an enrolled router or the exact collector adapter first.","যাচাইকৃত automatic capture adapter প্রস্তুত নেই। আগে নিবন্ধিত রাউটার বা নির্দিষ্ট কালেক্টর adapter দিয়ে একটি on-demand capture সম্পন্ন করুন।")}</p>}
  {!!board?.schedules.length&&<div className="network-backup-history"><table><thead><tr>{[tr("Device","ডিভাইস"),tr("Schedule","Schedule"),tr("Next check","পরবর্তী সময়"),tr("Last request","সর্বশেষ অনুরোধ")].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{board.schedules.map(s=><tr key={key(s)}><td>{board.devices.find(d=>key(d)===key(s))?.name??key(s)}</td><td>{s.enabled?tr("Enabled","চালু"):tr("Off","বন্ধ")} · {s.interval_minutes} {tr("minutes","মিনিট")}</td><td>{s.enabled?new Date(s.next_due_ms).toLocaleString(language==="bn"?"bn-BD":"en-GB"):"—"}</td><td>{s.last_status??tr("No requests yet","এখনো অনুরোধ নেই")}<small>{s.error_code}</small></td></tr>)}</tbody></table></div>}
 </section>;
}

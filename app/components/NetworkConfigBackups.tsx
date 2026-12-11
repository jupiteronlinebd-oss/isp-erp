import type {configLineDiff} from "../lib/config-line-diff";
import {useEffect,useRef,useState,type FormEvent} from "react";
import {useRevalidator} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import NetworkBackupSchedules from "./NetworkBackupSchedules";
import type {networkBackupBoard} from "../lib/network-config-backup.server";
import "./network-config-backup.css";

type Board=Awaited<ReturnType<typeof networkBackupBoard>>;
type Ready=Extract<Board,{available:true}>;
const mib=1024*1024;
async function backupRequest(body:Record<string,unknown>){
 const response=await fetch("/api/backup-settings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
 const text=await response.text();let result:{error?:string;message?:string;success?:boolean;id?:string;request_id?:string;status?:string};
 try{result=JSON.parse(text)}catch{throw Error("Backup request could not be completed.")}
 if(!response.ok||!result.success)throw Error(result.error||"Backup request failed.");
 return result;
}

/** A device-scoped entry into the existing capture flow; no second backup engine. */
export function NetworkBackupRequest({data,device,canRouterExport=false,onRequested}:{data:Board|null;device:{id:number;name:string;family:string};canRouterExport?:boolean;onRequested:()=>void}){
 const {language}=useUiLanguage(),tr=(en:string,bn:string)=>language==="bn"?bn:en;
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[accepted,setAccepted]=useState(false);
 const sending=useRef(false),requestId=useRef<string|null>(null);
 const router=device.family==="mikrotik",ready=data?.available?data:null;
 const inventory=ready?.devices.find(d=>d.id===device.id&&d.family===device.family);
 const profile=ready?.profiles.find(p=>p.vendor_key===inventory?.vendor_key);
 const canRequest=router?canRouterExport:!!(ready?.enabled&&ready.storageReady&&inventory?.canCapture&&profile?.enabled);
 async function submit(event:FormEvent){
  event.preventDefault();if(sending.current||accepted||!canRequest)return;
  sending.current=true;setBusy(true);setNotice("");
  try{
   requestId.current??=crypto.randomUUID();
   const result=await backupRequest(router?{intent:"request-router-export",router_id:device.id,confirm:true}:{intent:"network-request",device_id:device.id,request_id:requestId.current});
   setAccepted(true);setNotice(result.message||tr("Backup requested. Waiting for the device export and verification.","ব্যাকআপ অনুরোধ করা হয়েছে। ডিভাইসের এক্সপোর্ট ও যাচাইয়ের অপেক্ষায়।"));onRequested();
  }catch(error){setNotice(error instanceof Error?error.message:tr("Backup request failed.","ব্যাকআপ অনুরোধ ব্যর্থ হয়েছে।"));}
  finally{sending.current=false;setBusy(false);}
 }
 return <form className="network-backup-quick" data-erp-style="network.quick-backup" onSubmit={submit}>
  <p><strong>{device.name}</strong></p>
  <p>{router?tr("Request an export through this router's approved agent. The server checks its enrollment before accepting the request.","এই রাউটারের অনুমোদিত এজেন্টে এক্সপোর্ট অনুরোধ পাঠান। সার্ভার গ্রহণের আগে নিবন্ধন যাচাই করবে।"):
   profile?.source_kind==="collector"?tr("The assigned collector will capture the configuration with the saved vendor adapter.","নির্ধারিত কালেক্টর সংরক্ষিত ভেন্ডর অ্যাডাপ্টার দিয়ে কনফিগারেশন সংগ্রহ করবে।"):
   tr("Reserve a capture, then upload the device's exported configuration from Backup & Recovery.","ক্যাপচার সংরক্ষণ করে Backup & Recovery থেকে ডিভাইসের এক্সপোর্ট করা কনফিগারেশন আপলোড করুন।")}</p>
  {!canRequest&&<p role="status">{tr("Backup is unavailable for this device. Check its capture permission, vendor profile and private storage in Backup & Recovery.","এই ডিভাইসে ব্যাকআপ প্রস্তুত নেই। Backup & Recovery-তে অনুমতি, ভেন্ডর প্রোফাইল ও ব্যক্তিগত স্টোরেজ যাচাই করুন।")}</p>}
  <p>{tr("Requested does not mean stored. A completed capture and verified receipt confirm the backup.","অনুরোধ করা মানেই ব্যাকআপ সংরক্ষিত নয়। সম্পন্ন ক্যাপচার ও যাচাইকৃত রসিদ ব্যাকআপ নিশ্চিত করে।")}</p>
  {notice&&<p role="status">{notice}</p>}
  <div className="network-backup-quick-actions"><button data-menu-key="backup.network.quick.request" disabled={busy||accepted||!canRequest}>{busy?tr("Requesting…","অনুরোধ পাঠানো হচ্ছে…"):accepted?tr("Requested","অনুরোধ করা হয়েছে"):tr("Request backup","ব্যাকআপ অনুরোধ করুন")}</button>
   <a data-menu-key="backup.network.quick.history" href="/backup-settings">{tr("Backup history & settings","ব্যাকআপ ইতিহাস ও সেটিংস")}</a></div>
 </form>;
}
export default function NetworkConfigBackups({data,autoSchedules=false}:{data:Board;autoSchedules?:boolean}){
 if(!data.available)return null;
  return <>{autoSchedules&&<NetworkBackupSchedules/>}<BackupControls data={data}/></>;
}
function CompareVersions({data}:{data:Ready}) {
 const versions = [
   ...data.history.filter(v=>v.canDownload).map(v=>({id:v.id,device:v.device_id,family:"inventory",vendor:v.vendor_key,stamp:v.completed_ms!,
     name:data.devices.find(d=>d.id===v.device_id)?.name || v.vendor_key})),
   ...data.routerHistory.map(v=>({id:v.id,device:v.device_id,family:"mikrotik",vendor:"mikrotik",stamp:v.completed_ms,name:v.name}))
 ];
 const [before,setBefore]=useState(""), [after,setAfter]=useState("");
 const [comparison,setComparison]=useState<ReturnType<typeof configLineDiff>|null>(null), [error,setError]=useState("");
 const [busy,setBusy]=useState(false);
 const first=versions.find(v=>v.id===before);
 const sameDevice=(a:typeof versions[number],b:typeof versions[number])=>a.id!==b.id&&a.device===b.device&&a.family===b.family&&a.vendor===b.vendor;
 const choices=versions.filter(a=>versions.some(b=>sameDevice(a,b)));
 const next=first?versions.filter(v=>sameDevice(first,v)):[];
 if(!choices.length)return null;
 const label=(v:typeof versions[number])=>v.name+" · "+new Date(v.stamp).toLocaleString()+" · "+v.id.slice(0,8);
 async function compare(event:FormEvent) {
   event.preventDefault();
   if(!first||!next.some(v=>v.id===after)||busy)return;
   setBusy(true);setComparison(null);setError("");
   try {
     const query=new URLSearchParams({view:"network-diff",family:first.family,before,after});
     const response=await fetch("/api/backup-settings?"+query,{cache:"no-store"});
     if(!response.ok)throw Error();
     setComparison(await response.json());
   } catch {setError("Cannot compare these versions. Check access and stored receipts.");}
   finally {setBusy(false);}
 }
 return <form onSubmit={compare}><fieldset disabled={busy}><legend>Compare configuration versions</legend>
   <label>Earlier version<select value={before} onChange={e=>{setBefore(e.target.value);setAfter("");setComparison(null);setError("");}}><option value="">Select version</option>{choices.map(v=><option key={v.family+v.id} value={v.id}>{label(v)}</option>)}</select></label>
   <label>Compare with<select value={after} onChange={e=>{setAfter(e.target.value);setComparison(null);setError("");}}><option value="">Select version</option>{next.map(v=><option key={v.id} value={v.id}>{label(v)}</option>)}</select></label>
   <button disabled={!next.some(v=>v.id===after)} data-menu-key="backup.network.compare">Compare</button></fieldset>
   {error&&<p role="alert">{error}</p>}
   {comparison&&first&&next.some(v=>v.id===after)&&<div role="status">
     {comparison.identical?"Configuration contents are identical.":comparison.total===null?"Configuration changed. This export exceeds the detailed line limit.":
       <><p>{comparison.total} changed line groups{comparison.detailLimited?" (first 100 shown)":""}</p><ol>{comparison.ranges.map(r=><li key={r.before+":"+r.after}>Earlier line {r.before}: {r.removed} removed · Later line {r.after}: {r.added} added</li>)}</ol></>}
   </div>}
 </form>;
}
function BackupControls({data}:{data:Ready}){
 const r=useRevalidator(),inFlight=useRef(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
 const [vendor,setVendor]=useState(data.vendors[0]?.key||""),[device,setDevice]=useState(String(data.devices.find(d=>d.canCapture)?.id||""));
 const saved=data.profiles.find(p=>p.vendor_key===vendor);
 const [profile,setProfile]=useState({enabled:false,source_kind:"manual",file_format:"text",adapter_key:"",max_bytes:mib,revision:0});
 const [budget,setBudget]=useState((data.budget?.budget_bytes??0)/mib);
 useEffect(()=>{setProfile({enabled:!!saved?.enabled,source_kind:saved?.source_kind??"manual",file_format:saved?.file_format??"text",adapter_key:saved?.adapter_key??"",max_bytes:saved?.max_bytes??mib,revision:saved?.revision??0})},[vendor,saved]);
 async function send(body:Record<string,unknown>){
  if(inFlight.current)return;inFlight.current=true;setBusy(true);setNotice("");
  try{
   const result=await backupRequest(body);
   setNotice(result.message||"Backup request saved.");void r.revalidate();
  }catch(error){setNotice(error instanceof Error?error.message:"Backup request failed.")}
  finally{inFlight.current=false;setBusy(false)}
 }
 async function upload(event:FormEvent<HTMLFormElement>,id:string){
  event.preventDefault();const file=new FormData(event.currentTarget).get("configuration");
  if(!(file instanceof File)||!file.size||file.size>4*mib){setNotice("Choose a nonempty UTF-8 configuration file no larger than 4 MiB and the vendor profile limit.");return}
  try{
   const encoded=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(Error("File could not be read."));reader.onload=()=>resolve(String(reader.result).split(",",2)[1]);reader.readAsDataURL(file)});
   await send({intent:"network-upload",request_id:id,content_base64:encoded});
  }catch{setNotice("File could not be read.")}
 }
 const chosen=data.devices.find(d=>String(d.id)===device),chosenProfile=data.profiles.find(p=>p.vendor_key===chosen?.vendor_key);
 return <section data-menu-key="backup.network" className="network-backups" aria-labelledby="network-backup-title"><h2 id="network-backup-title">Multi-vendor configuration backups</h2>
  <p>Capture an exported OLT, switch or router configuration in private encrypted storage. Vendor profiles reuse your Network &amp; Device Management inventory. Existing MikroTik RouterOS exports retain their approved transport.</p>
  <p role="status">{data.enabled?"Capture feature enabled":"Capture feature off — enable Network configuration backups in Enterprise controls when ready."} · {data.storageReady?"Private storage and encryption configured":"Private backup storage or encryption key is missing"}</p>
  <p>Captures run on demand. A stored file verifies encryption and storage integrity; device syntax and hardware restore still require an isolated acceptance check.</p>
  {notice&&<p className="network-backup-notice" role="status">{notice}</p>}
  {data.canProfiles&&<details><summary>Vendor profiles and storage budget</summary>
   <form onSubmit={e=>{e.preventDefault();void send({intent:"network-budget",budget_bytes:Math.round(budget*mib)})}}>
    <fieldset disabled={busy}><legend>Capture storage reservation</legend><p>Set the bytes allocated to this feature within your existing storage allowance. Zero blocks new captures. Existing files and uncertain uploads keep their reservation and are never automatically deleted.</p>
     <label>Budget (MiB)<input name="network_backup_budget_mib" type="number" min={0} max={1024} step={1} value={budget} onChange={e=>setBudget(Number(e.target.value))} required/></label>
     <p>Currently reserved: {((data.budget?.reserved_bytes??0)/mib).toFixed(2)} MiB</p><button data-menu-key="backup.network.budget.save">Save storage budget</button></fieldset>
   </form>
   <form onSubmit={e=>{e.preventDefault();void send({intent:"network-profile",vendor_key:vendor,...profile})}}>
    <fieldset disabled={busy||!data.vendors.length}><legend>Reusable vendor capture profile</legend>
     <div className="network-backup-grid"><label>Vendor<select name="network_backup_vendor" value={vendor} onChange={e=>setVendor(e.target.value)}>{data.vendors.map(v=><option key={v.key} value={v.key}>{v.label}</option>)}</select></label>
     <label>Capture source<select name="network_backup_source" value={profile.source_kind} onChange={e=>setProfile({...profile,source_kind:e.target.value})}><option value="manual">Upload an exported file</option><option value="collector">Assigned collector adapter</option></select></label>
     <label>File format<select name="network_backup_format" value={profile.file_format} onChange={e=>setProfile({...profile,file_format:e.target.value})}><option value="text">UTF-8 text</option><option value="json">JSON</option><option value="xml">XML</option></select></label>
     <label>Maximum bytes (up to 4 MiB)<input name="network_backup_max_bytes" type="number" min={1} max={4*mib} value={profile.max_bytes} onChange={e=>setProfile({...profile,max_bytes:Number(e.target.value)})} required/></label></div>
     {profile.source_kind==="collector"&&<><label>Installed collector adapter key<input name="network_backup_adapter" value={profile.adapter_key} pattern="[a-z][a-z0-9_-]{2,63}" maxLength={64} onChange={e=>setProfile({...profile,adapter_key:e.target.value})} required/></label><p>The collector must advertise this exact read-only export adapter. Choosing a profile does not install an adapter or certify a vendor model. No device command or credential is entered here.</p></>}
     <label className="network-backup-toggle"><input name="network_backup_profile_enabled" type="checkbox" checked={profile.enabled} onChange={e=>setProfile({...profile,enabled:e.target.checked})}/>Enable this vendor profile</label><button data-menu-key="backup.network.profile.save">Save vendor profile</button>
    </fieldset>
   </form>
  </details>}
  <form onSubmit={e=>{e.preventDefault();void send({intent:"network-request",device_id:Number(device),request_id:crypto.randomUUID()})}}><fieldset disabled={busy}><legend>Request a capture</legend>
   <label>Network device<select name="network_backup_device" value={device} onChange={e=>setDevice(e.target.value)} required><option value="">Select a device</option>{data.devices.filter(d=>d.canCapture).map(d=><option key={d.id} value={d.id}>{d.name} · {d.vendor}</option>)}</select></label>
   <p>{chosenProfile?.enabled?`Source: ${chosenProfile.source_kind==='manual'?'upload exported file':'assigned collector'} · ${chosenProfile.file_format} · maximum ${(chosenProfile.max_bytes/mib).toFixed(2)} MiB`:"An enabled vendor profile is required for the selected device."}</p>
   <button data-menu-key="backup.network.request" disabled={!data.enabled||!data.storageReady||!chosen?.canCapture||!chosenProfile?.enabled}>Reserve and request capture</button>
   <small>One active request per device, at least five minutes between requests. Upload within 15 minutes; collector leases last at most two minutes.</small>
  </fieldset></form>
  <CompareVersions data={data}/>
  <div className="network-backup-history"><h3>Capture history</h3><p>Download bundles contain ciphertext. Use the repository's disaster recovery command with your separately secured backup key to authenticate and decrypt into a new local file. This page never returns the key or restores a device.</p>
   <table><thead><tr><th>Device / request</th><th>Status</th><th>Reserved storage</th><th>Actions</th></tr></thead><tbody>{data.history.map(q=><tr key={q.id}><td>{data.devices.find(d=>d.id===q.device_id)?.name}<small>{new Date(q.requested_ms).toLocaleString()}</small><small>{q.id}</small></td>
    <td>{q.status}<small>{q.source_kind}{q.error_code?" · "+q.error_code:""}</small></td><td>{(q.reserved_bytes/1024).toFixed(1)} KiB</td><td>
     {q.canUpload&&<form onSubmit={e=>{void upload(e,q.id)}}><label>Exported configuration<input type="file" name="configuration" accept=".txt,.cfg,.conf,.json,.xml" required disabled={busy}/></label><button data-menu-key="backup.network.upload" disabled={busy||!data.enabled}>Upload and verify</button></form>}
     {q.canCancel&&<button data-menu-key="backup.network.cancel" type="button" disabled={busy} onClick={()=>{void send({intent:"network-cancel",request_id:q.id})}}>Cancel pending capture</button>}
     {q.canDownload&&<a data-menu-key="backup.network.download" href={"/api/backup-settings?view=network-download&id="+encodeURIComponent(q.id)}>Download encrypted bundle</a>}
    </td></tr>)}</tbody></table>{!data.history.length&&<p>No visible capture history.</p>}
  </div>
 </section>;
}

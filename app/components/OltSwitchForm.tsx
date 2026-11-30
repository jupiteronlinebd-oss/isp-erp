import {useEffect,useRef,useState,type FormEvent} from "react";
import {fields,type Category,type Device,type Inventory,type Profile} from "../lib/olt-switch";
type Props={data:Inventory;device:Device|null;enable?:"ro"|"rw";bn:boolean;close:()=>void;save:(body:Record<string,unknown>)=>Promise<void>};
export function OltSwitchForm({data,device:d,enable,bn,close,save}:Props){
 const L=(en:string,b:string)=>bn?b:en,dialog=useRef<HTMLDialogElement>(null);
 const [ro,setRo]=useState(enable==="ro"||!!d?.snmp_ro_enabled),[rw,setRw]=useState(enable==="rw"||!!d?.snmp_rw_enabled),[version,setVersion]=useState(d?.snmp_version||"2c"),[branch,setBranch]=useState(String(d?.branch_id??""));
 const [busy,setBusy]=useState(false),[error,setError]=useState("");
 useEffect(()=>{const n=dialog.current;n?.showModal();return ()=>n?.close()},[]);
 async function submit(e:FormEvent<HTMLFormElement>){
 e.preventDefault();if(busy)return;const f=new FormData(e.currentTarget),str=(k:string)=>String(f.get(k)??"").trim(),num=(k:string)=>str(k)===""?null:Number(str(k)),profile:Profile={};
 try{for(const key of Object.keys(fields) as (keyof Profile)[]){
 const oid=str(key+".oid");if(!oid)continue;
 const scale=num(key+".scale"),values:Record<string,string>={};
 for(const pair of str(key+".values").split(",").map(s=>s.trim()).filter(Boolean)){
 const parts=pair.split("=");if(parts.length!==2||!parts.every(v=>v.trim()))throw Error(L("Enter mappings as raw=value.","ম্যাপিং raw=value আকারে দিন।"));values[parts[0].trim()]=parts[1].trim();
 }profile[key]={oid,...(scale===null?{}:{scale}),...(Object.keys(values).length?{values}:{})};
 }
 const credential=(key:string)=>version==="2c"?f.get(key+"_community")||undefined:str(key+"_user")?{user:str(key+"_user"),auth:f.get(key+"_auth"),priv:f.get(key+"_priv"),authProtocol:str(key+"_ap"),privProtocol:str(key+"_pp")}:undefined;
 setBusy(true);setError("");
 await save({revision:d?.revision,name:str("name"),device_category:d?.device_category||str("category"),host:str("host"),branch_id:num("branch"),pop_id:num("pop"),
 snmp_version:version,snmp_port:num("port"),polling_interval_sec:num("interval"),high_temp_c:num("temperature"),rx_warning_dbm:num("warn"),rx_critical_dbm:num("critical"),snmp_ro_enabled:ro,snmp_rw_enabled:rw,
 ro_credential:ro?credential("ro"):undefined,rw_credential:rw?credential("rw"):undefined,profile});
 }catch(err){setError(err instanceof Error?err.message:L("Save failed.","সেভ হয়নি।"));setBusy(false)}
 }
 const numeric=(name:string,label:string,v:number|null|undefined,required=false,step="1")=><label>{label}<input name={name} type="number" step={step} defaultValue={v??""} required={required}/></label>;
 const credentials=(key:"ro"|"rw",on:boolean)=>!on?null:version==="2c"?<label>{key==="ro"?L("Read Community","রিড কমিউনিটি"):L("Write Community","রাইট কমিউনিটি")}<input name={key+"_community"} type="password" autoComplete="new-password" required={!d||d.snmp_version!==version} placeholder={d?L("Leave blank to keep","রাখতে খালি রাখুন"):""}/></label>:
 <fieldset><legend>SNMPv3 {key.toUpperCase()} · authPriv</legend><label>USM username<input name={key+"_user"} required={!d||d.snmp_version!==version}/></label><label>Auth protocol<select name={key+"_ap"}>{["SHA","SHA-256","SHA-512"].map(v=><option key={v}>{v}</option>)}</select></label><label>Auth passphrase<input type="password" autoComplete="new-password" name={key+"_auth"}/></label><label>Privacy protocol<select name={key+"_pp"}>{["AES","AES-256"].map(v=><option key={v}>{v}</option>)}</select></label><label>Privacy passphrase<input type="password" autoComplete="new-password" name={key+"_priv"}/></label></fieldset>;
 return <dialog ref={dialog} className="os-dialog" aria-labelledby="os-form-title" onCancel={e=>{e.preventDefault();if(!busy)close()}}><form onSubmit={submit}><header><h2 id="os-form-title">{d?L("Edit Device","ডিভাইস এডিট"):L("Add Device","ডিভাইস যোগ")}</h2><button type="button" disabled={busy} onClick={close} aria-label={L("Close","বন্ধ")}>×</button></header>
 <fieldset disabled={busy} className="os-form"><label>{L("Device name","ডিভাইসের নাম")}<input name="name" defaultValue={d?.name} required maxLength={140}/></label><label>{L("Category","ধরন")}<select name="category" defaultValue={d?.device_category??data.canAdd[0]} disabled={!!d}>{(d?[d.device_category]:data.canAdd).map((c:Category)=><option key={c}>{c}</option>)}</select></label>
 <label>{L("Branch","ব্রাঞ্চ")}<select name="branch" value={branch} onChange={e=>setBranch(e.target.value)}><option value="">—</option>{data.branches.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
 <label>POP<select key={branch} name="pop" defaultValue={String(d?.branch_id??"")===branch?d?.pop_id??"":""}><option value="">—</option>{data.pops.filter(x=>String(x.branch_id??"")===branch).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
 <label>{L("Host / IP","হোস্ট / আইপি")}<input name="host" defaultValue={d?.host} required/></label><label>SNMP<select value={version} onChange={e=>setVersion(e.target.value)}><option value="2c">v2c</option><option value="3">v3 authPriv</option></select></label>
 {numeric("port",L("SNMP port","SNMP পোর্ট"),d?.snmp_port,ro||rw)}{numeric("interval",L("Polling interval (seconds)","পোলিং বিরতি (সেকেন্ড)"),d?.polling_interval_sec,ro||rw)}
 <label className="os-check"><input type="checkbox" checked={ro} onChange={e=>setRo(e.target.checked)}/>SNMP Read-Only</label><label className="os-check"><input type="checkbox" checked={rw} onChange={e=>setRw(e.target.checked)}/>SNMP Read-Write</label>
 {credentials("ro",ro)}{credentials("rw",rw)}
 {numeric("temperature",L("High temperature (°C)","উচ্চ তাপমাত্রা (°C)"),d?.high_temp_c,false,"any")}{numeric("warn",L("Warning Rx (dBm)","সতর্কতা Rx (dBm)"),d?.rx_warning_dbm,false,"any")}{numeric("critical",L("Critical Rx (dBm)","সংকটজনক Rx (dBm)"),d?.rx_critical_dbm,false,"any")}
 <details className="os-wide"><summary>{L("Vendor OID mappings","ভেন্ডর OID ম্যাপিং")}</summary><p>{L("Enter numeric OIDs. For tables, use the column OID without an instance. Map device codes to up/down, online/offline/los/dyinggasp or pon/interface/uplink.","সংখ্যায় OID দিন। টেবিলের জন্য ইনস্ট্যান্স ছাড়া কলাম OID দিন। স্ট্যাটাস বা পোর্টের ধরন ম্যাপ করুন।")}</p>
 {(Object.entries(fields) as [keyof Profile,string][]).map(([key,title])=><fieldset key={key}><legend>{title}</legend><label>OID<input name={key+".oid"} defaultValue={d?.profile?.[key]?.oid}/></label>{numeric(key+".scale","Scale",d?.profile?.[key]?.scale,false,"any")}<label>{L("Value mapping","মান ম্যাপিং")}<input name={key+".values"} defaultValue={Object.entries(d?.profile?.[key]?.values??{}).map(([k,v])=>k+"="+v).join(", ")}/></label></fieldset>)}</details></fieldset>
 {error&&<p role="alert">{error}</p>}<footer><button type="button" disabled={busy} onClick={close}>{L("Cancel","বাতিল")}</button><button className="os-primary" disabled={busy}>{L("Save Device","ডিভাইস সেভ")}</button></footer></form></dialog>;
}

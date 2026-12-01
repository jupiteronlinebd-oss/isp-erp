import {useUiLanguage} from "../lib/use-ui-language";
import { CustomerFieldMessage } from "./CustomerFieldIssues";
import {useRef,useState} from "react";
import type {ChangeEvent, CSSProperties} from "react";
import {parseKycText,detectKycDocumentType,type KycDocType,type KycFields} from "../lib/kyc-ocr.client";
import {releaseKycAutofill} from "../lib/kyc-autofill";

const box:CSSProperties={border:"1px solid #cbd5e1",borderRadius:10,padding:9,background:"#f8fafc",display:"grid",gap:7};
const label:CSSProperties={display:"grid",gap:4,fontSize:12,color:"#334155",fontWeight:600};
const input:CSSProperties={border:"1px solid #cbd5e1",borderRadius:8,padding:"7px 9px",minHeight:34,fontSize:12,background:"white",width:"100%",boxSizing:"border-box"};
const pickerButton:CSSProperties={border:"1px solid #21465e",borderRadius:8,padding:"7px 10px",minHeight:34,background:"#21465e",color:"#fff",fontWeight:700,cursor:"pointer",fontSize:12};
const types:{value:KycDocType;label:string}[]=[
 {value:"nid_smart",label:"Smart National ID (স্মার্ট NID)"},
 {value:"nid_old",label:"Old National ID (পুরোনো NID)"},
 {value:"birth_certificate",label:"Birth Certificate (জন্মনিবন্ধন)"},
 {value:"passport",label:"Passport (পাসপোর্ট)"},
 {value:"driving_license",label:"Driving License (ড্রাইভিং লাইসেন্স)"},
 {value:"student_id",label:"Student ID (শিক্ষার্থী পরিচয়পত্র)"},
 {value:"trade_license",label:"Trade License (ট্রেড লাইসেন্স)"},
 {value:"tin_certificate",label:"TIN Certificate (ই-টিআইএন)"}
];
async function compressWebP(original:File):Promise<File>{
 if(!/^image\/(?:jpeg|png|webp)$/.test(original.type))throw new Error("Use a JPG, PNG or WebP photograph, not a PDF.");
 if(original.size>10*1024*1024)throw new Error("Capture an image smaller than 10 MB.");
 const bitmap=await createImageBitmap(original);
 try{
  let width=Math.min(bitmap.width,1500),height=Math.max(1,Math.round(bitmap.height*width/bitmap.width));
  const canvas=document.createElement("canvas");
  for(const scale of [1,.92,.84,.74,.64]){
   canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
   const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Browser image compression is unavailable.");
   ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);
   ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
   for(const quality of [.82,.72,.61,.5,.41]){
    const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/webp",quality));
    if(!blob||blob.type!=="image/webp")throw new Error("WebP compression is not supported by this browser.");
    if(blob.size>0&&blob.size<=102400)
      return new File([blob],"customer-kyc-"+Date.now()+".webp",{type:"image/webp",lastModified:Date.now()});
   }
  }
  throw new Error("This document cannot be compressed below 100 KB without losing too much detail. Retake a sharp, well-lit photo cropped to the document.");
 }finally{bitmap.close();}
}
export default function CustomerKycOcr({onBusyChange,allowUpdatingExisting=false,compact=false,heading="Smart KYC"}:{heading?:string;compact?:boolean;onBusyChange?:(busy:boolean)=>void;allowUpdatingExisting?:boolean}){
 const [kind,setKind]=useState<KycDocType|null>(null);
 const {t}=useUiLanguage();
 const [status,setStatus]=useState(compact?"":"Choose Take Photo or Upload from Gallery / Files, then review extracted details before saving.");
 const [busy,setBusy]=useState(false);
 const [prepared,setPrepared]=useState(false);
 const [number,setNumber]=useState("");
 const [fields,setFields]=useState<KycFields>({});
 const [uploadedName,setUploadedName]=useState("");
 const ref=useRef<HTMLInputElement>(null); // The sole named file input submitted with the form.
 const cameraRef=useRef<HTMLInputElement>(null);
 const uploadRef=useRef<HTMLInputElement>(null);
  const autoFilled=useRef<Record<string,string>>({});
  const field=(name:string)=>{
    const el=ref.current?.closest("form")?.elements.namedItem(name);
    return el instanceof HTMLInputElement||el instanceof HTMLTextAreaElement?el:null;
  };
  const writeField=(name:string,value:string)=>{
    const el=field(name);if(!el)return;
    const prototype=el instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLTextAreaElement.prototype;
    const setter=Object.getOwnPropertyDescriptor(prototype,"value")?.set;
    if(setter)setter.call(el,value);else el.value=value;
    el.dispatchEvent(new Event("input",{bubbles:true}));
    el.dispatchEvent(new Event("change",{bubbles:true}));
  };
  const clearPreviousScan=()=>{
    releaseKycAutofill(autoFilled.current,name=>field(name)?.value,writeField);
    autoFilled.current={};
  };
 const applyScannedFields=(extracted:KycFields,replaceExisting:boolean)=>{
   if(replaceExisting)autoFilled.current={}; // Explicitly reviewed values survive another scan.
  let count=0;
  for(const [name,value] of Object.entries(extracted)){
   if(!value||name==="kyc_document_number")continue;
    const el=field(name);
    if(el
     &&(!el.value.trim()||replaceExisting)&&el.value!==value){
     // Bypass React's instance value tracker so controlled inputs (including
     // Edit Client DOB/age) receive this reviewed change through onChange.
      writeField(name,value);
      if(replaceExisting)delete autoFilled.current[name];
      else autoFilled.current[name]=value;
    count++;
   }
  }
  return count;
 };
 const changeFile=async(e:ChangeEvent<HTMLInputElement>)=>{
  const original=e.target.files?.[0];if(!original)return;
  e.target.value=""; // Selecting the same image again must still trigger processing.
   clearPreviousScan();
  if(ref.current)ref.current.value=""; // Never submit an older image after a failed replacement.
  setPrepared(false);setFields({});setKind(null);setNumber("");setUploadedName("");setStatus("Preparing locally in your browser…");
  setBusy(true);onBusyChange?.(true);
  try{
   const compressed=await compressWebP(original);
   if(!ref.current)throw new Error("File input unavailable");
   const transfer=new DataTransfer();transfer.items.add(compressed);ref.current.files=transfer.files;
   setPrepared(true);setUploadedName(original.name);setStatus("Image compressed to "+Math.round(compressed.size/1024)+" KB. Reading Bangla and English locally…");
   try{
    const {createWorker}=await import("tesseract.js");
    const worker=await createWorker("eng+ben",1,{
     workerPath:"/ocr/worker.min.js",langPath:"/ocr",corePath:"/ocr",workerBlobURL:false
    });
    let ocrText="";
    let detected:KycDocType|null=null;
    let confidence=0;
    try{
     // Prefer the original image; retry sideways/upside-down scans only when classification fails.
     const first=await worker.recognize(original);
     ocrText=first.data.text||"";
     confidence=Number.isFinite(Number(first.data.confidence))?Number(first.data.confidence):0;
     detected=detectKycDocumentType(ocrText);
     if(!detected||confidence<55){
      const bitmap=await createImageBitmap(original);
      try{
       for(const angle of [180,90,270]){
        const sideways=angle===90||angle===270;
        const canvas=document.createElement("canvas");
        canvas.width=sideways?bitmap.height:bitmap.width;
        canvas.height=sideways?bitmap.width:bitmap.height;
        const ctx=canvas.getContext("2d");
        if(!ctx)break;
        ctx.translate(canvas.width/2,canvas.height/2);
        ctx.rotate(angle*Math.PI/180);
        ctx.drawImage(bitmap,-bitmap.width/2,-bitmap.height/2);
        const rotated=await worker.recognize(canvas);
        const candidate=rotated.data.text||"";
        const candidateType=detectKycDocumentType(candidate);
        const candidateConfidence=Number.isFinite(Number(rotated.data.confidence))?Number(rotated.data.confidence):0;
        if(candidateType&&(!detected||candidateConfidence>confidence)){
         ocrText=candidate;detected=candidateType;confidence=candidateConfidence;
        }
        if(detected&&confidence>=70)break;
       }
      }finally{bitmap.close();}
     }
    }finally{await worker.terminate();}
    setKind(detected);
    if(!detected){setStatus("Automatic document detection was inconclusive. Review the uploaded image, select its document type below, and enter details manually. No OCR values were applied.");return;}
    const extracted=parseKycText(ocrText,detected);setFields(extracted);
    if(confidence<55){setFields({});setStatus("Document detected, but OCR confidence is low. Review the image and enter details manually; no uncertain values were auto-filled.");return;}
    setNumber(extracted.kyc_document_number||"");
    // OCR fills empty profile fields. Existing values change only after explicit review.
    const count=applyScannedFields(extracted,false);
    setStatus(count>0||Object.keys(extracted).length>0
     ?"OCR ready. Review the populated fields and the ID number carefully before Save."
     :"Image ready, but OCR could not reliably identify labeled fields. Enter details manually.");
   }catch{
    setKind(null);setFields({});setNumber("");
    setStatus("Compressed image is ready, but OCR was unavailable. Review the image, select its document type below, and fill details manually.");
   }
  }catch(error){
   if(ref.current)ref.current.value="";
   setPrepared(false);setStatus(error instanceof Error?error.message:"Could not prepare KYC document");
  }finally{setBusy(false);onBusyChange?.(false);}
 };
 return <div className={compact?"client-smart-tools":"full"} style={compact?undefined:box}>
   <strong>{compact?heading:"Smart KYC Document Scan · বাংলা / English"}</strong>
   {!compact && <p style={{margin:0,fontSize:11,color:"#475569"}}>NID Smart / Old, Birth Certificate, Passport, Driving License, Student ID, Trade License or TIN. OCR runs on your device using same-origin language files. No external paid OCR API. Scanned text is not stored; only reviewed form values and the private compressed document are saved.</p>}
   <input type="hidden" name="kyc_document_type" value={kind||""}/>
   {prepared?<label style={label}><span>Document Type (auto-detected; review before saving) <em className="client-required" aria-hidden="true">*</em></span>
    <select data-validation-field="kyc_document_type" aria-label="Review KYC document type" style={input} value={kind||""} required disabled={busy} onChange={e=>{
     const selected=types.find(type=>type.value===e.target.value)?.value||null;
     clearPreviousScan();setKind(selected);setFields({});setNumber("");
     setStatus(selected?"Document type selected manually. Review the image and enter its number and details before saving.":"Select the uploaded document's type before saving.");
    }}>
     <option value="">Select document type after reviewing the image</option>
     {types.map(type=><option key={type.value} value={type.value}>{type.label}</option>)}
    </select>
    <CustomerFieldMessage name="kyc_document_type" value={kind}/>
   </label>:!compact && <div style={{fontSize:12,color:"#334155"}}>Document Type: <strong>Auto-detect after scanning</strong></div>}
   <div style={label}>
    {!compact && <span>Document Image</span>}
    <div style={{display:"flex",flexWrap:"wrap",gap:6}}>
     <button type="button" disabled={busy} onClick={()=>cameraRef.current?.click()} style={{...pickerButton,opacity:busy?.6:1}}>{compact?t("Take Photo"):"📷 Take Photo"}</button>
     <button type="button" data-validation-field="kyc_document_image" disabled={busy} onClick={()=>uploadRef.current?.click()} style={{...pickerButton,background:"#fff",color:"#21465e",opacity:busy?.6:1}}>{compact?t("Upload File"):"🖼 Upload from Gallery / Files"}</button>
    </div>
    <input ref={cameraRef} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" style={{display:"none"}} disabled={busy} onChange={e=>void changeFile(e)} aria-label="Take KYC document photo"/>
    <input ref={uploadRef} type="file" accept="image/jpeg,image/png,image/webp" style={{display:"none"}} disabled={busy} onChange={e=>void changeFile(e)} aria-label="Upload KYC document from gallery or files"/>
    <input ref={ref} name="kyc_document_image" type="file" accept="image/jpeg,image/png,image/webp" style={{display:"none"}} tabIndex={-1} aria-hidden="true"/>
   </div>
   <CustomerFieldMessage name="kyc_document_image" value={prepared}/>
   {kind&&kind!=="nid_smart"&&kind!=="nid_old"?<label style={label}>Document Number (check manually)
    <input name="kyc_document_number" style={input} value={number} maxLength={40} onChange={e=>setNumber(e.target.value)} placeholder="Document number / ID / TIN"/><CustomerFieldMessage name="kyc_document_number"/>
   </label>:null}
   {uploadedName&&<div style={{fontSize:12,color:"#334155"}}>Uploaded document: {uploadedName} · {kind?types.find(t=>t.value===kind)?.label:"Type needs verification"}</div>}
   {(busy||status) && <p role="status" style={{margin:0,color:prepared?"#166534":"#475569",fontSize:12}}>{busy?"Processing…":status}</p>}
   {Object.keys(fields).length>0?<div style={{display:"grid",gap:9}}>
    <p style={{margin:0,fontSize:12,color:"#334155"}}>OCR candidates ready: {Object.keys(fields).map(x=>x.replaceAll("_"," ")).join(", ")}. Verify spelling, ID number, date of birth and address.</p>
    {allowUpdatingExisting?<button type="button" disabled={busy} style={{...pickerButton,background:"#fff",color:"#21465e",justifySelf:"start"}} onClick={()=>{
      const count=applyScannedFields(fields,true);
      setStatus(count>0?"Reviewed scan values applied to matching existing profile fields. Check every value before Save Changes.":"No profile fields changed; review the OCR candidates manually.");
    }}>Apply Reviewed Scan to Existing Profile · পুরোনো তথ্য বদলান</button>:null}
   </div>:null}
   {!compact && <p style={{margin:0,fontSize:11,color:"#64748b"}}>New document upload: WebP at most 100 KB. Previous images and original KYC history are preserved. Compression is rejected rather than silently saving unreadable photographs.</p>}
 </div>;
}


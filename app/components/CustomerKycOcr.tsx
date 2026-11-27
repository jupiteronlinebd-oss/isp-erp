import {useUiLanguage} from "../lib/use-ui-language";
import { CustomerFieldMessage } from "./CustomerFieldIssues";
import {useEffect,useRef,useState} from "react";
import type {ChangeEvent, CSSProperties} from "react";
import {parseKycText,detectKycDocumentType,suggestKycProfile,readNidBackAddress,type KycDocType,type KycFields} from "../lib/kyc-ocr.client";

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
const savedSizeLimit=102400;
const acceptedImage=/^image\/(?:jpeg|png|webp)$/;
function verifyImage(image:File){
 if(!acceptedImage.test(image.type))throw new Error("Use a JPG, PNG or WebP photograph, not a PDF.");
 if(image.size>20*1024*1024)throw new Error("This image is over 20 MB. Take a lower-resolution photo or export it as JPG and try again.");
}
type PreparedSide={file:File;angle:number;enhance:boolean};
async function compressWebP(sides:PreparedSide[]):Promise<File>{
 const bitmaps:ImageBitmap[]=[];
 try{
  for(const side of sides){
   const bitmap=await createImageBitmap(side.file);bitmaps.push(bitmap);
   if(bitmap.width*bitmap.height>32_000_000)throw new Error("This photo is over 32 megapixels. Retake it at a lower resolution.");
  }
  const canvas=document.createElement("canvas");
  try{
   for(const maxSide of [1800,1600,1400,1200,1050]){
    const sizes=bitmaps.map((bitmap,index)=>{
     const q=sides[index].angle%180!==0;
     const scale=Math.min(1,maxSide/Math.max(bitmap.width,bitmap.height));
     const w=Math.max(1,Math.round(bitmap.width*scale)),h=Math.max(1,Math.round(bitmap.height*scale));
     return {w,h,dw:q?h:w,dh:q?w:h};
    });
    const gutter=sides.length>1?8:0;
    canvas.width=Math.max(...sizes.map(side=>side.dw));
    canvas.height=sizes.reduce((sum,side)=>sum+side.dh,0)+gutter;
    const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Browser image compression is unavailable.");
    ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);
    let y=0;
    for(let i=0;i<sides.length;i++){
     const {w,h,dh}=sizes[i];
     ctx.save();
     ctx.translate(canvas.width/2,y+dh/2);
     ctx.rotate(sides[i].angle*Math.PI/180);
     if(sides[i].enhance)ctx.filter="contrast(1.08)";
     ctx.drawImage(bitmaps[i],-w/2,-h/2,w,h);
     ctx.restore();
     y+=dh+gutter;
    }
    // Keep enough encoding quality for small print, then reduce dimensions if necessary.
    // The existing private storage does not accept anything above 100 KB.
    for(const quality of [.87,.77,.67,.59]){
     const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/webp",quality));
     if(!blob||blob.type!=="image/webp")throw new Error("WebP compression is not supported by this browser.");
     if(blob.size>0&&blob.size<=savedSizeLimit)
       return new File([blob],"customer-kyc-"+Date.now()+".webp",{type:"image/webp",lastModified:Date.now()});
    }
   }
  }finally{canvas.width=0;canvas.height=0;}
  throw new Error("Could not keep this document legible within 100 KB. Retake a close, sharp photo with the edges fully visible.");
 }finally{bitmaps.forEach(bitmap=>bitmap.close());}
}

export default function CustomerKycOcr({onBusyChange,allowUpdatingExisting=false,compact=false,heading="Smart KYC"}:{heading?:string;compact?:boolean;onBusyChange?:(busy:boolean)=>void;allowUpdatingExisting?:boolean}){
 const [kind,setKind]=useState<KycDocType|null>(null);
 const {t}=useUiLanguage();
 const [status,setStatus]=useState(compact?"":"Choose Take Photo or Upload from Gallery / Files, then review extracted details before saving.");
 const [busy,setBusy]=useState(false);
 const [prepared,setPrepared]=useState(false);
 const [number,setNumber]=useState("");
 const [fields,setFields]=useState<KycFields>({});
 const [profileSuggestion,setProfileSuggestion]=useState<ReturnType<typeof suggestKycProfile>>({});
 const [uploadedName,setUploadedName]=useState("");
 const [previewUrl,setPreviewUrl]=useState("");
 const [sideCount,setSideCount]=useState(0);
 const [turns,setTurns]=useState(0);
 const previewRef=useRef("");
 const latestFiles=useRef<File[]>([]);
 const scanLock=useRef(false);
 const live=useRef(true);
 const onBusyRef=useRef(onBusyChange);onBusyRef.current=onBusyChange;
 useEffect(()=>{
  live.current=true;
  return ()=>{
   live.current=false;
   if(previewRef.current){URL.revokeObjectURL(previewRef.current);previewRef.current="";}
   if(scanLock.current)onBusyRef.current?.(false);
  };
 },[]);
 const showPrepared=(file:File|null)=>{
  if(previewRef.current)URL.revokeObjectURL(previewRef.current);
  previewRef.current=file?URL.createObjectURL(file):"";
  setPreviewUrl(previewRef.current);
 };
 const ref=useRef<HTMLInputElement>(null); // The sole named file input submitted with the form.
 const cameraRef=useRef<HTMLInputElement>(null);
 const uploadRef=useRef<HTMLInputElement>(null);
 const backRef=useRef<HTMLInputElement>(null);
 const pendingBanglaName=useRef<{field:HTMLInputElement;value:string}|null>(null);
 const clearReplacedBanglaName=()=>{
  const previous=pendingBanglaName.current;
  pendingBanglaName.current=null;
  if(!previous||previous.field!==ref.current?.closest("form")?.elements.namedItem("name_bn")||previous.field.value!==previous.value)return;
  const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set;
  if(setter)setter.call(previous.field,"");else previous.field.value="";
  previous.field.dispatchEvent(new Event("input",{bubbles:true}));
  previous.field.dispatchEvent(new Event("change",{bubbles:true}));
 };
 const applyScannedFields=(extracted:KycFields,replaceExisting:boolean)=>{
  if(replaceExisting&&extracted.name_bn)pendingBanglaName.current=null;
  const form=ref.current?.closest("form");
  let count=0;
  for(const [name,value] of Object.entries(extracted)){
   if(!value||name==="kyc_document_number")continue;
   const el=form?.elements.namedItem(name);
   if((el instanceof HTMLInputElement||el instanceof HTMLTextAreaElement)
     &&(!el.value.trim()||replaceExisting)&&el.value!==value){
     // Bypass React's instance value tracker so controlled inputs (including
     // Edit Client DOB/age) receive this reviewed change through onChange.
     const prototype=el instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLTextAreaElement.prototype;
     const setter=Object.getOwnPropertyDescriptor(prototype,"value")?.set;
     if(setter)setter.call(el,value);else el.value=value;
     if(name==="name_bn"&&!replaceExisting&&el instanceof HTMLInputElement)pendingBanglaName.current={field:el,value};
    el.dispatchEvent(new Event("input",{bubbles:true}));
     el.dispatchEvent(new Event("change",{bubbles:true}));
    count++;
   }
  }
  return count;
 };
 const changeFile=async(e:ChangeEvent<HTMLInputElement>,append=false)=>{
  const selected=Array.from(e.target.files??[]);e.target.value="";
  if(!selected.length||scanLock.current)return;
  if(selected.length>2){setStatus("Select at most two images for one document.");return;}
  const originals=append&&latestFiles.current.length?[latestFiles.current[0],selected[0]]:selected;
  if(!ref.current)return;
  if(!append)clearReplacedBanglaName();
  ref.current.value=""; // Never submit an older image after a failed replacement.
  showPrepared(null);latestFiles.current=[];
  setPrepared(false);setFields({});setProfileSuggestion({});setKind(null);setNumber("");setUploadedName("");setSideCount(0);setTurns(0);
  setStatus("Preparing locally in your browser…");
  scanLock.current=true;setBusy(true);onBusyChange?.(true);
  let worker:Awaited<ReturnType<typeof import("tesseract.js").createWorker>>|undefined;
  try{
   for(const file of originals)verifyImage(file);
   type Result={text:string;type:KycDocType|null;confidence:number;angle:number;enhance:boolean;fields:KycFields};
   const empty=():Result=>({text:"",type:null,confidence:0,angle:0,enhance:false,fields:{}});
   const isNid=(type:KycDocType|null)=>type==="nid_smart"||type==="nid_old";
   const complete=(item:Result)=>Number(Boolean(item.fields.name))+Number(Boolean(item.fields.nid_number))+Number(Boolean(item.fields.date_of_birth));
   const results:Result[]=[];
   let ocrUnavailable=false;
   const backCandidates=new Map<number,{text:string;confidence:number}>();
   try{
    const {createWorker,PSM}=await import("tesseract.js");
    worker=await createWorker("eng+ben",1,{
     workerPath:"/ocr/worker.min.js",langPath:"/ocr",corePath:"/ocr",workerBlobURL:false
    });
    const reader=worker;
    for(let i=0;i<originals.length&&live.current;i++){
     const original=originals[i];
     let best=empty(),orientation=empty();
     const parentCandidates:KycFields[]=[];
     const ready=()=>best.type&&best.confidence>=70&&(!isNid(best.type)||(complete(best)===3&&Boolean(best.fields.father_name)&&Boolean(best.fields.mother_name)));
     const consider=(data:{text:string;confidence:number},angle:number,enhance:boolean)=>{
      const text=data.text||"";
      const type=detectKycDocumentType(text);
      const confidence=Number.isFinite(Number(data.confidence))?Number(data.confidence):0;
      const fields=type?parseKycText(text,type):{};
      const item:Result={text,type,confidence,angle,enhance,fields};
      const back=confidence>=55?readNidBackAddress(text):"";
      if(back&&confidence>(backCandidates.get(i)?.confidence??0))backCandidates.set(i,{text:back,confidence});
      // For a back-only image, orient from printed labels; never infer ID type
      // or identity details from the picture, aspect ratio, or barcode alone.
      const readableBack=/(?:blood\s*group|রক্তের\s*গ্রুপ)/iu.test(text)
        && /(?:address|ঠিকানা|issue\s*date|প্রদানের\s*তারিখ|issuing\s*authority)/iu.test(text);
      if(confidence>=55&&(type||readableBack)&&confidence>orientation.confidence)orientation=item;
      if(!type)return;
      if(isNid(type)&&confidence>=55&&(fields.father_name||fields.mother_name)&&(fields.nid_number||(fields.date_of_birth&&(fields.name||fields.name_bn))))parentCandidates.push(fields);
      const moreComplete=type===best.type&&isNid(type)&&complete(item)!==complete(best);
      if(!best.type||(confidence>=55&&best.confidence<55)||
        ((confidence>=55)===(best.confidence>=55)&&(moreComplete?complete(item)>complete(best):confidence>best.confidence)))best=item;
     };
     const bitmap=await createImageBitmap(original);
     try{
      if(bitmap.width*bitmap.height>32_000_000)throw new Error("Image too large to read safely.");
      // A bounded bitmap avoids sending a full photograph to the OCR worker.
      const scale=Math.min(1.35,1800/Math.max(bitmap.width,bitmap.height));
      const makeCanvas=(angle:number,enhance:boolean)=>{
       const w=Math.max(1,Math.round(bitmap.width*scale)),h=Math.max(1,Math.round(bitmap.height*scale));
       const sideways=angle%180!==0,canvas=document.createElement("canvas");
       canvas.width=sideways?h:w;canvas.height=sideways?w:h;
       const ctx=canvas.getContext("2d");if(!ctx)return null;
       ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);
       ctx.translate(canvas.width/2,canvas.height/2);ctx.rotate(angle*Math.PI/180);
       if(enhance)ctx.filter="grayscale(1) contrast(1.25)";
       ctx.drawImage(bitmap,-w/2,-h/2,w,h);
       return canvas;
      };
      const recognize=async(canvas:HTMLCanvasElement,angle:number,enhance:boolean,rectangle?:{left:number;top:number;width:number;height:number})=>{
       if(live.current)consider((await reader.recognize(canvas,rectangle?{rectangle}:undefined)).data,angle,enhance);
      };
      const scanAddressSide=async(angle:number)=>{
       if(originals.length!==1||!isNid(best.type)||backCandidates.has(i))return;
       const region=makeCanvas(angle,true);if(!region)return;
       try{
        if(region.height>=region.width*1.08){
         const top=Math.round(region.height*.45);
         await recognize(region,angle,true,{left:0,top,width:region.width,height:region.height-top});
         if(!backCandidates.has(i))await recognize(region,angle,true,{left:0,top:0,width:region.width,height:region.height-top});
        }else if(region.width>=region.height*1.95){
         const left=Math.round(region.width*.45);
         await recognize(region,angle,true,{left,top:0,width:region.width-left,height:region.height});
         if(!backCandidates.has(i))await recognize(region,angle,true,{left:0,top:0,width:region.width-left,height:region.height});
        }
       }finally{region.width=0;region.height=0;}
      };
      // Existing original-file fast path for normal photos; large images are downsampled before OCR.
      await reader.setParameters({tessedit_pageseg_mode:PSM.SINGLE_BLOCK});
      if(bitmap.width<=1800&&bitmap.height<=1800)consider((await reader.recognize(original)).data,0,false);
      else{
       const canvas=makeCanvas(0,false);
       if(canvas)try{await recognize(canvas,0,false);}finally{canvas.width=0;canvas.height=0;}
      }
      if(!ready()){
       const paired=originals.length===1;
       let scans=0;
       for(const angle of [0,180,90,270]){
        if(!live.current||scans>=12)break;
        const canvas=makeCanvas(angle,true);
        if(!canvas)break;
        try{
         await recognize(canvas,angle,true);scans++;
         const {width,height}=canvas;
         // Inspect both ends; a combined scan can put the front after the back.
         // Regions are OCR-only and never remove any pixels from the saved copy.
         const vertical=height>=width*1.08;
         const horizontal=width>=height*1.95;
         if(paired&&!ready()&&(!best.type||isNid(best.type))&&(vertical||horizontal)){
          const extent=vertical?height:width;
          for(const [amount,offset] of [[.47,0],[.55,0],[.55,.45]]){
           if(ready()||scans>=12)break;
           const span=Math.round(extent*amount),from=Math.round((extent-span)*(offset?1:0));
           await recognize(canvas,angle,true,vertical?{left:0,top:from,width,height:span}:{left:from,top:0,width:span,height});
           scans++;
          }
         }
         if(ready()||(originals.length===2&&!best.type&&orientation.confidence>=70))break;
        }finally{canvas.width=0;canvas.height=0;}
       }
      }
      await scanAddressSide(best.angle);
     }finally{bitmap.close();}
     // Never rotate a saved image based only on uncertain OCR.
     const aligned=best.confidence>=55?best:orientation;
     const fields={...best.fields};
     if(isNid(best.type)&&best.confidence>=55){
      const matching=parentCandidates.filter(candidate=>{
       if(candidate.nid_number&&fields.nid_number&&candidate.nid_number!==fields.nid_number)return false;
       if(candidate.date_of_birth&&fields.date_of_birth&&candidate.date_of_birth!==fields.date_of_birth)return false;
       return Boolean((candidate.nid_number&&fields.nid_number===candidate.nid_number)
        ||(candidate.date_of_birth&&fields.date_of_birth===candidate.date_of_birth
          &&((candidate.name&&candidate.name===fields.name)||(candidate.name_bn&&candidate.name_bn===fields.name_bn))));
      });
      for(const key of ["father_name","mother_name"] as const){
       const options=[...new Set(matching.map(candidate=>candidate[key]).filter((v):v is string=>Boolean(v)))];
       if(!fields[key]&&options.length===1)fields[key]=options[0];
      }
     }
     results.push({...best,fields,angle:aligned.angle,enhance:aligned.enhance});
    }
   }catch{ocrUnavailable=true;results.length=0;}
   finally{if(worker)try{await worker.terminate();}catch{/* close the local reader */}}
   if(!ref.current||!live.current)return;
   const paired=originals.map((file,index)=>({file,angle:results[index]?.angle??0,enhance:results[index]?.enhance??false}));
   const qualified=results.filter(item=>item.type&&item.confidence>=55);
   const sorted=qualified.map((item,index)=>({item,index})).sort((a,b)=>complete(b.item)-complete(a.item)||b.item.confidence-a.item.confidence);
   const best=sorted[0]?.item??[...results].sort((a,b)=>b.confidence-a.confidence).find(item=>item.type)??empty();
   const conflict=qualified.length>1&&qualified.some(item=>
    (item.type!==best.type&&!(isNid(item.type)&&isNid(best.type)))||
    (["nid_number","kyc_document_number","date_of_birth"] as const).some(key=>item.fields[key]&&best.fields[key]&&item.fields[key]!==best.fields[key]));
   if(paired.length===2&&!conflict&&isNid(best.type)&&results.indexOf(best)===1&&complete(best)>complete(results[0])){
    // Put the confidently recognized front first when two files arrive in reverse order.
    paired.reverse();
   }
   const compressed=await compressWebP(paired);
   if(!ref.current||!live.current)return;
   const transfer=new DataTransfer();transfer.items.add(compressed);ref.current.files=transfer.files;
   showPrepared(compressed);
   latestFiles.current=originals;
   setPrepared(true);setUploadedName(originals.map(file=>file.name).join(" + "));setSideCount(originals.length);
   setTurns(paired.filter(side=>side.angle!==0).length);
   const detected=best.type;
   setKind(conflict?null:detected);
   if(ocrUnavailable){setStatus("Compressed image is ready, but OCR was unavailable. Review the preview, select its type and enter the details manually.");return;}
   if(conflict){setStatus("The two images appear to contain different document details. No fields were filled. Check both images before saving.");return;}
   if(!detected){setStatus("Automatic document detection was inconclusive. Review the preview and select its document type. If the text is blurred, retake a sharp photo. No OCR values were applied.");return;}
   if(best.confidence<55){setStatus("Document detected, but the text is not clear enough. Review the preview or retake a sharp photo; no uncertain values were filled.");return;}
   const extracted={...best.fields};
   if(isNid(detected)&&!extracted.permanent_address){
    const options=[...new Set([...backCandidates.values()].map(candidate=>candidate.text))];
    if(options.length===1)extracted.permanent_address=options[0];
   }
   setFields(extracted);
   setNumber(extracted.kyc_document_number||"");
   setProfileSuggestion(suggestKycProfile(best.text,detected,best.confidence));
   const count=applyScannedFields(extracted,false);
   setStatus(count>0||Object.keys(extracted).length>0
    ?"OCR ready. Review the image and every populated field before Save."
    :"Image ready, but OCR could not reliably identify labeled fields. Enter the details manually.");
  }catch(error){
   if(ref.current)ref.current.value="";
   if(live.current){showPrepared(null);setPrepared(false);setStatus(error instanceof Error?error.message:"Could not prepare KYC document");}
  }finally{
   const wasLive=live.current;
   scanLock.current=false;
   if(wasLive){setBusy(false);onBusyRef.current?.(false);}
  }
 };
 return <div className={compact?"client-smart-tools":"full"} style={compact?undefined:box}>
   <strong>{compact?heading:"Smart KYC Document Scan · বাংলা / English"}</strong>
   {!compact && <p style={{margin:0,fontSize:11,color:"#475569"}}>NID Smart / Old, Birth Certificate, Passport, Driving License, Student ID, Trade License or TIN. OCR runs on your device using same-origin language files. No external paid OCR API. Scanned text is not stored; only reviewed form values and the private compressed document are saved.</p>}
   <input type="hidden" name="kyc_document_type" value={kind||""}/>
   {prepared?<label style={label}><span>Document Type (auto-detected; review before saving) <em className="client-required" aria-hidden="true">*</em></span>
    <select data-validation-field="kyc_document_type" aria-label="Review KYC document type" style={input} value={kind||""} required disabled={busy} onChange={e=>{
     const selected=types.find(type=>type.value===e.target.value)?.value||null;
     setKind(selected);setFields({});setProfileSuggestion({});setNumber("");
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
     {prepared&&sideCount===1&&<button type="button" disabled={busy} onClick={()=>backRef.current?.click()} style={pickerButton}>{t("Add back / second side")}</button>}

    </div>
    <input ref={cameraRef} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" style={{display:"none"}} disabled={busy} onChange={e=>void changeFile(e)} aria-label="Take KYC document photo"/>
    <input ref={uploadRef} type="file" multiple accept="image/jpeg,image/png,image/webp" style={{display:"none"}} disabled={busy} onChange={e=>void changeFile(e)} aria-label="Upload KYC document from gallery or files"/>
    <input ref={backRef} type="file" accept="image/jpeg,image/png,image/webp" style={{display:"none"}} disabled={busy} onChange={e=>void changeFile(e,true)} aria-label="Add second side of KYC document"/>
    <small>{t("Select one photo or both sides. Photos are processed on this device before saving.")}</small>
    <input ref={ref} name="kyc_document_image" type="file" accept="image/jpeg,image/png,image/webp" style={{display:"none"}} tabIndex={-1} aria-hidden="true"/>
   </div>
   <CustomerFieldMessage name="kyc_document_image" value={prepared}/>
   {kind&&kind!=="nid_smart"&&kind!=="nid_old"?<label style={label}>Document Number (check manually)
    <input name="kyc_document_number" style={input} value={number} maxLength={40} onChange={e=>setNumber(e.target.value)} placeholder="Document number / ID / TIN"/><CustomerFieldMessage name="kyc_document_number"/>
   </label>:null}
   {uploadedName&&<div style={{fontSize:12,color:"#334155",overflowWrap:"anywhere"}}>Uploaded document: {uploadedName} · {kind?types.find(t=>t.value===kind)?.label:"Type needs verification"}</div>}
   {previewUrl&&<details>
    <summary>{t("Review prepared image")} · {sideCount===2?t("Both sides"):t("One image")}{turns>0?" · "+t("Rotated to read"):""}</summary>
    <img src={previewUrl} alt={t("Prepared document, check that the text is clear")} style={{display:"block",maxWidth:"100%",maxHeight:680,objectFit:"contain",marginTop:6}}/>
   </details>}
   {(busy||status) && <p role="status" style={{margin:0,color:prepared?"#166534":"#475569",fontSize:12}}>{busy?"Processing…":status}</p>}
   {(profileSuggestion.gender||profileSuggestion.profile)&&<div role="status" style={{fontSize:12,color:"#334155"}}>{profileSuggestion.gender&&<div>লিঙ্গের পরামর্শ / Gender suggestion: <strong>{profileSuggestion.gender==="male"?"Male":"Female"}</strong></div>}{profileSuggestion.profile&&<div>প্রোফাইলের পরামর্শ / Profile suggestion: <strong>Corporate</strong></div>}<small>পরিচয়পত্রের লেখা থেকে। সেভ করার আগে মিলিয়ে নিন।</small></div>}
   {Object.keys(fields).length>0?<div style={{display:"grid",gap:9}}>
    <p style={{margin:0,fontSize:12,color:"#334155"}}>OCR candidates ready: {Object.keys(fields).map(x=>x.replaceAll("_"," ")).join(", ")}. Verify spelling, ID number, date of birth and address.</p>
    {allowUpdatingExisting?<button type="button" disabled={busy} style={{...pickerButton,background:"#fff",color:"#21465e",justifySelf:"start"}} onClick={()=>{
      const count=applyScannedFields(fields,true);
      setStatus(count>0?"Reviewed scan values applied to matching existing profile fields. Check every value before Save Changes.":"No profile fields changed; review the OCR candidates manually.");
    }}>Apply Reviewed Scan to Existing Profile · পুরোনো তথ্য বদলান</button>:null}
   </div>:null}
   {!compact && <p style={{margin:0,fontSize:11,color:"#64748b"}}>The processed copy is saved privately as WebP up to 100 KB. Previous KYC documents are unchanged. Review small print in the preview before saving.</p>}
 </div>;
}


import {useUiLanguage} from "../lib/use-ui-language";
import { CustomerFieldMessage } from "./CustomerFieldIssues";
import {useEffect,useRef,useState} from "react";
import type {ChangeEvent, CSSProperties} from "react";
import {parseKycText,detectKycDocumentType,readNidSubtype,suggestKycProfile,readNidBackAddress,parseRegistrationPhoto,readContactCardText,type ContactCardFields,type KycDocType,type KycFields} from "../lib/kyc-ocr.client";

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
async function compressWebP(sides:PreparedSide[],target=savedSizeLimit,portrait=false):Promise<File>{
 const bitmaps:ImageBitmap[]=[];
 try{
  for(const side of sides){
   const bitmap=await createImageBitmap(side.file);bitmaps.push(bitmap);
   if(bitmap.width*bitmap.height>32_000_000)throw new Error("This photo is over 32 megapixels. Retake it at a lower resolution.");
  }
  const canvas=document.createElement("canvas");
  try{
   for(const maxSide of portrait?[1200,1050,900,800]:[1800,1600,1400,1200,1050]){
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
     if(blob.size>0&&blob.size<=target)
       return new File([blob],"customer-kyc-"+Date.now()+".webp",{type:"image/webp",lastModified:Date.now()});
    }
   }
  }finally{canvas.width=0;canvas.height=0;}
  throw new Error(target===savedSizeLimit
   ?"Could not keep this document legible within 100 KB. Retake a close, sharp photo with the edges fully visible."
   :"Could not keep this image clear at a smaller size. Retake the photo or choose a lower-resolution copy.");
 }finally{bitmaps.forEach(bitmap=>bitmap.close());}
}

export default function CustomerKycOcr({onBusyChange,allowUpdatingExisting=false,compact=false,heading="Smart KYC"}:{heading?:string;compact?:boolean;onBusyChange?:(busy:boolean)=>void;allowUpdatingExisting?:boolean}){
 const [kind,setKind]=useState<KycDocType|null>(null);
 const {t}=useUiLanguage();
 const [status,setStatus]=useState(compact?"":"Choose Take Photo or Upload from Gallery / Files, then review extracted details before saving.");
 const [busy,setBusy]=useState(false);
 const [scanStep,setScanStep]=useState<1|2|3>(1);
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
 const pendingSource=useRef<HTMLInputElement|null>(null);
 const updatingPicker=useRef(false);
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
 type ScanField=HTMLInputElement|HTMLTextAreaElement;
 const autoFilled=useRef(new Map<string,{field:ScanField;value:string}>());
 const setScanField=(field:ScanField,value:string)=>{
  // Use the native setter so controlled fields (including DOB) update their
  // React state as well as the value collected by FormData.
  const prototype=field instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLTextAreaElement.prototype;
  const setter=Object.getOwnPropertyDescriptor(prototype,"value")?.set;
  if(setter)setter.call(field,value);else field.value=value;
  field.dispatchEvent(new Event("input",{bubbles:true}));
  field.dispatchEvent(new Event("change",{bubbles:true}));
 };
 const clearReplacedSuggestions=()=>{
  const form=ref.current?.closest("form"),previous=[...autoFilled.current];
  autoFilled.current.clear();
  for(const [name,{field,value}] of previous){
   if(form?.elements.namedItem(name)===field&&field.value===value)setScanField(field,"");
  }
 };
 const applyScannedFields=(extracted:KycFields,replaceExisting:boolean)=>{
  const form=ref.current?.closest("form");
  let count=0;
  for(const [name,value] of Object.entries(extracted)){
   if(!value||name==="kyc_document_number")continue;
   const field=form?.elements.namedItem(name);
   if(!(field instanceof HTMLInputElement||field instanceof HTMLTextAreaElement))continue;
   // Clicking Apply makes the field staff-owned, even if the value is already
   // present. A later replacement must not undo such a review.
   if(replaceExisting)autoFilled.current.delete(name);
   if((!field.value.trim()||replaceExisting)&&field.value!==value){
    setScanField(field,value);
    if(!replaceExisting&&field.value===value)autoFilled.current.set(name,{field,value});
    count++;
   }
  }
  return count;
 };
 type PickerSource={kind:"nid"|"registration"|"profile";input:HTMLInputElement;files:File[]};
 const analyze=async(selected:File[],append=false,source?:PickerSource)=>{
  if(!selected.length||scanLock.current)return;
  if(selected.length>2){setStatus("Select at most two images for one document.");return;}
  const originals=append&&latestFiles.current.length?[latestFiles.current[0],selected[0]]:selected;
  if(!ref.current)return;
  const changesScanSource=!source||(source.kind!=="profile"&&!ref.current.files?.length);
  if(changesScanSource){
   clearReplacedSuggestions();
   setFields({});setProfileSuggestion({});
  }
  if(!source){
   ref.current.value=""; // Never submit an older image after a failed replacement.
   showPrepared(null);latestFiles.current=[];
   setPrepared(false);setKind(null);setNumber("");setUploadedName("");setSideCount(0);setTurns(0);
  }
  setScanStep(1);
  setStatus(t("Starting scanner…"));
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
   let registrationFields:KycFields={},registrationScore=0;
   const backCandidates=new Map<number,{text:string;confidence:number}>();
   const nidSubtypeEvidence=new Map<number,KycDocType>();
   const readingUntil=()=>Date.now()+22000;
   try{
    const {PSM}=await import("tesseract.js");
    worker=await startKycTextWorker();
    const reader=worker;
    setScanStep(2);
    for(let i=0;i<originals.length&&live.current;i++){
     const original=originals[i];
     const finishFallbackBy=readingUntil();
     setStatus(t("Reading image")+(originals.length>1?" "+(i+1)+"/"+originals.length:"")+"…");
     let best=empty(),orientation=empty();
     const checkedBack=new Set<number>();
     const foundIdentity=()=>isNid(best.type)&&best.confidence>=70&&complete(best)===3;
     const parentCandidates:KycFields[]=[];
     const ready=()=>registrationScore>=70
       ||(best.type&&best.confidence>=70&&(!isNid(best.type)||(complete(best)===3&&Boolean(best.fields.father_name)&&Boolean(best.fields.mother_name))));
     const consider=(data:{text:string;confidence:number},angle:number,enhance:boolean)=>{
      const text=data.text||"";
      const type=detectKycDocumentType(text);
      const confidence=Number.isFinite(Number(data.confidence))?Number(data.confidence):0;
      const fields=type?parseKycText(text,type):{};
      const subtype=isNid(type)&&confidence>=55?readNidSubtype(text):null;
      if(subtype&&(subtype==="nid_smart"||!nidSubtypeEvidence.has(i)))nidSubtypeEvidence.set(i,subtype);
      if(source?.kind==="registration"&&!type&&confidence>=60&&confidence>registrationScore){
       const candidate=parseRegistrationPhoto(text);
       if(Object.keys(candidate).length>=2){registrationFields=candidate;registrationScore=confidence;}
      }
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
       if(originals.length!==1||!isNid(best.type)||backCandidates.has(i)||checkedBack.has(angle)||Date.now()>=finishFallbackBy)return;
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
        if(!live.current||scans>=9||Date.now()>=finishFallbackBy)break;
        const canvas=makeCanvas(angle,true);
        if(!canvas)break;
        try{
         const {width,height}=canvas;
         // A tall screenshot often surrounds the card with browser chrome.
         // Read the central upper region at the upright angle before spending
         // work on rotated full frames. It never changes the saved pixels.
         let ranCenteredCrop=false;
         if(angle===0&&height>=width*1.7&&(!best.type||isNid(best.type))&&scans<9){
          const left=Math.round(width*.08),top=Math.round(height*.16);
          await recognize(canvas,0,true,{left,top,width:width-left*2,height:Math.round(height*.40)});scans++;ranCenteredCrop=true;
         }
         if((!ranCenteredCrop||!foundIdentity())&&!ready()&&scans<9&&Date.now()<finishFallbackBy){
          await recognize(canvas,angle,true);scans++;
         }
         // Inspect both ends; a combined scan can put the front after the back.
         // Regions are OCR-only and never remove any pixels from the saved copy.
         const vertical=height>=width*1.08;
         const horizontal=width>=height*1.95;
         if(paired&&!ready()&&(!best.type||isNid(best.type))&&(vertical||horizontal)){
          const extent=vertical?height:width;
          for(const [amount,offset] of [[.47,0],[.55,0],[.55,.45]]){
           if(ready()||scans>=9||Date.now()>=finishFallbackBy)break;
           const span=Math.round(extent*amount),from=Math.round((extent-span)*(offset?1:0));
           await recognize(canvas,angle,true,vertical?{left:0,top:from,width,height:span}:{left:from,top:0,width:span,height});
           if(offset&&amount===.55&&backCandidates.has(i))checkedBack.add(angle);
           scans++;
          }
         }
         // Once readable core information identifies the page and its angle,
         // don't repeat the whole OCR pass at other angles for missing text.
         // Both regions at the verified angle still get checked for helpful labels.
         if(ready()||foundIdentity()||(originals.length===2&&!best.type&&orientation.confidence>=70))break;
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
   setScanStep(3);
   setStatus(t("Preparing photos to save…"));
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
   if(source){
    // Never apply an asynchronous scan to a replaced file control or unlike pair.
    const getControl=(file:File)=>Array.from(source.input.form?.elements??[]).find(control=>
      control instanceof HTMLInputElement&&["nid_photo","nid_back_photo","registration_form_photo","customer_photo"].includes(control.name)
       &&Array.from(control.files??[]).includes(file)) as HTMLInputElement|undefined;
    if(source.files.some(file=>!getControl(file)))return;
    const resizeOriginalPickers=async(portrait=false)=>{
     const outputs=await Promise.all(originals.map((file,index)=>compressWebP(
       [{file,angle:portrait?0:results[index]?.angle??0,enhance:!portrait&&Boolean(results[index]?.enhance)}],
       portrait?450*1024:1024*1024,portrait)));
     const controls=originals.map(getControl);
     if(!live.current||controls.some(control=>!control))return false;
     updatingPicker.current=true;
     try{
      controls.forEach((control,index)=>{
       if(!control)return;
       const transfer=new DataTransfer();transfer.items.add(outputs[index]);control.files=transfer.files;
       control.dispatchEvent(new Event("change",{bubbles:true}));
      });
     }finally{updatingPicker.current=false;}
     return true;
    };
    if(source.kind!=="profile"){
     // Different IDs can be previewed independently but do not fill fields.
     if(!await resizeOriginalPickers())return;
     if(ref.current.files?.length){
      setStatus(t("Photo resized in its own field. The selected Smart KYC document remains the source for suggestions."));
      return;
     }
     if(ocrUnavailable){setStatus(t("OCR unavailable. The resized image remains in its original upload field."));return;}
     if(conflict){setStatus(t("These document images contain different details. No values were filled."));return;}
     const entries=best.confidence>=55?{...best.fields}:{...registrationFields};
     if(source.kind==="nid"&&(!best.type||isNid(best.type))&&!entries.permanent_address){
      const addresses=[...new Set([...backCandidates.values()].map(candidate=>candidate.text))];
      if(addresses.length===1)entries.permanent_address=addresses[0];
     }
     const count=applyScannedFields(entries,false);
     setFields(entries);
     setStatus(count?t("Read from the selected document. Review the filled fields before saving. Your photo remains in its original upload field.")
      :t("No empty form field could be filled reliably. Review the selected document manually."));
     return;
    }
    if(!best.type){
     if(!await resizeOriginalPickers(true))return;
     setStatus(ocrUnavailable?t("Could not check this profile image. Use only a portrait here, not an ID card."):t("Profile photo resized."));
     return;
    }
    // Once identifiable as a document, do not leave it in the profile upload,
    // even if the card's text is too weak to fill or another KYC file exists.
    source.input.value="";
    source.input.dispatchEvent(new Event("change",{bubbles:true}));
    if(best.confidence<55||Array.from(ref.current.files??[]).length){
     setStatus(t("This looks like an ID, not a profile photo. Add it in the private document field instead."));
     return;
    }
    clearReplacedSuggestions();
    setFields({});setProfileSuggestion({});
   }
   const compressed=await compressWebP(paired);
   if(!ref.current||!live.current)return;
   const transfer=new DataTransfer();transfer.items.add(compressed);ref.current.files=transfer.files;
   showPrepared(compressed);
   latestFiles.current=originals;
   setPrepared(true);setUploadedName(originals.map(file=>file.name).join(" + "));setSideCount(originals.length);
   setTurns(paired.filter(side=>side.angle!==0).length);
   const detected=best.type;
   const verifiedNidType=isNid(detected)
    ?[...nidSubtypeEvidence.values()].includes("nid_smart")?"nid_smart":nidSubtypeEvidence.get(results.indexOf(best))??null
    :detected;
   setKind(conflict?null:verifiedNidType);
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
   if(isNid(detected)&&!verifiedNidType){
    setStatus(Object.keys(extracted).length?t("NID details are ready to review. Choose Smart or Old before saving."):t("NID found, but the details or type were not clear. Check the preview, choose Smart or Old, and enter missing details."));
    return;
   }
   setStatus(count>0||Object.keys(extracted).length>0
    ?source?.kind==="profile"?t("The ID was moved to private Smart KYC, not to the profile photo. Review the document and filled fields before saving."):"OCR ready. Review the image and every populated field before Save."
    :"Image ready, but OCR could not reliably identify labeled fields. Enter the details manually.");
  }catch(error){
   if(!source){if(ref.current)ref.current.value="";if(live.current){showPrepared(null);setPrepared(false);}}
   if(live.current)setStatus(error instanceof Error?error.message:"Could not prepare KYC document");
  }finally{
   const wasLive=live.current;
   scanLock.current=false;
   if(wasLive){
    setBusy(false);onBusyRef.current?.(false);
    const queued=pendingSource.current;pendingSource.current=null;
    if(queued)queueMicrotask(()=>scanFormPicker(queued));
   }
  }
 };
 const scanFormPicker=(input:HTMLInputElement)=>{
  if(updatingPicker.current||!live.current||!input.form||!input.files?.length||!ref.current)return;
  const kind=input.name==="customer_photo"?"profile":input.name==="registration_form_photo"?"registration":["nid_photo","nid_back_photo"].includes(input.name)?"nid":null;
  if(!kind)return;
  if(scanLock.current){pendingSource.current=input;return;}
  // Keep a deliberately selected Smart KYC document untouched; another picker
  // can still be optimized, but must not mix its suggested identity with it.
  const names=kind==="nid"?["nid_photo","nid_back_photo"]:[input.name];
  const selected=names.flatMap(name=>{
   const control=input.form?.elements.namedItem(name);
   const file=control instanceof HTMLInputElement?control.files?.[0]:undefined;
   return file&&file.size>0&&file.size<=20*1024*1024&&acceptedImage.test(file.type)?[file]:[];
  });
  if(selected.length)void analyze(selected,false,{kind,input,files:selected});
 };
 const changeFile=(event:ChangeEvent<HTMLInputElement>,append=false)=>{
  const selected=Array.from(event.target.files??[]);event.target.value="";
  if(selected.length)void analyze(selected,append);
 };
 useEffect(()=>{
  const form=ref.current?.form;
  if(!form)return;
  const change=(event:Event)=>{
   const input=event.target;
   if(input instanceof HTMLInputElement&&input.type==="file"&&input.name)scanFormPicker(input);
  };
  const markStaffInput=(event:Event)=>{
   if(!event.isTrusted)return; // Generated scan events never transfer ownership.
   const field=event.target;
   for(const [name,owned] of autoFilled.current)if(owned.field===field)autoFilled.current.delete(name);
  };
  form.addEventListener("change",change);
  form.addEventListener("input",markStaffInput);
  return ()=>{form.removeEventListener("change",change);form.removeEventListener("input",markStaffInput);};

 },[t]);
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
    <small>{t("Upload one side or both, check the filled details, then save the client.")}</small>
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
   {busy?<div role="status" aria-live="polite" aria-atomic="true" style={{display:"grid",gap:6,padding:10,border:"1px solid #6ca9c6",borderRadius:8,background:"#eaf6fc",color:"#183b50"}}>
    <strong>{t("Scanning document")} · {scanStep}/3</strong>
    <progress aria-label={t("Scanning document")} style={{width:"100%",height:10}}/>
    <span>{status||t("Processing…")}</span>
   </div>:status&&<p role="status" style={{margin:0,color:prepared?"#166534":"#475569",fontSize:12}}>{status}</p>}
   {(profileSuggestion.gender||profileSuggestion.profile)&&<div role="status" style={{fontSize:12,color:"#334155"}}>{profileSuggestion.gender&&<div>লিঙ্গের পরামর্শ / Gender suggestion: <strong>{profileSuggestion.gender==="male"?"Male":"Female"}</strong></div>}{profileSuggestion.profile&&<div>প্রোফাইলের পরামর্শ / Profile suggestion: <strong>Corporate</strong></div>}<small>পরিচয়পত্রের লেখা থেকে। সেভ করার আগে মিলিয়ে নিন।</small></div>}
   {Object.keys(fields).length>0?<div style={{display:"grid",gap:9}}>
    {fields.name&&<div style={{color:"#334155",fontSize:12}}>{t("English name read from document")}: <strong>{fields.name}</strong> {allowUpdatingExisting&&<button type="button" disabled={busy} style={{...pickerButton,marginInlineStart:5,background:"#fff",color:"#21465e"}} onClick={()=>{const changed=applyScannedFields({name:fields.name},true);setStatus(changed?t("English name placed in the form. Check before saving."):t("English name is already in the form."));}}>{t("Use this name")}</button>}</div>}
    <p style={{margin:0,fontSize:12,color:"#334155"}}>OCR candidates ready: {Object.keys(fields).map(x=>x.replaceAll("_"," ")).join(", ")}. Verify spelling, ID number, date of birth and address.</p>
    {allowUpdatingExisting?<button type="button" disabled={busy} style={{...pickerButton,background:"#fff",color:"#21465e",justifySelf:"start"}} onClick={()=>{
      const count=applyScannedFields(fields,true);
      setStatus(count>0?"Reviewed scan values applied to matching existing profile fields. Check every value before Save Changes.":"No profile fields changed; review the OCR candidates manually.");
    }}>Apply Reviewed Scan to Existing Profile · পুরোনো তথ্য বদলান</button>:null}
   </div>:null}
   {!compact && <p style={{margin:0,fontSize:11,color:"#64748b"}}>The processed copy is saved privately as WebP up to 100 KB. Previous KYC documents are unchanged. Review small print in the preview before saving.</p>}
 </div>;
}


async function startKycTextWorker(){
 const {createWorker}=await import("tesseract.js");
 return createWorker("eng+ben",1,{
  workerPath:"/ocr/worker.min.js",langPath:"/ocr",corePath:"/ocr",workerBlobURL:false
 });
}

export function CustomerContactCard({onBusyChange}:{onBusyChange:(busy:boolean)=>void}){
 const fileRef=useRef<HTMLInputElement>(null);
 const picker=useRef<HTMLInputElement>(null);
 const live=useRef(true);
 const busyRef=useRef(false);
 const previewRef=useRef("");
 const [ready,setReady]=useState(false),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false);
 const [photo,setPhoto]=useState(""),[status,setStatus]=useState("");
 const [fields,setFields]=useState<ContactCardFields>({});
 const {t}=useUiLanguage();
 useEffect(()=>{
  live.current=true;
  return ()=>{live.current=false;if(previewRef.current){URL.revokeObjectURL(previewRef.current);previewRef.current="";}if(busyRef.current){busyRef.current=false;onBusyChange(false);}};
 },[onBusyChange]);
 function clear(){
  if(fileRef.current)fileRef.current.value="";
  if(picker.current)picker.current.value="";
  if(previewRef.current)URL.revokeObjectURL(previewRef.current);
  previewRef.current="";setPhoto("");setFields({});setReady(false);setConfirmed(false);setStatus("");
 }
 async function choose(event:ChangeEvent<HTMLInputElement>){
  const image=event.currentTarget.files?.[0];if(!image||busyRef.current)return;
  clear();busyRef.current=true;setBusy(true);onBusyChange(true);
  let worker:Awaited<ReturnType<typeof startKycTextWorker>>|undefined;
  try{
   verifyImage(image);
   const prepared=await compressWebP([{file:image,angle:0,enhance:false}],512*1024);
   if(!live.current||!fileRef.current)return;
   const transfer=new DataTransfer();transfer.items.add(prepared);fileRef.current.files=transfer.files;
   previewRef.current=URL.createObjectURL(prepared);setPhoto(previewRef.current);
   setStatus(t("Reading card…"));
   try{
    worker=await startKycTextWorker();
    const read=(await worker.recognize(prepared)).data;
    if(live.current&&read.confidence>=60&&detectKycDocumentType(read.text)){
     clear();setStatus(t("This looks like an identity document. Upload it in Smart KYC instead."));return;
    }
    if(live.current&&read.confidence>=50)setFields(readContactCardText(read.text));
    if(live.current)setStatus(t("Check the card details before using them."));
   }catch{if(live.current)setStatus(t("Could not read the card. You can enter the details yourself or save just the photo."));}
   if(live.current)setReady(true);
  }catch(error){if(live.current){clear();setStatus(error instanceof Error?error.message:t("Could not prepare the card photo."));}}
  finally{
   if(live.current){busyRef.current=false;setBusy(false);onBusyChange(false);}
   await worker?.terminate().catch(()=>{});
  }
 }
 function useDetails(){
  const form=fileRef.current?.form;
  let count=0;
  const cardPhone=fields.phone?.trim().replace(/[() .-]/g,"");
  const phoneField=cardPhone&&/^(?:\+?88)?01[3-9][0-9]{8}$/.test(cardPhone)?"mobile_number":"phone";
  for(const [key,value] of [["name",fields.name],[phoneField,cardPhone],["email",fields.email]] as const){
   const el=form?.elements.namedItem(key);
   if(!(el instanceof HTMLInputElement)||el.disabled||el.readOnly||el.value.trim()||!value)continue;
   if(key==="email"&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()))continue;
   if((key==="mobile_number"||key==="phone")&&!/^\+?\d{7,15}$/.test(value.trim()))continue;
   const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set;
   setter?.call(el,value.trim());
   el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));
   count++;
  }
  setConfirmed(true);
  setStatus(count?t("Empty contact fields filled. Existing values kept."):t("Existing contact fields kept. Company and job title will be saved with the card."));
 }
 const cardHelp=t("Optional. This is not an NID. The card photo is saved with Save & Exit.");
 return <details className="client-consent-details"><summary>{t("Visiting card / Company card")}</summary>
  <div style={box}>
   <small>{cardHelp}</small>
   <label style={label}>{t("Card type")}<select name="contact_card_type" defaultValue="visiting" style={input}>
    <option value="visiting">{t("Visiting card")}</option><option value="company">{t("Company card")}</option>
   </select></label>
   <input ref={picker} type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>void choose(e)} hidden/>
   <input ref={fileRef} name="contact_card_image" type="file" hidden/>
   <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
    <button type="button" style={pickerButton} disabled={busy} onClick={()=>picker.current?.click()}>{t("Upload card photo")}</button>
    {ready&&<button type="button" onClick={clear}>{t("Remove selected card")}</button>}
   </div>
   {photo&&<img src={photo} alt={t("Card preview")} style={{width:"100%",maxWidth:320,objectFit:"contain"}}/>}
   {ready&&<div style={{display:"grid",gap:7}}>
    {([["name","Name"],["company","Company"],["title","Job title"],["phone","Phone number"],["email","Email"]] as const).map(([key,labelText])=><label style={label} key={key}>
     {t(labelText)}<input style={input} maxLength={key==="company"?150:key==="email"?190:100} value={fields[key]??""} onChange={e=>{setConfirmed(false);setFields({...fields,[key]:e.currentTarget.value});}}/>
    </label>)}
    {confirmed&&<div hidden><input type="hidden" name="contact_card_company" value={fields.company??""}/><input type="hidden" name="contact_card_title" value={fields.title??""}/></div>}
    <button type="button" style={pickerButton} onClick={useDetails}>{t("Use reviewed details in empty fields")}</button>
   </div>}
   {status&&<small role="status">{status}</small>}
  </div>
 </details>;
}

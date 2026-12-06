import { CustomerFieldMessage } from "./CustomerFieldIssues";
import { useEffect, useId, useRef, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import { fillNidSlot, nidSlotField, scanNidSlot, writeNidSlotField } from "../lib/nid-slot-ocr.client";
import { releaseKycAutofill } from "../lib/kyc-autofill";

type Props = {
  label?:string;
  compact?: boolean;
  side?: "front"|"back";
  required?:boolean;
  customerId?: number;
  hasFront?: boolean;
  hasBack?: boolean;
  canView?: boolean;
  backUnavailable?: boolean;
  onScanBusyChange?: (busy:boolean) => void;
  lockedAutoFillFields?: readonly string[];
};

function NidImageField({ name, side, savedUrl, saved, unavailable = false, compact = false, required=false, label, onScanBusyChange, lockedAutoFillFields }: {
  required?:boolean;
  label?:string;
  compact?: boolean;
  name: string;
  side: "front" | "back";
  savedUrl?: string;
  saved?: boolean;
  unavailable?: boolean;
  onScanBusyChange?: Props["onScanBusyChange"];
  lockedAutoFillFields?: Props["lockedAutoFillFields"];
}) {
  const { language } = useUiLanguage();
  const bn = language === "bn";
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [scanStatus, setScanStatus] = useState("");
  const scanGeneration = useRef(0);
  const autoFilled = useRef<Record<string,string>>({});
  const busyCallback = useRef(onScanBusyChange);
  busyCallback.current = onScanBusyChange;
  const title = side === "front" ? "NID Front" : "NID Back";
  useEffect(() => {
    if (!file || error) { setPreview(""); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file, error]);
  useEffect(() => {
    const form = input.current?.form;
    // A staff edit takes ownership, even if they later restore the scan text.
    const preserveEdit = (event: Event) => {
      const target = event.target;
      if (event.isTrusted && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
        delete autoFilled.current[target.name];
      }
    };
    form?.addEventListener("input", preserveEdit);
    return () => {
      form?.removeEventListener("input", preserveEdit);
      scanGeneration.current++;
      busyCallback.current?.(false);
    };
  }, []);
  const clearScan = (form: HTMLFormElement | null) => {
    scanGeneration.current++;
    if (form) releaseKycAutofill(autoFilled.current, key => nidSlotField(form,key)?.value, (key, value) => {
      const field = nidSlotField(form,key);
      if (field) writeNidSlotField(field,value);
    });
    autoFilled.current = {};
    busyCallback.current?.(false);
    setScanStatus("");
  };
  const clearSelection = () => {
    clearScan(input.current?.form ?? null);
    if (input.current) { input.current.value = ""; input.current.setCustomValidity(""); }
    setFile(null);
    setError("");
  };
  return <div className={compact?"client-form-field client-file-field":undefined} style={compact?undefined:{display:"grid",alignContent:"start",gap:8,minWidth:0,padding:12,border:"1px solid #dce5f1",borderRadius:10,background:"#fff"}}>
    <label className={compact?"jos-field-caption":undefined} htmlFor={id} style={{fontSize:13,fontWeight:750,color:"#183455"}}>{label||title}{bn && !label ? (side === "front" ? " · সামনের অংশ" : " · পেছনের অংশ") : ""}{required && <em className="client-required" aria-hidden="true"> *</em>}</label>
    <input id={id} ref={input} name={name} required={required} type="file" accept="image/jpeg,image/png,image/webp"
      aria-describedby={`${id}-help${error ? ` ${id}-error` : ""}`} aria-invalid={Boolean(error)}
      onChange={event => {
        const node = event.currentTarget;
        const selected = node.files?.[0] ?? null;
        const form = node.form;
        let message = "";
        if (selected && (!selected.size || selected.size > 5 * 1024 * 1024)) message = bn ? "৫ MB-এর মধ্যে একটি ছবি নির্বাচন করুন।" : "Choose a non-empty image no larger than 5 MB.";
        else if (selected && !["image/jpeg","image/png","image/webp"].includes(selected.type)) message = bn ? "JPG, PNG অথবা WebP ছবি নির্বাচন করুন।" : "Choose a JPG, PNG or WebP image.";
        node.setCustomValidity(message);
        setFile(selected);
        setError(message);
        clearScan(form);
        if (!selected || message || !form || !onScanBusyChange) return;
        const generation = scanGeneration.current;
        const current = () => generation === scanGeneration.current && input.current === node && node.isConnected;
        busyCallback.current?.(true);
        setScanStatus(bn ? "ছবি থেকে তথ্য পড়া হচ্ছে…" : "Reading the NID image…");
        void scanNidSlot(selected, side, current).then(values => {
          if (!current()) return;
          autoFilled.current = fillNidSlot(form, values, lockedAutoFillFields);
          setScanStatus(Object.keys(autoFilled.current).length
            ? (bn ? "পড়া তথ্য বসানো হয়েছে। সেভের আগে মিলিয়ে দেখুন।" : "Readable details filled. Review them before saving.")
            : (bn ? "খালি ঘরে বসানোর মতো নির্ভরযোগ্য তথ্য পাওয়া যায়নি। প্রয়োজন হলে নিজে লিখুন।" : "No reliable details for blank fields. Enter them manually if needed."));
        }).catch(() => {
          if (current()) setScanStatus(bn ? "ছবি পড়া যায়নি। ছবি রাখা হয়েছে; তথ্য নিজে লিখতে পারবেন।" : "Could not read the image. It is still selected; you can enter details manually.");
        }).finally(() => {
          if (current()) busyCallback.current?.(false);
        });
      }} style={{width:"100%",minWidth:0,fontSize:12,padding:8,boxSizing:"border-box",border:"1px solid #cbd5e1",borderRadius:7}}/>
    <CustomerFieldMessage name={name}/>
    <small id={`${id}-help`} style={{color:"#64748b"}}>JPG, PNG, WebP · {bn ? "সর্বোচ্চ ৫ MB" : "Max 5 MB"}</small>
    {error && <small id={`${id}-error`} role="alert" style={{color:"#b91c1c"}}>{error}</small>}
    {scanStatus && <small role="status" style={{color:"#475569"}}>{scanStatus}</small>}
    {preview && <img src={preview} alt={`${title} ${bn ? "নির্বাচিত ছবির প্রিভিউ" : "selected image preview"}`} style={{width:"100%",maxHeight:compact?64:180,objectFit:"contain",borderRadius:7,background:"#f1f5f9"}}/>}
    {file && <button type="button" onClick={clearSelection} style={{justifySelf:"start",padding:"5px 9px",fontSize:12,color:"#334155",background:"#f8fafc",border:"1px solid #cbd5e1",borderRadius:6,cursor:"pointer"}}>{bn ? "নির্বাচন বাতিল" : "Clear selection"}</button>}
    {savedUrl ? <a href={savedUrl} target="_blank" rel="noopener noreferrer" style={{fontSize:12,color:"#075af2",fontWeight:650}}>{bn ? "সেভ করা ছবি দেখুন" : "View saved image"}</a>
      : saved ? <small style={{color:"#64748b"}}>{bn ? "সেভ করা আছে · দেখার জন্য NID permission প্রয়োজন" : "Saved · NID view permission required"}</small> : null}
    {unavailable && <small role="status" style={{color:"#92400e"}}>{bn ? "সেভ করা পেছনের ছবির অবস্থা যাচাই করা যায়নি। পরে আবার চেষ্টা করুন।" : "Saved back image status could not be checked. Try again later."}</small>}
  </div>;
}

export default function CustomerNidDocuments({ customerId, hasFront = false, hasBack = false, canView = false, backUnavailable = false, compact = false, side, required=false,label,onScanBusyChange,lockedAutoFillFields }: Props) {
  const { language } = useUiLanguage();
  const bn = language === "bn";
  const fields=<>
      {side!=="back" && <NidImageField label={label} required={required} name="nid_photo" side="front" compact={compact} saved={hasFront} onScanBusyChange={side==="front"?onScanBusyChange:undefined} lockedAutoFillFields={lockedAutoFillFields} savedUrl={customerId && canView && hasFront ? `/api/customer-documents/${customerId}/nid` : undefined}/>}
      {side!=="front" && <NidImageField label={label} required={required} name="nid_back_photo" side="back" compact={compact} saved={hasBack} unavailable={backUnavailable} onScanBusyChange={side==="back"?onScanBusyChange:undefined} lockedAutoFillFields={lockedAutoFillFields} savedUrl={customerId && canView && hasBack ? `/api/customer-documents/${customerId}/nid-back` : undefined}/>}
  </>;
  if(compact) return fields;
  return <fieldset className="customer-nid-documents" style={{gridColumn:"1/-1",minWidth:0,margin:0,padding:12,border:"1px solid #dce5f1",borderRadius:12,background:"#f8fbff"}}>
    <legend style={{padding:"0 6px",fontSize:13,fontWeight:800,color:"#183455"}}>NID Front / Back</legend>
    <p style={{fontSize:12,color:"#475569",margin:"0 0 12px",lineHeight:1.5}}>{bn
      ? "সামনে ও পেছনের ছবি আলাদা করে নির্বাচন করুন—একই Save-এ দুটোই সেভ হবে। কোনো ছবি নির্বাচন না করলে আগেরটি থাকবে।"
      : "Choose the front and back separately; both are saved with the form. Leave either empty to keep its saved image."}</p>
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,220px),1fr))",gap:12}}>
      {fields}
    </div>
  </fieldset>;
}

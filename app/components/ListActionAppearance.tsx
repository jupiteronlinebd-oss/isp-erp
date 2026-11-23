import {useRef, useState} from "react";
import type {ActionAppearance, ListItem} from "../lib/list-layout";
import {validActionImage} from "../lib/list-layout";

type Props={item:ListItem; bn:boolean; onReading:(change:number)=>void; onEdit:(patch:ActionAppearance)=>void};

async function smallPng(file:File):Promise<string> {
  if (!["image/png","image/jpeg","image/webp"].includes(file.type) || file.size>2*1024*1024) throw Error();
  const bitmap=await createImageBitmap(file);
  try {
    const scale=Math.min(1,64/Math.max(bitmap.width,bitmap.height));
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));
    canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const ctx=canvas.getContext("2d");
    if(!ctx)throw Error();
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const png=canvas.toDataURL("image/png");
    if(!validActionImage(png))throw Error();
    return png;
  } finally {bitmap.close();}
}

export function ListActionAppearance({item,bn,onEdit,onReading}:Props){
  const [error,setError]=useState(false);
  const request=useRef(0);
  return <fieldset className="list-icon-editor"><legend>{bn?"বাটনের চেহারা":"Button appearance"}</legend>
    <label>{bn?"যেভাবে দেখাবে":"Display"}<select value={item.display||"text"} onChange={e=>onEdit({display:e.target.value as ActionAppearance["display"]})}>
      <option value="text">{bn?"শুধু নাম":"Name only"}</option><option value="icon">{bn?"শুধু আইকন বা ছবি":"Icon or image only"}</option><option value="both">{bn?"নাম ও আইকন":"Name and icon"}</option>
    </select></label>
    <label>{bn?"চিহ্ন, ইমোজি বা আদ্যক্ষর":"Symbol, emoji or initials"}<input maxLength={24} value={item.symbol||""} placeholder="✎" onChange={e=>{request.current++;onEdit({symbol:e.target.value,image:"",display:item.display==="both"?"both":"icon"});}}/></label>
    <label>{bn?"নিজের ছবি":"Your image"}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={async e=>{
      const file=e.target.files?.[0];e.target.value="";if(!file)return;
      const version=++request.current;setError(false);onReading(1);
      try {const image=await smallPng(file);if(request.current===version)onEdit({image,display:item.display==="both"?"both":"icon"});}
      catch {if(request.current===version)setError(true);} finally {onReading(-1);}
    }}/></label>
    {error&&<span role="alert">{bn?"২ MB-এর মধ্যে একটি PNG, JPG বা WebP ছবি দিন।":"Choose a PNG, JPG or WebP image up to 2 MB."}</span>}
    <div className="list-icon-preview" aria-label={bn?"প্রিভিউ":"Preview"}>
      {(item.display==="icon"||item.display==="both")&&(item.image?<img src={item.image} width="24" height="24" alt=""/>:<span aria-hidden="true">{item.symbol||"◆"}</span>)}
      {item.display!=="icon"&&<span>{item.label}</span>}
    </div>
    {item.image&&<button type="button" onClick={()=>{request.current++;onEdit({image:"",display:item.symbol?item.display:"text"});}}>{bn?"ছবি সরান":"Remove image"}</button>}
  </fieldset>;
}

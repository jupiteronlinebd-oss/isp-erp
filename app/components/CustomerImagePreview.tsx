import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useUiLanguage } from "../lib/use-ui-language";
import "../styles/client-roster.css";

// Keep the private roster image preview on the current list.
export function CustomerImagePreview({src,label,className,customerNumber,children}:{src:string;label:string;className?:string;customerNumber?:number;children:ReactNode}){
 const {language}=useUiLanguage(),bn=language==="bn";
 const dialog=useRef<HTMLDialogElement>(null),trigger=useRef<HTMLButtonElement>(null),photo=useRef<HTMLDivElement>(null);
 const [zoom,setZoom]=useState(100);
 const changeZoom=(step:number)=>setZoom(value=>Math.max(100,Math.min(400,value+step)));
 const [open,setOpen]=useState(false),[previewFailed,setPreviewFailed]=useState(false);
 useEffect(()=>{if(open&&dialog.current&&!dialog.current.open)dialog.current.showModal();},[open]);
 useEffect(()=>{
  const target=photo.current;
  if(!open||previewFailed||!target)return;
  const wheel=(event:WheelEvent)=>{
   if(event.ctrlKey||event.metaKey||!event.deltaY)return;
   event.preventDefault();
   const delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?120:1);
   changeZoom(-Math.sign(delta)*Math.min(25,Math.max(1,Math.round(Math.abs(delta)/4))));
  };
  let pinchDistance=0;
  const pinch=(event:TouchEvent)=>{
   const [first,second]=Array.from(event.touches);
   if(!first||!second){pinchDistance=0;return;}
   if(event.cancelable)event.preventDefault();
   const distance=Math.hypot(first.clientX-second.clientX,first.clientY-second.clientY);
   if(pinchDistance>0&&distance>0){
    const ratio=distance/pinchDistance;
    setZoom(value=>Math.max(100,Math.min(400,value*ratio)));
   }
   pinchDistance=distance;
  };
  target.addEventListener("wheel",wheel,{passive:false});
  target.addEventListener("touchstart",pinch,{passive:false});
  target.addEventListener("touchmove",pinch,{passive:false});
  target.addEventListener("touchend",pinch);
  target.addEventListener("touchcancel",pinch);
  return()=>{
   target.removeEventListener("wheel",wheel);
   target.removeEventListener("touchstart",pinch);
   target.removeEventListener("touchmove",pinch);
   target.removeEventListener("touchend",pinch);
   target.removeEventListener("touchcancel",pinch);
  };
 },[open,previewFailed]);
 const close=()=>{dialog.current?.close();setOpen(false);trigger.current?.focus();};
 return <><button ref={trigger} type="button" className={className??"customer-image-preview-trigger"} data-menu-key="client-photo-preview" data-erp-style="item:client-photo-preview" data-customer-number={customerNumber} aria-label={label} aria-haspopup="dialog" title={label} onClick={()=>{setZoom(100);setPreviewFailed(false);setOpen(true);}}>{children}</button>
  {open&&typeof document!=="undefined"&&createPortal(<dialog ref={dialog} className="roster-photo-dialog" data-roster-dialog="photo" aria-label={label} onClose={()=>{setOpen(false);trigger.current?.focus();}} onClick={event=>{if(event.target===event.currentTarget)close();}}>
   <section>
    <strong className="roster-photo-title">{label}</strong>
    {previewFailed?<p role="status">{bn?"ছবি দেখা যাচ্ছে না।":"Photo is unavailable."}</p>:<div ref={photo} className="roster-photo-stage" tabIndex={0} autoFocus aria-label={label} onKeyDown={event=>{if(["+","=","-","0"].includes(event.key)){event.preventDefault();if(event.key==="0")setZoom(100);else changeZoom(event.key==="-"?-25:25);}}}><img className="roster-photo-full" src={src} alt={label} style={{transform:`scale(${zoom/100})`}} onError={()=>setPreviewFailed(true)}/></div>}
    <div className="roster-photo-controls" role="group" aria-label={bn?"ছবির জুম":"Photo zoom"}>
      {!previewFailed&&<><button type="button" data-menu-key="client-photo-zoom-out" data-erp-style="item:client-photo-zoom-out" aria-label={bn?"ছোট করুন":"Zoom out"} onClick={()=>changeZoom(-25)} disabled={zoom<=100}>−</button><button type="button" data-menu-key="client-photo-zoom-reset" data-erp-style="item:client-photo-zoom-reset" aria-label={bn?"জুম রিসেট":"Reset zoom"} onClick={()=>setZoom(100)}>{Math.round(zoom)}%</button><button type="button" data-menu-key="client-photo-zoom-in" data-erp-style="item:client-photo-zoom-in" aria-label={bn?"বড় করুন":"Zoom in"} onClick={()=>changeZoom(25)} disabled={zoom>=400}>+</button></>}
      <button type="button" data-menu-key="client-photo-close" data-erp-style="item:client-photo-close" aria-label={bn?"বন্ধ করুন":"Close photo"} onClick={close}>×</button>
    </div>
   </section>
  </dialog>,trigger.current?.closest(".j-shell")||document.body)}</>;
}

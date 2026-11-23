import {useEffect,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {themeVariables} from "./PublishedUi";
import {PortalSignIn} from "./PortalSignIn";
import type {UiBrand,UiTheme} from "../lib/ui-types";

export function LoginDesignPreview({branding,theme,bn,night}:{branding:UiBrand;theme:UiTheme;bn:boolean;night:boolean}){
 const box=useRef<HTMLDivElement>(null);
 const frame=useRef<HTMLIFrameElement>(null);
 const [width,setWidth]=useState(0),[mobile,setMobile]=useState(false);
 const [target,setTarget]=useState<HTMLElement|null>(null);
 useEffect(()=>{
   const element=box.current;
   if(!element)return;
   const observer=new ResizeObserver(([entry])=>setWidth(entry.contentRect.width));
   observer.observe(element);
   return ()=>observer.disconnect();
 },[]);
 useEffect(()=>{
   const iframe=frame.current;
   if(!iframe)return;
   const attach=()=>{
     const doc=iframe.contentDocument;
     if(!doc?.body)return;
     if(!doc.body.dataset.ready){
       doc.body.dataset.ready="yes";
       for(const sheet of document.head.querySelectorAll("style,link[rel=stylesheet]"))doc.head.appendChild(sheet.cloneNode(true));
     }
     setTarget(doc.body);
   };
   iframe.addEventListener("load",attach);
   attach();
   return ()=>iframe.removeEventListener("load",attach);
 },[]);
 useEffect(()=>{if(target)target.ownerDocument.documentElement.lang=bn?"bn":"en";},[target,bn]);
 const viewport=mobile?390:1280,height=mobile?844:800;
 const scale=Math.min(1,width/viewport);
 return <section className="login-draft"><header><strong>{bn?"প্রকাশের আগের প্রিভিউ":"Login page preview"}</strong><div role="group" aria-label={bn?"স্ক্রিনের আকার":"Screen size"}>
 <button type="button" aria-pressed={!mobile} onClick={()=>setMobile(false)}>{bn?"ডেস্কটপ":"Desktop"}</button>
 <button type="button" aria-pressed={mobile} onClick={()=>setMobile(true)}>{bn?"মোবাইল":"Mobile"}</button></div></header>
 <div ref={box} className="login-draft-window" style={{height:Math.ceil(height*scale)}}>
 <iframe ref={frame} title={bn?"লগইন ডিজাইনের প্রিভিউ":"Login design preview"} tabIndex={-1} sandbox="allow-same-origin" srcDoc="<!doctype html><html><head><meta charset=utf-8></head><body></body></html>"
 style={{width:viewport,height,transform:`translateX(-50%) scale(${scale})`}}/>
 {target&&createPortal(<div className="erp-public" inert style={themeVariables(theme,night?"dark":"light")}><PortalSignIn previewBrand={branding}/></div>,target)}
 </div></section>;
}

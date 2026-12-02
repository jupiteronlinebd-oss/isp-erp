import {canonicalMenu,canonicalRoute,isRetiredSidebarRoute,menuNodes} from "../lib/sidebar-menu";
import {useState} from "react";
import {columnNames} from "../lib/list-layout";
import schema from "../../docs/white-label/settings.schema.json";
import {defaultUi,defaultMenu,destinations,fonts,iconText,label,widgetKeys} from "../lib/ui-catalog";
import type {UiConfig} from "../lib/ui-types";
type Json=string|number|boolean|null|Json[]|{[key:string]:Json};
type ObjectJson={[k:string]:Json};
type Spec={type?:string|string[];$ref?:string;enum?:Json[];const?:Json;properties?:Record<string,Spec>;required?:string[];items?:Spec;anyOf?:Spec[];oneOf?:Spec[];minimum?:number;maximum?:number;maxLength?:number};
const defs=schema.$defs as Record<string,Spec>;
const root=schema as {properties:Record<string,Spec>};
const resolve=(s:Spec):Spec=>s.$ref?defs[s.$ref.split("/").at(-1)!]:s;
const newKey=()=> "item-"+crypto.randomUUID().slice(0,10);
const dictionaries:Record<string,string>={
 loginDesign:"লগইন পেজের ডিজাইন",backdrop:"পটভূমি ও অবস্থান",paletteSource:"রং ও ফন্টের উৎস",backgroundStyle:"পটভূমির ধরন",backgroundColor:"পটভূমির রং",backgroundEnd:"গ্রেডিয়েন্টের শেষ রং",alignment:"ফর্মের অবস্থান",panel:"ফর্ম ও লোগো",cardColor:"ফর্মের রং",cardText:"লেখার রং",linkColor:"লিংকের রং",borderColor:"বর্ডারের রং",cardWidth:"ফর্মের প্রস্থ (px)",cardPadding:"ভেতরের ফাঁক (px)",cardRadius:"ফর্মের কোণ (px)",logoSize:"লোগোর আকার (px)",logoPlacement:"লোগোর অবস্থান",typeface:"ফন্ট ও লেখার আকার",headingSize:"শিরোনামের আকার (px)",bodySize:"লেখার আকার (px)",headingWeight:"শিরোনামের ফন্টের ওজন",inputs:"তথ্য লেখার ঘর",fieldColor:"ঘরের পটভূমি",fieldText:"ঘরের লেখার রং",fieldBorder:"ঘরের বর্ডারের রং",fieldHeight:"ঘরের উচ্চতা (px)",fieldRadius:"ঘরের কোণ (px)",submitButton:"লগইন বাটন",buttonStyle:"বাটনের ধরন",buttonColor:"বাটনের রং",buttonEnd:"বাটনের শেষ রং",buttonText:"বাটনের লেখার রং",buttonHeight:"উচ্চতা (px)",buttonWidth:"প্রস্থ (%)",buttonSize:"লেখার আকার (px)",buttonWeight:"লেখার ওজন",buttonRadius:"বাটনের কোণ (px)",buttonLabel:"বাটনের লেখা",content:"লিংক ও ফুটার",newConnectionLink:"নতুন সংযোগের লিংক",registrationLink:"ক্লায়েন্ট নিবন্ধনের লিংক",showFooter:"ফুটার দেখান",footerLabel:"ফুটারের লেখা",bannerAsset:"পটভূমির ছবি আপলোড",
 loginTitleDisplay:"লগইন পেজের নাম",loginTitle:"নিজস্ব নাম (ইংরেজি ও বাংলা)",loginLogoMode:"লগইন পেজের লোগো",loginLogoAsset:"লগইনের জন্য লোগো আপলোড",companyName:"প্রতিষ্ঠানের নাম",tagline:"পরিচিতি",helpline:"হেল্পলাইন",address:"ঠিকানা",logoMode:"লোগো",faviconMode:"ব্রাউজার আইকন",bannerMode:"লগইন ব্যানার",typography:"ফন্ট ও আকার",fontFamily:"ফন্ট",heading:"শিরোনাম",body:"সাধারণ লেখা",table:"টেবিল",cardNumber:"কার্ডের সংখ্যা",size:"আকার",weight:"ফন্টের ওজন",presets:"থিম প্রিসেট",mode:"মোড",activePreset:"নির্বাচিত প্রিসেট",defaultCard:"কার্ডের সাধারণ স্টাইল",key:"স্থায়ী কী",label:"নাম",visible:"দেখান",icon:"আইকন",renderer:"কার্ডের ধরন",page:"পেজ",columns:"কলাম",sourceKey:"গন্তব্য",style:"স্টাইল",source:"তথ্যের ধরন",mobile:"মোবাইল",tablet:"ট্যাবলেট",desktop:"ডেস্কটপ",placement:"অবস্থান",behavior:"মেনুর ধরন",appearance:"মেনুর রং",items:"মেনু",routeKey:"গন্তব্য",children:"সাবমেনু",sections:"সেকশন",entity:"ফর্ম",fields:"ঘর",required:"বাধ্যতামূলক",width:"প্রস্থ",options:"অপশন",type:"ধরন",rules:"যাচাই",density:"সারির ঘনত্ব",pageSize:"প্রতি পেজে",kind:"নথি",paper:"কাগজ",showLogo:"লোগো দেখান",showAddress:"ঠিকানা দেখান",showSignature:"স্বাক্ষর দেখান",headerNote:"হেডারের লেখা",footerNote:"ফুটারের লেখা",paymentInstructions:"পেমেন্ট নির্দেশনা",channel:"মাধ্যম",text:"লেখা",fill:"পটভূমির ধরন",radius:"গোলাকার কোণ",shadow:"ছায়া",border:"বর্ডারের রং",color:"রং",iconPosition:"আইকনের অবস্থান",gradientEnd:"গ্রেডিয়েন্টের শেষ রং",angle:"কোণ",background:"পটভূমি",primary:"প্রধান রং",secondary:"দ্বিতীয় রং",accent:"অ্যাকসেন্ট",sidebar:"সাইডবার",header:"হেডার",button:"বাটন",en:"English",bn:"বাংলা",light:"Normal",dark:"Dark",signatureAsset:"অনুমোদিত স্বাক্ষর",helpLocations:"সহায়তা বোতাম",navigation:"নেভিগেশন",widgets:"কার্ড",tables:"তালিকা",documents:"ইনভয়েস ও রসিদ",forms:"ফর্ম",actions:"শর্টকাট",appearanceOverrides:"নির্দিষ্ট ঘর ও মেনুর রং"
};
const loginOptions:Record<string,[string,string]>={company:["Use company branding","প্রতিষ্ঠানের ব্র্যান্ড ব্যবহার করুন"],custom:["Use a custom name","নিজের দেওয়া নাম"],hidden:["Hide","লুকান"],uploaded:["Use uploaded logo","আপলোড করা লোগো"]};
const loginFields:Record<string,string>={loginTitleDisplay:"Login page name",loginTitle:"Custom login name (English and Bangla)",loginLogoMode:"Login page logo",loginLogoAsset:"Upload a login logo"};
const designChoices:Record<string,string>={page:"এই পেজের নিজস্ব রং ও ফন্ট",global:"পুরো ইআরপির থিম",waves:"ঢেউ",solid:"এক রং",gradient:"গ্রেডিয়েন্ট",image:"আপলোড করা ছবি",left:"বামে",center:"মাঝে",right:"ডানে",overlap:"ফর্মের উপরের কিনারায়",inside:"ফর্মের ভেতরে",builtin:"ডিফল্ট",uploaded:"আপলোড করা ছবি",hidden:"লুকানো"};
const readable=(key:string)=>key.replace(/([a-z])([A-Z])/g,"$1 $2").replace(/^./,s=>s.toUpperCase());
type Props={bn:boolean;canUpload:boolean;config:UiConfig;onChange:(v:UiConfig)=>void};
function seed(spec:Spec,key=""):Json{
 const s=resolve(spec);
 if(key==="key")return newKey();
 if(key==="page")return "dashboard";
 if(key==="fontFamily")return "system-ui";
 if(key==="icon")return "link";
 if(key==="label")return label("New item","নতুন আইটেম");
 if(s.const!=null)return s.const;if(s.enum)return s.enum[0];if(s.oneOf||s.anyOf)return null;
 if(s.properties)return Object.fromEntries(Object.entries(s.properties).filter(([k])=>s.required?.includes(k)).map(([k,v])=>[k,seed(v,k)]));
 if(s.type==="array")return [];
 if(s.type==="boolean")return key==="visible"||key==="active";
 if(s.type==="integer"||s.type==="number")return s.minimum??0;
 return "";
}
type MenuNode=UiConfig["navigation"]["items"][number];
function findMenu(items:MenuNode[],key:string):MenuNode|undefined {
 for(const item of items){if(item.key===key)return item;const child=findMenu(item.children,key);if(child)return child;}
}
function removeMenu(items:MenuNode[],key:string):MenuNode[] {
 return items.filter(n=>n.key!==key).map(n=>({...n,children:removeMenu(n.children,key)}));
}
function appendMenu(items:MenuNode[],parent:string,node:MenuNode):MenuNode[] {
 return items.map(n=>({...n,children:n.key===parent?[...n.children,node]:appendMenu(n.children,parent,node)}));
}
export function UiEditor({section,loginPage=false,...props}:Props&{section:keyof UiConfig;loginPage?:boolean}){
 const loginKey=(key:string)=>key.startsWith("login")||key.startsWith("banner");
 const original=resolve(root.properties[section]);
 const spec=section==="branding"?{...original,properties:Object.fromEntries(Object.entries(original.properties||{}).filter(([key])=>loginKey(key)===loginPage))}:original;
 const {bn,onChange}=props;
 const config=section==="navigation"?{...props.config,navigation:{...props.config.navigation,
   items:props.config.navigation.items.length?canonicalMenu(props.config.navigation.items):defaultMenu()}}:props.config;
 return <Node {...props} config={config} name={section} spec={spec} value={config[section] as Json}
  update={v=>onChange({...config,[section]:v})} depth={0}/>;
}
function Node({bn,canUpload,config,onChange,name,spec,value,update,depth}:{name:string;spec:Spec;value:Json|undefined;update:(v:Json)=>void;depth:number}&Props){
 const s=resolve(spec),title=bn?(dictionaries[name]||readable(name)):(loginFields[name]||readable(name)),common={bn,canUpload,config,onChange};
 const [problem,setProblem]=useState(""),[drag,setDrag]=useState<number|null>(null);
 const field=(control:React.ReactNode)=><label className="uc-field" data-setting-key={name}><span>{title}</span>{control}</label>;
 if(name.endsWith("Asset")){
  const purpose=name==="loginLogoAsset"?"logo":name.replace("Asset","");
  return <div className="uc-asset">{field(<input type="file" disabled={!canUpload} accept="image/png,image/webp,image/jpeg,image/x-icon" onChange={async e=>{
   const f=e.target.files?.[0];if(!f)return;setProblem("");try{
    const body=new FormData();body.set("file",f);body.set("purpose",purpose);
    const res=await fetch("/api/ui-settings/assets",{method:"POST",body});if(!res.ok)throw Error(await res.text());const {asset}=await res.json() as {asset:string};update(asset);
   }catch(err){setProblem(String(err));}
  }}/>)}{value&&<><img alt={title} src={"/ui-assets/"+value}/><button type="button" disabled={!canUpload} onClick={()=>update(null)}>{bn?"সরান":"Remove"}</button></>}{problem&&<small role="alert">{problem}</small>}</div>;
 }
 if(s.type==="array"&&s.items){
  const rows=(Array.isArray(value)?value:[]) as Json[],childSpec=s.items;
  function move(from:number,to:number){if(from<0||to<0||to>=rows.length||from===to)return;const next=[...rows];next.splice(to,0,next.splice(from,1)[0]);update(next);}
  function add(){let row=seed(childSpec);
   if(name==="widgets")row={key:newKey(),renderer:"shortcut",page:"dashboard",sourceKey:"customers",icon:"link",label:label("Client List","গ্রাহক তালিকা"),visible:true,columns:{desktop:3,tablet:6,mobile:12},style:structuredClone(config.theme.defaultCard)};
   if(name==="presets")row={...structuredClone(config.theme.presets[0]||defaultUi().theme.presets[0]),key:newKey(),label:label("New theme","নতুন থিম")};
   if(name==="fields")row={key:newKey(),label:label("New field","নতুন ঘর"),source:"custom",type:"text",visible:true,required:false,width:6};
   if(name==="tables"){const table=config.tables.some(t=>t.key==="clients")?"billing":"clients";row={key:table,density:"comfortable",pageSize:100,columns:columnNames[table].map((title,i)=>({key:"c"+i,label:label(title),source:"builtin",visible:true}))};}
   if(name==="forms"){const entity=["customer","package","billing","expense"].find(e=>!config.forms.some(f=>e===f.entity))||"customer";row={entity,sections:[]};}
   if(name==="actions")row={key:newKey(),page:"dashboard",commandKey:"customers",label:label("Client List","গ্রাহক তালিকা"),placement:"toolbar",visible:true};
   if(name==="items"||name==="children")row={key:newKey(),label:label("New menu","নতুন মেনু"),icon:"link",routeKey:null,visible:true,children:[]};
   if(name==="appearanceOverrides")row={target:"menu",page:"dashboard",mode:"light",background:"#ffffff",text:"#163650",border:"#9eaeb8"};
   update([...rows,row]);
  }
  return <section className="uc-array"><header><strong>{title}</strong><button type="button" onClick={add}>＋ {bn?"যোগ করুন":"Add"}</button>
   {name==="items"&&<button type="button" onClick={()=>update(defaultMenu() as Json[])}>{bn?"সিস্টেম ডিফল্টে ফিরুন":"Reset to System Default"}</button>}
   {name==="widgets"&&!rows.length&&<button type="button" onClick={()=>update(widgetKeys.map(k=>({key:k,page:"dashboard",renderer:k,label:label(readable(k)),icon:"chart",visible:true,columns:{desktop:3,tablet:6,mobile:12},style:structuredClone(config.theme.defaultCard),sourceKey:null})))}>{bn?"ড্যাশবোর্ডের কার্ড আনুন":"Load dashboard cards"}</button>}</header>
   {rows.map((r,i)=>{const o=r as ObjectJson;const l=o?.label as ObjectJson|undefined;const text=String(l?.[bn?"bn":"en"]||l?.en||o?.kind||o?.entity||o?.key||i+1);
    return <details key={typeof o?.key==="string"?o.key:i} className="uc-row" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();if(drag!==null)move(drag,i);setDrag(null);}}>
     <summary><span draggable onDragStart={()=>setDrag(i)} onDragEnd={()=>setDrag(null)} title="Drag">⠿</span>{text}</summary>
     {(name==="children"||name==="items")&&typeof o.key==="string"&&<label>{bn?"অন্য গ্রুপে সরান":"Move to group"}
       <select value="" onChange={e=>{
         const parent=e.target.value;
         const source=config.navigation.items;
         const moving=findMenu(source,String(o.key));
         if(!moving||!parent||moving.key===parent||findMenu(moving.children,parent))return;
         const without=removeMenu(source,moving.key);
         const items=parent==="__root__"?[...without,moving]:appendMenu(without,parent,moving);
         onChange({...config,navigation:{...config.navigation,items}});
       }}><option value="">{bn?"গ্রুপ বেছে নিন":"Choose group"}</option><option value="__root__">{bn?"প্রধান মেনু":"Top level"}</option>
       {menuNodes(config.navigation.items).filter(n=>n.key!==o.key&&!findMenu((o as unknown as MenuNode).children,n.key)).map(n=><option key={n.key} value={n.key}>{n.label[bn?"bn":"en"]}</option>)}</select></label>}
     <div className="uc-tools"><button type="button" disabled={!i} onClick={()=>move(i,i-1)}>↑</button><button type="button" disabled={i===rows.length-1} onClick={()=>move(i,i+1)}>↓</button><button type="button" onClick={()=>update(rows.filter((_,j)=>j!==i))}>{bn?"সরান":"Remove"}</button></div>
     <Node {...common} name="item" value={r} spec={childSpec} depth={depth+1} update={v=>update(rows.map((a,j)=>j===i?v:a))}/></details>;})}</section>;
 }
 if(s.properties){
  const o=(value&&typeof value==="object"&&!Array.isArray(value)?value:{}) as ObjectJson;
  const body=<div className="uc-grid">{Object.entries(s.properties).filter(([k])=>!(k==="key"&&"routeKey" in o)&&(k!=="options"||["choice","multiChoice"].includes(String(o.type)))&&(k!=="loginTitle"||o.loginTitleDisplay==="custom")).map(([k,v])=><Node key={k} {...common} name={k} value={k==="loginDesign"?(o[k]||defaultUi().branding.loginDesign as Json):o[k]} spec={v} depth={depth+1} update={next=>{
    const result={...(!value ? seed(spec) as ObjectJson : {}),...o,[k]:next};if(k.endsWith("Mode")&&next!=="uploaded")result[k.replace("Mode","Asset")]=null;
    if(k.endsWith("Asset")&&k!=="signatureAsset")result[k.replace("Asset","Mode")]=next?"uploaded":"hidden";
    if(k==="loginTitleDisplay"&&next==="custom"&&!result.loginTitle)result.loginTitle=label(config.branding.companyName||"JupiterBD ERP",config.branding.companyName||"জুপিটারবিডি ইআরপি");
    if(k==="bannerAsset"&&next){
     const design=structuredClone((result.loginDesign||defaultUi().branding.loginDesign) as ObjectJson);
     design.backdrop={...(design.backdrop as ObjectJson),backgroundStyle:"image"};result.loginDesign=design;
    }
    if(k==="renderer"&&next!=="shortcut"){result.key=next;result.page="dashboard";result.sourceKey=null;}
    update(result);
   }}/>)}</div>;
  if(depth===0||name==="item"||name==="loginDesign")return body;
  return <details className="uc-group" data-setting-key={name}><summary>{title}</summary>{body}</details>;
 }
 const assigned=name==="routeKey"?new Set(menuNodes(config.navigation.items).map(n=>n.routeKey)):null;
 const choices=s.enum||(name==="routeKey"?Object.keys(destinations).filter(key=>canonicalRoute(key)===key&&(!isRetiredSidebarRoute(key)||key===value)):name==="page"||name==="commandKey"||name==="sourceKey"?Object.keys(destinations):name==="renderer"?["shortcut",...widgetKeys]:name==="icon"?Object.keys(iconText):name==="fontFamily"?fonts:name==="activePreset"?config.theme.presets.map(p=>p.key):null);
 if(choices)return field(<select value={value==null?(name==="loginTitleDisplay"||name==="loginLogoMode"?"company":""):String(value)} onChange={e=>update(e.target.value===""?null:choices.find(v=>String(v)===e.target.value)??e.target.value)}>{(name==="routeKey"||name==="sourceKey")&&<option value="">—</option>}{choices.map(v=><option key={String(v)} disabled={!!assigned&&value!==v&&assigned.has(String(v))} value={String(v)}>{(loginFields[name]&&loginOptions[String(v)]?.[bn?1:0])||(bn&&["paletteSource","backgroundStyle","alignment","logoPlacement","buttonStyle","bannerMode"].includes(name)&&designChoices[String(v)])||destinations[String(v)]?.name||String(v)}</option>)}</select>);
 if(s.type==="boolean")return field(<input type="checkbox" checked={value===true} onChange={e=>update(e.target.checked)}/>);
 const numeric=s.type==="integer"||s.type==="number"||Array.isArray(s.type)&&s.type.includes("number");
 const color=spec.$ref?.endsWith("/color")||["color","gradientEnd","border"].includes(name);
 return field(<input type={color?"color":numeric?"number":"text"} min={s.minimum} max={s.maximum} maxLength={s.maxLength}
 value={String(value??(color?"#ffffff":""))} onChange={e=>update(numeric?(e.target.value===""?null:Number(e.target.value)):e.target.value)}/>);
}


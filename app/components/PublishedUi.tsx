import {NavLink} from "react-router";
import {defaultUi,destinations,iconText,routeKey,type StaffUi} from "../lib/ui-catalog";
import type {UiNavItem,UiPaint,UiTheme} from "../lib/ui-types";
type Lang="en"|"bn";
const shadows={none:"none",soft:"0 2px 8px #14273d15",medium:"0 5px 16px #14273d24",deep:"0 10px 30px #14273d35"};
export function paintStyle(p:UiPaint){return {background:p.fill==="inherit"?undefined:p.fill==="solid"?p.color:"linear-gradient("+p.angle+"deg,"+p.color+","+p.gradientEnd+")",borderColor:p.border,borderRadius:p.radius,boxShadow:shadows[p.shadow]};}
// Derived tokens are presentation-only; do not modify stored tenant palettes.
function luminance(hex:string){
 const rgb=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
 return 0.2126*rgb[0]+0.7152*rgb[1]+0.0722*rgb[2];
}
function readableInk(background:string,...candidates:string[]){
 const base=luminance(background);
 const contrast=(ink:string)=>{const l=luminance(ink);return (Math.max(l,base)+0.05)/(Math.min(l,base)+0.05);};
 return candidates.find(ink=>contrast(ink)>=4.5)??(contrast("#FFFFFF")>=4.5?"#FFFFFF":"#000000");
}
// Presentation compatibility for the exact previous shipped light preset.
const legacyBuiltInLight={"primary":"#195D7A","secondary":"#6B2472","accent":"#009DC8","background":"#F3F5FA","card":"#FFFFFF","sidebar":"#F9F5FA","header":"#412442","button":"#175D78","text":"#192335","mutedText":"#566677","border":"#C6D2DD","buttonText":"#FFFFFF","sidebarText":"#282237","headerText":"#FFFFFF"};
export function effectiveDefaultTheme(theme:UiTheme,companyName?:string):UiTheme{
 if(!companyName)return theme;
 const builtIn=defaultUi(),preset=builtIn.theme.presets.find(p=>p.key===theme.activePreset);
 if(companyName!==builtIn.branding.companyName||!preset)return theme;
 const active=theme.presets.find(p=>p.key===theme.activePreset);
 if(!active||!Object.entries(legacyBuiltInLight).every(([key,value])=>active.light[key as keyof typeof active.light].toUpperCase()===value.toUpperCase()))return theme;
 return {...theme,presets:theme.presets.map(p=>p===active?{...p,light:{...preset.light}}:p)};
}
export function themeVariables(theme:UiTheme,mode:"light"|"dark",companyName?:string){
 if(mode==="light")theme=effectiveDefaultTheme(theme,companyName);
 const palette=(theme.presets.find(p=>p.key===theme.activePreset)||theme.presets[0])[mode];
 return Object.fromEntries([...Object.entries(palette).map(([k,v])=>["--erp-"+k,v]),["--erp-headerIcon",readableInk(palette.card,palette.secondary,palette.text)],["--erp-primaryInk",readableInk(palette.card,palette.primary,palette.button,palette.text)],["--erp-secondaryInk",readableInk(palette.card,palette.secondary,palette.text)],["--erp-onPrimary",readableInk(palette.primary,palette.buttonText)],["--erp-onSecondary",readableInk(palette.secondary,palette.buttonText)],["--erp-font",theme.typography.fontFamily],...(["body","heading","cardNumber","table"] as const).flatMap(k=>[["--erp-"+k+"-size",theme.typography[k].size+"px"],["--erp-"+k+"-weight",String(theme.typography[k].weight)]])]) as React.CSSProperties;
}
export function PublishedMenu({items,lang}:{items:UiNavItem[];lang:Lang}){
 return <>{items.filter(n=>n.visible).map(n=>{
 const route=n.routeKey&&destinations[n.routeKey]?.path,name=n.label[lang]||n.label.en;
 if(route && route.split("#")[0]==="/modules/mikrotik/telemetry/setup")return null;
 const text=<><span className="j-nav-icon" aria-hidden="true">{iconText[n.icon]||"◦"}</span>{name}</>;
 return n.children.length?<details key={n.key} className="j-nav-parent"><summary data-menu-key={n.key}>{text}</summary><div className="j-subnav">{route&&!n.children.some(child=>child.visible&&child.routeKey===n.routeKey)&&<NavLink end to={route}>{name}</NavLink>}<PublishedMenu items={n.children} lang={lang}/></div></details>:route?<NavLink key={n.key} end data-menu-key={n.key} to={route}>{text}</NavLink>:null;
 })}</>;
}
export function PageWidgets({ui,path,lang}:{ui:StaffUi;path:string;lang:Lang}){
 const page=routeKey(path);
 return <div className="ui-page-widgets">{ui.widgets.filter(w=>w.visible&&w.renderer==="shortcut"&&w.page===page&&w.sourceKey&&destinations[w.sourceKey]).map(w=><NavLink data-ui-icon={w.style.iconPosition} key={w.key} to={destinations[w.sourceKey!].path} style={{...paintStyle(w.style),"--mob":w.columns.mobile,"--tab":w.columns.tablet,"--desk":w.columns.desktop} as React.CSSProperties}>
 <span aria-hidden="true">{iconText[w.icon]||"↗"}</span><strong>{w.label[lang]||w.label.en}</strong></NavLink>)}{ui.actions.filter(a=>a.page===page).map(a=><NavLink key={a.key} data-erp-style={a.key} className="ui-action-link" to={destinations[a.commandKey].path}>{a.label[lang]}</NavLink>)}</div>;
}
export function PublishedRules({ui,path}:{ui:StaffUi;path:string}){
 const esc=(s:string)=>s.replace(/[^a-zA-Z0-9-]/g,c=>"\\"+c.codePointAt(0)!.toString(16)+" ");
 const rules:string[]=[];
 const table=ui.tables.find(t=>t.key===(path==="/customers"?"clients":path==="/billing/list"?"billing":""));
 // Field IDs also mark grouped content and nested visibility guards. Apply
 // table density once at the cell, never again to each inner field wrapper.
 if(table)rules.push("th[data-list-col],td[data-list-col],.client-roster-table td[data-roster-group]{padding-block:"+(table.density==="compact"?3:9)+"px!important}");
 for(const w of ui.widgets){if(w.visible&&w.renderer!=="shortcut"&&w.page===routeKey(path))rules.push(':is(.jbd-hero-grid,.jbd-mini-grid,.jbd-chart-grid,.jbd-ops-grid,.jbd-table-grid,div):has(>[data-dash-card="'+esc(w.key)+'"]){grid-template-columns:repeat(12,minmax(0,1fr))!important}');}
 for(const h of ui.helpLocations)if(!h.visible&&h.page===routeKey(path))rules.push('[data-help-location="'+esc(h.location)+'"]{display:none!important}');
 // Explicit item colours outrank shared chrome defaults; legacy per-item overrides retain their two-ID priority.
 for(const o of ui.appearanceOverrides)if(o.page===routeKey(path))rules.push('.j-shell[data-theme="'+o.mode+'"]:not(#erp-theme-priority) [data-erp-style="'+esc(o.target)+'"]{'+[o.text&&"color:"+o.text,o.background&&"background:"+o.background,o.border&&"border-color:"+o.border].filter(Boolean).map(x=>x+"!important").join(";")+'}');
 for(const [i,w] of ui.widgets.entries()){if(w.page!==routeKey(path)||w.renderer==="shortcut")continue;
 const sel='[data-dash-card="'+esc(w.key)+'"]';if(!w.visible){rules.push(sel+"{display:none!important}");continue;}
 const style=paintStyle(w.style);
 rules.push(sel+'{order:'+i+'!important;grid-column:span '+w.columns.desktop+';border-radius:'+style.borderRadius+'px!important;border-color:'+style.borderColor+'!important;box-shadow:'+style.boxShadow+'!important;'+(style.background?'--erp-widget-paint:'+style.background+';background:'+style.background+'!important':'')+'}');
 rules.push('@media(max-width:950px){'+sel+'{grid-column:span '+w.columns.tablet+'}}@media(max-width:650px){'+sel+'{grid-column:span '+w.columns.mobile+'}}');}
 return <style>{rules.join("\n")}</style>;
}


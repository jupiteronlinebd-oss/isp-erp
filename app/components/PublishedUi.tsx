import {Link,NavLink, useLocation} from "react-router";
import {destinations,iconText,label,routeKey,type StaffUi} from "../lib/ui-catalog";
import type {UiNavItem,UiPaint,UiTheme} from "../lib/ui-types";
type Lang="en"|"bn";
const shadows={none:"none",soft:"0 2px 8px #14273d15",medium:"0 5px 16px #14273d24",deep:"0 10px 30px #14273d35"};
export function paintStyle(p:UiPaint){return {background:p.fill==="inherit"?undefined:p.fill==="solid"?p.color:"linear-gradient("+p.angle+"deg,"+p.color+","+p.gradientEnd+")",borderColor:p.border,borderRadius:p.radius,boxShadow:shadows[p.shadow]};}
export function themeVariables(theme:UiTheme,mode:"light"|"dark"){
 const palette=(theme.presets.find(p=>p.key===theme.activePreset)||theme.presets[0])[mode];
 return Object.fromEntries([...Object.entries(palette).map(([k,v])=>["--erp-"+k,v]),["--erp-font",theme.typography.fontFamily],...(["body","heading","cardNumber","table"] as const).flatMap(k=>[["--erp-"+k+"-size",theme.typography[k].size+"px"],["--erp-"+k+"-weight",String(theme.typography[k].weight)]])]) as React.CSSProperties;
}
export function PublishedMenu({items,lang}:{items:UiNavItem[];lang:Lang}){
 const location=useLocation();
 function currentRoute(target:string):boolean{
   const [withoutHash,hash]=target.split("#"),[pathname,query]=withoutHash.split("?");
   if(pathname!==location.pathname||hash&&location.hash!=="#"+hash)return false;
   const current=new URLSearchParams(location.search);
   if(query)return [...new URLSearchParams(query)].every(([key,value])=>current.get(key)===value);
   return pathname!=="/support/noc"||!current.get("view")||current.get("view")==="desk";
 }
 function containsCurrent(node:UiNavItem):boolean {
   if(!node.visible)return false;
   const target=node.routeKey && destinations[node.routeKey]?.path;
   return !!target&&currentRoute(target) || node.children.some(containsCurrent);
 }
 return <>{items.filter(n=>n.visible).map(n=>{
 const path=n.routeKey&&destinations[n.routeKey]?.path,route=path==="/settings/customizer"?path+"?tab=menu":path,name=n.label[lang]||n.label.en;
 if(path && path.startsWith("/modules/mikrotik/telemetry/"))return null;
 const text=<><span className="j-nav-icon" aria-hidden="true">{iconText[n.icon]||"◦"}</span>{name}</>;
 if(!n.children.length)return route?(route.startsWith("/support/noc")?<Link key={n.key} data-menu-key={n.key} to={route} className={currentRoute(route)?"active":undefined} aria-current={currentRoute(route)?"page":undefined}>{text}</Link>:<NavLink key={n.key} end data-menu-key={n.key} to={route}>{text}</NavLink>):null;
 const overview=path==="/customers"?label("Client List")[lang]
   :path==="/billing/list"?label("Billing List")[lang]
   :path==="/modules/settings"?(lang==="bn"?"অ্যাডমিন ও নিরাপত্তা":"Admin & Security")
   :(lang==="bn"?"সারসংক্ষেপ":"Overview");
 return <details key={n.key} className="j-nav-parent" open={containsCurrent(n)}>
   <summary data-menu-key={n.key}>{text}</summary>
   <div className="j-subnav">
     {route && <NavLink end to={route}>{overview}</NavLink>}
     <PublishedMenu items={n.children} lang={lang}/>
   </div>
 </details>;
 })}</>;
}
export function PageWidgets({ui,path,lang}:{ui:StaffUi;path:string;lang:Lang}){
 const page=routeKey(path);
 return <div className="ui-page-widgets">{ui.widgets.filter(w=>w.visible&&w.renderer==="shortcut"&&w.page===page&&w.sourceKey&&destinations[w.sourceKey]).map(w=><NavLink data-ui-icon={w.style.iconPosition} key={w.key} to={destinations[w.sourceKey!].path} style={{...paintStyle(w.style),"--mob":w.columns.mobile,"--tab":w.columns.tablet,"--desk":w.columns.desktop} as React.CSSProperties}>
 <span aria-hidden="true">{iconText[w.icon]||"↗"}</span><strong>{w.label[lang]||w.label.en}</strong></NavLink>)}{ui.actions.filter(a=>a.visible&&a.page===page).map(a=><NavLink key={a.key} data-erp-style={a.key} className="ui-action-link" to={destinations[a.commandKey].path}>{a.label[lang]}</NavLink>)}</div>;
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


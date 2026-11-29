import defaults from "../../docs/white-label/jupiter-defaults.json";
import type { UiConfig,UiNavItem,UiLabel,UiBrand } from "./ui-types";
import {navGroups,mikrotikDestinations,type NavItem} from "./ui-navigation";
import {translateText} from "../locales";

export const defaultLoginDesign=defaults.branding.loginDesign;
export const defaultUi=()=>structuredClone(defaults) as UiConfig;
export const label=(en:string,bn=translateText(en,"bn")):UiLabel=>({en,bn});
export const routeKey=(path:string)=>path==="/"?"dashboard":path.startsWith("/#")?"dashboard."+path.slice(2):path.replace(/^\//,"").replace(/[^a-zA-Z0-9_.:-]/g,"-");
const allRoutes=new Map<string,{path:string;name:string}>();
function catalog(items:NavItem[]){for(const item of items){allRoutes.set(routeKey(item.to),{path:item.to,name:item.label});if(item.children)catalog(item.children);}}
navGroups.forEach(group=>catalog(group.items));
// Preserve published widget destinations and existing bookmarks for the existing telemetry URLs.
for(const tab of mikrotikDestinations.slice(1)){
  allRoutes.set(routeKey(tab.to),{path:tab.to,name:tab.label});
  const path=tab.to+("anchor" in tab?tab.anchor:"");
  allRoutes.set(routeKey(path),{path,name:tab.label});
}
for(const [path,name] of [["/settings/list-layout/clients","Client list settings"],["/settings/list-layout/billing","Billing list settings"],["/my-profile","My Profile"],["/billing","Invoices"],["/backup-settings","Backup"],["/customers/new","Add New Client"]])allRoutes.set(routeKey(path),{path,name});
// Route keys remain stable when administrators rename or move a menu.
const contextualLinks = [
  ["/#dashboard-card-settings", "Dashboard settings", "dashboard"],
  ["/settings/list-layout/clients", "Client list settings", "clients"],
  ["/settings/list-layout/billing", "Billing list settings", "billing"],
  ["/settings/network-connectors", "Network and sync settings", "network"],
  ["/settings/expired-access", "Expired portal builder", "reports"],
  ["/settings/mobile-presentation", "Mobile app and menu settings", "reports"],
  ["/support/noc", "Support NOC", "support"],
  ["/customers/bulk-import", "Bulk import and migration", "clients"],
  ["/finance/reseller-wallets", "Wallet and credit ledger", "branch"],
  ["/finance/journal", "Accounting journal", "billing"],
  ["/settings/upstream-failover", "Upstream failover settings", "network"],
  ["/field/tasks", "Field dispatch", "support"],
  ["/inventory/pos", "External customer POS", "inventory"],
  ["/settings/attendance-shifts", "Shift settings", "hr"],
  ["/settings/disaster-recovery", "Disaster recovery", "reports"],
  ["/btrc/settings", "BTRC settings", "reports"],
  ["/network/accounting", "BTRC accounting", "reports"],
  ["/reports/btrc-client-detail", "BTRC detailed client report", "reports"],
  ["/reports/btrc-upstream", "BTRC monthly upstream report", "reports"],
  ["/reports/btrc-ip-log", "Cloud IP log report", "reports"],
  ["/reports/btrc-traffic-graph", "BTRC traffic graph", "reports"],
] as const;
for(const [path,name] of contextualLinks) allRoutes.set(routeKey(path),{path,name});
export const destinations=Object.fromEntries(allRoutes);
export function defaultMenu(){
  const visit=(items:NavItem[],prefix:string):UiNavItem[]=>items.map((item,i)=>{
    const key=prefix+"."+(item.catalogIndex??i);
    return {key,label:label(item.label),icon:"menu",routeKey:routeKey(item.to),visible:true,children:visit(item.children||[],key)};
  });
  const groups = [
    ["dashboard","Dashboard","ড্যাশবোর্ড"], ["clients","Subscribers & Clients","গ্রাহক"],
    ["network","Network & MikroTik","নেটওয়ার্ক ও মিক্রোটিক"], ["fiber","OLT, Fiber & GIS Map","ওএলটি, ফাইবার ও ম্যাপ"],
    ["branch","Branch & POPs","শাখা ও পপ"], ["billing","Billing & Finance","বিলিং ও হিসাব"],
    ["sms","SMS & Messaging Suite","এসএমএস ও মেসেজিং"], ["support","Support & Field Ops","সাপোর্ট ও মাঠপর্যায়ের কাজ"],
    ["inventory","Inventory & External POS","স্টক ও পিওএস"], ["hr","HR, Kiosk & Attendance","কর্মী ও হাজিরা"],
    ["reports","Reports, BTRC & Master Control","রিপোর্ট, বিটিআরসি ও নিয়ন্ত্রণ"]
  ];
  const explicit:Record<string,string>={
    "/configuration/zone":"clients","/configuration/sub-zone":"clients","/configuration/box":"clients",
    "/configuration/client-type":"clients","/network/online-clients":"clients",
    "/configuration/package":"network","/network/olt-dashboard":"fiber","/network/olt-snmp-monitoring":"fiber",
    "/network/olt-router-discovery":"fiber","/network#olt-topology-details":"fiber","/modules/network":"fiber",
    "/configuration/billing-status":"billing","/portal-notices":"support",
    "/":"dashboard","/customers":"clients","/billing/list":"billing","/modules/hr-payroll":"hr",
    "/network":"network","/branches":"branch","/support":"support","/modules/bandwidth-buy":"network",
    "/modules/inventory":"inventory","/modules/accounting":"billing","/modules/sms":"sms",
    "/modules/olts":"fiber","/modules/switches":"fiber","/settings/billing-grace":"clients",
    "/settings/payments":"billing","/settings/invoice-brand":"billing","/security-geofence":"hr"
  };
  const items = new Map(groups.map(([id])=>[id,[] as UiNavItem[]]));
  const distribute=(node:UiNavItem,inherited:string):UiNavItem|null=>{
    const path=node.routeKey&&destinations[node.routeKey]?.path;
    const group=(path&&explicit[path])||inherited;
    const children=node.children.map(child=>distribute(child,group)).filter((child):child is UiNavItem=>child!==null);
    const entry={...node,children};
    if(group===inherited)return entry;
    items.get(group)!.push(entry);
    return null;
  };
  for(const node of navGroups.flatMap((g,i)=>visit(g.items,"nav"+i))){
    const retained=distribute(node,"reports");
    if(retained)items.get("reports")!.push(retained);
  }
  for(const [path,name,group] of contextualLinks){
    const key=routeKey(path);
    items.get(group)!.push({key:"link."+key,label:label(name),icon:"link",routeKey:key,visible:true,children:[]});
  }
  return groups.map(([id,en,bn])=>({key:"group."+id,label:label(en,bn),icon:"menu",routeKey:null,visible:true,children:items.get(id)!}));
}
export const widgetKeys="attendance clients today month due status expiry weak tickets expenses sms history latency zones approval requests hrm stock switches modules collections support".split(" ");
export const iconText:Record<string,string>={menu:"◦",people:"♙",chart:"▥",money:"৳",network:"⌘",support:"✉",settings:"⚙",home:"⌂",link:"↗"};
export const pageKeys=Object.keys(destinations);
export const fonts=["system-ui","Arial","Inter","Roboto","Nirmala UI","Georgia","Verdana"];
export function imageUrl(mode:string,id:string|null,fallback:string){return mode==="uploaded"&&id?"/ui-assets/"+id:mode==="builtin"?fallback:"";}
export const capability=(kind:string,key:string,verb="view")=>"ui.resource."+kind+"."+key+"."+verb;
export type PublicUi={revision:number;branding:UiConfig["branding"];theme:UiConfig["theme"]};
export type StaffUi=PublicUi & {customNav:boolean} & Pick<UiConfig,"navigation"|"widgets"|"actions"|"tables"|"helpLocations"|"appearanceOverrides"|"billReceiveDesign">;


export function loginIdentity(brand:UiBrand|null|undefined, language:"en"|"bn"){
 const company=brand?.companyName?.trim() || "JupiterBD ERP";
 const title=brand?.loginTitleDisplay==="hidden" ? "" : brand?.loginTitleDisplay==="custom" ? brand.loginTitle?.[language]?.trim() || company : company;
 const logo=brand?.loginLogoMode==="hidden" ? "" : brand?.loginLogoMode==="uploaded"
   ? imageUrl("uploaded",brand.loginLogoAsset??null,"")
   : imageUrl(brand?.logoMode??"builtin",brand?.logoAsset??null,"/jupiter-logo.svg?v=20261122-ref");
 return {title,logo};
}

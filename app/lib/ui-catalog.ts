import {canonicalMenu,menuAliases,menuNodes,type MenuAliases} from "./sidebar-menu";
import defaults from "../../docs/white-label/jupiter-defaults.json";
import type { UiConfig,UiNavItem,UiLabel,UiBrand } from "./ui-types";
import {navGroups,mikrotikDestinations,supportMasterKey,supportWorkspacePath,type NavItem} from "./ui-navigation";
import {translateText} from "../locales";

export const defaultLoginDesign=defaults.branding.loginDesign;
export const defaultUi=()=>structuredClone(defaults) as UiConfig;
export const label=(en:string,bn=translateText(en,"bn")):UiLabel=>({en,bn});
export const routeKey=(path:string)=>path==="/"?"dashboard":path.replace(/^\//,"").replace(/[^a-zA-Z0-9_.:-]/g,"-");
const allRoutes=new Map<string,{path:string;name:string}>();
function catalog(items:NavItem[]){for(const item of items){allRoutes.set(routeKey(item.to),{path:item.to,name:item.label});if(item.children)catalog(item.children);}}
navGroups.forEach(group=>catalog(group.items));
// Preserve published widget destinations and existing bookmarks for the existing telemetry URLs.
for(const tab of mikrotikDestinations.slice(1)){
  allRoutes.set(routeKey(tab.to),{path:tab.to,name:tab.label});
  const path=tab.to+("anchor" in tab?tab.anchor:"");
  allRoutes.set(routeKey(path),{path,name:tab.label});
}
allRoutes.set(routeKey("/network/olt-router-discovery#router-topology"),{path:"/network/router-topology",name:"Router Topology"});
for(const [path,name] of [["/network/collector","Vendor MIB & device profiles"],["/network/collector/ubuntu","Ubuntu Collector"],["/settings/list-layout/clients","Client list settings"],["/settings/list-layout/billing","Billing list settings"],["/my-profile","My Profile"],["/billing","Invoices"],["/backup-settings","Backup"],["/customers/new","Add New Client"]])allRoutes.set(routeKey(path),{path,name});
// Route keys remain stable when administrators rename or move a menu.
const contextualLinks = [
  ["/customers/bulk-import", "Bulk import and migration", "clients"],
  ["/customers/turbo-boost", "Turbo Boost", "clients"],
  ["/customer-retention", "Customer Retention & Win-Back", "clients"],
  ["/finance/reseller-wallets", "Wallet Clawback & Refund", "branch"],
  ["/finance/journal", "Accounting journal", "billing"],
  ["/settings/upstream-failover", "Upstream failover settings", "network"],
  ["/field/tasks", "Field dispatch", "support"],
  ["/storage-governance", "Storage & Compliance", "settings"],
  ["/settings/mobile-presentation", "Mobile app settings", "settings"],
  ["/inventory/pos", "External customer POS", "inventory"],
  ["/settings/attendance-shifts", "Shift settings", "hr"],
  ["/settings/disaster-recovery", "Disaster recovery", "reports"],
  ["/btrc/settings", "BTRC settings", "reports"],
  ["/network/accounting", "BTRC accounting", "reports"],
  ["/reports/btrc-dis", "BTRC Monthly DIS Report", "reports"],
  ["/reports/btrc-client-detail", "BTRC detailed client report", "reports"],
  ["/reports/btrc-upstream", "BTRC monthly upstream report", "reports"],
  ["/reports/btrc-ip-log", "Cloud IP log report", "reports"],
  ["/reports/btrc-traffic-graph", "BTRC traffic graph", "reports"],
] as const;
for(const [path,name] of contextualLinks) allRoutes.set(routeKey(path),{path,name});
export const destinations=Object.fromEntries(allRoutes);
function seedMenu(){
  const categoryIcons:Record<string,string>={
    "/":"home","/customers":"people","/billing/list":"money","/modules/hr-payroll":"people",
    "/network":"network","/branches":"network","/support":"support","/modules/bandwidth-buy":"chart",
    "/modules/inventory":"menu","/modules/accounting":"money","/modules/reports":"chart","/modules/settings":"settings"
  };
  const visit=(items:NavItem[],prefix:string):UiNavItem[]=>items.map((item,i)=>{
    const key=item.menuKey||prefix+"."+(item.catalogIndex??i);
    return {key,label:label(item.label),icon:item.menuKey===supportMasterKey?"support":categoryIcons[item.to] || "link",routeKey:item.menuKey===supportMasterKey?null:routeKey(item.to),visible:true,children:visit(item.children||[],key)};
  });
  const roots=navGroups.flatMap((group,i)=>visit(group.items,"nav"+i));
  const parents:Record<string,string>={
    settings:"/modules/settings",clients:"/customers",branch:"/branches",billing:"/billing/list",network:"/network",
    support:supportWorkspacePath,inventory:"/modules/inventory",hr:"/modules/hr-payroll",reports:"/modules/reports"
  };
  for(const [path,name,group] of contextualLinks){
    const parent=roots.find(item=>group==="support"?item.key===supportMasterKey:item.routeKey===routeKey(parents[group]));
    const key=routeKey(path);
    parent?.children.push({key:"link."+key,label:label(name),icon:"link",routeKey:key,visible:true,children:[]});
  }
  return roots;
}
// Stable capability keys from the former duplicate shortcuts. These are
// policy aliases only and never create links or dictate placement.
const retired:Record<string,string[]>={
 "settings-payments":["nav0.11.14","nav0.12"],"settings-customizer":["nav0.11.15"],
 "security-geofence":["nav0.11.16"],settings:["nav0.11.17"],"configuration-package":["nav0.11.18"],
 "modules-mikrotik":["nav0.11.19","nav0.13"],"settings-billing-grace":["nav0.11.20"],
 "modules-olts":["nav0.14"],"modules-sms":["nav0.15"],
 // These destinations moved out of their default parent. Keep the parent's
 // existing capability or central OFF state effective after the move.
 "support-noc":["nav0.6"],"support-noc-view-assistant":["nav0.6"],
 "support-noc-view-reports":["nav0.6"],"support-noc-view-customers":["nav0.6"],
 "support-noc-view-diagnostics":["nav0.6"],"modules-tasks":["nav0.6"],
 "field-tasks":["nav0.6"],"settings-network-connectors":["nav0.11"]
};
export const defaultMenuAliases=menuAliases(seedMenu(),retired);
export function defaultMenu(){return canonicalMenu(seedMenu());}

// Adopt the existing support destinations once. Explicit OFF states, identities,
// custom labels and unrelated menu order survive the move to the master group.
// A saved master is authoritative, including deliberately hidden or removed children.
export function supportMasterMenu(items:UiNavItem[],permitted:(item:UiNavItem)=>boolean=()=>true):UiNavItem[]{
  const normalized=canonicalMenu(items);
  if(menuNodes(normalized).some(n=>n.key===supportMasterKey))return normalized;
  const master=defaultMenu().find(n=>n.key===supportMasterKey)!;
  const targetKeys=new Set(master.children.map(n=>n.routeKey).filter((key):key is string=>!!key));
  const found=new Map<string,{node:UiNavItem;ancestors:UiNavItem[];root:number}>();
  const visit=(nodes:UiNavItem[],ancestors:UiNavItem[],root:number)=>nodes.forEach(n=>{
    if(n.routeKey&&targetKeys.has(n.routeKey))found.set(n.routeKey,{node:n,ancestors,root});
    visit(n.children,[...ancestors,n],root);
  });
  normalized.forEach((n,i)=>visit([n],[],i));
  const keep=(nodes:UiNavItem[]):UiNavItem[]=>nodes.filter(n=>!n.routeKey||!targetKeys.has(n.routeKey)).map(n=>({...n,children:keep(n.children)}));
  const effective=({node,ancestors}:{node:UiNavItem;ancestors:UiNavItem[]})=>[...ancestors,node].every(n=>n.visible&&permitted(n));
  const legacyNoc=found.get(routeKey(supportWorkspacePath)),legacySupport=found.get(routeKey("/support"));
  const inherited=legacyNoc||legacySupport;
  const children:UiNavItem[]=[];
  for(const [key,entry] of found){
    const original=entry.node;
    children.push({...original,visible:effective(entry),children:keep(original.children)});
  }
  for(const child of master.children){
    if(child.routeKey&&found.has(child.routeKey))continue;
    const assistantView=child.routeKey?.startsWith(routeKey(supportWorkspacePath));
    children.push({...child,visible:child.visible&&(!assistantView||!inherited||effective(inherited))});
  }
  const result=keep(normalized);
  // Replace an old top-level support entry at its former position. For a nested
  // entry, retain its parent and place the master immediately after that parent.
  const anchor=legacySupport||legacyNoc;
  const anchorNode=anchor&&normalized[anchor.root];
  const anchorIndex=anchorNode?result.findIndex(n=>n.key===anchorNode.key):-1;
  const at=anchorIndex>=0?anchorIndex+1:anchor?normalized.slice(0,anchor.root).filter(n=>result.some(r=>r.key===n.key)).length:result.length;
  result.splice(at,0,{...master,children});
  return canonicalMenu(result);
}

// Reparenting must never bypass a former ancestor's menu capability. Carry those
// keys as policy aliases when projecting or saving the adopted menu.
export function supportMenuAliases(items:UiNavItem[],previous:MenuAliases={}):MenuAliases{
  const result=menuAliases(items,previous);
  if(menuNodes(items).some(n=>n.key===supportMasterKey))return result;
  const targets=new Set(defaultMenu().find(n=>n.key===supportMasterKey)!.children.flatMap(n=>n.routeKey?[n.routeKey]:[]));
  const sourceAliases:MenuAliases={};
  const add=(route:string,keys:string[])=>{result[route]=[...new Set([...(result[route]||[]),...keys])];};
  function visit(nodes:UiNavItem[],ancestors:string[]){for(const n of nodes){
    if(n.routeKey&&targets.has(n.routeKey)){
      const keys=[...ancestors,n.key];add(n.routeKey,keys);
      sourceAliases[n.routeKey]=[...new Set([...(sourceAliases[n.routeKey]||[]),...keys])];
    }
    visit(n.children,[...ancestors,n.key]);
  }}
  visit(items,[]);
  const inherited=sourceAliases[routeKey(supportWorkspacePath)]||sourceAliases[routeKey("/support")];
  if(inherited)for(const key of targets)if(key.startsWith(routeKey(supportWorkspacePath)))add(key,inherited);
  return result;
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

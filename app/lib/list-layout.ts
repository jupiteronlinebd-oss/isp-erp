export type ListName = "clients" | "billing";
export type Place = "column" | "toolbar" | "menu" | "selected" | "row" | "row-button";
export type ActionAppearance = {
  display?: "text" | "icon" | "both";
  symbol?: string;
  image?: string;
};
export type ListItem = ActionAppearance & {
  id: string; label: string; labelBn?:string; resourcePermission?:string; place: Place; enabled: boolean; permission: string;
  text: string; background: string; href: string; showByDefault?: boolean;
};
export type ListLayout = {connectionButton?: import("./erp-appearance").ConnectionButtonDesign | null; revision: number; items: ListItem[]; rosterVersion?:4; rosterOrder?:"reference"|"custom"; rosterActionsVersion?:1; billingRosterVersion?:1; billingPublicationInherited?:true; clientRosterVersion?:1};
export const rosterActionIds = ["profile","extend-date","message","package-scheduler","status-scheduler","history","laser","edit"] as const;
export const billingRosterColumnOrder:readonly number[]=[2,1,0,5,6,3,4,7,8,9,14,16,10,11,12,13,15,17,18,19];
const clientRosterColumnOrder:readonly number[]=[2,1,0,5,6,3,4,7,8,12,15,11,13,14,16,17,21,18,9,10,23,22,20,19,24];
const legacyClientRosterColumnOrder=[0,1,2,...clientRosterColumnOrder.slice(3)];
function rosterUsesOrder(items:readonly ListItem[],order:readonly number[]):boolean{
  let previous=-1;
  for(const item of items){
    if(item.place!=="column")continue;
    const index=order.indexOf(Number(item.id.slice(1)));
    const position=index<0?order.length:index;
    if(position<previous)return false;
    previous=position;
  }
  return true;
}
export function billingRosterUsesReferenceOrder(items:readonly ListItem[]):boolean{
  return rosterUsesOrder(items,billingRosterColumnOrder);
}
export function clientRosterUsesReferenceOrder(items:readonly ListItem[]):boolean{
  return rosterUsesOrder(items,clientRosterColumnOrder);
}
export const listPaths = {clients:"/customers", billing:"/billing/list"};
export const isList = (value: unknown): value is ListName => value === "clients" || value === "billing";
export const bulkActions:Record<string,string> = {
  "set-status":"Change status","set-box":"Change Box","set-district":"Change District","set-thana":"Change Upazila / Thana",
  "assign-employee":"Assign employee","extend-expiry":"Extend expiry","set-package":"Change package + monthly bill","set-profile":"Change profile","set-vip":"VIP state",
};
export const columnNames = {
  clients: ["Customer Code","ID / PPPoE Username","Customer Name","Mobile Number","Zone / Sub Zone / Box","Client Type","Connection Type","Registered Address","Package / Speed","MikroTik Profile","Device MAC / Serial","Expire Date","Monthly Bill","Received","VAT","Due","Advance","Payment Date","Server","M.Status / Last Seen","C.Status","R.Days","B.Status","Internet ON/OFF","Action"],
  billing: ["Customer Code","ID / PPPoE","Customer Name","Mobile Number","Zone","Client Type","Connection Type","Registered Address","Package","Speed","Expire Date","Monthly Bill","Received","VAT","Due","Advance","Payment Date","Server","M.Status / Last Seen","B.Status"],
};
export const compactHidden = {
  clients: ["Client Type","Connection Type","Registered Address","MikroTik Profile","Device MAC / Serial","Received","VAT","Advance","Payment Date","R.Days"],
  billing: ["Client Type","Connection Type","Registered Address","Speed","VAT","Advance"],
};
export function listItem(id:string,label:string,place:Place,href=""):ListItem {
  return {id,label,place,href,enabled:true,permission:"",text:"",background:""};
}
export function initialItems(list:ListName) {
  const action = listItem;
  const links = [
    action("profile","View Profile","row","/customers/{id}"),
    action("edit","Edit","row","/customers/{id}/edit"),
    action("kyc","Edit KYC","row","/customers/{id}/edit#customer-kyc"),
    action("monitor","Monitoring","row","/customers/{id}?tab=monitoring"),
    action("devices","Connected Devices","row","/customers/{id}?tab=devices"),
    action("usage","Usage & Sessions","row","/customers/{id}?tab=usage"),
    action("history","Received Bill History","row","/customers/{id}?tab=payments"),
    action("invoices","Invoices","row","/customers/{id}?tab=invoices"),
    action("billing","Billing List","row","/billing/list?q={code}"),
    action("receive","Receive Bill","row-button","/billing/collections?customer_id={id}"),
    action("status","Customer Status","row"),
    action("extend-date","Extend Date","row","/customers/{id}/billing-date/expiry?from="+list),
    action("grace-date","Customer grace period","row","/customers/{id}/billing-date/grace?from="+list),
    action("message","Send SMS / WhatsApp","row","/customers/{id}?tab=messages"),
    action("package-scheduler","Package Scheduler","row","/customers/scheduler?customer_id={id}&kind=package"),
    action("status-scheduler","Status Scheduler","row","/customers/scheduler?customer_id={id}&kind=status"),
    action("laser","OLT Laser Check","row","/customers/{id}?tab=network"),
  ];
  if(list==="billing") links.push(action("changelog","Customer Change Log","row","/customers/{id}?tab=changelog"),action("statuslog","Customer Enable/Disable Log","row","/customers/{id}?tab=statuslog"));
  const top = list==="clients" ? [action("new","Add Customer","toolbar","/customers/new"),action("import","Bulk Import Preview","menu","/customers/bulk-import")] : [];
  return [...columnNames[list].map((label,i)=>({...action("c"+i,label,"column"),showByDefault:!compactHidden[list].includes(label)})), ...top,
    action("excel","Generate Excel","menu"),action("csv","Generate CSV","menu"),action("print","Generate PDF","menu"),
    action("refresh","Refresh List","toolbar"),action("grace-settings","Default grace period","menu","/settings/billing-grace"),action("download","Download Invoice","selected"),action("sync","Sync Selected PPPoE Status","selected"),
    action("sms","SMS Selected Clients","selected"),action("email","Email Selected Clients","selected"),
    ...Object.entries(bulkActions).filter(([key])=>list==="clients"||key!=="set-package")
      .map(([key,label])=>action("bulk-"+key,label,"selected")),
    action("clear","Clear Selection","selected"),...links];
}

/** Upgrade presentation without changing the saved revision or any field grant.
 * Legacy lists could disable the source fields now used by the compact roster.
 * Explicit V4 edits remain customizable; inherited layouts use the V4 defaults.
 */
export function normalizeRosterLayout(list:ListName, layout:ListLayout):ListLayout {
  // Billing previously saved the generic V4 marker around a legacy order/menu.
  // Its own marker repairs that presentation once. A repaired or subsequently
  // customized Billing layout must retain every saved field visibility choice.
  if(list==="billing"&&layout.billingRosterVersion===1)return layout;
  const repairBilling=list==="billing";
  const repairStampedBilling=repairBilling&&layout.rosterVersion===4&&layout.rosterOrder==="custom";
  const clientColumns=layout.items.filter(i=>i.place==="column"&&/^c\d+$/.test(i.id));
  const repairStampedClient=list==="clients"&&layout.clientRosterVersion!==1&&layout.rosterVersion===4&&layout.rosterOrder==="custom"&&
    clientColumns.length===legacyClientRosterColumnOrder.length&&
    clientColumns.every((item,index)=>item.id===`c${legacyClientRosterColumnOrder[index]}`)&&
    rosterUsesOrder(layout.items,legacyClientRosterColumnOrder);
  // Older saved menus predate the reference actions. Upgrade their actions
  // separately from column customization, before applying staff permissions.
  // Original IDs/hrefs stay valid so existing saved configurations still load.
  if(layout.rosterActionsVersion!==1||repairBilling){
    const defaults=initialItems(list),existing=new Map(layout.items.map(item=>[item.id,item]));
    const canonical=new Set<string>(rosterActionIds);
    const items=layout.items.filter(item=>!canonical.has(item.id)).map(item=>
      ["row","row-button"].includes(item.place)&&item.id!=="receive"&&!item.id.startsWith("link_")?{...item,enabled:false}:item);
    for(const id of rosterActionIds){const item=existing.get(id)||defaults.find(item=>item.id===id)!;items.push({...item,place:"row",enabled:true});}
    layout={...layout,rosterActionsVersion:1,items};
  }
  if(repairStampedBilling||repairStampedClient){
    const order=repairStampedBilling?billingRosterColumnOrder:clientRosterColumnOrder;
    const position=(item:ListItem)=>{const index=order.indexOf(Number(item.id.slice(1)));return index<0?order.length:index;};
    const columns=layout.items.filter(item=>item.place==="column").sort((a,b)=>position(a)-position(b));
    return {...layout,rosterVersion:4,rosterOrder:"reference",...(repairStampedBilling?{billingRosterVersion:1 as const}:{clientRosterVersion:1 as const}),
      items:[...columns,...layout.items.filter(item=>item.place!=="column")]};
  }
  if(list==="clients"&&layout.rosterVersion===4&&layout.rosterOrder==="custom"&&clientRosterUsesReferenceOrder(layout.items))
    return {...layout,rosterOrder:"reference",clientRosterVersion:1};
  if(list==="clients"&&layout.clientRosterVersion===1)return layout;
  if(layout.rosterVersion===4 && layout.rosterOrder==="custom")return layout;
  const required=initialItems(list).filter(item=>item.place==="column"&&item.showByDefault!==false);
  const requiredIds=new Set(required.map(item=>item.id));
  const existingIds=new Set(layout.items.map(item=>item.id));
  const items=layout.items.map(item=>{
    if(item.place==="column"&&requiredIds.has(item.id))return {...item,enabled:true,showByDefault:true};
    if(item.place==="row-button"&&item.id!=="receive")return {...item,place:"row" as const};
    return item;
  });
  const upgraded=[...items,...required.filter(item=>!existingIds.has(item.id))];
  // Keep the editor's source order aligned too, so saving a label/color edit
  // cannot restore the old Code → PPPoE → Name arrangement.
  const order=list==="clients"?clientRosterColumnOrder
    :billingRosterColumnOrder;
  const columns=upgraded.filter(item=>item.place==="column").sort((a,b)=>{
    const position=(item:ListItem)=>{const index=order.indexOf(Number(item.id.slice(1)));return index<0?order.length:index;};
    return position(a)-position(b);
  });
  return {...layout,rosterVersion:4,rosterOrder:"reference",...(repairBilling?{billingRosterVersion:1 as const,billingPublicationInherited:true as const}:{}),items:[...columns,...upgraded.filter(item=>item.place!=="column")]};
}
export function validListHref(value:string) {
  return /^\/[a-zA-Z0-9/_?&=#.:{}%-]*$/.test(value) && !value.startsWith("//") &&
    !/%(?:2f|5c|0d|0a|2e)/i.test(value) && !value.includes("..") && !/^\/(api|logout|__[^/]*)(\/|[?#]|$)/.test(value);
}
export function locations(item:ListItem):Place[] {
  if(item.place==="column")return ["column"];
  return item.place==="row"||item.place==="row-button" ? ["row","row-button"] : ["toolbar","menu","selected"];
}
// Editor uploads are rasterized to small PNGs. The alphabet is also safe inside
// a quoted CSS url. Only accept the dimensions that the editor itself produces.
export function validActionImage(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 26000 ||
      !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  try {
    const bytes = atob(value.slice(22));
    const u32 = (offset: number) => [...bytes.slice(offset, offset + 4)].reduce((n, c) => n * 256 + c.charCodeAt(0), 0);
    return bytes.startsWith("\x89PNG\r\n\x1a\n") && u32(8) === 13 && bytes.slice(12,16) === "IHDR" &&
      u32(16) > 0 && u32(16) <= 64 && u32(20) > 0 && u32(20) <= 64 &&
      bytes.slice(-8,-4) === "IEND";
  } catch { return false; }
}
export function validListItems(list:ListName, value:unknown, customFields:ReadonlySet<string>) {
  if(!Array.isArray(value)||value.length>160)return false;
  const originals=new Map(initialItems(list).map(item=>[item.id,item]));
  const ids=new Set<string>();
  let imageSize=0;
  return value.every((i:ListItem)=>{
    if(!i || typeof i.id!=="string" || ids.has(i.id) || typeof i.label!=="string" || !i.label.trim() || i.label.length>90 ||
      (i.showByDefault!==undefined&&typeof i.showByDefault!=="boolean") ||
      typeof i.enabled!=="boolean" || typeof i.permission!=="string" || !/^[a-zA-Z0-9._-]{0,100}$/.test(i.permission) ||
      [i.text,i.background].some(c=>typeof c!=="string" || (c!==""&&!/^#[0-9a-f]{6}$/i.test(c))) || typeof i.href!=="string")return false;
    if (i.display !== undefined && !["text","icon","both"].includes(i.display)) return false;
    if (i.symbol !== undefined && (typeof i.symbol !== "string" || i.symbol.length > 24)) return false;
    if (i.image !== undefined && i.image !== "") {
      if (!validActionImage(i.image)) return false;
      imageSize += i.image.length;
      if (imageSize > 400000) return false;
    }
    ids.add(i.id);
    const original=originals.get(i.id);
    if(original)return locations(original).includes(i.place) && i.href===original.href;
    if(i.place==="column")return customFields.has(i.id) && i.href==="";
    return /^link_[a-f0-9-]{36}$/.test(i.id) && ["toolbar","menu","selected","row","row-button"].includes(i.place) &&
      i.href.length<=600 && validListHref(i.href) && (!/\{(id|code)\}/.test(i.href) || ["row","row-button"].includes(i.place));
  });
}

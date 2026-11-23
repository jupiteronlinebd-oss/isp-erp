export const categories=["IIG","BDIX","GGC","FNA","CDN"] as const;
export type Category=typeof categories[number];
export type IpType="public"|"private"|"special";
export type Reach="online"|"offline"|"unknown";
export type IpObservation={
  ip:string;macs:string[];interfaces:string[];vlans:number[];users:string[];dhcp:string[];sources:string[];
  subnet:string|null;reach:Reach;latency:number|null;rx:number|null;tx:number|null;bytes:Partial<Record<Category,number>>;conflict:boolean;
};
export type MapRow=IpObservation & {seen:string|null;stale:boolean;displayName?:string;manual?:boolean;fixed?:boolean;removed?:boolean;revision?:number;routerState?:string;routerNote?:string;allocation?:string;allocatedClient?:string;customer?:string};
export type IpamSource={id:number;name:string;last_seen_at:string|null;inventory_id:number|null;enabled:number};
export type IpamMap={rows:MapRow[];grid:MapRow[];cidr:string;subnets:string[];total:number;online:number;offline:number;conflicts:number;rate:number|null;
  managementReady?:boolean;hasNext:boolean;page:number;lastReport:string|null;enabled:boolean;discovery:boolean;heartbeat:string|null};
export const ipamFreshMs=15*60000;
export function ipv4(ip:unknown):number|null {
  if(typeof ip!=="string")return null;
  const parts=ip.split(".");
  if(parts.length!==4||parts.some(p=>!/^(0|[1-9]\d{0,2})$/.test(p)||Number(p)>255))return null;
  return parts.reduce((n,p)=>n*256+Number(p),0);
}
export function dotted(n:number){return [24,16,8,0].map(bits=>(n>>>bits)&255).join(".");}
export function subnetRange(cidr:unknown){
  if(typeof cidr!=="string")return null;
  const [ip,prefix,...extra]=cidr.split("/"),n=ipv4(ip);
  if(n===null||extra.length||!prefix||!/^([0-9]|[12][0-9]|3[0-2])$/.test(prefix))return null;
  const bits=Number(prefix),size=2**(32-bits),first=Math.floor(n/size)*size,last=first+size-1;
  return {cidr:dotted(first)+"/"+bits,bits,first,last,low:first+(bits<31?1:0),high:last-(bits<31?1:0)};
}
export function ipType(n:number):IpType {
  const a=n>>>24,b=(n>>>16)&255,c=(n>>>8)&255;
  if(a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168))return "private";
  if(a===0||a===127||a>=224||(a===100&&b>=64&&b<=127)||(a===169&&b===254)||
     (a===192&&((b===0&&(c===0||c===2))||(b===88&&c===99)))||
     (a===198&&(b===18||b===19||(b===51&&c===100)))||(a===203&&b===0&&c===113))return "special";
  return "public";
}
export function emptyIp(ip:string):IpObservation{
  return {ip,macs:[],interfaces:[],vlans:[],users:[],dhcp:[],sources:[],subnet:null,reach:"unknown",latency:null,rx:null,tx:null,bytes:{},conflict:false};
}

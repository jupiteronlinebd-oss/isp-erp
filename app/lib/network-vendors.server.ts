import type {Family,Vendor} from "./device-workspace";
import {unavailable} from "./mikrotik-workspace.server";
import type {deviceContext} from "./device-workspace.server";

export async function vendors(db:D1Database,tenant:string):Promise<Vendor[]>{
  const rows=await db.prepare(`SELECT v.vendor_key,v.label,v.family,v.modes_json FROM network_workspace_vendors v
    LEFT JOIN network_workspace_vendor_profiles p ON p.vendor_key=v.vendor_key
    WHERE (p.vendor_key IS NULL AND substr(v.vendor_key,1,7)<>'custom_') OR p.tenant_id=?
    ORDER BY p.vendor_key IS NOT NULL,v.rowid`).bind(tenant).all<{vendor_key:string;label:string;family:Family;modes_json:string}>();
  return rows.results.map(v=>({key:v.vendor_key,label:v.label,family:v.family,modes:JSON.parse(v.modes_json)}));
}

export async function addVendorProfile(db:D1Database,s:Awaited<ReturnType<typeof deviceContext>>,input:{name?:unknown;family?:unknown;modes?:unknown}){
  if(!s.access.head||s.disabled.includes("action.vendor_profiles"))return unavailable(403,"Vendor profile settings unavailable.");
  const family=input.family;
  if(family!=="switch"&&family!=="olt")return unavailable(400,"Choose switch / router or OLT.");
  if(!s.grant(family,"add")||!s.grant(family,"view"))return unavailable(403,"Device family unavailable.");
  const name=typeof input.name==="string"?input.name.trim():"",modes=input.modes;
  const list=await vendors(db,s.tenant);
  const supported=new Set(list.filter(v=>v.family===family).flatMap(v=>v.modes).filter(k=>!s.disabled.includes("mode."+k)));
  if(!name||name.length>100||/[\x00-\x1f\x7f]/.test(name)||!Array.isArray(modes)||!modes.length||
    new Set(modes).size!==modes.length||modes.some(k=>typeof k!=="string"||!supported.has(k)))return unavailable(400,"Enter a name and select supported connection modes.");
  if(list.some(v=>v.label.toLowerCase()===name.toLowerCase()))return unavailable(409,"Vendor name already in use.");
  const key="custom_"+crypto.randomUUID();
  const [created]=await db.batch([
    db.prepare(`INSERT INTO network_workspace_vendors(vendor_key,label,family,modes_json) SELECT ?,?,?,?
      WHERE NOT EXISTS(SELECT 1 FROM network_workspace_vendor_profiles WHERE tenant_id=? AND display_name=? COLLATE NOCASE)`).bind(key,name,family,JSON.stringify(modes),s.tenant,name),
    db.prepare("INSERT INTO network_workspace_vendor_profiles(tenant_id,vendor_key,display_name,created_by) SELECT ?,?,?,? WHERE changes()=1").bind(s.tenant,key,name,s.actor.staffId)
  ]);
  if(!created.meta.changes)return unavailable(409,"Vendor name already in use.");
  return {key,message:"Vendor profile saved."};
}

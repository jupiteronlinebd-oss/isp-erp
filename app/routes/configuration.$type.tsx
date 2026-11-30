import {ensurePackageSchema} from "../lib/package-schema.server";
import {PackageAdministration} from "../components/PackageAdministration";
import {networkInventory,headquarters,networkPolicy} from "../lib/package-network.server";
import {hasPermission} from "../lib/auth.server";
import {packageAdministration,savePackageAdministration} from "../lib/package-tariff.server";
import {protocolNames,type NetworkField,type NetworkPolicy} from "../lib/package-network";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import {getStaffSession,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {captureFields,existingValues,fieldInput as readFieldInput,fieldWrites,formSections} from "../lib/ui-fields.server";
import {PublishedFields} from "../components/PublishedFields";
import { useUiLanguage } from "../lib/use-ui-language";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useFetcher, useLoaderData } from "react-router";
import { useEffect, useMemo, useRef, useState } from "react";

const categories: Record<string,{title:string;description:string}> = {
  zone:{title:"Zone",description:"Top-level service area"},
  "sub-zone":{title:"Sub Zone",description:"A Sub Zone belongs to exactly one Zone"},
  box:{title:"Box",description:"A Box belongs to exactly one Sub Zone"},
  "connection-type":{title:"Connection Type",description:"Connection media and service types"},
  "client-type":{title:"Client Type",description:"Residential, corporate and other client categories"},
  "protocol-type":{title:"Protocol Type",description:"Network authentication and protocol types"},
  "billing-status":{title:"Billing Status",description:"Billing status labels used by operations"},
  package:{title:"Package",description:"Operational internet service packages"},
  district:{title:"District",description:"District reference list"},
  upazila:{title:"Upazila",description:"Upazila reference list"},
};

function packageFieldVisible(policy:NetworkPolicy|null,field:NetworkField){
 return !policy||policy.mode==="package"||policy.fields.includes(field);
}
const packageNetworkColumns=["network_protocol","pppoe_server","ip_pool"] as const;
function packageSaveFailure(error:unknown){
 const message=error instanceof Error?error.message:String(error);
 console.error("package_save_failed",{reason:message.slice(0,350)});
 const missing=message.match(/no such (?:table|column): [a-zA-Z0-9_.]+|table [a-zA-Z0-9_]+ has no column named [a-zA-Z0-9_]+/i);
 if(missing)return Response.json({error:"Package database schema is incomplete: "+missing[0]+". Contact the administrator."},{status:503});
 if(/overloaded|timeout|temporarily unavailable|too many|SQLITE_BUSY|D1_ERROR.*internal/i.test(message))return Response.json({error:"The package database or session service is temporarily unavailable. Please try again."},{status:503});
 if(/UNIQUE constraint failed/i.test(message))return Response.json({error:"A package value conflicts with an existing record (unique constraint). Check the name or linked service."},{status:409});
 if(/FOREIGN KEY constraint failed/i.test(message))return Response.json({error:"A selected router, client type or linked service no longer exists (foreign key constraint). Refresh the selections."},{status:409});
 if(/CHECK constraint failed|NOT NULL constraint failed/i.test(message))return Response.json({error:"A package field violates a database constraint. Check the submitted values."},{status:400});
 return Response.json({error:"Package save failed. No success was confirmed. Contact the administrator to check package_save_failed logs."},{status:500});
}
async function loadPackages(db:D1Database){
 await ensurePackageSchema(db);
 const read=(fields:string)=>db.prepare(`SELECT p.id AS operational_id,p.client_form_mode,p.name,p.speed_mbps,p.bandwidth_allocation_mb,p.price,p.duration_days,p.description,p.client_type_id,p.display_on_profile,${fields},p.mikrotik_router_id,p.mikrotik_profile_name,CASE WHEN p.is_active=1 THEN 'active' ELSE 'inactive' END AS status,ct.name AS client_type_name FROM packages p LEFT JOIN config_options ct ON ct.id=p.client_type_id AND ct.category='client-type' ORDER BY p.name`).all();
 const fields=["network_protocol","pppoe_server","ip_pool"];
 try{return await read(fields.map(name=>"p."+name).join(","));}
 catch(error){
  if(!/no such column: p\.(network_protocol|pppoe_server|ip_pool)\b/i.test(String(error)))throw error;
  const info=await db.prepare("PRAGMA table_info(packages)").all<{name:string}>();
  const columns=new Set(info.results.map(row=>row.name));
  return read(fields.map(name=>columns.has(name)?"p."+name:"NULL AS "+name).join(","));
 }
}
export async function loader({context,params,request}:LoaderFunctionArgs){
 const type=String(params.type||"");
 const category=categories[type];
 if(!category) throw new Response("Not found",{status:404});
 const db=(context.cloudflare.env as Env).DB;
 const staff=type==="package"?await getStaffSession(context.cloudflare.env as AuthEnv,request):null;
 if(type==="package"&&!staff)throw new Response("Staff authentication required",{status:401});
 const administration=staff?await packageAdministration(db,staff):null;
 const packagePolicy=administration?administration.policy:staff?await networkPolicy(db):null;
 let items:any[]=[];
 let clientTypes:any[]=[];
 let vasServices:any[]=[];
 if(type==="package"){
   const [r,types,services,links]=await Promise.all([
     loadPackages(db),
     db.prepare("SELECT id,name FROM config_options WHERE category='client-type' AND status='active' ORDER BY name").all(),
     db.prepare("SELECT id,name,price,billing_cycle,is_active FROM vas_services ORDER BY is_active DESC,name").all(),
     db.prepare("SELECT pvs.package_id,pvs.vas_service_id,pvs.assignment_mode,v.name AS vas_service_name FROM package_vas_services pvs JOIN vas_services v ON v.id=pvs.vas_service_id").all()
   ]);
   clientTypes=types.results||[]; vasServices=services.results||[];
   const linkedByPackage=new Map<number,any[]>();
   for(const link of links.results as any[]){const current=linkedByPackage.get(Number(link.package_id))||[];current.push(link);linkedByPackage.set(Number(link.package_id),current);}
   items=(r.results as any[]).map(item=>({...item,vas_services:linkedByPackage.get(Number(item.operational_id))||[]}));
 }else{
   const r=await db.prepare(`
     SELECT c.id,c.name,c.code,c.description,c.status,c.parent_id,c.created_at,p.name AS parent_name,c.operational_id,z.name AS zone_name,z.id AS zone_id
     FROM config_options c
     LEFT JOIN config_options p ON p.id=c.parent_id
     LEFT JOIN config_options z ON z.id=p.parent_id AND z.category='zone'
     WHERE c.category=? ORDER BY c.name
   `).bind(type).all();
   items=r.results as any[];
   if(type==="billing-status"){
     const allowed=["Left","Free","Personal","Inactive","Active"];
     items=allowed.map((name,index)=>{
       const stored=items.find((row:any)=>String(row.code||row.name).toLowerCase()===name.toLowerCase());
       return {...(stored||{}),id:-(index+1),name:stored?.name||name,code:name.toLowerCase(),description:stored?.description||"",status:stored?.status||"active",builtin:true};
     });
   }
 }
 let parents:any[]=[];
 if(type==="sub-zone") {
   const r=await db.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all();
   parents=r.results as any[];
 } else if(type==="box") {
   const r=await db.prepare("SELECT sz.id,sz.name,sz.parent_id AS zone_id,z.name AS zone_name FROM config_options sz JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' AND z.status='active' WHERE sz.category='sub-zone' AND sz.status='active' ORDER BY z.name,sz.name").all();
   parents=r.results as any[];
 }
 const routers=type==="package"?(await db.prepare("SELECT id,name FROM erp_mikrotik_routers WHERE is_active=1 ORDER BY name").all()).results||[]:[];
 const profiles=type==="package"?(await db.prepare("SELECT router_id,profile_name,rate_limit FROM mikrotik_ppp_profiles ORDER BY profile_name").all()).results||[]:[];
 const permitted=staff&&!administration?await networkInventory(db,staff):null;
 if(permitted){const ids=new Set(permitted.packages.map(p=>p.id));items=items.filter(p=>ids.has(p.operational_id));}
 const extensionSections=type==="package"?await formSections(db,"package"):[];
 return {administration,packagePolicy,extensionSections,extensionValues:extensionSections.length?await existingValues(db,"package"):{},type,category,items,parents,routers:permitted?.routers??routers,profiles:permitted?.profiles??profiles,clientTypes,vasServices};
}

export async function action({context,params,request}:ActionFunctionArgs){
 const type=String(params.type||"");
 if(!categories[type]) return Response.json({error:"Invalid configuration category"},{status:400});
 const db=(context.cloudflare.env as Env).DB;
 if(!isSameOrigin(request))throw new Response("Invalid origin",{status:403});
 const form=await request.formData();
 const intent=String(form.get("intent")||"create");
 const id=Number(form.get("id")||0);
     if(type==="billing-status"){
    if(intent!=="update") return Response.json({error:"Only editing built-in billing status labels is allowed."},{status:400});
    const keys=["left","free","personal","inactive","active"];
    const key=String(form.get("code")||"").trim().toLowerCase();
    const label=String(form.get("name")||"").trim().slice(0,120);
    const description=String(form.get("description")||"").trim().slice(0,500);
    if(!keys.includes(key)||!label) return Response.json({error:"Invalid status or empty label"},{status:400});
    const status=String(form.get("status")||"active");
    if(!["active","inactive"].includes(status))return Response.json({error:"Invalid status"},{status:400});
    const existing=await db.prepare("SELECT id FROM config_options WHERE category='billing-status' AND lower(coalesce(code,name))=? LIMIT 1").bind(key).first<{id:number}>();
    try{
      if(existing) await db.prepare("UPDATE config_options SET name=?,description=?,code=?,status=?,updated_at=datetime('now') WHERE id=?").bind(label,description||null,key,status,existing.id).run();
      else await db.prepare("INSERT INTO config_options(category,name,code,description,status) VALUES('billing-status',?,?,?,?)").bind(label,key,description||null,status).run();
    }catch{return Response.json({error:"Label could not be saved; check for duplicate names."},{status:409});}
    return Response.redirect(new URL("/configuration/billing-status",request.url).toString(),303);
  }
 if(type==="package"){
   if(["network-policy","tariff-save","tariff-default-all","tariff-reset","tariff-merchant"].includes(intent)){
    const actor=await getStaffSession(context.cloudflare.env as AuthEnv,request);
    if(!actor)throw new Response("Staff authentication required",{status:401});
    try{await savePackageAdministration(db,actor,form);}catch(e){if(e instanceof Response)throw e;return Response.json({error:(e as Error).message},{status:400});}
    return Response.redirect(new URL("/configuration/package",request.url),303);
   }
   try{
    // Staff identity and the business D1 binding are resolved by the server.
    // Never accept a browser-supplied tenant_id or database identifier as authority.
    const actor=await getStaffSession(context.cloudflare.env as AuthEnv,request,false,{throwOnError:true});
    if(!actor)return Response.json({error:"Your staff session has expired. Sign in again before saving."},{status:401});
    if(!["create","update","delete"].includes(intent))return Response.json({error:"Invalid package operation."},{status:400});
    if(intent!=="create"&&(!Number.isSafeInteger(id)||id<1))return Response.json({error:"Invalid package."},{status:400});
    const head=await headquarters(db,actor);
    const inventory=head?null:await networkInventory(db,actor);
    if(!head&&(!hasPermission(actor,"network.mikrotik.manage")||(intent!=="create"&&!inventory?.packages.some(p=>p.id===id))))return Response.json({error:"Package outside your management scope."},{status:403});
    if(intent==="delete"){
     const used=await db.prepare("SELECT id FROM customers WHERE package_id=? UNION ALL SELECT id FROM invoices WHERE package_id=? UNION ALL SELECT id FROM customer_requests WHERE requested_package_id=? LIMIT 1").bind(id,id,id).first();
     if(used)return Response.json({error:"Cannot delete: this package is used by customers or invoices. Set it inactive instead."},{status:409});
     await db.batch([db.prepare("DELETE FROM package_vas_services WHERE package_id=?").bind(id),db.prepare("DELETE FROM packages WHERE id=?").bind(id)]);
     return Response.redirect(new URL("/configuration/package",request.url).toString(),303);
    }
    await ensurePackageSchema(db);
    const [schema,policy]=await Promise.all([db.prepare("PRAGMA table_info(packages)").all<{name:string}>(),networkPolicy(db)]);
    const columns=new Set(schema.results.map(row=>row.name));
    const baseColumns=["name","speed_mbps","bandwidth_allocation_mb","price","duration_days","description","is_active","mikrotik_router_id","mikrotik_profile_name","client_type_id","display_on_profile"];
    const missing=baseColumns.filter(column=>!columns.has(column));
    if(missing.length)return Response.json({error:"Package database setup is incomplete: "+missing.join(", ")+". Contact the administrator."},{status:503});
    const optionalSelect=packageNetworkColumns.map(column=>columns.has(column)?column:"NULL AS "+column).join(",");
    const previous=intent==="update"?await db.prepare("SELECT id,client_form_mode,mikrotik_router_id,mikrotik_profile_name,client_type_id,"+optionalSelect+" FROM packages WHERE id=?").bind(id).first<{id:number;client_form_mode:"package"|"selectable"|null;mikrotik_router_id:number|null;mikrotik_profile_name:string|null;client_type_id:number|null;network_protocol:string|null;pppoe_server:string|null;ip_pool:string|null}>():null;
    if(intent==="update"&&!previous)return Response.json({error:"This package no longer exists. Refresh the package list."},{status:404});
    const formMode=form.has("client_form_mode")?String(form.get("client_form_mode")||"")||null:previous?.client_form_mode??null;
    if(formMode&&!["package","selectable"].includes(formMode))return Response.json({error:"Invalid client form mode."},{status:400});
    const effectivePolicy=policy&&formMode==="package"?{...policy,mode:"package" as const}:policy;
    const readBinding=(name:string,field:NetworkField,stored:string|null|undefined)=>packageFieldVisible(effectivePolicy,field)&&form.has(name)?String(form.get(name)??"").trim()||null:stored??null;
    const protocol=readBinding("network_protocol","protocol_type",previous?.network_protocol);
    const routerId=Number(readBinding("mikrotik_router_id","mikrotik_router_id",previous?.mikrotik_router_id==null?null:String(previous.mikrotik_router_id))||0);
    const routerChanged=routerId!==(previous?.mikrotik_router_id??0);
    const protocolChanged=protocol!==(previous?.network_protocol??null);
    const pppoeApplicable=!protocol||protocol==="pppoe";
    const profileName=(pppoeApplicable?readBinding("mikrotik_profile_name","mikrotik_profile",routerChanged?null:previous?.mikrotik_profile_name):routerChanged||protocolChanged?null:previous?.mikrotik_profile_name)??"";
    const pppoeServer=pppoeApplicable?readBinding("pppoe_server","pppoe_server",routerChanged?null:previous?.pppoe_server):routerChanged||protocolChanged?null:previous?.pppoe_server??null;
    const pool=readBinding("ip_pool","ip_pool",routerChanged?null:previous?.ip_pool);
    const bindingChanged=routerChanged||protocolChanged||profileName!==(previous?.mikrotik_profile_name??"")||pppoeServer!==(previous?.pppoe_server??null)||pool!==(previous?.ip_pool??null);
    const name=String(form.get("name")||"").trim().slice(0,120);
    const description=String(form.get("description")||"").trim().slice(0,500);
    const speed=Number(form.get("speed_mbps")),price=Number(form.get("price")),duration=Number(form.get("duration_days")||30);
    const status=String(form.get("status")||"active");
    const clientTypeRaw=String(form.get("client_type_id")||"");
    const clientTypeId=clientTypeRaw?Number(clientTypeRaw):null;
    const bandwidthRaw=String(form.get("bandwidth_allocation_mb")||"");
    const bandwidthAllocation=bandwidthRaw===""?null:Number(bandwidthRaw);
    const displayOnProfile=String(form.get("display_on_profile")||"")==="1"?1:0;
    const assignmentMode=String(form.get("assignment_mode")||"manual");
    const vasIds=[...new Set(form.getAll("vas_service_ids").map(Number))];
    if(!name||!form.has("price")||String(form.get("price")??"").trim()===""||!Number.isSafeInteger(speed)||speed<1||speed>100000||!Number.isFinite(price)||price<0||price>100000000||!Number.isSafeInteger(duration)||duration<1||duration>3650||!["active","inactive"].includes(status))return Response.json({error:"Enter a valid package name, speed, monthly price, duration and status."},{status:400});
    if(!head&&!inventory?.routers.some(r=>r.id===routerId))return Response.json({error:"Package router outside your management scope."},{status:403});
    if(bindingChanged){
     if((protocol&&!Object.hasOwn(protocolNames,protocol))||(protocol&&protocolChanged&&policy&&!policy.protocols.some(p=>p===protocol)))return Response.json({error:"Select an enabled network protocol."},{status:400});
     if(!Number.isSafeInteger(routerId)||routerId<0||((pppoeServer||pool||profileName)&&!routerId)||(pppoeServer&&protocol!=="pppoe")||[pppoeServer,pool].some(v=>v&&(v.length>100||/[\x00-\x1f]/.test(v))))return Response.json({error:"Check the router, protocol, PPPoE server and IP pool."},{status:400});
     if(routerId&&!await db.prepare("SELECT 1 FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(routerId).first())return Response.json({error:"Select an active MikroTik router."},{status:400});
     if(routerId&&!profileName&&(!protocol||protocol==="pppoe")&&effectivePolicy?.mode!=="selectable")return Response.json({error:"Choose a synced PPPoE profile, or leave both the router and profile empty."},{status:400});
     if(routerId&&profileName&&!await db.prepare("SELECT 1 FROM mikrotik_ppp_profiles p JOIN erp_mikrotik_routers r ON r.id=p.router_id AND r.is_active=1 WHERE p.router_id=? AND p.profile_name=?").bind(routerId,profileName).first())return Response.json({error:"This profile is not in the latest successful sync. Sync again before saving."},{status:400});
    }
    if(clientTypeId!==null&&clientTypeId!==(previous?.client_type_id??null)&&(!Number.isSafeInteger(clientTypeId)||clientTypeId<1||!await db.prepare("SELECT 1 FROM config_options WHERE id=? AND category='client-type' AND status='active'").bind(clientTypeId).first()))return Response.json({error:"Select a valid active Client Type."},{status:400});
    if(bandwidthAllocation!==null&&(!Number.isSafeInteger(bandwidthAllocation)||bandwidthAllocation<0||bandwidthAllocation>1000000000))return Response.json({error:"Enter a valid BTRC bandwidth allocation in MB."},{status:400});
    if(!["automatic","manual"].includes(assignmentMode))return Response.json({error:"Choose automatic or manual VAS assignment."},{status:400});
    for(const vasId of vasIds){if(!Number.isSafeInteger(vasId)||vasId<1||!await db.prepare("SELECT 1 FROM vas_services WHERE id=? AND (is_active=1 OR (?='update' AND EXISTS (SELECT 1 FROM package_vas_services WHERE package_id=? AND vas_service_id=vas_services.id)))").bind(vasId,intent,id).first())return Response.json({error:"One selected VAS service is unavailable. Refresh the page and try again."},{status:400});}
    let extra;try{extra=await captureFields(db,"package",readFieldInput(form));}catch(e){return Response.json({error:(e as Error).message},{status:400});}
    const values:(string|number|null)[]=[name,speed,bandwidthAllocation,price,duration,description||null,status==="active"?1:0,routerId||null,profileName||null,clientTypeId,displayOnProfile];
    baseColumns.push("client_form_mode");values.push(formMode);
    const networkValues=[protocol,pppoeServer,pool];
    for(const [index,column] of packageNetworkColumns.entries()){
     if(columns.has(column)){baseColumns.push(column);values.push(networkValues[index]);}
     else if(networkValues[index]!==null)return Response.json({error:"Cannot store "+column+": the package network migration is missing. Clear that field or contact the administrator."},{status:503});
    }
    if(intent==="update"){
     const change=db.prepare("UPDATE packages SET "+baseColumns.map(column=>column+"=?").join(",")+" WHERE id=?").bind(...values,id);
     const tariffExists=await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='package_tariff_rates'").first();
     const statements=[change,...(tariffExists?[db.prepare("UPDATE package_tariff_rates SET monthly_minor=? WHERE package_id=? AND scope='global'").bind(Math.round(price*100),id)]:[]),...fieldWrites(db,"package",actor.staffId,extra,id),db.prepare("DELETE FROM package_vas_services WHERE package_id=?").bind(id),...vasIds.map(vasId=>db.prepare("INSERT INTO package_vas_services(package_id,vas_service_id,assignment_mode) VALUES(?,?,?)").bind(id,vasId,assignmentMode))];
     const [updated]=await db.batch(statements);
     if(Number(updated.meta?.changes??0)!==1)return Response.json({error:"Package was not updated. Refresh the package list."},{status:409});
     return Response.json({ok:true,packageId:id,message:"Package changes saved successfully."});
    }
    const insert=db.prepare("INSERT INTO packages("+baseColumns.join(",")+") VALUES("+baseColumns.map(()=>"?").join(",")+")").bind(...values);
    const statements=[insert,...fieldWrites(db,"package",actor.staffId,extra)];
    // The INSERT above allocates the largest package ID inside this atomic batch.
    if(vasIds.length)statements.push(db.prepare("INSERT INTO package_vas_services(package_id,vas_service_id,assignment_mode) SELECT (SELECT MAX(id) FROM packages),value,? FROM json_each(?)").bind(assignmentMode,JSON.stringify(vasIds)));
    const [created]=await db.batch(statements);
    const packageId=Number(created.meta?.last_row_id);
    if(!Number.isSafeInteger(packageId)||packageId<1)return Response.json({error:"Package creation could not be confirmed. Refresh the package list before retrying."},{status:500});
    return Response.json({ok:true,packageId,message:"Package saved successfully."});
   }catch(error){return packageSaveFailure(error);}
 }
 if(intent==="delete"){
  if(!Number.isSafeInteger(id)||id<1) return Response.json({error:"Invalid record"},{status:400});
  const item=await db.prepare("SELECT id,name,operational_id FROM config_options WHERE id=? AND category=?").bind(id,type).first<any>();
  if(!item) return Response.json({error:"Record not found"},{status:404});
  const child=await db.prepare("SELECT id FROM config_options WHERE parent_id=? LIMIT 1").bind(id).first();
  if(child) return Response.json({error:"Cannot delete: child Sub Zone or Box records still depend on this record"},{status:409});
  // Configurations used by customers are references, not disposable labels.
  // Preserve legacy values and require deactivation instead of deleting in-use options.
  const customerColumns: Record<string,string> = {
   "billing-status":"billing_status",
   "client-type":"client_type",
   "connection-type":"connection_type",
   "protocol-type":"protocol_type"
  };
  const customerColumn=customerColumns[type];
  if(customerColumn){
   const used=await db.prepare(`SELECT id FROM customers WHERE lower(trim(coalesce(${customerColumn},'')))=lower(trim(?)) LIMIT 1`).bind(item.name).first();
   if(used)return Response.json({error:"This configuration is used by customers. Set it inactive instead of deleting it."},{status:409});
  }
  if(type==="box"){
   const customer=await db.prepare("SELECT id FROM customers WHERE box_id=? LIMIT 1").bind(id).first();
   if(customer) return Response.json({error:"Cannot delete: customers are assigned to this Box"},{status:409});
  }
  const deletion=[db.prepare("DELETE FROM config_options WHERE id=? AND category=?").bind(id,type)];
  if(type==="zone" && item.operational_id)deletion.push(db.prepare("DELETE FROM zones WHERE id=? AND NOT EXISTS (SELECT 1 FROM customer_locations WHERE zone=?)").bind(item.operational_id,item.name));
  try{await db.batch(deletion);}catch(error){
    if(/linked to existing records|FOREIGN KEY/i.test(String(error)))return Response.json({error:"This option is linked to existing records. Set it inactive to keep its history."},{status:409});
    throw error;
  }
  return Response.redirect(new URL("/configuration/"+type,request.url).toString(),303);
 }
 const name=String(form.get("name")||"").trim().slice(0,120);
 const code=String(form.get("code")||"").trim().slice(0,60);
 const description=String(form.get("description")||"").trim().slice(0,500);
 const status=String(form.get("status")||"active");
 const rawParent=String(form.get("parent_id")||"");
 const parentId=rawParent?Number(rawParent):null;
 if(!name) return Response.json({error:"Name is required"},{status:400});
 if(!["active","inactive"].includes(status)) return Response.json({error:"Invalid status"},{status:400});
 if(type==="zone" && parentId!==null) return Response.json({error:"Zone cannot have a parent"},{status:400});
 if(type==="sub-zone" || type==="box"){
  const expected=type==="sub-zone"?"zone":"sub-zone";
  if(!parentId || !Number.isSafeInteger(parentId) || parentId<1) return Response.json({error:"Select the parent "+expected},{status:400});
  const parent=await db.prepare("SELECT id FROM config_options WHERE id=? AND category=? AND status='active'").bind(parentId,expected).first();
  if(!parent) return Response.json({error:"Selected parent is invalid or inactive"},{status:400});
 }
 try{
  if(intent==="update"){
   if(!Number.isSafeInteger(id)||id<1) return Response.json({error:"Invalid record"},{status:400});
   const old=await db.prepare("SELECT id,name,operational_id FROM config_options WHERE id=? AND category=?").bind(id,type).first<any>();
   if(!old) return Response.json({error:"Record not found"},{status:404});
   if(parentId===id) return Response.json({error:"A record cannot be its own parent"},{status:400});
  // A rename would orphan text-based customer references; keep the original
  // identifier stable until a transactional migration is designed.
  const customerColumns: Record<string,string> = {"billing-status":"billing_status","client-type":"client_type","connection-type":"connection_type","protocol-type":"protocol_type"};
  if(customerColumns[type]){
   const oldOption=await db.prepare("SELECT name FROM config_options WHERE id=? AND category=?").bind(id,type).first<{name:string}>();
   const proposedName=String(form.get("name")||"").trim();
   if(oldOption && oldOption.name!==proposedName){
    const col=customerColumns[type];
    const linked=await db.prepare(`SELECT id FROM customers WHERE lower(trim(coalesce(${col},'')))=lower(trim(?)) LIMIT 1`).bind(oldOption.name).first();
    if(linked)return Response.json({error:"This label is linked to customers. Rename requires a coordinated customer-data migration; edit its description or status instead."},{status:409});
   }
  }

   await db.prepare("UPDATE config_options SET name=?,code=?,description=?,status=?,parent_id=?,updated_at=datetime('now') WHERE id=? AND category=?")
    .bind(name,code||null,description||null,status,parentId,id,type).run();
   if(type==="zone" && old.operational_id){
     await db.prepare("UPDATE zones SET name=?,description=?,status=? WHERE id=?").bind(name,description||null,status,old.operational_id).run();
   }
  }else{
   const result=await db.prepare("INSERT INTO config_options(category,name,code,description,status,parent_id) VALUES(?,?,?,?,?,?)")
    .bind(type,name,code||null,description||null,status,parentId).run();
   if(type==="zone"){
     const z=await db.prepare("INSERT INTO zones(name,description,status) VALUES(?,?,?)").bind(name,description||null,status).run();
     await db.prepare("UPDATE config_options SET operational_id=? WHERE id=?").bind(Number(z.meta?.last_row_id),Number(result.meta?.last_row_id)).run();
   }
  }
 }catch(e){return Response.json({error:"Could not save. Check for duplicate names and valid parent selection."},{status:409});}
 return Response.redirect(new URL("/configuration/"+type,request.url).toString(),303);
}

type BoxItem={code?:string|null;id:number;name:string;description:string|null;status:string;parent_id:number;parent_name:string;zone_id:number;zone_name:string};
type BoxParent={id:number;name:string;zone_id:number;zone_name:string};

function BoxConfiguration({items,parents}:{items:BoxItem[];parents:BoxParent[]}){
 const {t}=useUiLanguage();
 const [modalOpen,setModalOpen]=useState(false);
 const [editing,setEditing]=useState<BoxItem|null>(null);
 const [zoneId,setZoneId]=useState("");
 const [subZoneId,setSubZoneId]=useState("");
 const [formKey,setFormKey]=useState(0);
 const [search,setSearch]=useState("");
 const [page,setPage]=useState(1);
 const pageSize=10;
 const zones=useMemo(()=>Array.from(new Map(parents.map((p)=>[p.zone_id,{id:p.zone_id,name:p.zone_name}])).values()),[parents]);
 const filtered=useMemo(()=>items.filter((item)=>[item.name,item.parent_name,item.zone_name,item.description||""].some((v)=>v.toLowerCase().includes(search.trim().toLowerCase()))),[items,search]);
 const pageCount=Math.max(1,Math.ceil(filtered.length/pageSize));
 const visible=filtered.slice((page-1)*pageSize,page*pageSize);
 function openAdd(){setEditing(null);setZoneId("");setSubZoneId("");setFormKey((n)=>n+1);setModalOpen(true);}
 function openEdit(item:BoxItem){setEditing(item);setZoneId(String(item.zone_id));setSubZoneId(String(item.parent_id));setFormKey((n)=>n+1);setModalOpen(true);}
 return <div style={{maxWidth:1100,fontSize:13}}>
  <div style={{marginBottom:14,display:"flex",alignItems:"flex-end",justifyContent:"space-between",gap:12,flexWrap:"wrap"}}>
   <div><div style={{fontSize:11,color:"#718096"}}>{t("Configuration / Box")}</div><h1 style={{fontSize:20,margin:"5px 0"}}>{t("Configure Box")}</h1></div>
   <button type="button" onClick={openAdd} style={button}>{t("＋ Add Box")}</button>
  </div>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:10,padding:14}}>
   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,marginBottom:12,flexWrap:"wrap"}}>
    <label style={{fontSize:12,color:"#41566c"}}>{t("Show")} <select aria-label={t("Rows per page")} defaultValue="10" disabled style={{...input,width:75,padding:"7px 8px",margin:"0 5px"}}><option>10</option></select> {t("entries")}</label>
    <label style={{fontSize:12,color:"#41566c"}}>{t("Search:")} <UnifiedSearchBar value={search} onQuery={value => {setSearch(value);setPage(1);}} /></label>
   </div>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:720}}>
    <thead><tr>{["Serial","Box","Sub Zone","Zone","Details","Action"].map((title)=><th key={title} style={boxTh}>{t(title)}</th>)}</tr></thead>
    <tbody>{visible.map((item,index)=><tr key={item.id}>
     <td style={boxTd}>{(page-1)*pageSize+index+1}</td><td style={boxTd}><strong>{item.name}</strong></td><td style={boxTd}>{item.parent_name||"—"}</td><td style={boxTd}>{item.zone_name||"—"}</td><td style={boxTd}>{item.description||"—"}</td>
     <td style={boxTd}><div style={{display:"flex",gap:8}}>
      <button type="button" aria-label={t("Edit")+" "+item.name} onClick={()=>openEdit(item)} style={editButton}>✎</button>
      <Form method="post" onSubmit={(event)=>{if(!window.confirm(t("Delete this Box?")))event.preventDefault();}}><input type="hidden" name="intent" value="delete"/><input type="hidden" name="id" value={item.id}/><button type="submit" aria-label={t("Delete")+" "+item.name} style={deleteButton}>🗑</button></Form>
     </div></td>
    </tr>)}
    {visible.length===0&&<tr><td colSpan={6} style={{...boxTd,textAlign:"center",padding:28,color:"#64748b"}}>{t("No Box records found.")}</td></tr>}
    </tbody></table></div>
   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,marginTop:14,color:"#526273",fontSize:13,flexWrap:"wrap"}}>
    <span>{t("Showing")} {filtered.length?((page-1)*pageSize+1):0} to {Math.min(page*pageSize,filtered.length)} of {filtered.length} entries</span>
    <div style={{display:"flex",gap:6,alignItems:"center"}}>
     <button type="button" disabled={page<=1} onClick={()=>setPage(page-1)} style={pageButton}>{t("Previous")}</button><span style={{padding:"7px 11px",background:"#2196f3",color:"white",borderRadius:4}}>{page} / {pageCount}</span><button type="button" disabled={page>=pageCount} onClick={()=>setPage(page+1)} style={pageButton}>{t("Next")}</button>
    </div>
   </div>
  </section>
  {modalOpen&&<div role="presentation" onMouseDown={(event)=>{if(event.target===event.currentTarget)setModalOpen(false);}} style={modalBackdrop}>
   <section role="dialog" aria-modal="true" aria-labelledby="box-dialog-title" style={modalPanel}>
     <header style={modalHeader}><h2 id="box-dialog-title" style={{margin:0,fontSize:16}}>{editing?t("Edit Box"):t("Add Box")}</h2><button type="button" aria-label={t("Close")} onClick={()=>setModalOpen(false)} style={modalClose}>×</button></header>
     <Form key={formKey} method="post" onSubmit={()=>setModalOpen(false)} style={{padding:16}}>
     <input type="hidden" name="intent" value={editing?"update":"create"}/>{editing&&<input type="hidden" name="id" value={editing.id}/>}
     <input type="hidden" name="status" value={editing?.status||"active"}/><input type="hidden" name="code" value={editing?.code||""}/>
     <div style={{display:"grid",gap:10}}>
      <label style={fieldLabel}>{t("Zone")} <span style={{color:"#dc2626"}}>*</span><select required value={zoneId} onChange={(e)=>{setZoneId(e.target.value);setSubZoneId("");}} style={fieldInput}><option value="">{t("Select")}</option>{zones.map((z)=><option key={z.id} value={z.id}>{z.name}</option>)}</select></label>
      <label style={fieldLabel}>{t("Sub Zone")} <span style={{color:"#dc2626"}}>*</span><select required name="parent_id" value={subZoneId} onChange={(e)=>setSubZoneId(e.target.value)} style={fieldInput}><option value="">{t("Select")}</option>{parents.filter((p)=>String(p.zone_id)===zoneId).map((p)=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label style={fieldLabel}>{t("Box")} <span style={{color:"#dc2626"}}>*</span><input name="name" required maxLength={120} defaultValue={editing?.name||""} style={fieldInput}/></label>
      <label style={fieldLabel}>{t("Details")} <span style={{fontWeight:400,color:"#738196"}}>{t("(optional)")}</span><textarea name="description" maxLength={500} defaultValue={editing?.description||""} rows={3} style={{...fieldInput,resize:"vertical"}}/></label>
     </div>
     <footer style={{display:"flex",justifyContent:"space-between",gap:12,marginTop:16}}>
      <button type="button" onClick={()=>{setEditing(null);setZoneId("");setSubZoneId("");setFormKey((n)=>n+1);}} style={clearButton}>{t("Reset/Clear")}</button>
      <div style={{display:"flex",gap:10}}><button type="button" onClick={()=>setModalOpen(false)} style={pageButton}>{t("Close")}</button><button type="submit" style={button}>{t(editing?"Update":"Save")}</button></div>
     </footer>
    </Form>
   </section>
  </div>}
 </div>;
}


function PackageMikrotikProfileFields({routers,profiles,defaultRouterId="",defaultProfileName="",showRouter=true,showProfile=true}:{routers:any[];profiles:any[];defaultRouterId?:number|string;defaultProfileName?:string;showRouter?:boolean;showProfile?:boolean}){
 const {t}=useUiLanguage();
 const [routerId,setRouterId]=useState(String(defaultRouterId||""));
 const [profileRows,setProfileRows]=useState<any[]>(profiles.filter((p:any)=>String(p.router_id)===String(defaultRouterId||"")));
 const [profileName,setProfileName]=useState(defaultProfileName);
 const [message,setMessage]=useState("");
 async function sync(){
  if(!routerId){setMessage("Select a router first.");return;}
  setMessage("Syncing from MikroTik...");
  try{
   const body=new FormData();body.set("router_id",routerId);
   const response=await fetch("/api/mikrotik/ppp-profiles",{method:"POST",body});
   const data=await response.json() as any;
   if(!response.ok||!data.success)throw new Error(data.error||"Sync failed");
   const next=(data.profiles||[]).map((p:any)=>({...p,router_id:Number(routerId)}));
   setProfileRows(next);setProfileName("");setMessage(data.source==="router_agent"?"Loaded "+data.count+" profile(s) reported by the connected Router Agent.":"Successfully synced "+data.count+" profile(s).");
  }catch(e){setMessage(e instanceof Error?e.message:"Profile sync failed.");}
 }
 if(!showRouter&&!showProfile)return null;
 return <div style={{display:"grid",gap:7,minWidth:180}}>
  {showRouter&&<select name="mikrotik_router_id" value={routerId} onChange={e=>{setRouterId(e.target.value);setProfileName("");setProfileRows(profiles.filter((p:any)=>String(p.router_id)===e.target.value));setMessage("");}} style={input} aria-label={t("MikroTik Router")}>
   <option value="">{t("Select MikroTik Router")}</option>{routerId&&!routers.some(r=>String(r.id)===routerId)&&<option value={routerId}>{t("Saved router (unavailable)")} #{routerId}</option>}{routers.map((r:any)=><option key={r.id} value={r.id}>{r.name}</option>)}
  </select>}
  {showProfile&&<><select name="mikrotik_profile_name" value={profileName} onChange={e=>setProfileName(e.target.value)} style={input} aria-label={t("MikroTik PPPoE Profile")}>
   <option value="">{t("Select synced PPPoE Profile")}</option>{profileName&&!profileRows.some(p=>(p.profile_name||p.name)===profileName)&&<option value={profileName}>{profileName} ({t("saved; not in current sync")})</option>}{profileRows.map((p:any)=><option key={p.profile_name||p.name} value={p.profile_name||p.name}>{p.profile_name||p.name}{p.rate_limit?" — "+p.rate_limit:""}</option>)}
  </select>
  <button type="button" onClick={sync} style={{...button,whiteSpace:"nowrap"}}>{t("Sync PPPoE Profiles")}</button>
  {message&&<small style={{color:message.startsWith("Successfully")||message.startsWith("Loaded")?"#15803d":"#64748b"}}>{message}</small>}</>}
 </div>;
}

type PackageRecord={client_form_mode:"package"|"selectable"|null;network_protocol:string|null;pppoe_server:string|null;ip_pool:string|null;operational_id:number;name:string;speed_mbps:number;bandwidth_allocation_mb:number|null;price:number;duration_days:number;description:string|null;client_type_id:number|null;client_type_name:string|null;display_on_profile:number;mikrotik_router_id:number|null;mikrotik_profile_name:string|null;status:string;vas_services:any[]};
type ConfigChoice={id:number;name:string};
type VasChoice={id:number;name:string;price:number;billing_cycle:string;is_active:number};

function PackageCustomFields({id}:{id?:number}){const data=useLoaderData<typeof loader>();return <PublishedFields sections={data.extensionSections} values={id?data.extensionValues[id]:{}}/>;}
function PackageForm({item,routers,profiles,clientTypes,vasServices,onSaved}:{item?:PackageRecord|null;routers:any[];profiles:any[];clientTypes:ConfigChoice[];vasServices:VasChoice[];onSaved:(message:string)=>void}){
 const {t}=useUiLanguage();
 const {packagePolicy}=useLoaderData<typeof loader>();
 const fetcher=useFetcher<{ok?:boolean;error?:string;message?:string;packageId?:number}>();
 const submitted=useRef(false);
 const [clientError,setClientError]=useState<string|null>(null);
 const [protocol,setProtocol]=useState(item?.network_protocol??"");
 const busy=fetcher.state!=="idle";
 const pppoeApplicable=!protocol||protocol==="pppoe";
 const [formMode,setFormMode]=useState(item?.client_form_mode??"");
 const visible=(field:NetworkField)=>formMode==="package"||packageFieldVisible(packagePolicy,field);
 useEffect(()=>{
  if(fetcher.state==="idle"&&submitted.current&&fetcher.data){
   submitted.current=false;
   if(fetcher.data.ok)onSaved(fetcher.data.message??"Package saved successfully.");
  }
 },[fetcher.state,fetcher.data,onSaved]);
 const linked=new Set((item?.vas_services||[]).map((x:any)=>Number(x.vas_service_id)));
 const currentModes=(item?.vas_services||[]).map((x:any)=>x.assignment_mode);
 const defaultMode=currentModes.length&&currentModes.every((x:string)=>x==="automatic")?"automatic":"manual";
 return <fetcher.Form method="post" onSubmit={()=>{submitted.current=true;setClientError(null);}} onInvalid={event=>setClientError((event.target as HTMLInputElement).validationMessage||"Check the highlighted package field.")} onChange={()=>setClientError(null)} aria-busy={busy} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:8,alignItems:"end"}}>
  <label style={compactLabel}>Client network mode<select name="client_form_mode" value={formMode} onChange={e=>setFormMode(e.target.value)} style={input}>
   <option value="">Use global policy</option><option value="selectable">Option 1 · Form Selectable</option><option value="package">Option 2 · Package Auto-Bind</option>
  </select></label>
  <input type="hidden" name="intent" value={item?"update":"create"}/>{item&&<input type="hidden" name="id" value={item.operational_id}/>}
  <label style={compactLabel}>{t("Client Type")}<select name="client_type_id" defaultValue={item?.client_type_id?String(item.client_type_id):""} style={input}><option value="">{t("All client types")}</option>{item?.client_type_id&&!clientTypes.some(x=>x.id===item.client_type_id)&&<option value={item.client_type_id}>{item.client_type_name||t("Saved client type")} ({t("inactive")})</option>}{clientTypes.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
  <label style={compactLabel}>{t("Package Name")} *<input name="name" required maxLength={120} defaultValue={item?.name||""} placeholder={t("Package name")} style={input}/></label>
  <label style={compactLabel}>{t("Speed (Mbps)")} *<input name="speed_mbps" type="number" min="1" max="100000" required defaultValue={item?.speed_mbps||""} placeholder={t("Speed")} style={input}/></label>
  <label style={compactLabel}>{t("Bandwidth Allocation (MB)")}<input name="bandwidth_allocation_mb" type="number" min="0" max="1000000000" defaultValue={item?.bandwidth_allocation_mb??""} placeholder={t("For BTRC reports")} style={input}/></label>
  <label style={compactLabel}>{t("Monthly price (BDT)")} *<input name="price" type="number" min="0" max="100000000" step="0.01" required defaultValue={item?.price??""} placeholder={t("Price")} style={input}/></label>
  <label style={compactLabel}>{t("Duration (days)")}<input name="duration_days" type="number" min="1" max="3650" defaultValue={item?.duration_days||30} style={input}/></label>
  <div style={{gridColumn:"1/-1",fontSize:12,fontWeight:600}}>{t("Client form mode")}: {packagePolicy?.mode==="package"?t("Option 2: Package Auto-Bind"):t("Option 1: Form Selectable")}</div>
  {visible("protocol_type")&&<label style={compactLabel}>{t("Network protocol")}<select name="network_protocol" value={protocol} onChange={e=>setProtocol(e.target.value)} style={input}><option value="">{t("Unspecified")}</option>{protocol&&packagePolicy&&!packagePolicy.protocols.some(p=>p===protocol)&&<option value={protocol}>{t("Existing binding (disabled protocol)")}</option>}{Object.entries(protocolNames).filter(([id])=>!packagePolicy||packagePolicy.protocols.some(p=>p===id)).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>}
  {visible("pppoe_server")&&pppoeApplicable&&<label style={compactLabel}>{t("PPPoE server")}<input name="pppoe_server" maxLength={100} defaultValue={item?.pppoe_server??""} style={input}/></label>}
  {visible("ip_pool")&&<label style={compactLabel}>{t("IP pool")}<input name="ip_pool" maxLength={100} defaultValue={item?.ip_pool??""} style={input}/></label>}
  <PackageMikrotikProfileFields routers={routers} profiles={profiles} defaultRouterId={item?.mikrotik_router_id||""} defaultProfileName={item?.mikrotik_profile_name||""} showRouter={visible("mikrotik_router_id")} showProfile={visible("mikrotik_profile")&&pppoeApplicable}/>
  <label style={{...compactLabel,gridColumn:"1/-1"}}>{t("Description")}<textarea name="description" maxLength={500} defaultValue={item?.description||""} rows={2} placeholder={t("Optional package details")} style={{...input,resize:"vertical"}}/></label>
  <section style={{gridColumn:"1/-1",border:"1px solid #e2e8f0",borderRadius:8,padding:10,background:"#f8fafc"}}>
   <strong style={{display:"block",fontSize:12,marginBottom:7}}>{t("Add VAS (Value Added Service)")}</strong>
   {vasServices.length?<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:6}}>{vasServices.map(service=><label key={service.id} style={{display:"flex",alignItems:"flex-start",gap:7,padding:8,border:"1px solid #e2e8f0",borderRadius:7,background:"#fff",fontSize:12,opacity:service.is_active?1:.7}}><input type="checkbox" name="vas_service_ids" value={service.id} defaultChecked={linked.has(service.id)} disabled={!service.is_active&&!linked.has(service.id)}/><span><b>{service.name}{!service.is_active&&" (Inactive; linked)"}</b><small style={{display:"block",color:"#64748b"}}>৳{Number(service.price).toFixed(2)} · {service.billing_cycle==="one_time"?"One time":"Monthly"}</small></span></label>)}</div>:<p style={{fontSize:12,color:"#64748b",margin:0}}>{t("Add active services under Settings → VAS to include them in packages.")}</p>}
   <div style={{display:"flex",gap:14,flexWrap:"wrap",marginTop:9,fontSize:12}}><span style={{fontWeight:700}}>{t("VAS User Assignment")}</span><label><input type="radio" name="assignment_mode" value="automatic" defaultChecked={defaultMode==="automatic"}/> {t("Add Automatically")}</label><label><input type="radio" name="assignment_mode" value="manual" defaultChecked={defaultMode!=="automatic"}/> {t("Add Manually")}</label></div>
  </section>
  <label style={{display:"flex",alignItems:"center",gap:7,fontSize:12}}><input type="checkbox" name="display_on_profile" value="1" defaultChecked={item?item.display_on_profile!==0:true}/>{t("Show on client profile")}</label>
  <label style={compactLabel}>{t("Status")}<select name="status" defaultValue={item?.status||"active"} style={input}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option></select></label>
  <PackageCustomFields id={item?.operational_id}/>
  {(clientError||(!busy&&fetcher.data?.error))&&<div role="alert" style={{gridColumn:"1/-1",padding:10,borderRadius:8,background:"#fff1f0",color:"#a33b35"}}>{clientError||fetcher.data?.error}</div>}
  <button type="submit" disabled={busy} style={{...button,opacity:busy?0.65:1}}>{busy?t("Saving…"):item?t("Save changes"):t("Save package")}</button>
 </fetcher.Form>;
}

function PackageConfiguration({items,routers,profiles,clientTypes,vasServices}:{items:PackageRecord[];routers:any[];profiles:any[];clientTypes:ConfigChoice[];vasServices:VasChoice[]}){
 const {t}=useUiLanguage();
 const actionData=useActionData<typeof action>() as {error?:string}|undefined;
 const {administration}=useLoaderData<typeof loader>();
 const [editing,setEditing]=useState<PackageRecord|null>(null);
 const [toast,setToast]=useState<string|null>(null);
 useEffect(()=>{if(!toast)return;const timer=setTimeout(()=>setToast(null),6000);return()=>clearTimeout(timer);},[toast]);
 return <main style={{maxWidth:1100,display:"grid",gap:14}}>
  {toast&&<div role="status" data-package-saved style={{position:"fixed",top:72,right:18,zIndex:1100,maxWidth:"calc(100vw - 36px)",display:"flex",alignItems:"center",gap:10,background:"#ecfdf5",color:"#166534",border:"1px solid #86efac",padding:12,borderRadius:9,boxShadow:"0 4px 16px #0002"}}>{t(toast)}<button type="button" onClick={()=>setToast(null)} aria-label={t("Dismiss")} style={modalClose}>×</button></div>}
  {administration&&<PackageAdministration data={administration} packages={items}/>}
  <header><div style={{fontSize:11,color:"#718096"}}>{t("JupiterBD ERP / Settings / Configuration")}</div><h1 style={{fontSize:20,margin:"5px 0"}}>{t("Package")}</h1><p style={{fontSize:12,color:"#64748b",margin:0}}>{t("Packages connect client type, speed, BTRC bandwidth, MikroTik profile and optional services.")}</p></header>
  {actionData?.error&&<div role="alert" style={{padding:10,borderRadius:8,background:"#fff1f0",color:"#a33b35",fontSize:12}}>{actionData.error}</div>}
  <section style={compactCard}><h2 style={{fontSize:14,margin:"0 0 10px"}}>{t("Add Package")}</h2><PackageForm routers={routers} profiles={profiles} clientTypes={clientTypes} vasServices={vasServices} onSaved={setToast}/></section>
  <section style={compactCard}><h2 style={{fontSize:14,margin:"0 0 10px"}}>{t("Packages")} ({items.length})</h2><div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:940}}><thead><tr>{["Name","Client Type","Speed","BTRC MB","Price","Duration","VAS","Profile","Status","Action"].map(x=><th key={x} style={th}>{t(x)}</th>)}</tr></thead><tbody>
   {items.map(item=><tr key={item.operational_id}><td style={td}><strong>{item.name}</strong></td><td style={td}>{item.client_type_name||"All"}</td><td style={td}>{item.speed_mbps} Mbps</td><td style={td}>{item.bandwidth_allocation_mb??"—"}</td><td style={td}>৳{Number(item.price).toFixed(2)}</td><td style={td}>{item.duration_days||30} days</td><td style={td}><div>{item.vas_services.length?item.vas_services.map((x:any)=>x.vas_service_name||"VAS").join(", "):"—"}</div>{item.vas_services.length>0&&<small style={{color:"#64748b"}}>{item.vas_services[0].assignment_mode==="automatic"?t("Automatic"):t("Manual")}</small>}</td><td style={td}>{item.mikrotik_profile_name||"—"}{item.display_on_profile===0&&<small style={{display:"block",color:"#64748b"}}>{t("Hidden from client profile")}</small>}</td><td style={td}>{item.status}</td><td style={td}><div style={{display:"flex",gap:6,flexWrap:"wrap"}}><button type="button" onClick={()=>setEditing(item)} style={button}>{t("Edit")}</button><Form method="post" onSubmit={event=>{if(!window.confirm("Delete this package?"))event.preventDefault();}}><input type="hidden" name="intent" value="delete"/><input type="hidden" name="id" value={item.operational_id}/><input type="hidden" name="name" value={item.name}/><input type="hidden" name="speed_mbps" value={item.speed_mbps}/><input type="hidden" name="price" value={item.price}/><input type="hidden" name="duration_days" value={item.duration_days||30}/><input type="hidden" name="status" value={item.status}/><button style={danger}>{t("Delete")}</button></Form></div></td></tr>)}
   {!items.length&&<tr><td colSpan={10} style={{...td,textAlign:"center",padding:24,color:"#64748b"}}>{t("No packages yet.")}</td></tr>}
  </tbody></table></div></section>
  {editing&&<div role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)setEditing(null)}} style={modalBackdrop}><section role="dialog" aria-modal="true" aria-labelledby="edit-package-title" style={{...modalPanel,width:"min(960px,100%)"}}><header style={modalHeader}><h2 id="edit-package-title" style={{margin:0,fontSize:15}}>{t("Edit Package")}: {editing.name}</h2><button type="button" onClick={()=>setEditing(null)} style={modalClose}>×</button></header><div style={{padding:14}}><PackageForm key={editing.operational_id} item={editing} routers={routers} profiles={profiles} clientTypes={clientTypes} vasServices={vasServices} onSaved={message=>{setEditing(null);setToast(message);}}/></div></section></div>}
 </main>;
}

function ProtocolTypeConfiguration({items}:{items:any[]}){
 const [search,setSearch]=useState("");
 const [modal,setModal]=useState(false);
 const [editing,setEditing]=useState<any|null>(null);
 const filtered=items.filter((item:any)=>String(item.name||"").toLowerCase().includes(search.toLowerCase()));
 const cell={padding:"12px 16px",borderBottom:"1px solid #e5e7eb",textAlign:"center" as const};
 const open=(item:any|null)=>{setEditing(item);setModal(true);};
 return <main style={{background:"#f4f6f9",padding:24,fontSize:12,color:"#374151"}}>
 <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10,marginBottom:16}}><div style={{display:"flex",gap:10,alignItems:"center"}}><span style={{color:"#233e58",fontSize:20}}>⬡</span><h1 style={{fontSize:20,margin:0}}>Protocol Type</h1><span style={{color:"#9ca3af"}}>Configure Protocol Type</span></div><span>Configuration &gt; Protocol Type</span></header>
 <div style={{background:"#fff",padding:12,border:"1px solid #e5e7eb",display:"flex",justifyContent:"flex-end",borderRadius:"6px 6px 0 0"}}><button type="button" onClick={()=>open(null)} style={{...button,background:"#233e58"}}>＋ Protocol Type</button></div>
 <section style={{background:"#fff",padding:20,border:"1px solid #e5e7eb",borderTop:0,borderRadius:"0 0 6px 6px"}}>
 <div style={{display:"flex",justifyContent:"flex-end",gap:8,alignItems:"center",marginBottom:16}}><label htmlFor="protocol-search">SEARCH:</label><UnifiedSearchBar id="protocol-search" value={search} onQuery={value => setSearch(value)} /></div>
 <div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:580,borderCollapse:"collapse"}}><thead style={{background:"#233e58",color:"#fff"}}><tr>{["Serial","Protocol Type","Details","Action"].map(h=><th key={h} style={cell}>{h}</th>)}</tr></thead><tbody>{filtered.map((item:any,i:number)=><tr key={item.id}><td style={cell}>{i+1}</td><td style={{...cell,fontWeight:600}}>{item.name}</td><td style={cell}>{item.description||"—"}</td><td style={cell}><div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:12}}><button type="button" aria-label={"Edit "+item.name} onClick={()=>open(item)} style={{border:0,background:"transparent",color:"#059669",fontSize:18,cursor:"pointer"}}>✎</button><Form method="post"><input type="hidden" name="intent" value="update"/><input type="hidden" name="id" value={item.id}/><input type="hidden" name="name" value={item.name}/><input type="hidden" name="code" value={item.code||""}/><input type="hidden" name="description" value={item.description||""}/><input type="hidden" name="status" value={item.status==="active"?"inactive":"active"}/><button type="submit" aria-label={"Toggle "+item.name} style={{border:0,width:36,height:20,borderRadius:20,padding:3,background:item.status==="active"?"#1e40af":"#cbd5e1",display:"flex",justifyContent:item.status==="active"?"flex-end":"flex-start",cursor:"pointer"}}><span style={{width:14,height:14,borderRadius:"50%",background:"white"}}/></button></Form></div></td></tr>)}{filtered.length===0&&<tr><td colSpan={4} style={{...cell,padding:24}}>No matching protocol type found.</td></tr>}</tbody></table></div>
 </section>
 {modal&&<div role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setModal(false)}} style={modalBackdrop}><section role="dialog" aria-modal="true" aria-labelledby="protocol-modal-title" style={{...modalPanel,width:"min(460px,100%)"}}><header style={modalHeader}><h2 id="protocol-modal-title" style={{margin:0,fontSize:15,color:"#233e58"}}>{editing?"Edit Protocol Type":"Add Protocol Type"}</h2><button type="button" onClick={()=>setModal(false)} style={modalClose}>×</button></header><Form method="post" key={editing?.id||"new"} style={{padding:20,display:"grid",gap:12}}>{editing&&<><input type="hidden" name="intent" value="update"/><input type="hidden" name="id" value={editing.id}/><input type="hidden" name="code" value={editing.code||""}/><input type="hidden" name="status" value={editing.status}/></>}<label style={{display:"grid",gap:6,fontWeight:600}}>Protocol Type *<input name="name" required maxLength={120} defaultValue={editing?.name||""} style={input}/></label><label style={{display:"grid",gap:6,fontWeight:600}}>Details<textarea name="description" rows={2} maxLength={500} defaultValue={editing?.description||""} style={input}/></label><footer style={{display:"flex",justifyContent:"flex-end",gap:8}}><button type="button" onClick={()=>setModal(false)} style={pageButton}>Cancel</button><button type="submit" style={{...button,background:"#233e58"}}>✓ Save</button></footer></Form></section></div>}
 </main>;
}

function ConnectionTypeConfiguration({items}:{items:any[]}){
 const [search,setSearch]=useState("");
 const [modal,setModal]=useState(false);
 const [editing,setEditing]=useState<any|null>(null);
 const filtered=items.filter((item:any)=>String(item.name||"").toLowerCase().includes(search.toLowerCase()));
 const cell={padding:"12px 16px",borderBottom:"1px solid #e5e7eb",textAlign:"center" as const};
 const open=(item:any|null)=>{setEditing(item);setModal(true);};
 return <main style={{background:"#f4f6f9",padding:24,fontSize:12,color:"#374151"}}>
 <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10,marginBottom:16}}><div style={{display:"flex",gap:10,alignItems:"center"}}><span style={{color:"#233e58",fontSize:20}}>⌁</span><h1 style={{fontSize:20,margin:0}}>Connection Type</h1><span style={{color:"#9ca3af"}}>Configure Connection Type</span></div><span>Configuration &gt; Connection Type</span></header>
 <div style={{background:"#fff",padding:12,border:"1px solid #e5e7eb",display:"flex",justifyContent:"flex-end",borderRadius:"6px 6px 0 0"}}><button type="button" onClick={()=>open(null)} style={{...button,background:"#233e58"}}>＋ Connection Type</button></div>
 <section style={{background:"#fff",padding:20,border:"1px solid #e5e7eb",borderTop:0,borderRadius:"0 0 6px 6px"}}>
 <div style={{display:"flex",justifyContent:"flex-end",gap:8,alignItems:"center",marginBottom:16}}><label htmlFor="connection-search">SEARCH:</label><UnifiedSearchBar id="connection-search" value={search} onQuery={value => setSearch(value)} /></div>
 <div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:580,borderCollapse:"collapse"}}><thead style={{background:"#233e58",color:"#fff"}}><tr>{["Serial","Connection Type","Details","Action"].map(h=><th key={h} style={cell}>{h}</th>)}</tr></thead><tbody>{filtered.map((item:any,i:number)=><tr key={item.id}><td style={cell}>{i+1}</td><td style={{...cell,fontWeight:600}}>{item.name}</td><td style={cell}>{item.description||"—"}</td><td style={cell}><div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:12}}><button type="button" aria-label={"Edit "+item.name} onClick={()=>open(item)} style={{border:0,background:"transparent",color:"#059669",fontSize:18,cursor:"pointer"}}>✎</button><Form method="post"><input type="hidden" name="intent" value="update"/><input type="hidden" name="id" value={item.id}/><input type="hidden" name="name" value={item.name}/><input type="hidden" name="code" value={item.code||""}/><input type="hidden" name="description" value={item.description||""}/><input type="hidden" name="status" value={item.status==="active"?"inactive":"active"}/><button type="submit" aria-label={"Toggle "+item.name} style={{border:0,width:36,height:20,borderRadius:20,padding:3,background:item.status==="active"?"#1e40af":"#cbd5e1",display:"flex",justifyContent:item.status==="active"?"flex-end":"flex-start",cursor:"pointer"}}><span style={{width:14,height:14,borderRadius:"50%",background:"white"}}/></button></Form></div></td></tr>)}{filtered.length===0&&<tr><td colSpan={4} style={{...cell,padding:24}}>No matching connection type found.</td></tr>}</tbody></table></div>
 </section>
 {modal&&<div role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setModal(false)}} style={modalBackdrop}><section role="dialog" aria-modal="true" aria-labelledby="connection-modal-title" style={{...modalPanel,width:"min(460px,100%)"}}><header style={modalHeader}><h2 id="connection-modal-title" style={{margin:0,fontSize:15,color:"#233e58"}}>{editing?"Edit Connection Type":"Add Connection Type"}</h2><button type="button" onClick={()=>setModal(false)} style={modalClose}>×</button></header><Form method="post" key={editing?.id||"new"} style={{padding:20,display:"grid",gap:12}}>{editing&&<><input type="hidden" name="intent" value="update"/><input type="hidden" name="id" value={editing.id}/><input type="hidden" name="code" value={editing.code||""}/><input type="hidden" name="status" value={editing.status}/></>}<label style={{display:"grid",gap:6,fontWeight:600}}>Connection Type *<input name="name" required maxLength={120} defaultValue={editing?.name||""} style={input}/></label><label style={{display:"grid",gap:6,fontWeight:600}}>Details<textarea name="description" rows={2} maxLength={500} defaultValue={editing?.description||""} style={input}/></label><footer style={{display:"flex",justifyContent:"flex-end",gap:8}}><button type="button" onClick={()=>setModal(false)} style={pageButton}>Cancel</button><button type="submit" style={{...button,background:"#233e58"}}>✓ Save</button></footer></Form></section></div>}
 </main>;
}

function SimpleConfigTable({type,items,parents}:{type:string;items:any[];parents:any[]}){
 const meta:Record<string,{title:string,sub:string,field:string,add:string}>={"zone":{title:"Zone",sub:"Configure Service Zone",field:"Zone Name",add:"Add Zone"},"sub-zone":{title:"Sub Zone",sub:"Configure Sub Zone under Zone",field:"Sub Zone Name",add:"Add Sub Zone"},"client-type":{title:"Client Type",sub:"Configure Client Type",field:"Client Type",add:"Client Type"},"connection-type":{title:"Connection Type",sub:"Configure Connection Type",field:"Connection Type",add:"Connection Type"}};
 const m=meta[type];const [search,setSearch]=useState("");const [editing,setEditing]=useState<any|null>(null);const [modal,setModal]=useState(false);
 const filtered=items.filter((x:any)=>[x.name,x.description||"",x.parent_name||""].some(v=>String(v).toLowerCase().includes(search.toLowerCase())));
 const cell={padding:"12px 14px",textAlign:"center" as const,borderBottom:"1px solid #e5e7eb"};
 const open=(item:any|null)=>{setEditing(item);setModal(true)};
 return <main style={{background:"#f4f6f9",padding:24,fontSize:12,color:"#374151",borderRadius:8}}>
 <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:12,marginBottom:16}}><div style={{display:"flex",alignItems:"center",gap:10}}><h1 style={{fontSize:20,margin:0}}>{m.title}</h1><span style={{color:"#9ca3af"}}>{m.sub}</span></div><span>Configuration &gt; {m.title}</span></header>
 <div style={{background:"#fff",border:"1px solid #e5e7eb",padding:12,display:"flex",justifyContent:"flex-end",borderRadius:"6px 6px 0 0"}}><button type="button" onClick={()=>open(null)} style={{...button,background:"#233e58"}}>＋ {m.add}</button></div>
 <section style={{background:"#fff",padding:20,border:"1px solid #e5e7eb",borderTop:0,borderRadius:"0 0 6px 6px"}}><div style={{display:"flex",justifyContent:"flex-end",alignItems:"center",gap:8,marginBottom:16}}><label htmlFor="simple-config-search">SEARCH:</label><UnifiedSearchBar id="simple-config-search" value={search} onQuery={value => setSearch(value)} /></div><div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:620,borderCollapse:"collapse"}}><thead style={{background:"#233e58",color:"white"}}><tr>{["Serial",...(type==="sub-zone"?["Zone"]:[]),...(type==="client-type"?["Featured Image"]:[]),m.field,"Details","Action"].map(h=><th key={h} style={cell}>{h}</th>)}</tr></thead><tbody>{filtered.map((item:any,i:number)=><tr key={item.id}><td style={cell}>{i+1}</td>{type==="sub-zone"&&<td style={cell}>{item.parent_name||"—"}</td>}{type==="client-type"&&<td style={cell}><span style={{fontSize:22,color:"#233e58"}}>{String(item.name||"").toLowerCase().includes("corporate")?"▥":"⌂"}</span></td>}<td style={{...cell,fontWeight:600}}>{item.name}</td><td style={cell}>{item.description||"—"}</td><td style={cell}><div style={{display:"flex",justifyContent:"center",alignItems:"center",gap:12}}><button type="button" aria-label={"Edit "+item.name} onClick={()=>open(item)} style={{border:0,background:"transparent",color:"#059669",fontSize:18,cursor:"pointer"}}>✎</button><Form method="post"><input type="hidden" name="intent" value="update"/><input type="hidden" name="id" value={item.id}/><input type="hidden" name="name" value={item.name}/><input type="hidden" name="code" value={item.code||""}/><input type="hidden" name="description" value={item.description||""}/><input type="hidden" name="status" value={item.status==="active"?"inactive":"active"}/>{type==="sub-zone"&&<input type="hidden" name="parent_id" value={item.parent_id||""}/>}<button type="submit" aria-label={"Toggle "+item.name} style={{width:36,height:20,border:0,borderRadius:20,padding:3,background:item.status==="active"?"#1e40af":"#cbd5e1",display:"flex",justifyContent:item.status==="active"?"flex-end":"flex-start",cursor:"pointer"}}><span style={{width:14,height:14,background:"white",borderRadius:"50%"}}/></button></Form></div></td></tr>)}{!filtered.length&&<tr><td colSpan={type==="sub-zone"||type==="client-type"?5:4} style={{...cell,padding:24}}>No matching records found.</td></tr>}</tbody></table></div></section>
 {modal&&<div role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setModal(false)}} style={modalBackdrop}><section role="dialog" aria-modal="true" aria-labelledby="simple-config-title" style={{...modalPanel,width:"min(460px,100%)"}}><header style={modalHeader}><h2 id="simple-config-title" style={{margin:0,fontSize:15,color:"#233e58"}}>{editing?"Edit ":"Add "}{m.title}</h2><button type="button" onClick={()=>setModal(false)} style={modalClose}>×</button></header><Form method="post" key={editing?.id||"new"} style={{padding:20,display:"grid",gap:12}}>{editing&&<><input type="hidden" name="intent" value="update"/><input type="hidden" name="id" value={editing.id}/><input type="hidden" name="code" value={editing.code||""}/><input type="hidden" name="status" value={editing.status}/></>}{type==="sub-zone"&&<label style={{display:"grid",gap:6,fontWeight:600}}>Select Zone *<select name="parent_id" required defaultValue={editing?.parent_id||""} style={input}><option value="">Select Zone</option>{parents.map((p:any)=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}{type==="client-type"&&<label style={{display:"grid",gap:6,fontWeight:600}}>Icon Type<select defaultValue={String(editing?.name||"").toLowerCase().includes("corporate")?"corporate":"home"} style={input}><option value="home">Home Icon</option><option value="corporate">Corporate Building Icon</option></select></label>}<label style={{display:"grid",gap:6,fontWeight:600}}>{m.field} *<input name="name" required maxLength={120} defaultValue={editing?.name||""} style={input}/></label><label style={{display:"grid",gap:6,fontWeight:600}}>Details<textarea name="description" rows={2} maxLength={500} defaultValue={editing?.description||""} style={input}/></label><footer style={{display:"flex",justifyContent:"flex-end",gap:8}}><button type="button" onClick={()=>setModal(false)} style={pageButton}>Cancel</button><button type="submit" style={{...button,background:"#233e58"}}>✓ Save</button></footer></Form></section></div>}
 </main>;
}

function BillingStatusConfiguration({items}:{items:any[]}){
 const {t}=useUiLanguage();
 const [editing,setEditing]=useState<any|null>(null);
 const [search,setSearch]=useState("");
 const [limit,setLimit]=useState(10);
 const filtered=items.filter((item:any)=>[item.name,item.description||""].some(v=>String(v).toLowerCase().includes(search.toLowerCase())));
 const visible=filtered.slice(0,limit);
 return <main style={{maxWidth:1100,fontSize:13}}>
  <div style={{marginBottom:18}}><div style={{fontSize:11,color:"#718096"}}>{t("JupiterBD ERP / Configuration")}</div><h1 style={{fontSize:22,margin:"5px 0"}}>{t("Billing Status")}</h1><p style={{color:"#64748b",margin:0}}>{t("Manage display labels for the five built-in billing statuses.")}</p></div>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:16}}>
   <div style={{display:"flex",justifyContent:"space-between",gap:12,marginBottom:16,flexWrap:"wrap"}}><label>SHOW <select value={limit} onChange={e=>setLimit(Number(e.target.value))}><option value={10}>10</option><option value={25}>25</option><option value={50}>50</option></select> ENTRIES</label><label>SEARCH: <UnifiedSearchBar value={search} onQuery={value => setSearch(value)} /></label></div>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:480}}>
    <thead style={{background:"#233e58",color:"#fff"}}><tr>{["Serial","Customer Billing Status","Details","Action"].map(x=><th key={x} style={th}>{t(x)}</th>)}</tr></thead>
    <tbody>{visible.map((item,index)=><tr key={item.code}><td style={td}>{index+1}</td><td style={td}><strong>{item.name}</strong></td><td style={td}>{item.description||"—"}</td><td style={td}><div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:12}}><button type="button" onClick={()=>setEditing(item)} style={{border:0,background:"none",color:"#059669",cursor:"pointer",fontSize:18}}>✎</button><Form method="post"><input type="hidden" name="intent" value="update"/><input type="hidden" name="code" value={item.code}/><input type="hidden" name="name" value={item.name}/><input type="hidden" name="description" value={item.description||""}/><input type="hidden" name="status" value={item.status==="inactive"?"active":"inactive"}/><button type="submit" title={item.status==="inactive"?"Inactive":"Active"} style={{width:38,height:20,border:0,borderRadius:20,padding:3,background:item.status==="inactive"?"#cbd5e1":"#1e40af",display:"flex",alignItems:"center",justifyContent:item.status==="inactive"?"flex-start":"flex-end",cursor:"pointer"}}><span style={{width:14,height:14,background:"#fff",borderRadius:"50%"}}/></button></Form></div></td></tr>)}</tbody>
   </table></div><footer style={{display:"flex",justifyContent:"space-between",marginTop:16}}><span>Showing {visible.length?1:0} to {visible.length} of {filtered.length} entries</span><span>Previous　1　Next</span></footer>
   <p style={{fontSize:12,color:"#64748b",marginBottom:0}}>{t("Status codes are fixed to protect existing customer and billing records.")}</p>
  </section>
  {editing&&<div role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)setEditing(null);}} style={modalBackdrop}>
   <section role="dialog" aria-modal="true" aria-labelledby="billing-status-edit-title" style={{...modalPanel,width:"min(520px,100%)"}}>
    <header style={modalHeader}><h2 id="billing-status-edit-title" style={{fontSize:16,margin:0}}>{t("Edit Customer Billing Status")}</h2><button type="button" onClick={()=>setEditing(null)} style={modalClose} aria-label={t("Close")}>×</button></header>
    <Form method="post" key={editing.code} style={{padding:18,display:"grid",gap:14}}>
     <input type="hidden" name="intent" value="update"/><input type="hidden" name="code" value={editing.code}/><input type="hidden" name="status" value={editing.status||"active"}/>
     <label style={fieldLabel}>Customer Billing Status *<input name="name" defaultValue={editing.name} required maxLength={120} style={fieldInput}/></label>
     <label style={fieldLabel}>Details *<textarea name="description" defaultValue={editing.description||""} maxLength={500} required rows={3} style={fieldInput}/></label>
     <div style={{fontSize:12,color:"#64748b"}}>{t("Internal status code remains unchanged.")}</div>
     <footer style={{display:"flex",justifyContent:"flex-end",gap:10}}><button type="button" onClick={()=>setEditing(null)} style={pageButton}>{t("Cancel")}</button><button type="submit" style={button}>Update</button></footer>
    </Form>
   </section>
  </div>}
 </main>;
}

export default function ConfigurationPage(){
  const { t } = useUiLanguage();
 const {type,category,items,parents,routers,profiles,clientTypes,vasServices}=useLoaderData<typeof loader>();
 const hasParent=type==="sub-zone"||type==="box";
 const isPackage=type==="package";
 const parentLabel=type==="sub-zone"?t("Parent Zone"):t("Parent Sub Zone");
 if(["zone","sub-zone","client-type","connection-type"].includes(type)) return <SimpleConfigTable type={type} items={items} parents={parents}/>;
 if(type==="protocol-type") return <ProtocolTypeConfiguration items={items}/>;
 if(type==="connection-type") return <ConnectionTypeConfiguration items={items}/>;
 if(type==="box") return <BoxConfiguration items={items} parents={parents}/>;
 if(type==="billing-status")return <BillingStatusConfiguration items={items}/>;
 if(isPackage)return <PackageConfiguration items={items as PackageRecord[]} routers={routers} profiles={profiles} clientTypes={clientTypes} vasServices={vasServices}/>;
 return <div style={{maxWidth:1100,fontSize:13}}>
  <div style={{marginBottom:14}}><div style={{fontSize:11,color:"#718096"}}>{t("JupiterBD ERP / Configuration")}</div><h1 style={{fontSize:20,margin:"5px 0"}}>{t(category.title)}</h1><p style={{fontSize:12,color:"#64748b",margin:"0 0 12px"}}>{t(category.description)}</p></div>
  {(type==="zone"||type==="sub-zone"||type==="box")&&<div style={{background:"#eff6ff",border:"1px solid #bfdbfe",borderRadius:10,padding:13,marginBottom:16,color:"#1e40af",fontWeight:600}}>{t("Location hierarchy: Zone → Sub Zone → Box")}</div>}
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:10,padding:14,marginBottom:14}}>
   <h2 style={{fontSize:14,margin:"0 0 10px"}}>{t("Add")} {category.title}</h2>
   <Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(160px,1fr))",gap:8}}>
    <input name="name" required maxLength={120} placeholder={t("Name")} style={input}/>
    {isPackage?<><input name="speed_mbps" type="number" min="1" max="100000" required placeholder={t("Speed (Mbps)")} style={input}/><input name="price" type="number" min="0" step="0.01" required placeholder={t("Monthly price (BDT)")} style={input}/><input name="duration_days" type="number" min="1" max="3650" defaultValue="30" required placeholder={t("Duration (days)")} style={input}/><PackageMikrotikProfileFields routers={routers} profiles={profiles}/></>:<input name="code" maxLength={60} placeholder={t("Code (optional)")} style={input}/>}
    {hasParent&&<select name="parent_id" required defaultValue="" style={input}><option value="">{t("Select")} {parentLabel}</option>{parents.map((p:any)=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}
    <input name="description" maxLength={500} placeholder={t("Description (optional)")} style={input}/>
    <select name="status" style={input}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option></select>
    <button style={button}>{t("Save")}</button>
   </Form>
  </section>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:10,padding:14}}>
   <h2 style={{fontSize:14,margin:"0 0 10px"}}>Records ({items.length})</h2>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:760}}><thead><tr>{(isPackage?["Name","Speed","Price (BDT)","Duration","Description","Status","Actions"]:["Name","Parent","Code","Description","Status","Actions"]).map(x=><th key={x} style={th}>{t(x)}</th>)}</tr></thead><tbody>
    {items.map((item:any)=><tr key={item.id||item.operational_id}>
     {isPackage?<><td style={td}><strong>{item.name}</strong></td><td style={td}>{item.speed_mbps} Mbps</td><td style={td}>৳{item.price}</td><td style={td}>{item.duration_days} days</td><td style={td}>{item.description||"—"}</td><td style={td}>{item.status}</td></>:<><td style={td}><strong>{item.name}</strong></td><td style={td}>{item.parent_name||"—"}</td><td style={td}>{item.code||"—"}</td><td style={td}>{item.description||"—"}</td><td style={td}>{item.status}</td></>}
     <td style={td}>{type==="billing-status"?<Form method="post" style={{display:"flex",gap:6,flexWrap:"wrap"}}><input type="hidden" name="intent" value="update"/><input type="hidden" name="code" value={item.code}/><input name="name" defaultValue={item.name} required maxLength={120} aria-label={t("Display label")} style={{...input,width:140}}/><input name="description" defaultValue={item.description||""} maxLength={500} aria-label={t("Description")} style={{...input,width:180}}/><button style={button}>{t("Save")}</button></Form>:<><Form method="post" style={{display:"inline-flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>
      <input type="hidden" name="intent" value="update"/><input type="hidden" name="id" value={isPackage?item.operational_id:item.id}/>
      <input name="name" defaultValue={item.name} required aria-label={t("Edit name")} style={{...input,width:125}}/>
      {isPackage?<><input name="speed_mbps" type="number" min="1" defaultValue={item.speed_mbps} required aria-label={t("Speed Mbps")} style={{...input,width:90}}/><input name="price" type="number" min="0" step="0.01" defaultValue={item.price} required aria-label={t("Price BDT")} style={{...input,width:95}}/><input name="duration_days" type="number" min="1" defaultValue={item.duration_days||30} required aria-label={t("Duration days")} style={{...input,width:85}}/><PackageMikrotikProfileFields routers={routers} profiles={profiles} defaultRouterId={item.mikrotik_router_id||""} defaultProfileName={item.mikrotik_profile_name||""}/></>:<><input name="code" defaultValue={item.code||""} aria-label={t("Edit code")} style={{...input,width:85}}/>{hasParent&&<select name="parent_id" defaultValue={String(item.parent_id||"")} required aria-label={parentLabel} style={{...input,width:145}}>{parents.map((p:any)=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}</>}
      <input name="description" defaultValue={item.description||""} aria-label={t("Edit description")} style={{...input,width:110}}/>
      <select name="status" defaultValue={item.status} style={{...input,width:95}}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option></select>
      <button style={button}>{t("Update")}</button>
     </Form>
     <Form method="post" style={{display:"inline"}}><input type="hidden" name="intent" value="delete"/><input type="hidden" name="id" value={isPackage?item.operational_id:item.id}/><input type="hidden" name="name" value={item.name}/><input type="hidden" name="speed_mbps" value={item.speed_mbps||1}/><input type="hidden" name="price" value={item.price||0}/><input type="hidden" name="duration_days" value={item.duration_days||30}/><button style={danger}>{t("Delete")}</button></Form></>}</td>
    </tr>)}
    {items.length===0&&<tr><td colSpan={7} style={{...td,textAlign:"center",padding:28,color:"#64748b"}}>{t("No records yet. Add the first record above.")}</td></tr>}
   </tbody></table></div>
  </section>
 </div>
}
const input:React.CSSProperties={width:"100%",padding:"7px 9px",border:"1px solid #cbd5e1",borderRadius:6,minWidth:0,fontSize:12.5};
const button:React.CSSProperties={padding:"8px 12px",border:0,borderRadius:7,background:"#941b81",color:"#fff",fontSize:12.5,fontWeight:600,cursor:"pointer"};
const danger:React.CSSProperties={...button,background:"#b91c1c"};
const th:React.CSSProperties={textAlign:"left",padding:"8px 9px",background:"#f1f5f9",fontSize:11.5};
const td:React.CSSProperties={padding:"8px 9px",borderBottom:"1px solid #e2e8f0",fontSize:12,verticalAlign:"top"};
const compactCard:React.CSSProperties={background:"#fff",border:"1px solid #e2e8f0",borderRadius:10,padding:14,marginBottom:14};
const compactLabel:React.CSSProperties={display:"grid",gap:5,fontSize:11,fontWeight:700,color:"#52677c"};

const boxTh:React.CSSProperties={textAlign:"left",padding:"8px 9px",background:"#1e415c",color:"#fff",fontSize:11.5,border:"1px solid #e2e8f0"};
const boxTd:React.CSSProperties={padding:"8px 9px",borderBottom:"1px solid #e2e8f0",fontSize:12,verticalAlign:"middle"};
const editButton:React.CSSProperties={border:0,background:"transparent",color:"#16a34a",fontSize:15,cursor:"pointer"};
const deleteButton:React.CSSProperties={border:0,background:"transparent",color:"#dc2626",fontSize:14,cursor:"pointer"};
const pageButton:React.CSSProperties={padding:"6px 9px",border:"1px solid #cbd5e1",borderRadius:5,background:"#fff",color:"#43536a",fontSize:12,cursor:"pointer"};
const fieldLabel:React.CSSProperties={display:"grid",gap:5,fontSize:11.5,fontWeight:700,color:"#52677c",textTransform:"uppercase"};
const fieldInput:React.CSSProperties={width:"100%",padding:"7px 9px",border:"1px solid #cbd5e1",borderRadius:5,fontSize:12.5,fontWeight:400,color:"#243447",textTransform:"none"};
const modalBackdrop:React.CSSProperties={position:"fixed",inset:0,zIndex:1000,background:"rgba(15,23,42,.45)",display:"flex",justifyContent:"center",alignItems:"center",padding:16};
const modalPanel:React.CSSProperties={width:"min(820px,100%)",maxHeight:"calc(100vh - 32px)",overflowY:"auto",background:"#fff",borderRadius:4,boxShadow:"0 12px 40px rgba(15,23,42,.25)"};
const modalHeader:React.CSSProperties={background:"#1e415c",color:"#fff",padding:"10px 16px",display:"flex",alignItems:"center",justifyContent:"space-between"};
const modalClose:React.CSSProperties={background:"transparent",border:0,color:"#fff",fontSize:22,cursor:"pointer",lineHeight:1};
const clearButton:React.CSSProperties={padding:"8px 14px",border:"1px solid #ef4444",borderRadius:20,background:"#fff",color:"#ef4444",fontSize:12,fontWeight:600,cursor:"pointer"};

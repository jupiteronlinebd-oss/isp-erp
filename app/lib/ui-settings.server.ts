import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "./auth.server";
import {mikrotikMenuItems} from "./ui-navigation";
import {destinations,routeKey as pathKey,label,defaultMenu,defaultUi,capability,type StaffUi} from "./ui-catalog";
import {safeBillReceiveDesign} from "./bill-receive-design";
import {validateUi} from "./ui-contract";
import type {UiConfig,UiNavItem} from "./ui-types";

export type UiEnv=AuthEnv & {BRAND_ASSETS:R2Bucket;BACKUPS:R2Bucket};
type Snapshot={revision:number;config:UiConfig};
type PublishedCache=Pick<KVNamespace,"get"|"put">;
// The existing installation identity is provisioned independently of browser
// requests. Missing or invalid identity disables shared caching, not ERP reads.
export function uiRevisionCacheKey(tenantId:unknown,revision:number):string|null {
 if(typeof tenantId!=="string"||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(tenantId)||!Number.isSafeInteger(revision)||revision<1)return null;
 return "ui:v1:tenant:"+tenantId+":menu:r:"+revision;
}
export async function published(db:D1Database,cache?:PublishedCache):Promise<Snapshot>{
 let top:{revision_id:number|null}|null;
 try{top=await db.prepare("SELECT revision_id FROM erp_ui_publication WHERE singleton=1").first<{revision_id:number|null}>();}
 catch(e){if(!String(e).includes("no such table"))throw e;return {revision:0,config:defaultUi()};}
 const revision=top?.revision_id||0;
 if(!revision)return {revision:0,config:defaultUi()};
 let key:string|null=null,tenantId:string|undefined;
 if(cache){
  try{
   const identity=await db.prepare("SELECT tenant_id FROM nms_connection_tenant WHERE singleton=1").first<{tenant_id:string}>();
   tenantId=identity?.tenant_id;
   key=uiRevisionCacheKey(tenantId,revision);
  }catch{/* Legacy or unavailable installation identity: never use shared cache. */}
 }
 if(cache&&key){
  try{
   const cached=await cache.get<{schemaVersion:number;tenantId:string;revision:number;config:UiConfig}>(key,"json");
   if(cached?.schemaVersion===1&&cached.tenantId===tenantId&&cached.revision===revision){
    validateUi(cached.config);
    return {revision,config:cached.config};
   }
  }catch{/* Unavailable or malformed cache: read the authoritative revision. */}
 }
 const row=await db.prepare("SELECT config_json FROM erp_ui_revisions WHERE id=?").bind(revision).first<{config_json:string}>();
 if(!row)throw new Error("Published revision is missing");
 const config=JSON.parse(row.config_json) as UiConfig;
 // The publication pointer is always read from D1; publishing/restore/reset
 // selects a new immutable key immediately. Old entries expire naturally.
 if(cache&&key){
  try{await cache.put(key,JSON.stringify({schemaVersion:1,tenantId,revision,config}),{expirationTtl:86400});}catch{}
 }
 return {revision,config};
}
export async function requireUi(env:UiEnv,request:Request,permission:string){
 const staff=await getStaffSession(env,request,false,{throwOnError:true}).catch(()=>{
   throw new Response("Session verification temporarily unavailable; retry shortly",{status:503,headers:{"Cache-Control":"private, no-store"}});
 });
 if(!staff||!hasPermission(staff,permission))throw new Response("Permission required",{status:staff?403:401});
 if(request.method!=="GET"&&(!isSameOrigin(request)||request.method!=="POST"))throw new Response("Invalid request",{status:403});
 return staff;
}
export async function staffProjection(db:D1Database,staff:StaffSession,{revision,config}:Snapshot,permissionFor?:(path:string,method:string)=>string|null):Promise<StaffUi>{
 const entries=revision?(await db.prepare("SELECT p.permission_key FROM erp_ui_capabilities c JOIN permissions p ON p.id=c.permission_id").all<{permission_key:string}>()).results:[];
 const managed=new Set(entries.map(r=>r.permission_key));
 const allowed=(kind:string,key:string)=>!managed.has(capability(kind,key))||hasPermission(staff,capability(kind,key));
 const mayVisit=(key:string|null)=>{
   if(!key)return false;
   const path=destinations[key]?.path;
   if(!path)return false;
   if(staff.role==="admin"||staff.role==="super_admin")return true;
   // This page's loader authorizes any permitted graph category; the Worker
   // intentionally has no single permission for it.
   if(path==="/network/traffic-graphs")return ["mikrotik","olt","switch"].some(type=>hasPermission(staff,"network."+type+".view"));
   const p=permissionFor?.(path,"GET");
   return p?hasPermission(staff,p):path==="/my-profile"||path==="/customers/requests"&&hasPermission(staff,"customers.view");
 };
 const menu=(items:UiNavItem[]):UiNavItem[]=>items.filter(n=>n.visible&&allowed("menu",n.key)).flatMap(n=>{const children=menu(n.children),routeKey=mayVisit(n.routeKey)?n.routeKey:null;return routeKey||children.length?[{...n,routeKey,children}]:[];});
 // Older published layouts stored the MikroTik manager as a leaf. Keep published labels,
 // explicit hidden links and capability checks when exposing its former workspace tabs.
 const configuredPaths=new Set<string>();
 function collectPaths(items:UiNavItem[]){
   for(const n of items){if(n.routeKey){const path=destinations[n.routeKey]?.path;if(path)configuredPaths.add(path.split("#")[0]);}collectPaths(n.children);}
 }
 collectPaths(config.navigation.items);
 let expanded=false;
 function legacyRouterMenu(items:UiNavItem[]):UiNavItem[]{
   return items.map(n=>{
     if(n.children.length)return {...n,children:legacyRouterMenu(n.children)};
     if(expanded||!n.visible||n.routeKey!==pathKey("/modules/mikrotik")||!allowed("menu",n.key)||!mayVisit(n.routeKey))return n;
     const children=mikrotikMenuItems.filter(link=>!configuredPaths.has(link.to)).map(link=>({
       key:n.key+"."+mikrotikMenuItems.indexOf(link),label:label(link.label),icon:"network",routeKey:pathKey(link.to),visible:true,children:[]
     }));
     expanded=true;return children.length?{...n,children}:n;
   });
 }
 const navigation={...config.navigation,items:menu(legacyRouterMenu(config.navigation.items))};
 return {revision,billReceiveDesign:safeBillReceiveDesign(config.billReceiveDesign),customNav:config.navigation.items.length>0,branding:config.branding,theme:config.theme,navigation,actions:config.actions.filter(a=>a.visible&&allowed("action",a.key)&&mayVisit(a.commandKey)),
 widgets:config.widgets.map(w=>({...w,visible:w.visible&&allowed("widget",w.key)&&(w.renderer!=="shortcut"||mayVisit(w.sourceKey))})),tables:config.tables.map(t=>({...t,columns:t.columns.filter(c=>allowed("column",t.key+"."+c.key))})),
 helpLocations:config.helpLocations,appearanceOverrides:config.appearanceOverrides};
}
export async function requirePrint(db:D1Database,actor:StaffSession,kind:"receipt"|"invoice"){
 if(actor.role==="admin"||actor.role==="super_admin")return;
 let rule;try{rule=await db.prepare("SELECT 1 FROM erp_ui_capabilities WHERE resource_kind='document' AND resource_key=? AND verb='print'").bind(kind).first();}catch(e){if(!String(e).includes("no such table: erp_ui_capabilities"))throw e;}
 if(rule&&!hasPermission(actor,capability("document",kind,"print")))throw new Response("Print permission required",{status:403});
}
export async function configuration(db:D1Database){
 const snapshot=await published(db);
 if(snapshot.revision)return snapshot;
 const initial=await db.prepare("SELECT value FROM settings WHERE key='billing.invoice_brand.v1'").first<{value:string}>();
 if(initial){const saved=JSON.parse(initial.value);snapshot.config.branding.address=saved.address||"";for(const d of snapshot.config.documents){d.showAddress=!!saved.showAddress;d.showLogo=!!saved.showLogo;}}
 return snapshot;
}
export async function editPage(env:UiEnv,staff:StaffSession){
 const [state,draft,history]=await Promise.all([configuration(env.DB),
 env.DB.prepare("SELECT config_json,base_revision,version FROM erp_ui_drafts WHERE actor_id=?").bind(staff.staffId).first<{config_json:string;base_revision:number|null;version:number}>(),
 env.DB.prepare("SELECT r.id,r.operation,r.created_at,s.name FROM erp_ui_revisions r LEFT JOIN staff s ON s.id=r.actor_id ORDER BY r.id DESC LIMIT 60").all<{id:number;operation:string;created_at:string;name:string}>()]);
 return {config:draft?JSON.parse(draft.config_json) as UiConfig:state.config,base:draft?draft.base_revision:state.revision||null,version:draft?.version||0,
 revision:state.revision,history:history.results,permissions:staff.permissions,role:staff.role};
}
// Reuse immutable publication history; a layout reset never changes branding,
// forms, permissions, invoices, credentials or data-bearing menu identities.
export function replaceMenuAndCards(current:UiConfig,desired:UiConfig):UiConfig {
 const items=structuredClone(desired.navigation.items.length?desired.navigation.items:
   current.navigation.items.length?defaultMenu():[]);
 const seen=new Set<string>();
 const collect=(nodes:UiNavItem[])=>{for(const n of nodes){seen.add(n.key);collect(n.children);}};
 collect(items);
 // The existing SQL guards require linked and business menu IDs to survive.
 // Keep all absent identities hidden instead of removing or remapping them.
 const retain=(nodes:UiNavItem[])=>{for(const n of nodes){
   if(!seen.has(n.key)){items.push({...structuredClone(n),visible:false,children:[]});seen.add(n.key);}
   retain(n.children);
 }};
 retain(current.navigation.items);
 return {...current,navigation:{...desired.navigation,items},widgets:structuredClone(desired.widgets)};
}
export async function persist(env:UiEnv,request:Request){
 const staff=await requireUi(env,request,"ui.customize");
 const type=request.headers.get("content-type")||"";if(!type.startsWith("application/json"))throw new Response("JSON required",{status:415});
 if(Number(request.headers.get("content-length")||0)>830000)throw new Response("Settings too large",{status:413});
 const raw=await request.text();if(raw.length>830000)throw new Response("Settings too large",{status:413});
 const body=JSON.parse(raw); const {op,base,version}=body;
 if(!["draft","publish","import","reset","restore","layout-reset","layout-undo"].includes(op)||!(base===null||Number.isSafeInteger(base))||!Number.isSafeInteger(version)||version<0)throw Error("Invalid settings request");
 const db=env.DB;
 if(op!=="draft"&&!hasPermission(staff,"ui.publish")||(op==="reset"||op==="layout-reset")&&!hasPermission(staff,"ui.reset")||op==="import"&&!hasPermission(staff,"ui.settings.import"))throw new Response("Permission required",{status:403});
 const storedOperation=op==="layout-reset"?"reset":op==="layout-undo"?"restore":op;
 let config:UiConfig;
 if(op==="layout-reset"||op==="layout-undo"){
  // Use the immutable requested base, not whichever revision happens to be
  // current now. The existing DB trigger rejects stale concurrent publications.
  const snapshot=base===null?null:await db.prepare("SELECT parent_id,config_json FROM erp_ui_revisions WHERE id=?").bind(base).first<{parent_id:number|null;config_json:string}>();
  if(base!==null&&!snapshot)throw Error("Layout revision not found");
  const current=snapshot?JSON.parse(snapshot.config_json) as UiConfig:defaultUi();
  if(op==="layout-undo"&&!snapshot)throw Error("No previous layout revision");
  let desired=defaultUi();
  if(op==="layout-undo"&&snapshot?.parent_id!=null){
   const previous=await db.prepare("SELECT config_json FROM erp_ui_revisions WHERE id=?").bind(snapshot.parent_id).first<{config_json:string}>();
   if(!previous)throw Error("Previous layout revision not found");
   desired=JSON.parse(previous.config_json) as UiConfig;
  }
  config=replaceMenuAndCards(current,desired);
 }
 else if(op==="restore"){const old=await db.prepare("SELECT config_json FROM erp_ui_revisions WHERE id=?").bind(Number(body.restore)).first<{config_json:string}>();if(!old)throw Error("Revision not found");config=JSON.parse(old.config_json);}
 else if(op==="reset"){
  const current=(await published(db)).config;config=defaultUi();
  const linked=await db.prepare("SELECT DISTINCT entity,field_key FROM erp_ui_field_values UNION SELECT entity,field_key FROM erp_ui_record_links WHERE kind='option'").all<{entity:string;field_key:string}>();
  const keys=new Set(linked.results.map(v=>v.entity+"."+v.field_key));
  config.forms=current.forms.map(f=>({...f,sections:f.sections.map(s=>({...s,fields:s.fields.filter(v=>keys.has(f.entity+"."+v.key)).map(v=>({...v,visible:false,required:false}))})).filter(s=>s.fields.length)})).filter(f=>f.sections.length);
  const links=await db.prepare("SELECT DISTINCT resource_key FROM erp_ui_record_links WHERE kind='menu'").all<{resource_key:string}>();
  const ids=new Set(links.results.map(v=>v.resource_key));const types=await db.prepare("SELECT EXISTS(SELECT 1 FROM customers) customers,EXISTS(SELECT 1 FROM invoices) invoices,EXISTS(SELECT 1 FROM payments) payments").first<{customers:number;invoices:number;payments:number}>();function protect(items:UiNavItem[]){for(const n of items){if(n.routeKey&&(types?.customers&&["customers","customers-new"].includes(n.routeKey)||types?.invoices&&["billing","billing-list"].includes(n.routeKey)||types?.payments&&n.routeKey==="billing-collections"))ids.add(n.key);protect(n.children);}}protect(current.navigation.items);function keep(items:UiNavItem[]):UiNavItem[]{return items.flatMap(n=>{const children=keep(n.children);return ids.has(n.key)||children.length?[{...n,visible:false,children}]:[];});}
  if(ids.size){const inherited=defaultMenu();const baseKeys=new Set<string>();function collect(items:UiNavItem[]){for(const n of items){baseKeys.add(n.key);collect(n.children);}}collect(inherited);config.navigation.items=[...inherited,...keep(current.navigation.items).filter(n=>!baseKeys.has(n.key))];}
 }else{validateUi(body.config);config=body.config;}
 validateUi(config);
 const json=JSON.stringify(config);
 if(new TextEncoder().encode(json).length>800000)throw new Response("Settings too large",{status:413});
 const assets=[["logo",config.branding.logoAsset],["logo",config.branding.loginLogoAsset??null],["favicon",config.branding.faviconAsset],["banner",config.branding.bannerAsset],...config.documents.map(d=>["signature",d.signatureAsset])].filter(([,id])=>id);
 if(assets.length){const matches=await db.batch(assets.map(([purpose,id])=>db.prepare("SELECT 1 FROM erp_ui_assets WHERE asset_id=? AND purpose=?").bind(id,purpose)));if(matches.some(r=>!r.results.length))throw Error("Asset missing or wrong image purpose");}
 if(op==="draft"){
 const result=await db.prepare(`INSERT INTO erp_ui_drafts(actor_id,base_revision,config_json,version) SELECT ?,?,?,1 WHERE ?=0 OR EXISTS(SELECT 1 FROM erp_ui_drafts WHERE actor_id=? AND version=?)
 ON CONFLICT(actor_id) DO UPDATE SET base_revision=excluded.base_revision,config_json=excluded.config_json,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE version=?`)
 .bind(staff.staffId,base,json,version,staff.staffId,version,version).run();
 if(!result.meta.changes)throw new Response("Draft changed; reload",{status:409});
 return {version:version+1,revision:base};}
 const id=String(body.requestId||"");if(!/^[a-f0-9-]{36}$/i.test(id))throw Error("Invalid publication ID");
 const replay=await db.prepare("SELECT id,parent_id,operation,actor_id,config_json FROM erp_ui_revisions WHERE request_id=?").bind(id).first<any>();
 if(replay){if(replay.actor_id!==staff.staffId||replay.parent_id!==base||replay.operation!==storedOperation||replay.config_json!==json)throw new Response("Request ID conflict",{status:409});return {revision:replay.id,version:0};}
 const statements:D1PreparedStatement[]=[];
 for(const form of config.forms)for(const section of form.sections)for(const f of section.fields)if(f.source==="custom"){
 statements.push(db.prepare("INSERT INTO erp_ui_field_keys(entity,field_key,value_type) VALUES(?,?,?) ON CONFLICT(entity,field_key) DO UPDATE SET value_type=excluded.value_type WHERE value_type<>excluded.value_type").bind(form.entity,f.key,f.type));}
 statements.push(db.prepare("INSERT INTO erp_ui_revisions(parent_id,request_id,operation,actor_id,config_json) VALUES(?,?,?,?,?) RETURNING id").bind(base,id,storedOperation,staff.staffId,json));
 const at=statements.length-1;
 if(config.branding.loginLogoAsset)statements.push(db.prepare("INSERT OR IGNORE INTO erp_ui_asset_refs(revision_id,asset_id) SELECT id,? FROM erp_ui_revisions WHERE request_id=?").bind(config.branding.loginLogoAsset,id));
 statements.push(db.prepare("DELETE FROM erp_ui_drafts WHERE actor_id=? AND version=?").bind(staff.staffId,version));
 const result=await db.batch(statements);
 return {revision:Number((result[at].results[0] as {id:number}).id),version:0};
}


import { type StaffSession, hasPermission, isSameOrigin } from "./auth.server";
import { paymentPortalTenant, type PaymentPolicyEnv } from "./payment-tenant-policy.server";
import { configuration } from "./ui-settings.server";
import { VERIFIED_CUSTOMER_ONU_SQL } from "./verified-customer-onu.server";
import { loadClientNetworkObservations } from "./online-client-monitoring.server";
import { mapVerifiedFttx, diagnoseFttx, observationStatus, resolveNetworkBrand, type FttxNode, type FttxLink, type NetworkScope } from "./fttx-network-model";
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const can=(s:StaffSession,p:string)=>admin(s)||hasPermission(s,p);
const id=(s:string|null)=>s&&/^\d+$/.test(s)&&Number.isSafeInteger(Number(s))&&Number(s)>0?Number(s):null;
const ts=(s:unknown)=>{if(typeof s!=="string"||!s)return undefined;const v=s.replace(" ","T");const n=Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(v)?v:v+"Z");return Number.isFinite(n)?n:undefined;};
const num=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)?v:undefined;
const mac=(v:unknown)=>{if(typeof v!=="string")return null;const s=v.replace(/[:-]/g,"").toUpperCase();return /^[0-9A-F]{12}$/.test(s)&&s!=="000000000000"&&!(parseInt(s.slice(0,2),16)&1)?s:null;};

// IEEE MA-L/MA-M/MA-S registered organization aliases. These are name
// normalizations, NOT invented MAC assignments. The scoped registry remains
// authoritative; longest registered prefix wins. No external MAC lookup.
const vendorAliases: readonly [string, RegExp][] = [
 ["TP-Link", /\btp[\s-]?link\b/i], ["Tenda", /\btenda\b/i],
 ["Xiaomi", /\bxiaomi\b/i], ["Huawei", /\bhuawei\b/i],
 ["ZTE", /\bzte\b/i], ["VSOL", /\bv[\s-]?sol(?:ution)?\b/i],
 ["C-Data", /\bc[\s-]?data\b/i], ["Netis", /\bnetis\b/i],
 ["Mercusys", /\bmercusys\b/i], ["D-Link", /\bd[\s-]?link\b/i],
 ["Asus", /\basus(?:tek)?\b/i], ["MikroTik", /\bmikrotik(?:ls)?\b/i],
 ["Totolink", /\btotolink\b/i], ["Ruijie", /\bruijie\b|\breyee\b/i],
];
export function normalizeRegisteredVendor(organization:string|null|undefined):string|null {
 if(!organization?.trim()||/^IEEE Registration Authority$/i.test(organization.trim()))return null;
 return vendorAliases.find(([,pattern])=>pattern.test(organization))?.[0]??organization.trim();
}
type RouterEvidence={arpMac?:string;dhcpMac?:string;dhcpHostname?:string;model?:string;observedAt?:number;arpObservedAt?:number};
async function readRouterEvidence(db:D1Database,scope:NetworkScope,customerId:number,callerId:unknown,remoteIp:string|null|undefined,now:number):Promise<RouterEvidence>{
 const m=mac(callerId);if(!m||!remoteIp)return {};
 // Canonical authenticated router-agent discovery and customer inventory.
 // Never match a MAC across routers or use manually entered inventory as live evidence.
 const args=[customerId,scope.branchId,scope.popId,m,remoteIp];
 const [arp,dhcp]=await Promise.all([
 db.prepare(`SELECT a.mac_address,a.last_seen_at FROM customers c LEFT JOIN packages p ON p.id=c.package_id
 JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AND r.is_active=1
 JOIN network_discovery_candidates a ON a.router_id=r.id
 WHERE c.id=? AND r.branch_id=? AND r.pop_id=? AND c.archived_at IS NULL
 AND a.source='arp' AND a.ignored_at IS NULL AND replace(replace(upper(trim(a.mac_address)),':',''),'-','')=? AND a.management_ip=?
 ORDER BY a.last_seen_at DESC LIMIT 2`).bind(...args).all<{mac_address:string;last_seen_at:string}>(),
 db.prepare(`SELECT d.mac_address,d.hostname,d.last_seen_at FROM customers c LEFT JOIN packages p ON p.id=c.package_id
 JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AND r.is_active=1
 JOIN customer_network_devices d ON d.customer_id=c.id AND d.router_id=r.id
 WHERE c.id=? AND r.branch_id=? AND r.pop_id=? AND c.archived_at IS NULL
 AND d.connection_source='dhcp' AND d.status='online' AND replace(replace(upper(trim(d.mac_address)),':',''),'-','')=? AND d.ip_address=? LIMIT 2`).bind(...args).all<{mac_address:string;hostname:string|null;last_seen_at:string}>()
 ]);
 const fresh=(v:number|undefined)=>v!==undefined&&v<=now&&now-v<=300000;
 const a=arp.results.length===1?arp.results[0]:null,d=dhcp.results.length===1?dhcp.results[0]:null;
 const at=ts(a?.last_seen_at),dt=ts(d?.last_seen_at);
 return {arpMac:a&&fresh(at)?a.mac_address:undefined,arpObservedAt:fresh(at)?at:undefined,
 dhcpMac:d&&fresh(dt)?d.mac_address:undefined,dhcpHostname:d&&fresh(dt)?d.hostname??undefined:undefined,
 observedAt:fresh(dt)&&fresh(at)?Math.min(dt!,at!):undefined};
}
export type SharingEvidence={observedAt:number;subscriberVerified:boolean;natPattern?:boolean;ttlPattern?:boolean;distinctDownstreamMacs?:number};
export function assessSharingEvidence(evidence:SharingEvidence|undefined,now:number){
 const signals:("nat"|"ttl"|"traffic")[]=[];
 if(!evidence||!evidence.subscriberVerified||!Number.isFinite(evidence.observedAt)||evidence.observedAt>now||now-evidence.observedAt>300000)
 return {state:"unknown" as const,signals,advisory:true as const};
 if(evidence.natPattern===true)signals.push("nat");
 if(evidence.ttlPattern===true)signals.push("ttl");
 if(Number.isSafeInteger(evidence.distinctDownstreamMacs)&&Number(evidence.distinctDownstreamMacs)>1)signals.push("traffic");
 // A single indicator is not enough; normal household NAT and Wi-Fi can
 // produce these signals. Never infer policy violations or block a user.
 return {state:signals.length>=2?"suspected" as const:"inconclusive" as const,signals,advisory:true as const};
}

export async function resolveRouterIdentity(db:D1Database,scope:NetworkScope,callerId:unknown,evidence?:{arpMac?:string;dhcpMac?:string;dhcpHostname?:string;model?:string;observedAt?:number},now=Date.now()){
 const m=mac(callerId);
 const fresh=typeof evidence?.observedAt==="number"&&evidence.observedAt<=now&&now-evidence.observedAt<=300000;
 const corroborated=!!m&&fresh&&mac(evidence?.arpMac)===m&&mac(evidence?.dhcpMac)===m;
 const vendor=m&&!(parseInt(m.slice(0,2),16)&2)?await db.prepare("SELECT vendor FROM network_router_oui WHERE tenant_id=? AND branch_id=? AND prefix IN (?,?,?) ORDER BY length(prefix) DESC LIMIT 1").bind(scope.tenantId,scope.branchId,m.slice(0,6),m.slice(0,7),m.slice(0,9)).first<{vendor:string}>():null;
 return {router_mac:m?m.match(/../g)!.join(":"):null,router_brand:normalizeRegisteredVendor(vendor?.vendor)??"Unknown",router_model:corroborated?evidence?.model??null:null,dhcp_hostname:corroborated?evidence?.dhcpHostname??null:null,identity_state:m?(corroborated?"corroborated":"caller_id_only"):"unknown",arp_verified:!!m&&mac(evidence?.arpMac)===m,advisory:true};
}
async function scopeFor(env:PaymentPolicyEnv,request:Request,staff:StaffSession){
 const tenantId=paymentPortalTenant(env);if(!tenantId)throw json({error:"Installation tenant identity unavailable"},503);
 const q=new URL(request.url).searchParams,branch=id(q.get("branch_id")),pop=id(q.get("pop_id"));
 if(!branch||!pop)throw json({error:"Explicit branch_id and pop_id required"},400);
 const allowed=await env.DB.prepare("SELECT 1 FROM pops p WHERE p.id=? AND p.branch_id=? AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=p.branch_id AND (s.pop_id IS NULL OR s.pop_id=p.id)))").bind(pop,branch,admin(staff)?1:0,staff.staffId).first();
 if(!allowed)throw json({error:"Scope not available"},404);
 const scope:NetworkScope={tenantId,branchId:String(branch),popId:String(pop)};
 return {scope,branch,pop};
}
async function branding(env:PaymentPolicyEnv,scope:NetworkScope,branch:number){
 const row=await env.DB.prepare("SELECT app_name,subtitle,logo_asset,standalone_license_mode FROM tenant_network_branding WHERE tenant_id=? AND branch_id=?").bind(scope.tenantId,branch).first<{app_name:string|null;subtitle:string|null;logo_asset:string|null;standalone_license_mode:string}>();
 const state=await configuration(env.DB);
 const brand=resolveNetworkBrand(scope,{scope,branding:state.config.branding},row?{scope,appName:row.app_name??undefined,subtitle:row.subtitle??undefined,logoAsset:row.logo_asset??undefined}:undefined);
 return {...brand,logoUrl:brand.logoAsset?"/ui-assets/"+brand.logoAsset:null,mode:row?.standalone_license_mode??"integrated"};
}
export async function saveFttxBrand(env:PaymentPolicyEnv,request:Request,staff:StaffSession,body:Record<string,unknown>){
 try{
 if(request.method!=="POST"||!isSameOrigin(request)||!admin(staff)||!hasPermission(staff,"ui.publish"))return json({error:"Brand publication permission required"},403);
 const {scope,branch}=await scopeFor(env,request,staff);
 const valid=(v:unknown,max:number)=>v===null||(typeof v==="string"&&v.length<=max);
 if(!valid(body.appName,120)||!valid(body.subtitle,200)||!valid(body.logoAsset,37))return json({error:"Invalid branding fields"},400);
 const asset=typeof body.logoAsset==="string"?body.logoAsset:null;
 if(asset!==null){const state=await configuration(env.DB);
 if(!/^a[a-f0-9-]{36}$/.test(asset)||state.config.branding.logoAsset!==asset||!await env.DB.prepare("SELECT 1 FROM erp_ui_assets WHERE asset_id=? AND purpose='logo'").bind(asset).first())return json({error:"Publish logo through existing Branding settings first"},400);}
 await env.DB.batch([
 env.DB.prepare("INSERT INTO tenant_network_branding(tenant_id,branch_id,app_name,subtitle,logo_asset,updated_by) VALUES(?,?,?,?,?,?) ON CONFLICT(tenant_id,branch_id) DO UPDATE SET app_name=excluded.app_name,subtitle=excluded.subtitle,logo_asset=excluded.logo_asset,updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP").bind(scope.tenantId,branch,body.appName,body.subtitle,asset,staff.staffId),
 env.DB.prepare("INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json) VALUES(?,'network_brand_saved','tenant_network_branding',?,?)").bind(staff.staffId,String(branch),JSON.stringify({tenant_id:scope.tenantId,branch_id:branch}))]);
 return json({success:true,branding:await branding(env,scope,branch)});
 }catch(e){return e instanceof Response?e:json({error:"Branding unavailable"},503);}
}
export async function readFttx(env:PaymentPolicyEnv,request:Request,staff:StaffSession){
 try{
 const {scope,branch,pop}=await scopeFor(env,request,staff),q=new URL(request.url).searchParams,view=q.get("view");
 if(view==="fttx_branding")return json({success:true,branding:await branding(env,scope,branch)});
 if(!can(staff,"customers.view"))return json({error:"Customer view permission required"},403);
 const username=q.get("username")?.trim();
 if(view==="fttx_trace"&&(!username||username.length>120))return json({error:"Valid PPPoE username required"},400);
 const db=env.DB,now=Date.now();
 const [devices,splitters,onus,customers]=await Promise.all([
 db.prepare("SELECT id,type,device_type,name FROM network_devices WHERE branch_id=? AND pop_id=? AND lower(coalesce(status,''))!='archived' ORDER BY id LIMIT 1001").bind(branch,pop).all<any>(),
 db.prepare("SELECT s.*,x.splitter_type,x.parent_output_port,x.fiber_core_color,x.pole_id,x.box_id FROM nms_splitters s LEFT JOIN network_splitters x ON x.splitter_id=s.id AND x.tenant_id=? AND x.branch_id=s.branch_id AND x.pop_id=s.pop_id WHERE s.branch_id=? AND s.pop_id=? ORDER BY s.id LIMIT 1001").bind(scope.tenantId,branch,pop).all<any>(),
 db.prepare("SELECT o.*,path.leaf_splitter_id,x.splitter_id,x.splitter_port FROM nms_olt_onus o JOIN network_devices d ON d.id=o.olt_device_id LEFT JOIN nms_onu_paths path ON path.onu_id=o.id LEFT JOIN network_client_mappings x ON x.onu_id=o.id AND x.tenant_id=? AND x.branch_id=d.branch_id AND x.pop_id=d.pop_id AND x.splitter_id=path.leaf_splitter_id WHERE d.branch_id=? AND d.pop_id=? AND lower(coalesce(d.status,''))!='archived' LIMIT 1001").bind(scope.tenantId,branch,pop).all<any>(),
 db.prepare(`SELECT c.id,c.username,o.id AS onu_id FROM customers c LEFT JOIN packages p ON p.id=c.package_id JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) JOIN nms_onu_pppoe_mappings m ON m.customer_id=c.id JOIN nms_olt_onus o ON o.id=m.onu_id JOIN network_devices d ON d.id=o.olt_device_id WHERE d.branch_id=? AND d.pop_id=? AND (? IS NULL OR lower(trim(c.username))=lower(?)) AND ${VERIFIED_CUSTOMER_ONU_SQL} LIMIT 1001`).bind(branch,pop,view==="fttx_trace"?username:null,view==="fttx_trace"?username:null,admin(staff)?1:0,staff.staffId).all<any>()
 ]);
 if([devices,splitters,onus,customers].some(r=>r.results.length>1000))return json({error:"Scope exceeds topology limit; narrow inventory before diagnosis"},409);
 if(view==="fttx_trace"&&customers.results.length!==1)return json({error:"No unique verified customer/ONU mapping"},404);
 const nodes:FttxNode[]=[],links:FttxLink[]=[];
 const add=(node:Omit<FttxNode,"scope">)=>nodes.push({...node,scope});
 const link=(parentId:string,childId:string,evidence:FttxLink["evidence"],outputPort?:number)=>links.push({scope,parentId,childId,evidence,outputPort});
 for(const d of devices.results){const t=String(d.device_type||d.type).toLowerCase();if(["router","mikrotik","olt","switch"].includes(t))add({id:"device:"+d.id,kind:t==="mikrotik"?"router":t as "router"|"olt"|"switch"});}
 const pon=(d:number,k:string)=>{const key="pon:"+d+":"+k;if(!nodes.some(n=>n.id===key)){add({id:key,kind:"pon"});link("device:"+d,key,"collector_verified");}return key;};
 for(const s of splitters.results){const kind=s.splitter_type||(s.parent_splitter_id?"secondary_splitter":"primary_splitter");add({id:"splitter:"+s.id,kind,totalPorts:Number(String(s.split_ratio).split(":")[1]),inventoryComplete:false,poleId:s.pole_id??undefined,boxId:s.box_id??undefined,fiberCoreColor:s.fiber_core_color??undefined,gps:typeof s.latitude==="number"&&typeof s.longitude==="number"?{latitude:s.latitude,longitude:s.longitude}:undefined});if(s.parent_splitter_id&&s.parent_output_port)link("splitter:"+s.parent_splitter_id,"splitter:"+s.id,"field_verified",s.parent_output_port);else if(!s.parent_splitter_id&&s.parent_olt_device_id&&s.parent_pon_key&&s.splitter_type)link(pon(s.parent_olt_device_id,s.parent_pon_key),"splitter:"+s.id,"field_verified");}
 for(const o of onus.results){const key="onu:"+o.id;const status=o.status==="los"?"offline":o.status==="online"?"online":o.status==="offline"?"offline":"unknown";add({id:key,kind:"onu",status,observedAt:ts(o.last_seen_at),alarm:o.status==="los"?"los":undefined,serial:o.serial_number??undefined,mac:o.learned_mac??undefined,rxDbm:num(o.rx_power_dbm),distanceMeters:num(o.distance_m)});if(o.splitter_id&&o.splitter_port)link("splitter:"+o.splitter_id,key,"field_verified",o.splitter_port);else { pon(o.olt_device_id,o.pon_port_key); /* Passive path not verified: leave parent unknown. */ }}
 const observations=view==="fttx_trace"?await loadClientNetworkObservations(db,customers.results.map(c=>Number(c.id)),{staffId:staff.staffId,allBranches:admin(staff)},false,now,false,true):null;
 let routerIdentity:unknown=null;
 for(const c of customers.results){const o=observations?.observations.get(Number(c.id));add({id:"customer:"+c.id,kind:"client",pppoeUsername:c.username,rxMbps:o?.download_bps==null?undefined:o.download_bps/1e6,txMbps:o?.upload_bps==null?undefined:o.upload_bps/1e6});link("onu:"+c.onu_id,"customer:"+c.id,"customer_identity_verified");if(view==="fttx_trace"){const caller=o?.ip_state==="live"?o.live_pppoe_mac:null;const evidence=await readRouterEvidence(db,scope,Number(c.id),caller,o?.live_pppoe_ip,now);routerIdentity={...await resolveRouterIdentity(db,scope,caller,evidence,now),sharing:assessSharingEvidence(undefined,now)};}}
 const graph=mapVerifiedFttx(scope,nodes,links);
 const safeNodes=graph.nodes.map(n=>({...n,status:observationStatus(n,now),...(n.kind==="onu"&&observationStatus(n,now)==="unknown"?{rxDbm:undefined,distanceMeters:undefined}: {})}));
 return json({success:true,graph:{...graph,nodes:safeNodes},faults:diagnoseFttx(scope,nodes,links,now),routerIdentity,inventoryComplete:false});
 }catch(e){return e instanceof Response?e:json({error:"FTTX data unavailable"},503);}
}

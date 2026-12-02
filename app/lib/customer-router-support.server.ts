import { currentStaffPermissions, getStaffSession, hasPermission, isSameOrigin, type AuthEnv, type StaffSession } from "./auth.server";
import { installationTenant } from "./installation-identity.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";
import { encryptRouterPassword, decryptRouterPassword } from "./mikrotik-credentials.server";
import { loadClientNetworkObservations } from "./online-client-monitoring.server";
import { readNmsIngestBody } from "./nms-ingest-body.server.mjs";

export type CustomerRouterSupportEnv = AuthEnv & { NID_ENCRYPTION_KEY?:string };
export type CustomerRouterSupportSettings = { enabled:number; concurrency:number; batch_size:number; job_ttl_seconds:number; batch_window_seconds:number; revision:number };
type Bind = string|number|null;
type Operation = "cpe-inspect"|"cpe-reboot"|"cpe-wifi";
type Body = Record<string,unknown>;
const operations:Operation[]=["cpe-inspect","cpe-reboot","cpe-wifi"];
const defaults:CustomerRouterSupportSettings={enabled:0,concurrency:2,batch_size:25,job_ttl_seconds:600,batch_window_seconds:3600,revision:1};
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers});
function fail(status:number,error:string):never{throw json({ok:false,error},status);}
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const positive=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
const text=(v:unknown,max:number)=>typeof v==="string"&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v)?v.trim():"";
const flag=(v:unknown)=>v===true||v===1?1:v===false||v===0?0:fail(400,"Choose ON or OFF");
const integer=(v:unknown,min:number,max:number)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max?v:fail(400,"Setting is outside the allowed range");
const missing=(e:unknown)=>/no such table: (?:main\.)?customer_router_support_\w+/i.test(String(e));
const allRows=async<T>(s:D1PreparedStatement)=>(await s.all<T>()).results||[];
const safeJson=(v:unknown):Record<string,any>=>{try{const x=JSON.parse(String(v||"{}"));return x&&typeof x==="object"&&!Array.isArray(x)?x:{};}catch{return {};}};

export async function readCustomerRouterSupportSettings(env:CustomerRouterSupportEnv,tenant?:string):Promise<CustomerRouterSupportSettings>{
  try{return await env.DB.prepare("SELECT enabled,concurrency,batch_size,job_ttl_seconds,batch_window_seconds,revision FROM customer_router_support_settings WHERE tenant_id=?").bind(tenant??await installationTenant(env)).first<CustomerRouterSupportSettings>()??{...defaults};}
  catch(error){if(missing(error))return {...defaults};throw error;}
}
async function actorScope(db:D1Database,actor:StaffSession){
  const admin=["admin","super_admin"].includes(actor.role);
  const allBranches=admin&&!await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first();
  return {actor,canManage:hasPermission(actor,"network.manage"),canConfigure:allBranches,allBranches,
    scopeSql:allBranches?"1=1":STAFF_CUSTOMER_SCOPE_SQL,scopeArgs:allBranches?[]:[actor.staffId] as Bind[]};
}
export async function customerRouterSupportAccess(env:CustomerRouterSupportEnv,request:Request){
  const actor=await getStaffSession(env,request,false,{throwOnError:true});
  if(!actor)fail(401,"Staff login required");
  if(!hasPermission(actor,"network.view")&&!hasPermission(actor,"network.manage"))fail(403,"Network view permission required");
  return {...await actorScope(env.DB,actor),tenant:await installationTenant(env)};
}
type Access=Awaited<ReturnType<typeof customerRouterSupportAccess>>;
function requireManage(access:Access){if(!access.canManage)fail(403,"Network management permission required");}
function requireConfigure(access:Access){if(!access.canConfigure)fail(403,"Unrestricted administrator access required for connector configuration");}
const inventoryFrom=`FROM customer_network_devices d
 JOIN customers c ON c.id=d.customer_id
 LEFT JOIN packages pkg ON pkg.id=c.package_id
 JOIN erp_mikrotik_routers r ON r.id=COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(pkg.mikrotik_router_id,0),d.router_id) AND r.is_active=1
 LEFT JOIN customer_router_support_profiles p ON p.tenant_id=? AND p.inventory_id=d.id
 LEFT JOIN customer_router_support_connectors k ON k.tenant_id=p.tenant_id AND k.id=p.connector_id
 LEFT JOIN collector_hosts h ON h.tenant_id=k.tenant_id AND h.id=k.node_id`;
const inventoryValid=`c.archived_at IS NULL AND d.status<>'retired' AND d.device_type IN ('router','wifi_router','access_point','onu_ont')
 AND NOT EXISTS(SELECT 1 FROM customer_network_devices other WHERE other.customer_id=c.id AND other.status<>'retired' AND other.router_id IS NOT NULL AND other.router_id<>r.id)`;
const profileValid=`p.enabled=1 AND p.customer_id=c.id AND k.enabled=1 AND h.enabled=1 AND h.token_hash IS NOT NULL AND h.pop_id=r.pop_id
 AND trim(p.expected_serial)<>'' AND (trim(coalesce(d.serial_number,''))='' OR trim(d.serial_number)=p.expected_serial)
 AND p.expected_manufacturer IN ('TP-Link','Tenda')`;
function operationValid(op:Operation){return op==="cpe-inspect"?"1=1":`p.verified_at IS NOT NULL AND p.verified_connector_revision=k.revision
 AND p.verified_at>=datetime('now','-1 day') AND json_extract(p.capabilities,'$.${op==="cpe-reboot"?"reboot":"wifi"}')=1`+ (op==="cpe-wifi"?" AND p.ssid_path<>'' AND p.password_path<>''":"");}
const rowColumns=`d.id AS inventory_id,d.customer_id,c.name AS customer_name,c.client_code AS customer_code,c.username AS pppoe_username,
 d.brand,d.model,d.serial_number,d.firmware_version,r.branch_id,r.pop_id,
 p.connector_id,p.acs_device_id,p.expected_serial,p.expected_manufacturer,p.expected_product_class,p.ssid_path,p.password_path,
 p.enabled AS profile_enabled,p.revision AS profile_revision,p.verified_at,p.capabilities,k.revision AS connector_revision,k.node_id,
 CASE WHEN ${profileValid} AND p.verified_at>=datetime('now','-1 day') AND p.verified_connector_revision=k.revision THEN 1 ELSE 0 END AS capability_current`;
function rowOutput(row:any){
  const {connector_id,acs_device_id,expected_serial,expected_manufacturer,expected_product_class,ssid_path,password_path,profile_enabled,profile_revision,verified_at,capabilities,connector_revision,node_id,capability_current,...rest}=row;
  return {...rest,profile:connector_id?{connector_id,acs_device_id,expected_serial,expected_manufacturer,expected_product_class,ssid_path,password_path,enabled:profile_enabled,revision:profile_revision,verified_at,capabilities:safeJson(capabilities),connector_revision,node_id,capability_current:!!capability_current}:null};
}
const audit=(db:D1Database,access:Access,event:string,id:string,detail:unknown)=>db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'support','customer_router_support',?,?)")
 .bind(access.actor.staffId,event,id,JSON.stringify({tenant_id:access.tenant,...detail as object}));
async function seal(env:CustomerRouterSupportEnv,binding:unknown,value:unknown){return encryptRouterPassword(JSON.stringify({binding,value}),env.NID_ENCRYPTION_KEY);}
async function unseal(env:CustomerRouterSupportEnv,binding:unknown,cipher:string){
  const v=JSON.parse(await decryptRouterPassword(cipher,env.NID_ENCRYPTION_KEY));
  if(JSON.stringify(v.binding)!==JSON.stringify(binding))fail(409,"Encrypted configuration binding changed");
  return v.value;
}
function acsUrl(value:unknown){
  const input=text(value,1000);let u:URL;try{u=new URL(input);}catch{return fail(400,"Enter an ACS endpoint URL");}
  if(u.username||u.password||u.search||u.hash||!["http:","https:"].includes(u.protocol))fail(400,"ACS endpoint must not contain credentials, query parameters or fragments");
  const loopback=["127.0.0.1","[::1]"].includes(u.hostname.toLowerCase());
  if(u.protocol!=="https:"&&!loopback)fail(400,"Use HTTPS, or the Collector's loopback ACS endpoint");
  if(u.pathname!=="/"&&u.pathname!=="")fail(400,"Use the ACS API origin without a path");
  return u.origin;
}
function parameterPath(v:unknown){const s=text(v,240);if(s&&!/^(?:Device|InternetGatewayDevice)\.(?:[A-Za-z0-9_-]+\.)*[A-Za-z0-9_-]+$/.test(s))fail(400,"Invalid TR-069 parameter path");return s;}
function manufacturer(v:unknown){const s=text(v,120).toLowerCase().replace(/[^a-z0-9]/g,"");return s==="tplink"?"TP-Link":s==="tenda"?"Tenda":fail(400,"The verified initial adapters support TP-Link and Tenda TR-069 devices");}
function normalizedManufacturer(v:unknown){const s=String(v??"").toLowerCase().replace(/[^a-z0-9]/g,"");return s.startsWith("tplink")?"TP-Link":s.startsWith("tenda")||s.startsWith("shenzhentenda")?"Tenda":"";}
async function saveSettings(env:CustomerRouterSupportEnv,a:Access,b:Body){
  requireConfigure(a);const enabled=flag(b.enabled),concurrency=integer(b.concurrency,1,10),batch=integer(b.batch_size??25,1,1000),ttl=integer(b.job_ttl_seconds,60,3600),window=integer(b.batch_window_seconds??3600,300,86400);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO customer_router_support_settings(tenant_id,enabled,concurrency,batch_size,job_ttl_seconds,batch_window_seconds) VALUES(?,?,?,?,?,?)
      ON CONFLICT(tenant_id) DO UPDATE SET enabled=excluded.enabled,concurrency=excluded.concurrency,batch_size=excluded.batch_size,job_ttl_seconds=excluded.job_ttl_seconds,batch_window_seconds=excluded.batch_window_seconds,revision=revision+1,updated_at=CURRENT_TIMESTAMP`).bind(a.tenant,enabled,concurrency,batch,ttl,window),
    env.DB.prepare(`UPDATE collector_host_actions SET status='failed',result='Support disabled before dispatch' WHERE tenant_id=? AND operation IN ('cpe-inspect','cpe-reboot','cpe-wifi') AND status='pending' AND ?=0`).bind(a.tenant,enabled),
    audit(env.DB,a,"support.router.settings",a.tenant,{enabled,concurrency,batch_size:batch,job_ttl_seconds:ttl,batch_window_seconds:window})
  ]);return json({ok:true,settings:await readCustomerRouterSupportSettings(env,a.tenant)});
}
async function saveConnector(env:CustomerRouterSupportEnv,a:Access,b:Body){
  requireConfigure(a);const id=b.id===undefined||b.id===""?crypto.randomUUID():text(b.id,36),name=text(b.name,80),node=text(b.node_id,36),url=acsUrl(b.acs_url),enabled=flag(b.enabled);
  if(!uuid.test(id)||!uuid.test(node)||!name)fail(400,"Connector name and enrolled node are required");
  const h=await env.DB.prepare("SELECT id FROM collector_hosts WHERE tenant_id=? AND id=? AND enabled=1 AND token_hash IS NOT NULL").bind(a.tenant,node).first();
  if(!h)fail(409,"Select an enabled, enrolled Collector node");
  const previous=await env.DB.prepare("SELECT node_id,credentials_ciphertext FROM customer_router_support_connectors WHERE tenant_id=? AND id=?").bind(a.tenant,id).first<{node_id:string;credentials_ciphertext:string}>();
  let credentials:{username:string;password:string};
  if(b.username===undefined&&b.password===undefined&&previous)credentials=await unseal(env,[a.tenant,id,previous.node_id],previous.credentials_ciphertext);
  else{
    if(typeof b.username!=="string"||typeof b.password!=="string"||!b.username.length||!b.password.length||b.username.length>200||b.password.length>512||/[\u0000-\u001f\u007f]/.test(b.username+b.password)||b.username.includes(":"))fail(400,"Enter valid ACS credentials, or omit both fields to keep them");
    credentials={username:b.username,password:b.password};
  }
  const cipher=await seal(env,[a.tenant,id,node],credentials);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO customer_router_support_connectors(tenant_id,id,name,node_id,acs_url,credentials_ciphertext,enabled) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(tenant_id,id) DO UPDATE SET name=excluded.name,node_id=excluded.node_id,acs_url=excluded.acs_url,credentials_ciphertext=excluded.credentials_ciphertext,enabled=excluded.enabled,revision=revision+1,updated_at=CURRENT_TIMESTAMP`).bind(a.tenant,id,name,node,url,cipher,enabled),
    audit(env.DB,a,"support.router.connector",id,{node_id:node,enabled,credentials_changed:b.username!==undefined||b.password!==undefined})
  ]);return json({ok:true,id});
}
async function saveProfile(env:CustomerRouterSupportEnv,a:Access,b:Body){
  requireConfigure(a);const inventory=Number(b.inventory_id),connector=text(b.connector_id,36),device=text(b.acs_device_id,512),serial=text(b.expected_serial,160),brand=manufacturer(b.expected_manufacturer),product=text(b.expected_product_class,160),enabled=flag(b.enabled);
  if(!positive(inventory)||!uuid.test(connector)||!device||!serial)fail(400,"Inventory, connector, ACS device ID and expected serial are required");
  const d=await env.DB.prepare(`SELECT d.customer_id,d.serial_number,r.pop_id ${inventoryFrom} WHERE d.id=? AND ${inventoryValid} AND ${a.scopeSql}`).bind(a.tenant,inventory,...a.scopeArgs).first<{customer_id:number;serial_number:string|null;pop_id:number|null}>();
  const k=await env.DB.prepare("SELECT h.pop_id FROM customer_router_support_connectors k JOIN collector_hosts h ON h.tenant_id=k.tenant_id AND h.id=k.node_id WHERE k.tenant_id=? AND k.id=? AND k.enabled=1 AND h.enabled=1 AND h.token_hash IS NOT NULL").bind(a.tenant,connector).first<{pop_id:number}>();
  if(!d||!k||d.pop_id!==k.pop_id)fail(403,"Customer CPE and Collector must belong to the same permitted POP");
  if(d.serial_number?.trim()&&d.serial_number.trim()!==serial)fail(409,"Expected serial differs from the customer inventory");
  const ssid=parameterPath(b.ssid_path),password=parameterPath(b.password_path);
  if(Boolean(ssid)!==Boolean(password)||ssid&&ssid===password)fail(400,"Set distinct SSID and password parameter paths together");
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO customer_router_support_profiles(tenant_id,inventory_id,customer_id,connector_id,acs_device_id,expected_serial,expected_manufacturer,expected_product_class,ssid_path,password_path,enabled)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,inventory_id) DO UPDATE SET customer_id=excluded.customer_id,connector_id=excluded.connector_id,acs_device_id=excluded.acs_device_id,
      expected_serial=excluded.expected_serial,expected_manufacturer=excluded.expected_manufacturer,expected_product_class=excluded.expected_product_class,ssid_path=excluded.ssid_path,password_path=excluded.password_path,
      enabled=excluded.enabled,revision=revision+1,verified_at=NULL,verified_connector_revision=NULL,capabilities='{}',last_evidence=NULL,updated_at=CURRENT_TIMESTAMP`).bind(a.tenant,inventory,d.customer_id,connector,device,serial,brand,product,ssid,password,enabled),
    audit(env.DB,a,"support.router.profile",String(inventory),{customer_id:d.customer_id,connector_id:connector,enabled})
  ]);return json({ok:true,inventory_id:inventory,requires_check:true});
}

type Selection={mode:"selected"|"branch"|"pop"|"all";customer_ids?:number[];inventory_ids?:number[];branch_id?:number;pop_id?:number};
function selection(value:unknown):Selection{
  if(!value||typeof value!=="object"||Array.isArray(value))fail(400,"Select customer routers");
  const s=value as Body,mode=s.mode;if(!["selected","branch","pop","all"].includes(String(mode)))fail(400,"Invalid selection mode");
  const array=(v:unknown)=>{if(v===undefined)return undefined;if(!Array.isArray(v)||!v.length||v.length>10000||!v.every(positive))fail(400,"Invalid selected IDs");return [...new Set(v)] as number[];};
  const customers=array(s.customer_ids),devices=array(s.inventory_ids);
  if(mode==="selected"&&!customers&&!devices)fail(400,"Select at least one customer router");
  if(mode==="branch"&&!positive(s.branch_id)||mode==="pop"&&!positive(s.pop_id))fail(400,"Select a valid Branch or POP");
  return {mode:mode as Selection["mode"],...(customers?{customer_ids:customers}:{}),...(devices?{inventory_ids:devices}:{}),...(mode==="branch"?{branch_id:s.branch_id as number}:{}),...(mode==="pop"?{pop_id:s.pop_id as number}:{})};
}
function selectionWhere(s:Selection){
  const sql:string[]=[],args:Bind[]=[];
  if(s.mode==="selected"){
    if(s.customer_ids){sql.push("c.id IN (SELECT value FROM json_each(?))");args.push(JSON.stringify(s.customer_ids));}
    if(s.inventory_ids){sql.push("d.id IN (SELECT value FROM json_each(?))");args.push(JSON.stringify(s.inventory_ids));}
  }
  if(s.mode==="branch"){sql.push("r.branch_id=?");args.push(s.branch_id!);}
  if(s.mode==="pop"){sql.push("r.pop_id=?");args.push(s.pop_id!);}
  return {sql:sql.join(" AND ")||"1=1",args};
}
function wifiDesired(b:Body){
  if(!b.wifi||typeof b.wifi!=="object"||Array.isArray(b.wifi))fail(400,"Wi-Fi settings required");
  const w=b.wifi as Body,out:{ssid?:string;password?:string}={};
  if(w.ssid!==undefined){if(typeof w.ssid!=="string"||!w.ssid.trim()||new TextEncoder().encode(w.ssid).length>32||/[\u0000-\u001f\u007f]/.test(w.ssid))fail(400,"SSID must contain 1–32 UTF-8 bytes");out.ssid=w.ssid;}
  if(w.password!==undefined){if(typeof w.password!=="string"||w.password.length<8||w.password.length>63||/[^\x20-\x7e]/.test(w.password))fail(400,"Wi-Fi password must contain 8–63 printable characters");out.password=w.password;}
  if(!out.ssid&&!out.password)fail(400,"Enter an SSID or Wi-Fi password");return out;
}
const sqlUuid="lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-a'||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6)))";
async function preview(env:CustomerRouterSupportEnv,a:Access,b:Body,settings:CustomerRouterSupportSettings){
  requireManage(a);const op=b.operation as Operation;if(!operations.includes(op))fail(400,"Unsupported CPE operation");
  const s=selection(b.selection),where=selectionWhere(s),id=crypto.randomUUID(),now=Date.now(),expires=now+300000;
  const desired=op==="cpe-wifi"?await seal(env,[a.tenant,id,"wifi"],wifiDesired(b)):null;
  const base=`${inventoryValid} AND ${a.scopeSql} AND ${where.sql}`;
  // One INSERT SELECT snapshots the full permitted selection, including beyond the UI page.
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO customer_router_support_batches(tenant_id,id,staff_id,operation,selection_json,settings_revision,desired_ciphertext,created_ms,preview_expires_ms,total_count)
      VALUES(?,?,?,?,?,?,?,?,?,(SELECT count(*) ${inventoryFrom} WHERE ${base}))`)
      .bind(a.tenant,id,a.actor.staffId,op,JSON.stringify(s),settings.revision,desired,now,expires,a.tenant,...a.scopeArgs,...where.args),
    env.DB.prepare(`INSERT INTO customer_router_support_targets(tenant_id,batch_id,inventory_id,customer_id,profile_revision,connector_id,connector_revision,node_id,branch_id,pop_id,action_id)
      SELECT ?,?,d.id,c.id,p.revision,k.id,k.revision,k.node_id,r.branch_id,r.pop_id,${sqlUuid} ${inventoryFrom}
      WHERE ${base} AND ${profileValid} AND ${operationValid(op)}`)
      .bind(a.tenant,id,a.tenant,...a.scopeArgs,...where.args),
    env.DB.prepare("UPDATE customer_router_support_batches SET target_count=(SELECT count(*) FROM customer_router_support_targets WHERE tenant_id=? AND batch_id=?) WHERE tenant_id=? AND id=?")
      .bind(a.tenant,id,a.tenant,id)
  ]);
  const row=await env.DB.prepare("SELECT target_count,total_count FROM customer_router_support_batches WHERE tenant_id=? AND id=?").bind(a.tenant,id).first<{target_count:number;total_count:number}>();
  if(!row?.total_count)fail(404,"No customer CPE matches the permitted selection");
  const count=Number(row?.target_count||0),skipped=Number(row?.total_count||0)-count;
  return json({ok:true,preview:{id,count,eligible:count,total:row!.total_count,skipped,reasons:skipped?[{reason:op==="cpe-inspect"?"Unconfigured, unsupported, disabled, identity conflict or Collector outside POP":"Read-only check required, unsupported capability, changed identity/configuration or disabled",count:skipped}]:[],expires_ms:expires,batch_window_seconds:settings.batch_window_seconds,job_ttl_seconds:settings.job_ttl_seconds}});
}

type Batch={id:string;staff_id:number;operation:Operation;state:string;target_count:number;settings_revision:number;created_ms:number;preview_expires_ms:number;job_expires_ms:number|null;desired_ciphertext:string|null};
async function enqueue(env:CustomerRouterSupportEnv,a:Access,b:Body,settings:CustomerRouterSupportSettings){
  requireManage(a);const id=text(b.preview_id,36);if(!uuid.test(id)||!positive(b.confirmed_count))fail(400,"Confirm the exact preview count");
  const batch=await env.DB.prepare("SELECT * FROM customer_router_support_batches WHERE tenant_id=? AND id=? AND staff_id=?").bind(a.tenant,id,a.actor.staffId).first<Batch>();
  if(!batch)fail(404,"Preview unavailable");
  if(batch.target_count!==b.confirmed_count)fail(409,"Preview count changed");
  if(batch.state==="queued")return json({ok:true,batch_id:id,count:batch.target_count,already_queued:true});
  if(batch.state!=="preview"||batch.preview_expires_ms<=Date.now()||batch.settings_revision!==settings.revision)fail(409,"Preview expired or settings changed; preview again");
  const now=Date.now(),until=now+settings.batch_window_seconds*1000;
  const valid=`SELECT count(*) ${inventoryFrom} JOIN customer_router_support_targets t ON t.tenant_id=p.tenant_id AND t.inventory_id=d.id AND t.batch_id=?
    WHERE ${inventoryValid} AND ${a.scopeSql} AND ${profileValid} AND ${operationValid(batch.operation)}
    AND p.revision=t.profile_revision AND k.id=t.connector_id AND k.revision=t.connector_revision AND k.node_id=t.node_id
    AND c.id=t.customer_id AND r.branch_id IS t.branch_id AND r.pop_id IS t.pop_id
    AND NOT EXISTS(SELECT 1 FROM customer_router_support_tasks busy JOIN collector_host_actions action ON action.tenant_id=busy.tenant_id AND action.id=busy.action_id
      WHERE busy.tenant_id=p.tenant_id AND busy.inventory_id=d.id AND action.status IN ('pending','claimed') AND action.expires_ms>?)`;
  const results=await env.DB.batch([
    env.DB.prepare(`UPDATE customer_router_support_batches SET state='queued',queued_ms=?,job_expires_ms=?
      WHERE tenant_id=? AND id=? AND staff_id=? AND state='preview' AND preview_expires_ms>? AND settings_revision=? AND target_count>0
      AND target_count=(${valid}) AND EXISTS(SELECT 1 FROM customer_router_support_settings WHERE tenant_id=? AND enabled=1 AND revision=?)`)
      .bind(now,until,a.tenant,id,a.actor.staffId,now,settings.revision,a.tenant,id,...a.scopeArgs,now,a.tenant,settings.revision),
    env.DB.prepare(`INSERT OR IGNORE INTO collector_host_actions(tenant_id,id,node_id,operation,target,staff_id,created_ms,expires_ms)
      SELECT t.tenant_id,t.action_id,t.node_id,b.operation,CAST(t.inventory_id AS TEXT),b.staff_id,b.queued_ms,b.job_expires_ms
      FROM customer_router_support_targets t JOIN customer_router_support_batches b ON b.tenant_id=t.tenant_id AND b.id=t.batch_id
      WHERE b.tenant_id=? AND b.id=? AND b.state='queued'`).bind(a.tenant,id),
    env.DB.prepare(`INSERT OR IGNORE INTO customer_router_support_tasks(tenant_id,action_id,batch_id,inventory_id)
      SELECT t.tenant_id,t.action_id,t.batch_id,t.inventory_id FROM customer_router_support_targets t
      JOIN collector_host_actions h ON h.tenant_id=t.tenant_id AND h.id=t.action_id WHERE t.tenant_id=? AND t.batch_id=?`).bind(a.tenant,id),
    env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
      SELECT ?,'support.router.batch.enqueue','support','customer_router_support',?,? WHERE changes()>0`)
      .bind(a.actor.staffId,id,JSON.stringify({tenant_id:a.tenant,operation:batch.operation,count:batch.target_count}))
  ]);
  if(!results[0].meta.changes){const current=await env.DB.prepare("SELECT state FROM customer_router_support_batches WHERE tenant_id=? AND id=?").bind(a.tenant,id).first<{state:string}>();if(current?.state!=="queued")fail(409,"Targets, permissions or active jobs changed; preview again");}
  return json({ok:true,batch_id:id,count:batch.target_count});
}
async function cancel(env:CustomerRouterSupportEnv,a:Access,b:Body){
  requireManage(a);const id=text(b.batch_id,36);if(!uuid.test(id))fail(400,"Invalid batch");
  const owner=await env.DB.prepare("SELECT staff_id,target_count FROM customer_router_support_batches WHERE tenant_id=? AND id=?").bind(a.tenant,id).first<{staff_id:number;target_count:number}>();
  if(!owner||owner.staff_id!==a.actor.staffId&&!a.canConfigure)fail(404,"Batch unavailable");
  if(!a.canConfigure){
    const visible=await env.DB.prepare(`SELECT count(*) n FROM customer_router_support_targets t JOIN customer_network_devices d ON d.id=t.inventory_id
      JOIN customers c ON c.id=d.customer_id WHERE t.tenant_id=? AND t.batch_id=? AND c.archived_at IS NULL AND ${a.scopeSql}`)
      .bind(a.tenant,id,...a.scopeArgs).first<{n:number}>();
    if(Number(visible?.n||0)!==owner.target_count)fail(403,"Batch targets are no longer fully within your Branch/POP scope");
  }
  const r=await env.DB.batch([
    env.DB.prepare(`UPDATE collector_host_actions SET status='failed',result='Cancelled before dispatch' WHERE tenant_id=? AND status='pending'
      AND id IN (SELECT action_id FROM customer_router_support_tasks WHERE tenant_id=? AND batch_id=?)`).bind(a.tenant,a.tenant,id),
    env.DB.prepare("UPDATE customer_router_support_batches SET state='cancelled',desired_ciphertext=NULL WHERE tenant_id=? AND id=? AND state IN ('preview','queued')").bind(a.tenant,id),
    audit(env.DB,a,"support.router.batch.cancel",id,{})
  ]);return json({ok:true,cancelled:r[0].meta.changes,running_may_complete:true});
}

export async function customerRouterSupportPost(env:CustomerRouterSupportEnv,request:Request){
  if(request.method!=="POST"||!isSameOrigin(request))fail(403,"Same-origin POST required");
  if(!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))fail(415,"JSON required");
  const a=await customerRouterSupportAccess(env,request),parsed=await readNmsIngestBody(request,262144);
  if(!parsed.ok||!parsed.body||typeof parsed.body!=="object"||Array.isArray(parsed.body))fail(400,"Invalid request body");
  const b=parsed.body as Body;if("tenant_id" in b||"tenant" in b)fail(400,"Tenant comes from this installation");
  try{
    if(b.op==="save-settings")return await saveSettings(env,a,b);
    if(b.op==="save-connector")return await saveConnector(env,a,b);
    if(b.op==="save-profile")return await saveProfile(env,a,b);
    if(b.op==="cancel")return await cancel(env,a,b);
    const settings=await readCustomerRouterSupportSettings(env,a.tenant);if(!settings.enabled)fail(404,"Customer Router Support is OFF");
    if(b.op==="preview")return await preview(env,a,b,settings);
    if(b.op==="enqueue")return await enqueue(env,a,b,settings);
    fail(400,"Unknown customer router support action");
  }catch(error){if(missing(error))fail(503,"Customer Router Support migration is not installed");throw error;}
}

export async function customerRouterSupportGet(env:CustomerRouterSupportEnv,request:Request){
  const a=await customerRouterSupportAccess(env,request),settings=await readCustomerRouterSupportSettings(env,a.tenant),u=new URL(request.url);
  try{await reconcileCpeSupportJobs(env,a.tenant);}catch(error){if(!missing(error))throw error;}
  const page=Math.max(1,Math.floor(Number(u.searchParams.get("page"))||1)),size=Math.min(100,Math.max(10,Math.floor(Number(u.searchParams.get("page_size"))||25)));
  const base={ok:true,enabled:!!settings.enabled,canManage:a.canManage,canConfigure:a.canConfigure,settings,page,page_size:size};
  if(!settings.enabled&&!a.canConfigure)return json({...base,rows:[],jobs:[],batches:[],nodes:[],connectors:[],branches:[],pops:[],total:0,pagination:{page,page_size:size,total:0,total_pages:0}});
  const filters:string[]=[inventoryValid,a.scopeSql],args:Bind[]=[a.tenant,...a.scopeArgs];
  const search=(u.searchParams.get("q")||"").trim().slice(0,120);
  if(search){filters.push("(c.name LIKE ? ESCAPE '\\' OR c.client_code LIKE ? ESCAPE '\\' OR c.username LIKE ? ESCAPE '\\' OR d.serial_number LIKE ? ESCAPE '\\')");const q="%"+search.replace(/[\\%_]/g,"\\$&")+"%";args.push(q,q,q,q);}
  for(const [key,column] of [["branch_id","r.branch_id"],["pop_id","r.pop_id"]]){const value=u.searchParams.get(key);if(value){const n=Number(value);if(!positive(n))fail(400,"Invalid scope filter");filters.push(column+"=?");args.push(n);}}
  const where=filters.join(" AND ");
  try{
    const [count,raw,connectors,nodes,branches,pops]=await Promise.all([
      env.DB.prepare(`SELECT count(*) n ${inventoryFrom} WHERE ${where}`).bind(...args).first<{n:number}>(),
      allRows<any>(env.DB.prepare(`SELECT ${rowColumns} ${inventoryFrom} WHERE ${where} ORDER BY c.id,d.id LIMIT ? OFFSET ?`).bind(...args,size,(page-1)*size)),
      a.canConfigure?allRows<any>(env.DB.prepare("SELECT id,name,node_id,acs_url,enabled,revision,1 AS has_credentials FROM customer_router_support_connectors WHERE tenant_id=? ORDER BY name").bind(a.tenant)):Promise.resolve([]),
      a.canConfigure?allRows<any>(env.DB.prepare("SELECT id,name,pop_id,enabled,token_hash IS NOT NULL AS enrolled FROM collector_hosts WHERE tenant_id=? ORDER BY name").bind(a.tenant)):Promise.resolve([]),
      allRows<any>(env.DB.prepare(`SELECT DISTINCT br.id,br.name ${inventoryFrom} JOIN branches br ON br.id=r.branch_id WHERE ${inventoryValid} AND ${a.scopeSql} ORDER BY br.name`).bind(a.tenant,...a.scopeArgs)),
      allRows<any>(env.DB.prepare(`SELECT DISTINCT po.id,po.name,po.branch_id ${inventoryFrom} JOIN pops po ON po.id=r.pop_id WHERE ${inventoryValid} AND ${a.scopeSql} ORDER BY po.name`).bind(a.tenant,...a.scopeArgs))
    ]);
    const observations=raw.length?await loadClientNetworkObservations(env.DB,[...new Set(raw.map(r=>Number(r.customer_id)))],{staffId:a.actor.staffId,allBranches:a.allBranches},false,Date.now(),false):null;
    const rows=raw.map(r=>{const obs=observations?.observations.get(Number(r.customer_id));return {...rowOutput(r),live_pppoe_ip:obs?.ip_state==="live"?obs.live_pppoe_ip:null,ip_state:obs?.ip_state??"unavailable"};});
    const batchId=text(u.searchParams.get("batch_id"),36);if(batchId&&!uuid.test(batchId))fail(400,"Invalid batch");
    const jobs=await allRows<any>(env.DB.prepare(`SELECT h.id,t.batch_id,h.operation,h.status,t.result_state,h.result,h.created_ms AS created_at,t.finished_ms AS updated_at,
      t.inventory_id,d.customer_id,c.name AS customer_name FROM customer_router_support_tasks t JOIN collector_host_actions h ON h.tenant_id=t.tenant_id AND h.id=t.action_id
      JOIN customer_network_devices d ON d.id=t.inventory_id JOIN customers c ON c.id=d.customer_id
      WHERE t.tenant_id=? AND c.archived_at IS NULL AND ${a.scopeSql} ${batchId?"AND t.batch_id=?":""} ORDER BY h.created_ms DESC,h.id LIMIT 100`)
      .bind(a.tenant,...a.scopeArgs,...(batchId?[batchId]:[])));
    const batchRows=await allRows<any>(env.DB.prepare(`SELECT b.id,b.operation,b.state,count(t.inventory_id) target_count,b.created_ms,b.queued_ms,b.job_expires_ms,
      sum(CASE WHEN h.status='pending' THEN 1 ELSE 0 END) pending,
      sum(CASE WHEN h.status='claimed' THEN 1 ELSE 0 END) running,
      sum(CASE WHEN m.result_state='verified' THEN 1 ELSE 0 END) verified,
      sum(CASE WHEN m.result_state='acknowledged' THEN 1 ELSE 0 END) acknowledged,
      sum(CASE WHEN m.result_state IN ('uncertain','pending_cancelled') THEN 1 ELSE 0 END) uncertain,
      sum(CASE WHEN h.status='failed' AND coalesce(m.result_state,'failed')='failed' AND h.result<>'Cancelled before dispatch' THEN 1 ELSE 0 END) failed,
      sum(CASE WHEN h.status='expired' OR (h.id IS NULL AND b.state='expired' AND t.inventory_id IS NOT NULL) THEN 1 ELSE 0 END) expired,
      sum(CASE WHEN h.result='Cancelled before dispatch' OR (h.id IS NULL AND b.state='cancelled' AND t.inventory_id IS NOT NULL) THEN 1 ELSE 0 END) cancelled,
      sum(CASE WHEN h.id IS NULL AND b.state='preview' AND t.inventory_id IS NOT NULL THEN 1 ELSE 0 END) preview
      FROM customer_router_support_batches b LEFT JOIN customer_router_support_targets t ON t.tenant_id=b.tenant_id AND t.batch_id=b.id
      LEFT JOIN customer_router_support_tasks m ON m.tenant_id=t.tenant_id AND m.action_id=t.action_id
      LEFT JOIN collector_host_actions h ON h.tenant_id=m.tenant_id AND h.id=m.action_id
      LEFT JOIN customer_network_devices d ON d.id=t.inventory_id LEFT JOIN customers c ON c.id=d.customer_id
      WHERE b.tenant_id=? ${a.canConfigure?"":"AND b.staff_id=?"} AND (t.inventory_id IS NULL OR (c.archived_at IS NULL AND ${a.scopeSql}))
      GROUP BY b.id ORDER BY b.created_ms DESC LIMIT 30`).bind(a.tenant,...(a.canConfigure?[]:[a.actor.staffId]),...a.scopeArgs));
    const batches=batchRows.map(b=>{const {pending,running,verified,acknowledged,uncertain,failed,expired,cancelled,preview,...rest}=b;return {...rest,counts:{pending,running,verified,acknowledged,uncertain,failed,expired,cancelled,preview}};});
    return json({...base,rows,connectors,nodes,branches,pops,jobs:jobs.map(j=>({...j,created_ms:j.created_at,finished_ms:j.updated_at,status:j.result==="Cancelled before dispatch"?"cancelled":j.result_state||j.status,error:j.status==="failed"?j.result:null})),batches,total:count?.n??0,pagination:{page,page_size:size,total:count?.n??0,total_pages:Math.ceil((count?.n??0)/size)}});
  }catch(error){if(missing(error))return json({...base,enabled:false,migration_required:true,rows:[],jobs:[],batches:[],connectors:[],nodes:[],branches:[],pops:[],total:0,pagination:{page,page_size:size,total:0,total_pages:0}});throw error;}
}

export type CpeSupportNodeScope={tenant:string;nodeId:string;popId:number;tokenHash:string};
async function nodeFence(env:CustomerRouterSupportEnv,s:CpeSupportNodeScope){
  if(await installationTenant(env)!==s.tenant)fail(403,"Installation mismatch");
  const node=await env.DB.prepare("SELECT pop_id FROM collector_hosts WHERE tenant_id=? AND id=? AND enabled=1 AND token_hash=?").bind(s.tenant,s.nodeId,s.tokenHash).first<{pop_id:number}>();
  if(!node||node.pop_id!==s.popId)fail(401,"Node unavailable");
}
async function dispatchActor(env:CustomerRouterSupportEnv,tenant:string,staffId:number,created:number):Promise<Access|null>{
  const staff=await env.DB.prepare(`SELECT s.id,s.name,s.email,s.role,s.is_active,coalesce(a.login_enabled,1) login_enabled,coalesce(a.revoked_after_ms,0) revoked_after_ms
    FROM staff s LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id WHERE s.id=?`).bind(staffId)
    .first<{id:number;name:string;email:string;role:string;is_active:number;login_enabled:number;revoked_after_ms:number}>();
  if(!staff||staff.is_active!==1||staff.login_enabled!==1||staff.revoked_after_ms>=created)return null;
  const actor:StaffSession={staffId:staff.id,name:staff.name,email:staff.email,role:staff.role,permissions:await currentStaffPermissions(env.DB,staff.id,staff.role)};
  if(!hasPermission(actor,"network.manage"))return null;
  return {...await actorScope(env.DB,actor),tenant};
}
const taskJoins=`${inventoryFrom}
  JOIN customer_router_support_tasks meta ON meta.tenant_id=p.tenant_id AND meta.inventory_id=d.id
  JOIN collector_host_actions action ON action.tenant_id=meta.tenant_id AND action.id=meta.action_id
  JOIN customer_router_support_batches b ON b.tenant_id=meta.tenant_id AND b.id=meta.batch_id
  JOIN customer_router_support_targets snapshot ON snapshot.tenant_id=meta.tenant_id AND snapshot.action_id=meta.action_id`;
const atomicStaffScope=STAFF_CUSTOMER_SCOPE_SQL.replace("scoped_staff.staff_id=?","scoped_staff.staff_id=who.id");
function taskConditions(op:Operation){return `action.tenant_id=? AND action.node_id=? AND action.id=? AND b.state='queued'
  AND ${inventoryValid} AND ${profileValid} AND ${operationValid(op)}
  AND p.revision=snapshot.profile_revision AND k.id=snapshot.connector_id AND k.revision=snapshot.connector_revision
  AND k.node_id=snapshot.node_id AND action.node_id=k.node_id AND c.id=snapshot.customer_id
  AND r.branch_id IS snapshot.branch_id AND r.pop_id IS snapshot.pop_id AND h.token_hash=?
  AND EXISTS(SELECT 1 FROM staff who LEFT JOIN hrm_staff_account_controls ctl ON ctl.staff_id=who.id
    WHERE who.id=action.staff_id AND who.is_active=1 AND coalesce(ctl.login_enabled,1)=1 AND coalesce(ctl.revoked_after_ms,0)<action.created_ms
    AND ((who.role IN ('admin','super_admin') AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=who.id)) OR ${atomicStaffScope})
    AND (who.role IN ('admin','super_admin')
      OR EXISTS(SELECT 1 FROM hrm_staff_permission_overrides ov JOIN permissions perm ON perm.id=ov.permission_id WHERE ov.staff_id=who.id AND perm.permission_key='network.manage' AND ov.allowed=1)
      OR (NOT EXISTS(SELECT 1 FROM hrm_staff_permission_overrides ov JOIN permissions perm ON perm.id=ov.permission_id WHERE ov.staff_id=who.id AND perm.permission_key='network.manage')
        AND EXISTS(SELECT 1 FROM staff_role_assignments ra JOIN roles role ON role.id=ra.role_id AND role.is_active=1
          JOIN role_permissions rp ON rp.role_id=role.id AND rp.allowed=1 JOIN permissions perm ON perm.id=rp.permission_id
          WHERE ra.staff_id=who.id AND perm.permission_key='network.manage'))))`;}
const taskBindings=(s:CpeSupportNodeScope,id:string):Bind[]=>[s.tenant,s.tenant,s.nodeId,id,s.tokenHash];
async function currentTask(env:CustomerRouterSupportEnv,s:CpeSupportNodeScope,id:string){
  const action=await env.DB.prepare("SELECT staff_id,created_ms,operation FROM collector_host_actions WHERE tenant_id=? AND node_id=? AND id=? AND operation IN ('cpe-inspect','cpe-reboot','cpe-wifi')")
    .bind(s.tenant,s.nodeId,id).first<{staff_id:number;created_ms:number;operation:Operation}>();
  if(!action)return null;
  const access=await dispatchActor(env,s.tenant,action.staff_id,action.created_ms);if(!access)return null;
  return env.DB.prepare(`SELECT action.id,action.operation,action.target,action.status,action.lease,action.expires_ms,action.staff_id,
    meta.batch_id,meta.inventory_id,meta.authorized_ms,meta.dispatch_json,b.desired_ciphertext,b.job_expires_ms,
    p.revision AS profile_revision,p.acs_device_id,p.expected_serial,p.expected_manufacturer,p.expected_product_class,p.ssid_path,p.password_path,
    k.id AS connector_id,k.revision AS connector_revision,k.node_id,k.acs_url,k.credentials_ciphertext,r.pop_id,c.id AS customer_id
    ${taskJoins} WHERE ${taskConditions(action.operation)}`)
    .bind(...taskBindings(s,id)).first<any>();
}
/** Reconcile only stored work; this never contacts a customer router or ACS. */
export async function reconcileCpeSupportJobs(env:CustomerRouterSupportEnv,tenant:string,nodeId?:string){
  const now=Date.now();
  await env.DB.batch([
    env.DB.prepare(`UPDATE collector_host_actions SET status='expired',result=CASE WHEN status='claimed' THEN 'Execution deadline expired; outcome may require reconciliation' ELSE 'Batch authorization expired before dispatch' END
      WHERE tenant_id=? ${nodeId?"AND node_id=?":""} AND operation IN ('cpe-inspect','cpe-reboot','cpe-wifi') AND status IN ('pending','claimed') AND expires_ms<=?`)
      .bind(tenant,...(nodeId?[nodeId]:[]),now),
    env.DB.prepare(`UPDATE customer_router_support_profiles SET verified_at=NULL,verified_connector_revision=NULL,capabilities='{}',updated_at=CURRENT_TIMESTAMP
      WHERE tenant_id=? AND verified_at IS NOT NULL AND EXISTS(SELECT 1 FROM customer_router_support_tasks m
        JOIN collector_host_actions a ON a.tenant_id=m.tenant_id AND a.id=m.action_id
        WHERE m.tenant_id=customer_router_support_profiles.tenant_id AND m.inventory_id=customer_router_support_profiles.inventory_id
          AND a.status='expired' AND m.dispatch_json IS NOT NULL AND m.evidence_json IS NULL AND m.finished_ms IS NULL
          AND json_extract(m.dispatch_json,'$.profile_revision')=customer_router_support_profiles.revision)`).bind(tenant),
    env.DB.prepare(`UPDATE customer_router_support_tasks SET finished_ms=? WHERE tenant_id=? AND finished_ms IS NULL AND evidence_json IS NULL
      AND dispatch_json IS NOT NULL AND EXISTS(SELECT 1 FROM collector_host_actions a WHERE a.tenant_id=customer_router_support_tasks.tenant_id
        AND a.id=customer_router_support_tasks.action_id AND a.status='expired')`).bind(now,tenant),
    env.DB.prepare("UPDATE customer_router_support_batches SET state='expired',desired_ciphertext=NULL WHERE tenant_id=? AND state='preview' AND preview_expires_ms<=?").bind(tenant,now),
    env.DB.prepare(`UPDATE customer_router_support_batches SET desired_ciphertext=NULL WHERE tenant_id=? AND desired_ciphertext IS NOT NULL AND state<>'preview'
      AND NOT EXISTS(SELECT 1 FROM customer_router_support_tasks m JOIN collector_host_actions a ON a.tenant_id=m.tenant_id AND a.id=m.action_id
        WHERE m.tenant_id=customer_router_support_batches.tenant_id AND m.batch_id=customer_router_support_batches.id AND a.status IN ('pending','claimed') AND a.expires_ms>?)`).bind(tenant,now)
  ]);
}
export async function claimCpeSupportJob(env:CustomerRouterSupportEnv,s:CpeSupportNodeScope,body:Body){
  await nodeFence(env,s);if(body.capability!=="genieacs-v1")fail(400,"Verified CPE executor required");
  const settings=await readCustomerRouterSupportSettings(env,s.tenant),limits={concurrency:settings.concurrency,batch_size:settings.batch_size};
  if(!settings.enabled)return json({job:null,limits});
  await reconcileCpeSupportJobs(env,s.tenant,s.nodeId);
  const candidates=await allRows<{id:string}>(env.DB.prepare(`SELECT a.id FROM collector_host_actions a JOIN customer_router_support_tasks m ON m.tenant_id=a.tenant_id AND m.action_id=a.id
    WHERE a.tenant_id=? AND a.node_id=? AND a.status='pending' AND a.expires_ms>? ORDER BY a.created_ms,a.id LIMIT ?`)
    .bind(s.tenant,s.nodeId,Date.now(),Math.min(settings.batch_size,128)));
  for(const candidate of candidates){
    const row=await currentTask(env,s,candidate.id);
    if(!row){
      await env.DB.prepare("UPDATE collector_host_actions SET status='failed',result='Device, configuration or staff authorization changed before dispatch' WHERE tenant_id=? AND node_id=? AND id=? AND status='pending'")
        .bind(s.tenant,s.nodeId,candidate.id).run();continue;
    }
    const lease=crypto.randomUUID(),now=Date.now(),expires=Math.min(row.job_expires_ms,now+settings.job_ttl_seconds*1000);
    const snapshot={expected_serial:row.expected_serial,expected_manufacturer:row.expected_manufacturer,expected_product_class:row.expected_product_class,
      ssid_path:row.ssid_path,password_path:row.password_path,profile_revision:row.profile_revision,connector_id:row.connector_id,connector_revision:row.connector_revision,
      customer_id:row.customer_id,acs_device_id:row.acs_device_id};
    const results=await env.DB.batch([
      env.DB.prepare(`UPDATE collector_host_actions SET status='claimed',lease=?,expires_ms=? WHERE tenant_id=? AND node_id=? AND id=? AND status='pending' AND expires_ms>?
        AND EXISTS(SELECT 1 FROM collector_hosts WHERE tenant_id=? AND id=? AND enabled=1 AND token_hash=?)
        AND EXISTS(SELECT 1 FROM customer_router_support_settings WHERE tenant_id=? AND enabled=1)
        AND EXISTS(SELECT 1 ${taskJoins} WHERE ${taskConditions(row.operation)})
        AND (SELECT count(*) FROM collector_host_actions busy WHERE busy.tenant_id=? AND busy.node_id=? AND busy.status='claimed'
          AND busy.operation IN ('cpe-inspect','cpe-reboot','cpe-wifi') AND busy.expires_ms>?)<?`)
        .bind(lease,expires,s.tenant,s.nodeId,row.id,now,s.tenant,s.nodeId,s.tokenHash,s.tenant,...taskBindings(s,row.id),s.tenant,s.nodeId,now,settings.concurrency),
      env.DB.prepare(`UPDATE customer_router_support_tasks SET dispatch_json=? WHERE tenant_id=? AND action_id=?
        AND EXISTS(SELECT 1 FROM collector_host_actions WHERE tenant_id=? AND id=? AND status='claimed' AND lease=?)`).bind(JSON.stringify(snapshot),s.tenant,row.id,s.tenant,row.id,lease)
    ]);
    if(!results[0].meta.changes){
      const busy=await env.DB.prepare("SELECT count(*) n FROM collector_host_actions WHERE tenant_id=? AND node_id=? AND status='claimed' AND operation IN ('cpe-inspect','cpe-reboot','cpe-wifi') AND expires_ms>?").bind(s.tenant,s.nodeId,Date.now()).first<{n:number}>();
      if(Number(busy?.n||0)>=settings.concurrency)return json({job:null,limits});
      continue; // A competing poll claimed this target; try the next snapshot, never redeliver it.
    }
    // Credentials are disclosed only after the authenticated node owns this exact lease.
    try{
      const credentials=await unseal(env,[s.tenant,row.connector_id,s.nodeId],row.credentials_ciphertext);
      const desired=row.operation==="cpe-wifi"?await unseal(env,[s.tenant,row.batch_id,"wifi"],row.desired_ciphertext):{};
      return json({limits,job:{id:row.id,lease,operation:row.operation,target:row.target,expires_ms:expires,cpe:{
        session_id:row.id,profile_revision:row.profile_revision,device_id:row.acs_device_id,expected_serial:row.expected_serial,
        expected_manufacturer:row.expected_manufacturer,expected_product_class:row.expected_product_class||undefined,
        acs:{url:row.acs_url,...credentials},wifi:{ssid_path:row.ssid_path,password_path:row.password_path,...desired},limits
      }}});
    }catch(error){
      await env.DB.prepare("UPDATE collector_host_actions SET status='failed',result='Encrypted connector or command configuration is unavailable' WHERE tenant_id=? AND id=? AND status='claimed' AND lease=?")
        .bind(s.tenant,row.id,lease).run();
      return json({job:null,limits});
    }
  }
  return json({job:null,limits});
}
export async function authorizeCpeSupportJob(env:CustomerRouterSupportEnv,s:CpeSupportNodeScope,body:Body){
  await nodeFence(env,s);const id=text(body.id,36),lease=text(body.lease,36);
  if(!uuid.test(id)||!uuid.test(lease))fail(400,"Invalid CPE lease");
  const settings=await readCustomerRouterSupportSettings(env,s.tenant),row=await currentTask(env,s,id),now=Date.now();
  if(!settings.enabled||!row||row.status!=="claimed"||row.lease!==lease||row.expires_ms<=now)fail(409,"CPE authorization expired or device scope changed");
  const r=await env.DB.prepare(`UPDATE customer_router_support_tasks SET authorized_ms=? WHERE tenant_id=? AND action_id=?
    AND EXISTS(SELECT 1 FROM collector_host_actions WHERE tenant_id=? AND id=? AND node_id=? AND status='claimed' AND lease=? AND expires_ms>?)
    AND EXISTS(SELECT 1 FROM customer_router_support_settings WHERE tenant_id=? AND enabled=1)
    AND EXISTS(SELECT 1 ${taskJoins} WHERE ${taskConditions(row.operation)})`)
    .bind(now,s.tenant,id,s.tenant,id,s.nodeId,lease,now,s.tenant,...taskBindings(s,id)).run();
  if(!r.meta.changes)fail(409,"CPE authorization changed");return json({authorized:true,expires_ms:row.expires_ms});
}
function evidence(value:unknown){
  if(!value||typeof value!=="object"||Array.isArray(value))fail(400,"CPE receipt required");
  const v=value as Body,state=String(v.state);if(!["verified","acknowledged","pending_cancelled","uncertain","failed"].includes(state))fail(400,"Invalid CPE result state");
  const out:Record<string,any>={state};
  for(const [key,max] of [["serial",160],["manufacturer",160],["product_class",160],["firmware",160],["task_id",160],["last_inform",64],["last_inform_before",64]] as const){
    if(v[key]!==undefined){const val=text(v[key],max);if(!val)fail(400,"Invalid CPE evidence field");out[key]=val;}
  }
  for(const key of ["uptime","uptime_before"]){if(v[key]!==undefined){if(typeof v[key]!=="number"||!Number.isFinite(v[key])||(v[key] as number)<0)fail(400,"Invalid uptime evidence");out[key]=v[key];}}
  if(v.capabilities&&typeof v.capabilities==="object"){const cap=v.capabilities as Body;out.capabilities={reboot:cap.reboot===true,wifi:cap.wifi===true};}
  if(v.wifi&&typeof v.wifi==="object"){const w=v.wifi as Body;out.wifi={ssid_path:parameterPath(w.ssid_path),password_path:parameterPath(w.password_path),ssid_writable:w.ssid_writable===true,password_writable:w.password_writable===true};}
  return out;
}
export async function ackCpeSupportJob(env:CustomerRouterSupportEnv,s:CpeSupportNodeScope,body:Body){
  await nodeFence(env,s);const id=text(body.id,36),lease=text(body.lease,36);if(!uuid.test(id)||!uuid.test(lease)||typeof body.ok!=="boolean")fail(400,"Invalid CPE acknowledgement");
  const e=evidence(body.evidence),wire=JSON.stringify(e),row=await env.DB.prepare(`SELECT a.status,a.lease,a.operation,m.batch_id,m.inventory_id,m.dispatch_json,m.authorized_ms,m.evidence_json
    FROM collector_host_actions a JOIN customer_router_support_tasks m ON m.tenant_id=a.tenant_id AND m.action_id=a.id
    WHERE a.tenant_id=? AND a.node_id=? AND a.id=? AND a.lease=?`).bind(s.tenant,s.nodeId,id,lease).first<any>();
  if(!row)fail(409,"CPE lease is unavailable");
  if(row.evidence_json){if(row.evidence_json!==wire)fail(409,"CPE receipt already recorded");return json({accepted:true,already_recorded:true});}
  // Late receipts record the exact prior lease's outcome; they never grant execution authority.
  if(!["claimed","expired"].includes(row.status))fail(409,"CPE action is no longer awaiting a receipt");
  const snapshot=safeJson(row.dispatch_json),verified=e.state==="verified";
  if(verified||e.state==="acknowledged"){
    if(!row.authorized_ms||!body.ok||e.serial!==snapshot.expected_serial||normalizedManufacturer(e.manufacturer)!==snapshot.expected_manufacturer||
      snapshot.expected_product_class&&e.product_class!==snapshot.expected_product_class)fail(409,"CPE receipt identity or authorization did not match");
    if(!Number.isFinite(Date.parse(e.last_inform||"")))fail(400,"Fresh device contact evidence required");
    if(Date.parse(e.last_inform)>Date.now()+5000)fail(409,"Device contact evidence is in the future");
    if(verified&&Date.parse(e.last_inform)<row.authorized_ms-5000)fail(409,"CPE evidence predates the authorized check");
  }
  if(verified&&row.operation==="cpe-inspect"){
    if(!e.capabilities||e.capabilities.reboot!==true)fail(400,"Verified capabilities required");
    if(e.capabilities.wifi&&(!snapshot.ssid_path||!snapshot.password_path||e.wifi?.ssid_path!==snapshot.ssid_path||e.wifi?.password_path!==snapshot.password_path||!e.wifi?.ssid_writable||!e.wifi?.password_writable))fail(409,"Wi-Fi capability proof differs from the configured parameters");
  }
  if(verified&&row.operation==="cpe-reboot"&&(!(typeof e.uptime==="number"&&typeof e.uptime_before==="number"&&e.uptime<e.uptime_before)||
    !Number.isFinite(Date.parse(e.last_inform_before||""))||Date.parse(e.last_inform)<=Date.parse(e.last_inform_before)))fail(409,"Reboot completion requires newer contact and verified uptime reset");
  const message=verified?"Device operation verified":e.state==="acknowledged"?"Device accepted operation; completion not verified":e.state==="pending_cancelled"?"ACS queued then cancelled; execution remains unconfirmed":e.state==="uncertain"?"Outcome uncertain; inspect before retrying":"Device operation failed";
  const statements:D1PreparedStatement[]=[
    env.DB.prepare(`UPDATE customer_router_support_tasks SET result_state=?,evidence_json=?,finished_ms=? WHERE tenant_id=? AND action_id=? AND evidence_json IS NULL
      AND EXISTS(SELECT 1 FROM collector_host_actions WHERE tenant_id=? AND node_id=? AND id=? AND lease=? AND status IN ('claimed','expired'))`)
      .bind(e.state,wire,Date.now(),s.tenant,id,s.tenant,s.nodeId,id,lease),
    env.DB.prepare(`UPDATE collector_host_actions SET status=?,result=? WHERE tenant_id=? AND node_id=? AND id=? AND lease=? AND status IN ('claimed','expired')
      AND EXISTS(SELECT 1 FROM customer_router_support_tasks WHERE tenant_id=? AND action_id=? AND evidence_json=?)`)
      .bind(verified?"passed":"failed",message,s.tenant,s.nodeId,id,lease,s.tenant,id,wire)
  ];
  if(verified&&row.operation==="cpe-inspect")statements.push(env.DB.prepare(`UPDATE customer_router_support_profiles SET verified_at=datetime(?),verified_connector_revision=?,capabilities=?,last_evidence=?,updated_at=CURRENT_TIMESTAMP
    WHERE tenant_id=? AND inventory_id=? AND revision=? AND connector_id=? AND expected_serial=? AND expected_manufacturer=?
      AND EXISTS(SELECT 1 FROM customer_router_support_connectors WHERE tenant_id=? AND id=? AND revision=? AND enabled=1)
      AND EXISTS(SELECT 1 FROM customer_router_support_tasks WHERE tenant_id=? AND action_id=? AND evidence_json=?)`)
    .bind(e.last_inform,snapshot.connector_revision,JSON.stringify(e.capabilities),wire,s.tenant,row.inventory_id,snapshot.profile_revision,snapshot.connector_id,snapshot.expected_serial,snapshot.expected_manufacturer,s.tenant,snapshot.connector_id,snapshot.connector_revision,s.tenant,id,wire));
  if(!verified)statements.push(env.DB.prepare(`UPDATE customer_router_support_profiles SET verified_at=NULL,verified_connector_revision=NULL,capabilities='{}',last_evidence=?,updated_at=CURRENT_TIMESTAMP
    WHERE tenant_id=? AND inventory_id=? AND revision=? AND connector_id=? AND EXISTS(
      SELECT 1 FROM customer_router_support_tasks WHERE tenant_id=? AND action_id=? AND evidence_json=?)`)
    .bind(wire,s.tenant,row.inventory_id,snapshot.profile_revision,snapshot.connector_id,s.tenant,id,wire));
  statements.push(env.DB.prepare(`INSERT INTO collector_host_audit(tenant_id,node_id,action_id,event) SELECT ?,?,?,? WHERE NOT EXISTS(
    SELECT 1 FROM collector_host_audit WHERE tenant_id=? AND node_id=? AND action_id=? AND event=?)
    AND EXISTS(SELECT 1 FROM customer_router_support_tasks WHERE tenant_id=? AND action_id=? AND evidence_json=?)`).bind(s.tenant,s.nodeId,id,"cpe.receipt."+e.state,s.tenant,s.nodeId,id,"cpe.receipt."+e.state,s.tenant,id,wire));
  const results=await env.DB.batch(statements);
  if(!results[0].meta.changes){const current=await env.DB.prepare("SELECT evidence_json FROM customer_router_support_tasks WHERE tenant_id=? AND action_id=?").bind(s.tenant,id).first<{evidence_json:string}>();if(current?.evidence_json!==wire)fail(409,"CPE receipt already recorded");}
  await reconcileCpeSupportJobs(env,s.tenant,s.nodeId);
  return json({accepted:true,result_state:e.state});
}

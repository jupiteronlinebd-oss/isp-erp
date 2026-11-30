import { isSameOrigin,type AuthEnv } from "./auth.server";
import { getClientSession } from "./client-auth.server";
import { readGatewayTenant } from "../../workers/lib/gateway-credential-vault";
import { published } from "./ui-settings.server";
import { customerGraceSql } from "./customer-grace";
import { readHrmTimeZone } from "./hrm-attendance-reconcile.server";

export type PublicBillEnv=AuthEnv & { PUBLIC_BILL_RATE_HMAC_KEY?:string };
type PortalRow={tenant_id:string;tenant_slug:string;origin:string;revision:number};
export type PublicBillTenant={tenantId:string;slug:string;origin:string;companyName:string;logoPath:string|null;supportPhone:string|null;revision:number};

const maxBody=1024, windowSeconds=60, globalLimit=240, ipLimit=30;
const slugPattern=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const bodyHeaders={"Cache-Control":"private, no-store, max-age=0","Referrer-Policy":"no-referrer","X-Robots-Tag":"noindex, nofollow","X-Content-Type-Options":"nosniff"};
const reply=(value:unknown,status=200,extra:Record<string,string>={})=>Response.json(value,{status,headers:{...bodyHeaders,...extra}});
export const publicBillSlug=(v:unknown):v is string=>typeof v==="string"&&slugPattern.test(v);
export const publicBillLogo=(v:unknown):v is string=>typeof v==="string"&&/^\/ui-assets\/a[a-f0-9-]{36}$/.test(v);
export const publicBillSupportPhone=(v:unknown):v is string=>typeof v==="string"&&/^\+?[0-9]{7,15}$/.test(v);
export function publicBillOrigin(value:string):boolean{
 try { const u=new URL(value); return u.origin===value && u.protocol==="https:" && !u.port && u.hostname.includes(".") && u.hostname.split(".").every(x=>slugPattern.test(x)) && /[a-z]/.test(u.hostname.split(".").at(-1)||""); }
 catch { return false; }
}
const marker=(tenantId:string,origin:string)=>JSON.stringify([tenantId,origin]);
export async function publicBillInstallation(env:PublicBillEnv,origin:string){
 if(!publicBillOrigin(origin))return null;
 const tenantId=await readGatewayTenant(env.DB);
 if(!tenantId)return null;
 // Independent binding proof. A sibling installation's cache cannot authorize
 // auth tokens with colliding numeric customer IDs. Never set via a portal form.
 const proof=await env.CACHE.get("public-bill:tenant-origin:v1");
 return proof===marker(tenantId,origin)?tenantId:null;
}
export async function resolvePublicBillTenant(env:PublicBillEnv,request:Request,slug:unknown):Promise<PublicBillTenant|null>{
 if(!publicBillSlug(slug))return null;
 const origin=new URL(request.url).origin;
 const tenantId=await publicBillInstallation(env,origin);
 if(!tenantId)return null;
 const row=await env.DB.prepare(`SELECT p.tenant_id,p.tenant_slug,p.origin,p.revision
  FROM public_bill_portal_settings p JOIN nms_connection_tenant t ON t.singleton=1 AND t.tenant_id=p.tenant_id
  WHERE p.tenant_id=? AND p.tenant_slug=? AND p.origin=? AND p.enabled=1`).bind(tenantId,slug,origin).first<PortalRow>();
 if(!row)return null;
 // Existing published branding remains the only source. A default theme is
 // not proof of that tenant's identity, so do not render another ISP's name.
 const brand=await published(env.DB,env.CACHE);
 const canonical=brand.revision>0?brand.config.branding:null;
 if(!canonical||typeof canonical.companyName!=="string"||!canonical.companyName.trim()||canonical.companyName.length>120)return null;
 const logo=canonical.logoMode==="uploaded"?"/ui-assets/"+canonical.logoAsset:null;
 const support=typeof canonical.helpline==="string"?canonical.helpline.replace(/[ ()-]/g,""):null;
 return {tenantId,slug,origin,companyName:canonical.companyName,logoPath:publicBillLogo(logo)?logo:null,
  supportPhone:publicBillSupportPhone(support)?support:null,revision:row.revision};
}
async function reserve(env:PublicBillEnv,tenant:PublicBillTenant,request:Request,now:number){
 const source=request.headers.get("CF-Connecting-IP")||"";
 if(!source||source.length>45||!/^[0-9a-f.:]+$/i.test(source))return null;
 const secret=env.PUBLIC_BILL_RATE_HMAC_KEY;
 if(typeof secret!=="string"||!/^[a-f0-9]{64}$/i.test(secret))return null;
 const bytes=Uint8Array.from(secret.match(/../g)!,p=>Number.parseInt(p,16));
 const key=await crypto.subtle.importKey("raw",bytes,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const bucket=Array.from(new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(JSON.stringify([tenant.tenantId,source])))),b=>b.toString(16).padStart(2,"0")).join("");
 const w=Math.floor(now/(windowSeconds*1000));
 const counts=(key:string,limit:number)=>env.DB.prepare(`INSERT INTO public_bill_lookup_limits(tenant_id,bucket,window_number,used)
  SELECT ?,?,?,1 WHERE EXISTS(SELECT 1 FROM public_bill_portal_settings WHERE tenant_id=? AND enabled=1 AND revision=?)
  AND (?='global' OR EXISTS(SELECT 1 FROM public_bill_lookup_limits WHERE tenant_id=? AND bucket='global' AND window_number=? AND used<=?))
  ON CONFLICT(tenant_id,bucket,window_number) DO UPDATE SET used=MIN(used+1,?)
  RETURNING used`).bind(tenant.tenantId,key,w,tenant.tenantId,tenant.revision,key,tenant.tenantId,w,globalLimit,limit+1);
 // Do not churn per-IP rows after the global cap. Setting disabled while a
 // request is in flight blocks that request. Stale counters contain hashes only.
 const [global]=await env.DB.batch<{used:number}>([
  counts("global",globalLimit),
  env.DB.prepare(`DELETE FROM public_bill_lookup_limits WHERE rowid IN
   (SELECT rowid FROM public_bill_lookup_limits WHERE tenant_id=? AND window_number<? ORDER BY window_number LIMIT 1000)`).bind(tenant.tenantId,w-2),
 ]);
 if(!global.results?.[0]||global.results[0].used>globalLimit)return false;
 const row=await counts(bucket,ipLimit).first<{used:number}>();
 return !!row&&row.used<=ipLimit;
}
const normalizeMobile=(value:string)=>{
 const s=value.replace(/[ ()-]/g,"").replace(/^00/,"+");
 const local=s.replace(/^(?:\+?88)(?=01[0-9]{9}$)/,"");
 return /^01[0-9]{9}$/.test(local)?local:null;
};
export const maskRegisteredMobile=(v:unknown)=>{
 const n=typeof v==="string"?normalizeMobile(v):null;
 return n?n.slice(0,3)+"****"+n.slice(-3):null;
};
type Lookup={kind:"mine"}|{kind:"username"|"code"|"mobile"|"query";identifier:string};
async function decode(request:Request):Promise<Lookup|null>{
 if((request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase()!=="application/json")return null;
 if(Number(request.headers.get("Content-Length")||0)>maxBody)return null;
 const reader=request.body?.getReader();if(!reader)return null;
 const buffer=new Uint8Array(maxBody);let size=0;
 while(true){
  const part=await reader.read();if(part.done)break;
  if(size+part.value.length>maxBody){await reader.cancel();return null;}
  buffer.set(part.value,size);size+=part.value.length;
 }
 try{
  const value:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(buffer.subarray(0,size)));
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const input=value as Record<string,unknown>;
  if(input.kind==="mine"&&Object.keys(input).length===1)return {kind:"mine"};
  if(Object.keys(input).length===1&&typeof input.query==="string"){
   const identifier=input.query.trim();
   return identifier&&identifier.length<=128&&!/[\x00-\x1f\x7f]/.test(identifier)?{kind:"query",identifier}:null;
  }
  if(!["username","code","mobile"].includes(String(input.kind))||typeof input.identifier!=="string")return null;
  const id=input.identifier.trim();
  if(!id||id.length>128||/[\x00-\x1f\x7f]/.test(id))return null;
  const kind=input.kind as "username"|"code"|"mobile";
  const identifier=kind==="mobile"?normalizeMobile(id):id;
  return identifier?{kind,identifier}:null;
 }catch{return null;}
}

type CustomerProjection={name:string;client_code:string;pppoe_username:string|null;phone:string|null;package_name:string|null;speed_mbps:number|null;status:string;expire_date:string|null;monthly_bill:number;grace_until:string|null;is_vip:number};
type Ledger={previous_minor:number;current_minor:number;discount_minor:number;last_payment:string|null;payments_count:number;paid_minor:number};
function dateOnly(iso:string|null):string|null{
 const ymd=typeof iso==="string"?iso.slice(0,10):"";
 if(!/^\d{4}-\d{2}-\d{2}$/.test(ymd))return null;
 const date=Date.parse(ymd+"T00:00:00Z");
 return Number.isFinite(date)&&new Date(date).toISOString().slice(0,10)===ymd?ymd:null;
}
function workDate(now:number,timeZone:string){
 const components=Object.fromEntries(new Intl.DateTimeFormat("en",{year:"numeric",month:"2-digit",day:"2-digit",timeZone}).formatToParts(now).map(x=>[x.type,x.value]));
 return components.year+"-"+components.month+"-"+components.day;
}
const normalized=(value:string|null)=>typeof value==="string"?value.toLowerCase().trim():"";
export async function servePublicBillLookup(request:Request,env:PublicBillEnv,slug:string,now=Date.now()):Promise<Response>{
 if(request.method!=="POST")return reply({status:"method_not_allowed"},405,{Allow:"POST"});
 if(!isSameOrigin(request))return reply({status:"forbidden"},403);
 try{
  const tenant=await resolvePublicBillTenant(env,request,slug);
  if(!tenant)return reply({status:"not_available"},404);
  const budget=await reserve(env,tenant,request,now);
  if(budget===null)return reply({status:"unavailable"},503);
  if(!budget)return reply({status:"rate_limited"},429,{"Retry-After":String(windowSeconds)});
  const lookup=await decode(request);
  if(!lookup)return reply({status:"invalid_request"},400);
  // An identifier is never evidence of identity. No database candidate search
  // and no distinguishable account-not-found response for anonymous callers.
  const session=await getClientSession(env,request,{throwOnError:true});
  if(!session)return reply({status:"verification_required"});
  // Legacy canonical customers have no tenant_id column. Read only the session
  // owner's row in the independently tenant-bound database plus a SQL proof.
  const owner=env.DB.prepare(`SELECT c.name,c.client_code,COALESCE(NULLIF(c.pppoe_username,''),c.username) AS pppoe_username,c.phone,p.name AS package_name,p.speed_mbps,
    c.status,c.expire_date,c.monthly_bill,c.is_vip,${customerGraceSql} AS grace_until
    FROM customers c LEFT JOIN packages p ON p.id=c.package_id
    JOIN nms_connection_tenant t ON t.singleton=1 AND t.tenant_id=?
    JOIN public_bill_portal_settings cfg ON cfg.tenant_id=t.tenant_id AND cfg.enabled=1 AND cfg.revision=?
    WHERE c.id=? AND c.archived_at IS NULL`).bind(tenant.tenantId,tenant.revision,session.customerId);
  const row=await owner.first<CustomerProjection>();
  if(!row)return reply({status:"verification_required"});
  if(lookup.kind!=="mine"){
   const matchesText=(value:string|null)=>Boolean(normalized(value))&&normalized(value)===normalized(lookup.identifier);
   const phone=normalizeMobile(row.phone||"");
   const mobile=phone!==null&&phone===normalizeMobile(lookup.identifier);
   const match=lookup.kind==="mobile"?mobile:lookup.kind==="code"?matchesText(row.client_code):lookup.kind==="username"?matchesText(row.pppoe_username):mobile||matchesText(row.client_code)||matchesText(row.pppoe_username);
   if(!match)return reply({status:"no_match"});
  }
  const zone=await readHrmTimeZone(env.DB);
  const day=workDate(now,zone),month=day.slice(0,7);
  const ledger=await env.DB.prepare(`WITH eligible AS (
    SELECT i.id,i.status,CAST(ROUND(i.amount*100) AS INTEGER) AS amount_minor,
      COALESCE(i.billing_period,substr(i.issue_date,1,7)) AS period
    FROM invoices i JOIN customers c ON c.id=i.customer_id AND c.archived_at IS NULL
    JOIN nms_connection_tenant t ON t.singleton=1 AND t.tenant_id=?
    JOIN public_bill_portal_settings cfg ON cfg.tenant_id=t.tenant_id AND cfg.enabled=1 AND cfg.revision=?
    WHERE i.customer_id=? AND i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue','paid')
   ), posted AS (
    SELECT p.invoice_id,COALESCE(SUM(CAST(ROUND((p.amount+COALESCE(p.discount_amount,0))*100) AS INTEGER)),0) AS settled_minor,
      COALESCE(SUM(CAST(ROUND(COALESCE(p.discount_amount,0)*100) AS INTEGER)),0) AS discount_minor,
      MAX(p.payment_date) AS last_payment,COUNT(*) AS payments_count,
      SUM(CAST(ROUND(p.amount*100) AS INTEGER)) AS paid_minor
    FROM payments p JOIN eligible e ON e.id=p.invoice_id
    WHERE p.customer_id=? AND p.payment_status='completed' GROUP BY p.invoice_id
   )
   SELECT COALESCE(SUM(CASE WHEN e.period<? AND e.status<>'paid' THEN MAX(0,e.amount_minor-COALESCE(p.settled_minor,0)) END),0) AS previous_minor,
    COALESCE(SUM(CASE WHEN e.period=? AND e.status<>'paid' THEN MAX(0,e.amount_minor-COALESCE(p.settled_minor,0)) END),0) AS current_minor,
    COALESCE(SUM(CASE WHEN e.period=? THEN p.discount_minor END),0) AS discount_minor,
    MAX(p.last_payment) AS last_payment,COALESCE(SUM(p.payments_count),0) AS payments_count,COALESCE(SUM(p.paid_minor),0) AS paid_minor
   FROM eligible e LEFT JOIN posted p ON p.invoice_id=e.id
   HAVING EXISTS (SELECT 1 FROM public_bill_portal_settings WHERE tenant_id=? AND enabled=1 AND revision=?)`)
   .bind(tenant.tenantId,tenant.revision,session.customerId,session.customerId,month,month,month,tenant.tenantId,tenant.revision)
   .first<Ledger>();
  if(!ledger)return reply({status:"not_available"},404);
  const expiryDate=dateOnly(row.expire_date),graceEnd=dateOnly(row.grace_until);
  return reply({status:"verified",bill:{
   customerName:row.name,customerCode:row.client_code,username:row.pppoe_username,maskedMobile:maskRegisteredMobile(row.phone),
   packageName:row.package_name,speed:typeof row.speed_mbps==="number"&&row.speed_mbps>0?row.speed_mbps+" Mbps":null,
   connectionStatus:row.status!=="active"?"Unknown":row.is_vip===1?"Active":!expiryDate?"Unknown":expiryDate<day&&(!graceEnd||graceEnd<day)?"Expired":"Active",
   expiryDate,monthlyBill:row.monthly_bill||0,previousDue:ledger.previous_minor/100,discount:ledger.discount_minor/100,
   totalPayable:(ledger.current_minor+ledger.previous_minor)/100,lastPaymentDate:dateOnly(ledger.last_payment),paymentHistory:{count:ledger.payments_count,totalPaid:ledger.paid_minor/100},
  },payPath:null});
 }catch{return reply({status:"unavailable"},503);}
}

export async function readPublicBillSettings(env:PublicBillEnv,request:Request){
 try{
  const tenantId=await publicBillInstallation(env,new URL(request.url).origin);
  if(!tenantId)return {ready:false,settings:null};
  const settings=await env.DB.prepare(`SELECT tenant_slug,enabled,revision
    FROM public_bill_portal_settings WHERE tenant_id=?`).bind(tenantId).first<
     Pick<PortalRow,"tenant_slug"|"revision">&{enabled:number}>();
  return {ready:/^[a-f0-9]{64}$/i.test(env.PUBLIC_BILL_RATE_HMAC_KEY||""),settings};
 }catch{return {ready:false,settings:null};}
}
export async function savePublicBillSettings(env:PublicBillEnv,request:Request,form:FormData,staffId:number){
 const origin=new URL(request.url).origin;
 const tenantId=await publicBillInstallation(env,origin);
 if(!tenantId)return {ok:false as const,status:503,error:"Verified portal hostname and isolated DB/KV bindings are required."};
 const field=(name:string)=>{const v=form.get(name);return typeof v==="string"?v.trim():"";};
 const slug=field("bill_portal_slug");
 const enabled=field("bill_portal_enabled")==="on",revision=Number(field("bill_portal_rev"));
 if(!publicBillSlug(slug)||!Number.isSafeInteger(revision)||revision<0)
  return {ok:false as const,status:400,error:"Enter a valid tenant slug."};
 if(enabled&&!/^[a-f0-9]{64}$/i.test(env.PUBLIC_BILL_RATE_HMAC_KEY||""))
  return {ok:false as const,status:503,error:"Portal rate-limiting secret is not configured."};
 if(enabled&&!(await published(env.DB,env.CACHE)).revision)
  return {ok:false as const,status:409,error:"Publish your company branding in the existing ERP Customizer before enabling the lookup page."};
 const [saved]=await env.DB.batch([
  env.DB.prepare(`INSERT INTO public_bill_portal_settings(tenant_id,tenant_slug,origin,enabled,updated_by)
   SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM nms_connection_tenant WHERE singleton=1 AND tenant_id=?)
    AND (EXISTS (SELECT 1 FROM public_bill_portal_settings WHERE tenant_id=? AND revision=?) OR (?=0 AND NOT EXISTS (SELECT 1 FROM public_bill_portal_settings WHERE tenant_id=?)))
   ON CONFLICT(tenant_id) DO UPDATE SET tenant_slug=excluded.tenant_slug,origin=excluded.origin,enabled=excluded.enabled,
    revision=public_bill_portal_settings.revision+1,updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP
   WHERE public_bill_portal_settings.revision=?`).bind(tenantId,slug,origin,enabled?1:0,staffId,tenantId,tenantId,revision,revision,tenantId,revision),
  env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
   SELECT ?,'payments.public_bill_portal.settings','payments','portal',?,? WHERE changes()=1`)
   .bind(staffId,tenantId,JSON.stringify({enabled,slug,origin})),
 ]);
 return saved.meta.changes===1?{ok:true as const}:{ok:false as const,status:409,error:"Portal settings changed. Refresh before saving again."};
}

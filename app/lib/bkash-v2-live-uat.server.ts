// Production UAT is an expiring allowlist, not a general live-mode switch.
type DbEnv={DB:D1Database};
type Invoice={id:number;amountMinor:number};
export type LiveUatScope={version:1;tenant:string;customerId:number;clientCode:string;issuedAtMs:number;expiresAtMs:number;revision:string;invoices:Invoice[]};
type Approved={scope:LiveUatScope;raw:string};
const ttl=24*60*60*1000;
export const liveUatKey=(tenant:string)=>"payments:bkash-v2:live-uat:v1:"+tenant;
const positive=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
const code=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=128&&v===v.trim();
function cases(invoices:Invoice[]){
 const a=invoices.map(i=>i.amountMinor).sort((x,y)=>x-y);
 return a.length===3&&a[0]===a[1]&&a[2]>a[1];
}
export function parseLiveUat(raw:string,tenant:string,now=Date.now()):LiveUatScope|null{
 try{
  const x=JSON.parse(raw) as Partial<LiveUatScope>;
  if(!x||x.version!==1||x.tenant!==tenant||!positive(x.customerId)||!code(x.clientCode)||
   !positive(x.issuedAtMs)||!positive(x.expiresAtMs)||x.expiresAtMs-x.issuedAtMs!==ttl||
   x.issuedAtMs>now||x.expiresAtMs<=now||typeof x.revision!=="string"||!/^[0-9a-f-]{36}$/i.test(x.revision)||
   !Array.isArray(x.invoices)||x.invoices.length!==3||x.invoices.some(i=>!i||!positive(i.id)||!positive(i.amountMinor))||
   new Set(x.invoices.map(i=>i.id)).size!==3||!cases(x.invoices))return null;
  return x as LiveUatScope;
 }catch{return null;}
}
export async function readLiveUat(e:DbEnv,tenant:string):Promise<Approved|null>{
 try{
  const row=await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(liveUatKey(tenant)).first<{value:string}>();
  const scope=row&&parseLiveUat(row.value,tenant);
  return row&&scope?{scope,raw:row.value}:null;
 }catch{return null;}
}
// Use the exact same outstanding amount and pending-payment conditions as the
// existing V2 checkout. Never trust the amount or customer identity from JSON.
const dueSql="SELECT ROUND((i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='completed'),0))*100) AS due FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=? AND i.customer_id=? AND c.client_code=? COLLATE BINARY AND i.archived_at IS NULL AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='pending')";
async function currentDue(e:DbEnv,id:number,customerId:number,clientCode:string){
 const row=await e.DB.prepare(dueSql).bind(id,customerId,clientCode).first<{due:number}>();
 return row&&positive(row.due)?row.due:null;
}
export async function eligibleLiveUat(e:DbEnv,tenant:string,customerId:number,clientCode?:string):Promise<{approval:Approved;invoices:Invoice[]}|null>{
 const approval=await readLiveUat(e,tenant);
 if(!approval||approval.scope.customerId!==customerId||clientCode!==undefined&&approval.scope.clientCode!==clientCode)return null;
 try{
  const customer=await e.DB.prepare("SELECT 1 FROM customers WHERE id=? AND client_code=? COLLATE BINARY AND archived_at IS NULL").bind(customerId,approval.scope.clientCode).first();
  if(!customer)return null;
  const invoices:Invoice[]=[];
  for(const i of approval.scope.invoices)if(await currentDue(e,i.id,customerId,approval.scope.clientCode)===i.amountMinor)invoices.push(i);
  return {approval,invoices};
 }catch{return null;}
}
export async function authorizeLiveUat(e:DbEnv,tenant:string,customerId:number|null,invoiceId:number|null,amount:number,clientCode?:string){
 if(!positive(customerId)||!positive(invoiceId)||!positive(amount))return null;
 const eligible=await eligibleLiveUat(e,tenant,customerId,clientCode);
 return eligible?.invoices.some(i=>i.id===invoiceId&&i.amountMinor===amount)?eligible.approval:null;
}
// Embed this condition in the existing atomic checkout reservation. Revocation,
// expiry, a changed customer/invoice, or an updated balance rolls back the
// reservation via its existing NOT NULL constraint. No repeat provider Create.
export function liveUatReservation(approved:Approved,invoiceId:number,amount:number){
 const s=approved.scope;
 return {condition:"EXISTS(SELECT 1 FROM settings WHERE key=? AND value=? AND ?>(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))) AND EXISTS(SELECT 1 FROM ("+dueSql+") WHERE due=?)",bindings:[liveUatKey(s.tenant),approved.raw,s.expiresAtMs,invoiceId,s.customerId,s.clientCode,amount]};
}
// Creating a policy is a separate explicit owner action. Validate three
// existing invoices only; no customer, invoice or payment is created here.
export async function prepareLiveUat(e:DbEnv,tenant:string,customerCode:unknown,ids:unknown):Promise<LiveUatScope|null>{
 if(!code(customerCode)||!Array.isArray(ids)||ids.length!==3||!ids.every(positive)||new Set(ids).size!==3)return null;
 const rows=(await e.DB.prepare("SELECT id FROM customers WHERE client_code=? COLLATE BINARY AND archived_at IS NULL LIMIT 2").bind(customerCode).all<{id:number}>()).results;
 if(rows.length!==1||!positive(rows[0].id))return null;
 const customerId=rows[0].id,invoices:Invoice[]=[];
 for(const id of ids){const amountMinor=await currentDue(e,id,customerId,customerCode);if(amountMinor===null)return null;invoices.push({id,amountMinor});}
 if(!cases(invoices))return null;
 const issuedAtMs=Date.now();
 return {version:1,tenant,customerId,clientCode:customerCode,issuedAtMs,expiresAtMs:issuedAtMs+ttl,revision:crypto.randomUUID(),invoices};
}
export async function liveUatLinkAvailable(e:DbEnv,tenant:string,customerId:number,clientCode:string){
 const scope=await eligibleLiveUat(e,tenant,customerId,clientCode);
 if(!scope?.invoices.length)return false;
 try{return !!await e.DB.prepare("SELECT 1 FROM bkash_v2_mode_control m JOIN bkash_v2_settings s ON s.tenant_id=m.tenant_id AND s.environment=m.environment WHERE m.tenant_id=? AND m.environment='live' AND m.enabled=1 AND s.enabled=1 AND s.auto_settle=1").bind(tenant).first();}catch{return false;}
}

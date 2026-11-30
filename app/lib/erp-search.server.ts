import { hasPermission, type StaffSession } from "./auth.server";
import { findVerifiedSessionCustomers,parseSessionSearch } from "./online-client-monitoring.server";
import { columnNames } from "./list-layout";
import { readListLayout } from "./list-layout.server";
import { mergeTable,tableSettings } from "./ui-table.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";
import { normalizeErpSearch, type ErpSearchKey,type ErpSearchGroup,type ErpSearchResponse } from "./erp-search.shared";

type Row={id:number;label:string|null;detail?:string|null;customer?:number;code?:string|null;period?:string|null;day?:string|null};
type Source={key:ErpSearchKey;allowed:boolean;sql:string;args:(string|number)[];url:(r:Row)=>string|null};
const periodOk=(period:unknown):period is string=>typeof period==="string"&&/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/.test(period);
const dayOk=(day:unknown):day is string=>typeof day==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(day);
const bindUrl=(path:string,params:Record<string,string>)=>path+"?"+new URLSearchParams(params);
const positive=(id:unknown):id is number=>typeof id==="number"&&Number.isSafeInteger(id)&&id>0;

export async function searchErp(db:D1Database,session:StaffSession,input:unknown,category?:ErpSearchKey):Promise<ErpSearchResponse>{
 const q=normalizeErpSearch(input);
 if([...q].length<2)return {groups:[],unavailable:[]};
 const admin=session.role==="admin"||session.role==="super_admin";
 const permits=(permission:string)=>hasPermission(session,permission);
 const scope=admin?"1=1":STAFF_CUSTOMER_SCOPE_SQL;
 const scopeArgs=admin?[]:[session.staffId];
 const scopeNetwork=(alias:"r"|"d")=>admin?"1=1":`EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=${alias}.branch_id AND (s.pop_id IS NULL OR s.pop_id=${alias}.pop_id))`;
 const scopeStaff=admin?"1=1":`s.role NOT IN ('admin','super_admin') AND EXISTS(SELECT 1 FROM staff_branch_scopes m JOIN staff_branch_scopes v ON v.branch_id=m.branch_id AND (v.pop_id IS NULL OR v.pop_id=m.pop_id) WHERE m.staff_id=s.id AND v.staff_id=?)`;
 // D1 caps LIKE patterns at 50 bytes. Bind literal text so long Bangla names and symbols work.
 const any=(fields:string[])=>fields.map(f=>`instr(lower(COALESCE(CAST(${f} AS TEXT),'')), lower(?)) > 0`).join(" OR ");
 const by=(fields:string[])=>fields.map(()=>q);
 const customerFields=["c.name","c.client_code","c.username","c.phone","c.mobile_number","c.email"];
 const invoiceFields=["i.invoice_number","c.name","c.client_code","c.username"];
 const paymentFields=["p.reference","p.transaction_id","i.invoice_number","c.name","c.client_code","c.username"];
 const ticketFields=["t.ticket_number","t.subject","c.name","c.client_code"];
 const staffFields=["s.name","hp.employee_code","s.department","hp.designation","s.email","s.phone"];
 const routersFields=["r.name"];
 const netFields=["d.name","COALESCE(d.vendor,d.brand)","d.model"];
 const invFields=["it.name","it.sku","it.category"];
 const sources:Source[]=[
  {key:"customers",allowed:permits("customers.view"),sql:`SELECT c.id,c.name label,COALESCE(c.client_code,'') detail
   FROM customers c WHERE c.archived_at IS NULL AND ${scope} AND (${any(customerFields)}) ORDER BY c.id DESC LIMIT ?`,
   args:[...scopeArgs,...by(customerFields)],url:r=>"/customers/"+r.id},
  {key:"invoices",allowed:permits("billing.view"),sql:`SELECT i.id,i.invoice_number label,c.name detail,
   i.customer_id customer,COALESCE(i.billing_period,substr(i.issue_date,1,7)) period
   FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.archived_at IS NULL AND c.archived_at IS NULL
   AND ${scope} AND (${any(invoiceFields)}) ORDER BY i.id DESC LIMIT ?`,args:[...scopeArgs,...by(invoiceFields)],
   url:r=>positive(r.customer)&&periodOk(r.period)?bindUrl("/billing",{customer_id:String(r.customer),period:r.period,invoice_id:String(r.id)}):null},
  {key:"payments",allowed:permits("payments.view"),sql:`SELECT p.id,COALESCE(NULLIF(p.transaction_id,''),NULLIF(p.reference,''),'#'||p.id) label,c.name detail,
   date(p.payment_date) day FROM payments p JOIN customers c ON c.id=p.customer_id
   LEFT JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id AND i.archived_at IS NULL
   WHERE c.archived_at IS NULL AND ${scope}
    AND (lower(p.payment_status)<>'rejected' OR NOT EXISTS(SELECT 1 FROM erp_audit_logs a WHERE a.entity_type='payment' AND a.entity_id=CAST(p.id AS TEXT) AND a.module='payments' AND a.action='payment.deleted'))
    AND (${any(paymentFields)}) ORDER BY p.id DESC LIMIT ?`,args:[...scopeArgs,...by(paymentFields)],
   url:r=>dayOk(r.day)?bindUrl("/billing/collections",{period:"daily",period_value:r.day,payment_id:String(r.id)}):null},
  {key:"tickets",allowed:admin,sql:`SELECT t.id,COALESCE(NULLIF(t.ticket_number,''),'#'||t.id) label,t.subject detail
   FROM tickets t LEFT JOIN customers c ON c.id=t.customer_id WHERE (${any(ticketFields)}) ORDER BY t.id DESC LIMIT ?`,args:by(ticketFields),
   url:r=>bindUrl("/support",{ticket_id:String(r.id)})},
  {key:"staff",allowed:permits("hrm.staff.view"),sql:`SELECT s.id,s.name label,hp.employee_code detail
   FROM staff s LEFT JOIN hrm_staff_profiles hp ON hp.staff_id=s.id WHERE ${scopeStaff} AND (${any(staffFields)}) ORDER BY s.is_active DESC,s.id DESC LIMIT ?`,
   args:[...scopeArgs,...by(staffFields)],url:r=>bindUrl("/modules/hrm-staff",{staff_id:String(r.id)})},
  {key:"routers",allowed:permits("network.mikrotik.view"),sql:`SELECT r.id,r.name label,'' detail FROM erp_mikrotik_routers r
   WHERE r.is_active=1 AND NOT EXISTS(SELECT 1 FROM erp_mikrotik_router_visibility v WHERE v.router_id=r.id AND v.is_hidden=1) AND ${scopeNetwork("r")} AND (${any(routersFields)}) ORDER BY r.id DESC LIMIT ?`,
   args:[...scopeArgs,...by(routersFields)],url:r=>bindUrl("/modules/mikrotik",{router_id:String(r.id)})},
  ...([["olt","network.olt.view","olt"],["switches","network.switch.view","switch"]] as const).map(([key,permission,type]):Source=>({
   key,allowed:permits(permission),sql:`SELECT d.id,d.name label,COALESCE(d.vendor,d.brand,'') detail FROM network_devices d
    WHERE lower(coalesce(d.device_type,d.type,''))=? AND lower(coalesce(d.status,''))<>'archived'
    AND ${scopeNetwork("d")} AND (${any(netFields)}) ORDER BY d.id DESC LIMIT ?`,args:[type,...scopeArgs,...by(netFields)],
   url:r=>type==="switch"?"/network/switch/"+r.id:bindUrl("/network/olt-dashboard",{filter:"all",device_id:String(r.id)})})),
  // Inventory's original unscoped catalogue can show values; the search does not expose those values.
  // Keep this source admin-only until the inventory branch scope is unified with stock overview.
  {key:"inventory",allowed:admin,sql:`SELECT it.id,it.name label,it.sku detail FROM inventory_items it
   WHERE (${any(invFields)}) ORDER BY it.id DESC LIMIT ?`,args:by(invFields),
   url:r=>bindUrl("/inventory/items",{item_id:String(r.id)})},
 ];
 const limit=category?35:8;
 const available=sources.filter(s=>s.allowed&&(!category||s.key===category));
 const groups=await Promise.all(available.map(async (source):Promise<ErpSearchGroup|ErpSearchKey>=>{
   try{
    const {results}=await db.prepare(source.sql).bind(...source.args,limit+1).all<Row>();
    const hits=results.slice(0,limit).flatMap(r=>{
     if(!positive(r.id))return [];
     const href=source.url(r);
     if(!href)return [];
     return [{id:r.id,label:String(r.label||"#"+r.id).slice(0,140),detail:String(r.detail||"").slice(0,100),href}];
    });
    return {key:source.key,hits,more:results.length>limit};
   }catch{
    return source.key;
   }
 }));
 const sessionSearch=(!category||category==="connections")&&permits("customers.view")&&(admin||permits("network.nms.view"))?parseSessionSearch(q,true):null;
 if(sessionSearch){
  try{
   const fields=["Server","M.Status / Last Seen",...(sessionSearch.kind==="mac"?["Device MAC / Serial"]:[])];
   const layouts=await Promise.all((["clients","billing"] as const).map(async list=>({list,layout:await mergeTable(db,list,await readListLayout(db,list),await tableSettings(db,list))})));
   const allowed=layouts.every(({list,layout})=>fields.every(label=>{
    const field=layout.items.find(item=>item.id==="c"+columnNames[list].indexOf(label));
    return !field||(!field.permission||permits(field.permission))&&(!field.resourcePermission||permits(field.resourcePermission));
   }));
   if(allowed){
    const observed=await findVerifiedSessionCustomers(db,sessionSearch,{allBranches:admin,staffId:session.staffId});
    if(!observed.available)groups.push("connections");
    else if(observed.ids.length){
     const {results}=await db.prepare(`SELECT c.id,c.name label,COALESCE(c.client_code,'') detail FROM customers c
      WHERE c.archived_at IS NULL AND ${scope} AND c.id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
      ORDER BY c.id DESC LIMIT ?`).bind(...scopeArgs,JSON.stringify(observed.ids),limit+1).all<Row>();
     groups.push({key:"connections",more:results.length>limit,hits:results.slice(0,limit).filter(r=>positive(r.id))
      .map(r=>({id:r.id,label:String(r.label||"#"+r.id).slice(0,140),detail:String(r.detail||"").slice(0,100),href:"/customers/"+r.id}))});
    }
   }
  }catch{groups.push("connections");}
 }
 return {groups:groups.filter((g):g is ErpSearchGroup=>typeof g!=="string"),unavailable:groups.filter((g):g is ErpSearchKey=>typeof g==="string")};
}

import { noPopLabels, readPopDisplayLabels } from "../lib/pop-display-labels.server";
import {useState} from "react";
import {PopBandwidthPoolControl} from "../components/PopBandwidthPoolControl";
import {PublishedFields} from "../components/PublishedFields";
import {captureFields,fieldInput,fieldWrites,formSections} from "../lib/ui-fields.server";
import { useUiLanguage } from "../lib/use-ui-language";
import {popId as parsePopId,popMinor,validPopDate,resolvePopAllocation} from "../lib/pop-finance.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { canAccessPopSection } from "../lib/pop-authorization.server.mjs";

const FINANCIAL_SECTIONS=new Set(["funding","payments","settlement"]);
async function requirePopFinance(env:AuthEnv,request:Request,section:string){
 const actor=await requirePopManager(env,request);
 if(!canAccessPopSection(actor,section)) throw new Response("POP financial permission required",{status:403});
 return actor;
}
async function requirePopManager(env:AuthEnv,request:Request){
 const session=await getStaffSession(env,request);
 if(!canAccessPopSection(session,"list")) throw new Response("Branch management permission required",{status:403});
 return session;
}
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData } from "react-router";

const sections:Record<string,{title:string;description:string}> = {
 package:{title:"Branch Package",description:"View the ISP service packages available for POP operations."},
 "tariff-config":{title:"Branch Tariff Config",description:"Configure POP-specific recurring charges and effective dates."},
 add:{title:"Add Branch",description:"Register a Point of Presence and its location hierarchy."},
 list:{title:"Branch List",description:"Manage POP locations and operational status."},
 funding:{title:"Branch Funding",description:"Record POP funding and expenses. Entries are an operational register, not bank transactions."},
 payments:{title:"Client PGW Payments",description:"Record and verify gateway payment references; this does not initiate or confirm a gateway charge."},
 settlement:{title:"PGW Transaction Settlement",description:"Record gateway settlement statements and reconciliation status."},
 notice:{title:"Branch Notice",description:"Prepare and publish notices for a selected POP."},
};
const input:React.CSSProperties={padding:10,border:"1px solid #cbd5e1",borderRadius:8,minWidth:0,width:"100%"};
const btn:React.CSSProperties={padding:"10px 15px",border:0,borderRadius:8,background:"#941b81",color:"#fff",fontWeight:700,cursor:"pointer"};
const td:React.CSSProperties={padding:11,borderBottom:"1px solid #e8edf5",textAlign:"left",fontSize:13};
const th:React.CSSProperties={...td,background:"#f8fafc",fontWeight:700,color:"#475569"};

export async function loader({context,params,request}:LoaderFunctionArgs){
 const section=String(params.section||"list");
 if(!sections[section]) throw new Response("Not found",{status:404});
 const actor=await requirePopFinance(context.cloudflare.env as AuthEnv,request,section);
 const db=(context.cloudflare.env as Env).DB;
 const unrestricted=actor.role==="admin"||actor.role==="super_admin";
 const scope=" EXISTS (SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id))";
 const read=async(sql:string)=>{
  if(unrestricted)return db.prepare(sql).all();
  // All scoped POP queries must contain the POP alias and a deterministic ORDER BY.
  // Fail closed if a future query cannot be scoped, rather than leaking cross-branch rows.
  if(!/\b(?:FROM|JOIN)\s+pops\s+p\b/i.test(sql)||!/\sORDER BY\s/i.test(sql))
   throw new Response("POP query missing scope anchor",{status:500});
  return db.prepare(sql.replace(/\sORDER BY\s/i," WHERE "+scope+" ORDER BY ")).bind(actor.staffId).all();
 };
 const [pops,packages,zones,subzones,boxes]=await Promise.all([
  read("SELECT p.*,z.name AS zone_name,sz.name AS sub_zone_name,b.name AS box_name FROM pops p LEFT JOIN config_options z ON z.id=p.zone_id LEFT JOIN config_options sz ON sz.id=p.sub_zone_id LEFT JOIN config_options b ON b.id=p.box_id ORDER BY p.name"),
  ["package","tariff-config"].includes(section)?db.prepare("SELECT id,name,speed_mbps,price,duration_days,is_active FROM packages ORDER BY name").all():Promise.resolve({results:[]}),
  db.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all(),
  db.prepare("SELECT id,name,parent_id FROM config_options WHERE category='sub-zone' AND status='active' ORDER BY name").all(),
  db.prepare("SELECT id,name,parent_id FROM config_options WHERE category='box' AND status='active' ORDER BY name").all()
 ]);
 let rows:any[]=[];
 if(section==="tariff-config") rows=(await read("SELECT t.*,p.name AS pop_name FROM pop_tariffs t JOIN pops p ON p.id=t.pop_id ORDER BY t.created_at DESC LIMIT 200")).results as any[];
 if(section==="funding") rows=(await read("SELECT f.*,p.name AS pop_name FROM pop_funding f JOIN pops p ON p.id=f.pop_id ORDER BY f.entry_date DESC,f.id DESC LIMIT 200")).results as any[];
 if(section==="payments") rows=(await read("SELECT x.*,p.name AS pop_name,c.name AS customer_name FROM client_pgw_payments x JOIN pops p ON p.id=x.pop_id LEFT JOIN customers c ON c.id=x.customer_id ORDER BY x.payment_date DESC,x.id DESC LIMIT 200")).results as any[];
 if(section==="settlement") rows=(await read("SELECT s.*,p.name AS pop_name FROM pgw_settlements s JOIN pops p ON p.id=s.pop_id ORDER BY s.settlement_date DESC,s.id DESC LIMIT 200")).results as any[];
 if(section==="notice") rows=(await read("SELECT n.*,p.name AS pop_name FROM pop_notices n JOIN pops p ON p.id=n.pop_id ORDER BY n.created_at DESC LIMIT 200")).results as any[];
 const [customLabels,wallet,allocations]=await Promise.all([
  readPopDisplayLabels(db).catch(()=>noPopLabels),
  ["list","funding"].includes(section)?read("SELECT w.* FROM pop_wallet_balances w JOIN pops p ON p.id=w.pop_id ORDER BY p.name").catch(()=>null):null,
  section==="settlement"?read("SELECT a.*, p.name AS pop_name FROM pop_payment_allocations a JOIN pops p ON p.id=a.pop_id AND p.branch_id=a.branch_id ORDER BY a.created_at DESC LIMIT 200").catch(()=>null):null,
 ]);
 const popLabels={pop:customLabels.pop||"POP",master:customLabels.master||"Master POP",sub:customLabels.sub||"Sub-POP"};
 const editWallet=unrestricted&&hasPermission(actor,"payments.settlement.settings");
 return {popLabels,editWallet,wallet:wallet?.results||[],allocations:allocations?.results||[],walletReady:wallet!==null,extensionSections:section==="funding"?await formSections(db,"expense"):[],section,meta:sections[section],pops:pops.results,packages:packages.results,zones:zones.results,subzones:subzones.results,boxes:boxes.results,rows};
}

export async function action({context,params,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({error:"Method not allowed"},{status:405});
 const section=String(params.section||"");if(!sections[section])return Response.json({error:"Invalid POP section"},{status:404});
 const actor=await requirePopFinance(context.cloudflare.env as AuthEnv,request,section);
 if(!isSameOrigin(request))return Response.json({error:"Invalid request origin"},{status:403});
 const db=(context.cloudflare.env as Env).DB;
 const audit=async(action:string,entityType:string,entityId:string,details:unknown)=>db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(actor.staffId,action,"pop",entityType,entityId,JSON.stringify(details)).run();
 const f=await request.formData();const intent=String(f.get("intent")||"create");
 const num=(k:string)=>Number(f.get(k)||0);const str=(k:string,max=500)=>String(f.get(k)||"").trim().slice(0,max);
 const rawPopId=f.get("pop_id");
 const popId=num("pop_id");
 if(section!=="add"&&section!=="list"&&(rawPopId===null||!/^\d+$/.test(String(rawPopId).trim())||!Number.isSafeInteger(popId)||popId<=0))return Response.json({error:"Select a valid positive whole-number POP ID."},{status:400});
 // Reject writes to missing or unassigned POPs before touching financial registers.
 if(FINANCIAL_SECTIONS.has(section)){
  if(!Number.isSafeInteger(popId)||popId<=0)return Response.json({error:"Select a valid POP."},{status:400});
  const pop=await db.prepare("SELECT id,branch_id FROM pops WHERE id=?").bind(popId).first<{id:number;branch_id:number|null}>();
  if(!pop)return Response.json({error:"POP not found."},{status:404});
  if(!pop.branch_id)return Response.json({error:"Assign the POP to a branch before financial entries."},{status:403});
  if(actor.role!=="admin"&&actor.role!=="super_admin"){
   const scope=await db.prepare("SELECT id FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id=?) LIMIT 1").bind(actor.staffId,pop.branch_id,popId).first();
   if(!scope)return Response.json({error:"This POP is outside your assigned branch scope."},{status:403});
  }
 }
 // POP management changes must not cross an assigned branch/POP boundary.
 // Creating a new POP has no existing scope to validate, so reserve it for administrators.
 if(section==="add"||section==="list"){
  const isAdmin=actor.role==="admin"||actor.role==="super_admin";
  if(intent!=="status"&&!isAdmin)return Response.json({error:"Only administrators may create POPs."},{status:403});
  if(intent==="status"&&!isAdmin){
   const id=num("id");
   if(!Number.isSafeInteger(id)||id<=0)return Response.json({error:"Invalid POP ID"},{status:400});
   const allowed=await db.prepare("SELECT p.id FROM pops p JOIN staff_branch_scopes sc ON sc.branch_id=p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id) WHERE p.id=? AND sc.staff_id=? LIMIT 1").bind(id,actor.staffId).first();
   if(!allowed)return Response.json({error:"POP outside assigned branch scope"},{status:403});
  }
 }
 if(section==="tariff-config"||section==="notice"){
  if(actor.role!=="admin"&&actor.role!=="super_admin"){
   if(!Number.isSafeInteger(popId)||popId<=0)return Response.json({error:"Select a valid POP"},{status:400});
   const allowed=await db.prepare("SELECT p.id FROM pops p JOIN staff_branch_scopes sc ON sc.branch_id=p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id) WHERE p.id=? AND sc.staff_id=? LIMIT 1").bind(popId,actor.staffId).first();
   if(!allowed)return Response.json({error:"POP outside assigned branch scope"},{status:403});
  }
 }
 if(section==="list"&&intent==="wallet_policy"){
  if(!["admin","super_admin"].includes(actor.role)||!hasPermission(actor,"payments.settlement.settings"))return Response.json({error:"POP financial settings permission required."},{status:403});
  const id=parsePopId(f.get("id")),rawParent=str("parent_pop_id",32),parent=rawParent?parsePopId(rawParent):null;
  const mode=str("wallet_mode",20),credit=popMinor(f.get("credit_limit")),reserve=popMinor(f.get("reserve_floor"));
  if(!id||(rawParent&&!parent)||!["unmanaged","prepaid","postpaid"].includes(mode)||credit===null||reserve===null||((mode!=="postpaid")&&credit!==0))
    return Response.json({error:"Invalid hierarchy, credit limit, reserve or wallet mode."},{status:400});
  try{
   const [r]=await db.batch([
    db.prepare(`UPDATE pops SET parent_pop_id=?,wallet_mode=?,credit_limit_minor=?,reserve_floor_minor=?,updated_at=datetime('now')
                  WHERE id=? AND branch_id IS NOT NULL`).bind(parent,mode,credit,reserve,id),
    db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
                 SELECT ?,'pop.wallet.policy','pop','pop',?,? WHERE changes()=1`).bind(actor.staffId,String(id),JSON.stringify({parent,mode,credit,reserve}))
   ]);
   if(!r.meta?.changes)return Response.json({error:"Assign this POP to a branch first."},{status:409});
  }catch{return Response.json({error:"Invalid Master POP or hierarchy conflict. Parent must be an active Master POP in this branch."},{status:409});}
  return Response.redirect(new URL("/pop/list",request.url),303);
 }
 if(section==="add"||section==="list"){
  const name=str("name",120),code=str("pop_code",40).toUpperCase(),status=str("status",20),zone=num("zone_id")||null,sub=num("sub_zone_id")||null,box=num("box_id")||null;
  if(intent==="status"){const rawId=f.get("id");const id=num("id");if(rawId===null||!/^[0-9]+$/.test(String(rawId).trim())||!Number.isSafeInteger(id)||id<=0||!["active","inactive","maintenance"].includes(status))return Response.json({error:"Invalid POP status"},{status:400});const isAdmin=actor.role==="admin"||actor.role==="super_admin";const result=await db.prepare(isAdmin?"UPDATE pops SET status=?,updated_at=datetime('now') WHERE id=?":"UPDATE pops SET status=?,updated_at=datetime('now') WHERE id=? AND EXISTS (SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=pops.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=pops.id))").bind(...(isAdmin?[status,id]:[status,id,actor.staffId])).run();if(!result.meta?.changes)return Response.json({error:"POP not found"},{status:404});await audit("pop.status","pop",String(id),{status});return Response.redirect(new URL("/pop/list",request.url),303);}
  if([zone,sub,box].some(id=>id!==null&&(!Number.isSafeInteger(id)||id<=0)))return Response.json({error:"Zone, Sub Zone and Box IDs must be positive integers."},{status:400});
  if(!name||!code||!/^[-A-Z0-9_]{2,40}$/.test(code))return Response.json({error:"Enter a POP name and valid unique code."},{status:400});
  if(["zone_id","sub_zone_id","box_id"].some(key=>{const raw=f.get(key);return raw!==null&&String(raw).trim()!==""&&(!/^\d+$/.test(String(raw).trim())||!Number.isSafeInteger(Number(raw))||Number(raw)<=0);}))return Response.json({error:"Location IDs must be positive whole numbers."},{status:400});
  if((sub||box)&&!zone)return Response.json({error:"Select a Zone before Sub Zone or Box."},{status:400});
  if(box&&!sub)return Response.json({error:"Select a Sub Zone before Box."},{status:400});
  if(zone&&!await db.prepare("SELECT id FROM config_options WHERE id=? AND category='zone'").bind(zone).first())return Response.json({error:"Selected Zone does not exist."},{status:400});
  if(box){const r=await db.prepare("SELECT b.id FROM config_options b JOIN config_options s ON s.id=b.parent_id WHERE b.id=? AND b.category='box' AND s.id=? AND s.category='sub-zone' AND s.parent_id=?").bind(box,sub,zone).first();if(!r)return Response.json({error:"Selected Zone, Sub Zone and Box hierarchy does not match."},{status:400});}
  else if(sub){const r=await db.prepare("SELECT id FROM config_options WHERE id=? AND category='sub-zone' AND parent_id=?").bind(sub,zone).first();if(!r)return Response.json({error:"Selected Sub Zone does not belong to this Zone."},{status:400});}
  try{const result=await db.prepare("INSERT INTO pops(pop_code,name,address,zone_id,sub_zone_id,box_id,contact_person,phone,status,notes) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(code,name,str("address",300)||null,zone,sub,box,str("contact_person",120)||null,str("phone",30)||null,["active","inactive","maintenance"].includes(status)?status:"active",str("notes",1000)||null).run();await audit("pop.create","pop",String(result.meta?.last_row_id||""),{code,name,zone,sub,box});}catch{return Response.json({error:"Could not save POP. POP code must be unique."},{status:409});}
  return Response.redirect(new URL("/pop/list",request.url),303);
 }
 if(section==="tariff-config"&&intent==="package_tariff"){
  if(!["admin","super_admin"].includes(actor.role)||!hasPermission(actor,"payments.settlement.settings"))return Response.json({error:"POP financial settings permission required."},{status:403});
  const packageId=parsePopId(f.get("package_id")),name=str("name",120),from=str("effective_from",10),to=str("effective_to",10);
  const buy=popMinor(f.get("admin_buy")),rate=popMinor(f.get("pop_rate")),mrp=popMinor(f.get("customer_mrp"));
  if(!packageId||!name||!validPopDate(from)||(to&&(!validPopDate(to)||to<from))||buy===null||rate===null||mrp===null||rate<buy||mrp<rate||mrp===0)
    return Response.json({error:"Enter valid dates and rates with Admin Buy ≤ POP Rate ≤ Customer MRP."},{status:400});
  const [result]=await db.batch([
   db.prepare(`INSERT INTO pop_tariffs(pop_id,name,monthly_charge,effective_from,effective_to,status,notes,package_id,admin_buy_minor,pop_rate_minor,customer_mrp_minor)
   SELECT p.id,?,?,?,?, 'active',?,?,?,?,? FROM pops p
   WHERE p.id=? AND p.branch_id IS NOT NULL AND EXISTS(SELECT 1 FROM packages WHERE id=? AND is_active=1)
   AND NOT EXISTS(SELECT 1 FROM pop_tariffs t WHERE t.pop_id=p.id AND t.package_id=? AND t.status='active'
      AND COALESCE(t.effective_from,'0000-01-01')<=COALESCE(?,'9999-12-31') AND COALESCE(t.effective_to,'9999-12-31')>=?)`)
   .bind(name,rate/100,from,to||null,str("notes",500)||null,packageId,buy,rate,mrp,popId,packageId,packageId,to||null,from),
   db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
    SELECT ?,'pop.tariff.package','pop','pop',?,? WHERE changes()=1`).bind(actor.staffId,String(popId),JSON.stringify({packageId,from,to,buy,rate,mrp}))
  ]);
  if(!result.meta?.changes)return Response.json({error:"Overlapping tariff, inactive package, or missing Branch/POP."},{status:409});
  return Response.redirect(new URL("/pop/tariff-config",request.url),303);
 }
 if(section==="tariff-config"&&intent==="close_package_tariff"){
  if(!["admin","super_admin"].includes(actor.role)||!hasPermission(actor,"payments.settlement.settings"))return Response.json({error:"POP financial settings permission required."},{status:403});
  const id=parsePopId(f.get("tariff_id")),date=str("effective_to",10);
  if(!id||!validPopDate(date))return Response.json({error:"Select a valid effective end date."},{status:400});
  const [r]=await db.batch([
   db.prepare(`UPDATE pop_tariffs SET effective_to=? WHERE id=? AND pop_id=? AND package_id IS NOT NULL AND effective_from<=?
    AND (effective_to IS NULL OR effective_to>?) AND ?>=date('now')`).bind(date,id,popId,date,date,date),
   db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
     SELECT ?,'pop.tariff.close','pop','tariff',?,? WHERE changes()=1`).bind(actor.staffId,String(id),JSON.stringify({popId,date}))
  ]);
  if(!r.meta?.changes)return Response.json({error:"Only future-effective closure of an active package tariff is allowed."},{status:409});
  return Response.redirect(new URL("/pop/tariff-config",request.url),303);
 }
 if(section==="funding"&&intent==="wallet_funding"){
  if(!["admin","super_admin"].includes(actor.role)||!hasPermission(actor,"payments.settlement.settings"))return Response.json({error:"POP financial settings permission required."},{status:403});
  const value=popMinor(f.get("amount")),date=str("entry_date",10),ref=str("reference",100),description=str("description",300);
  if(!value||!validPopDate(date)||!ref||!description)return Response.json({error:"Enter positive funding amount, confirmed reference, date and description."},{status:400});
  try{
   await db.batch([db.prepare("INSERT INTO pop_funding(pop_id,entry_type,amount,reference,description,entry_date,wallet_approved) VALUES(?,'funding',?,?,?,?,1)").bind(popId,value/100,ref,description,date),
    db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
    VALUES(?,'pop.wallet.funding','pop','pop',?,?)`).bind(actor.staffId,String(popId),JSON.stringify({ref,value,date}))
   ]);
  }catch{return Response.json({error:"Duplicate reference or funding not available."},{status:409});}
  return Response.redirect(new URL("/pop/funding",request.url),303);
 }
 if(section==="settlement"&&(intent==="approve_allocation"||intent==="release_allocation")){
  if(!["admin","super_admin"].includes(actor.role)||!hasPermission(actor,"payments.settlement.settings"))return Response.json({error:"POP financial settings permission required."},{status:403});
  const id=parsePopId(f.get("allocation_id"));
  if(!id||!await resolvePopAllocation(db,popId,id,actor.staffId,intent==="approve_allocation"?"approve":"release"))
    return Response.json({error:"No matching eligible posted settlement or hold to release."},{status:409});
  return Response.redirect(new URL("/pop/settlement",request.url),303);
 }
 if(section==="tariff-config"){
  const name=str("name",120),charge=Number(f.get("monthly_charge")),from=str("effective_from",10),to=str("effective_to",10);
  if(!Number.isSafeInteger(popId)||popId<=0||!name||!Number.isFinite(charge)||charge<0)return Response.json({error:"Select POP, tariff name and a valid charge."},{status:400});
  const validTariffDate=(value:string)=>{if(!value)return true;const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value);return !!match&&Number(match[1])>=100&&new Date(Date.UTC(Number(match[1]),Number(match[2])-1,Number(match[3]))).toISOString().slice(0,10)===value;};
  if(!validTariffDate(from)||!validTariffDate(to)||(from&&to&&from>to))return Response.json({error:"Enter valid tariff dates with effective end on or after start."},{status:400});

  if(!await db.prepare("SELECT id FROM pops WHERE id=?").bind(popId).first())return Response.json({error:"POP not found"},{status:400});
  const isAdmin=actor.role==="admin"||actor.role==="super_admin";const result=await db.prepare(isAdmin?"INSERT INTO pop_tariffs(pop_id,name,monthly_charge,effective_from,effective_to,status,notes) VALUES(?,?,?,?,?,?,?)":"INSERT INTO pop_tariffs(pop_id,name,monthly_charge,effective_from,effective_to,status,notes) SELECT p.id,?,?,?,?,?,? FROM pops p WHERE p.id=? AND EXISTS (SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id))").bind(...(isAdmin?[popId,name,charge,from||null,to||null,str("status",20)==="inactive"?"inactive":"active",str("notes",500)||null]:[name,charge,from||null,to||null,str("status",20)==="inactive"?"inactive":"active",str("notes",500)||null,popId,actor.staffId])).run();if(!result.meta?.changes)return Response.json({error:"POP outside assigned branch scope"},{status:403});await audit("pop.tariff.create","tariff",String(result.meta?.last_row_id||""),{pop_id:popId});
 }else if(section==="funding"){
  const amount=Number(f.get("amount")),type=str("entry_type",20),date=str("entry_date",10),desc=str("description",300);
  const parsedFundingDate=/^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const validFundingDate=!!parsedFundingDate&&Number(parsedFundingDate[1])>=100&&new Date(Date.UTC(Number(parsedFundingDate[1]),Number(parsedFundingDate[2])-1,Number(parsedFundingDate[3]))).toISOString().slice(0,10)===date;
  if(!popId||!Number.isFinite(amount)||amount<=0||!["funding","expense"].includes(type)||!validFundingDate||!desc)return Response.json({error:"Enter valid POP, entry type, amount, date and description."},{status:400});
  let extra;try{extra=type==="expense"?await captureFields(db,"expense",fieldInput(f)):[];}catch(e){return Response.json({error:(e as Error).message},{status:400});}
  const statement=db.prepare("INSERT INTO pop_funding(pop_id,entry_type,amount,reference,description,entry_date) VALUES(?,?,?,?,?,?)").bind(popId,type,amount,str("reference",100)||null,desc,date);const [result]=await db.batch([statement,...fieldWrites(db,"expense",actor.staffId,extra)]);await audit("pop.funding.create","funding",String(result.meta?.last_row_id||""),{pop_id:popId});
 }else if(section==="payments"){
  const gateway=str("gateway",40),trx=str("transaction_ref",100),amount=Number(f.get("amount")),date=str("payment_date",10),customer=num("customer_id")||null,invoice=num("invoice_id")||null;
  const parsedDate=/^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const validPaymentDate=!!parsedDate&&Number(parsedDate[1])>=100&&Number(parsedDate[1])<=9999&&new Date(Date.UTC(Number(parsedDate[1]),Number(parsedDate[2])-1,Number(parsedDate[3]))).toISOString().slice(0,10)===date;
  if(!popId||!gateway||!trx||!Number.isFinite(amount)||amount<=0||!validPaymentDate)return Response.json({error:"Enter valid POP, gateway reference, amount and date."},{status:400});
  if((customer!==null&&(!Number.isSafeInteger(customer)||customer<=0))||(invoice!==null&&(!Number.isSafeInteger(invoice)||invoice<=0)))return Response.json({error:"Customer and invoice IDs must be positive integers."},{status:400});
  if(customer&&!await db.prepare("SELECT id FROM customers WHERE id=?").bind(customer).first())return Response.json({error:"Customer not found."},{status:400});
  if(invoice){
   if(!customer)return Response.json({error:"Select a customer when linking an invoice."},{status:400});
   const linked=await db.prepare("SELECT id FROM invoices WHERE id=? AND customer_id=?").bind(invoice,customer).first();
   if(!linked)return Response.json({error:"Invoice does not belong to the selected customer."},{status:400});
  }
  try{const result=await db.prepare("INSERT INTO client_pgw_payments(pop_id,customer_id,invoice_id,gateway,transaction_ref,amount,payment_date,notes) VALUES(?,?,?,?,?,?,?,?)").bind(popId,customer,invoice,gateway,trx,amount,date,str("notes",500)||null).run();await audit("pop.payment.create","payment",String(result.meta?.last_row_id||""),{pop_id:popId});}catch{return Response.json({error:"Duplicate gateway transaction reference or invalid record."},{status:409});}
 }else if(section==="settlement"){
  const gateway=str("gateway",40),ref=str("settlement_ref",100),gross=Number(f.get("gross_amount")),fee=Number(f.get("fee_amount")||0),net=Number(f.get("net_amount")),date=str("settlement_date",10);
  const parsedSettlementDate=/^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const validSettlementDate=!!parsedSettlementDate&&Number(parsedSettlementDate[1])>=100&&new Date(Date.UTC(Number(parsedSettlementDate[1]),Number(parsedSettlementDate[2])-1,Number(parsedSettlementDate[3]))).toISOString().slice(0,10)===date;
  if(!popId||!gateway||!ref||!Number.isFinite(gross)||gross<0||!Number.isFinite(fee)||fee<0||!Number.isFinite(net)||net<0||Math.abs(gross-fee-net)>0.01||!validSettlementDate)return Response.json({error:"Amounts must satisfy gross − fee = net and date must be valid."},{status:400});
  try{const result=await db.prepare("INSERT INTO pgw_settlements(pop_id,gateway,settlement_ref,gross_amount,fee_amount,net_amount,settlement_date,notes) VALUES(?,?,?,?,?,?,?,?)").bind(popId,gateway,ref,gross,fee,net,date,str("notes",500)||null).run();await audit("pop.settlement.create","settlement",String(result.meta?.last_row_id||""),{pop_id:popId});}catch{return Response.json({error:"Settlement reference must be unique."},{status:409});}
 }else if(section==="notice"){
  const title=str("title",150),message=str("message",3000),status=str("status",20);
  if(!Number.isSafeInteger(popId)||popId<=0||!title||!message)return Response.json({error:"Select POP and enter notice title and message."},{status:400});
  const isAdmin=actor.role==="admin"||actor.role==="super_admin";const result=await db.prepare(isAdmin?"INSERT INTO pop_notices(pop_id,title,message,starts_at,ends_at,status) VALUES(?,?,?,?,?,?)":"INSERT INTO pop_notices(pop_id,title,message,starts_at,ends_at,status) SELECT p.id,?,?,?,?,? FROM pops p WHERE p.id=? AND EXISTS (SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id))").bind(...(isAdmin?[popId,title,message,str("starts_at",30)||null,str("ends_at",30)||null,["draft","published"].includes(status)?status:"draft"]:[title,message,str("starts_at",30)||null,str("ends_at",30)||null,["draft","published"].includes(status)?status:"draft",popId,actor.staffId])).run();if(!result.meta?.changes)return Response.json({error:"POP outside assigned branch scope"},{status:403});await audit("pop.notice.create","notice",String(result.meta?.last_row_id||""),{pop_id:popId});
 }else{return Response.json({error:"This section is read-only."},{status:400});}
 return Response.redirect(new URL("/pop/"+section,request.url),303);
}

function PopSelect({pops,t}:{pops:any[];t:(value:string)=>string}){return <select name="pop_id" required style={input} defaultValue=""><option value="">{t("Select POP")}</option>{pops.map(p=><option key={p.id} value={p.id}>{p.pop_code} — {p.name}</option>)}</select>}
function Table({headers,rows,t}:{headers:string[];rows:any[];t?:(value:string)=>string}){return <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:650}}><thead><tr>{headers.map(h=><th key={h} style={th}>{t?.(h)||h}</th>)}</tr></thead><tbody>{rows.length?rows.map((r,i)=><tr key={r.id||i}>{Object.entries(r).filter(([k])=>k!=="id").map(([k,v]:any,j)=><td key={j} style={td}>{v??"—"}</td>)}</tr>):<tr><td colSpan={headers.length} style={{...td,textAlign:"center",padding:25}}>{t?.("No records yet.")||"No records yet."}</td></tr>}</tbody></table></div>}
export default function PopPage(){
  const { t } = useUiLanguage();
 const [expense,setExpense]=useState(false);
 const [pool,setPool]=useState<number|null>(null);
 const {extensionSections,section,meta,pops,packages,zones,subzones,boxes,rows,allocations,editWallet,wallet,walletReady,popLabels}=useLoaderData<typeof loader>();
 const actionData=useActionData<typeof action>() as {error?:string}|undefined;
 const amount=(value:unknown)=>value==null?"—":(Number(value)/100).toFixed(2);
 const fields=(labels:string[])=>labels.map(x=><label key={x} style={{display:"grid",gap:5,fontSize:12,color:"#475569",textTransform:"capitalize"}}>{x.replaceAll("_"," ")}<input name={x} style={input}/></label>);
 return <div style={{maxWidth:1200}}>
 <div style={{marginBottom:18}}><div style={{fontSize:12,color:"#718096"}}>ERP / {popLabels.pop}</div><h1 style={{fontSize:25,margin:"7px 0"}}>{meta.title.replace(/Branch|POP/g,popLabels.pop)}</h1><p style={{color:"#64748b"}}>{meta.description}</p></div>
 <nav style={{display:"flex",gap:7,flexWrap:"wrap",marginBottom:18}}>{Object.entries(sections).map(([key,v])=><Link key={key} to={"/pop/"+key} style={{padding:"8px 11px",borderRadius:8,background:section===key?"#941b81":"#e8eef8",color:section===key?"white":"#334155",fontSize:12,fontWeight:700}}>{v.title.replace(/Branch|POP/g,popLabels.pop)}</Link>)}</nav>
 <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,marginBottom:18}}>
 {section==="add"&&<Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10}}>{fields(["pop_code","name","address","contact_person","phone"])}<label style={{display:"grid",gap:5}}>{t("Zone")}<select name="zone_id" style={input}><option value="">{t("Select Zone")}</option>{zones.map((z:any)=><option value={z.id} key={z.id}>{z.name}</option>)}</select></label><label style={{display:"grid",gap:5}}>{t("Sub Zone")}<select name="sub_zone_id" style={input}><option value="">{t("Select Sub Zone")}</option>{subzones.map((z:any)=><option value={z.id} key={z.id}>{z.name}</option>)}</select></label><label style={{display:"grid",gap:5}}>{t("Box")}<select name="box_id" style={input}><option value="">{t("Select Box")}</option>{boxes.map((z:any)=><option value={z.id} key={z.id}>{z.name}</option>)}</select></label><label style={{display:"grid",gap:5}}>{t("Status")}<select name="status" style={input}><option>active</option><option>inactive</option><option>maintenance</option></select></label><label style={{display:"grid",gap:5}}>{t("Notes")}<input name="notes" style={input}/></label><button style={btn}>{t("Save POP")}</button></Form>}
 {section==="list"&&pops.map((p:any)=><details key={"pool-"+p.id} name="pool-pop" onToggle={e=>{if(e.currentTarget.open)setPool(p.id);else setPool(value=>value===p.id?null:value);}}><summary>{p.name} · Shared Bandwidth Pool</summary>{pool===p.id&&<PopBandwidthPoolControl popId={p.id}/>}</details>)}
 {section==="list"&&walletReady&&editWallet&&<details><summary>{popLabels.pop} hierarchy and wallet policy</summary>
  {pops.filter((p:any)=>p.branch_id!==null).map((p:any)=><Form key={p.id} method="post" style={{display:"flex",gap:8,flexWrap:"wrap",margin:"10px 0"}}>
   <input type="hidden" name="intent" value="wallet_policy"/><input type="hidden" name="id" value={p.id}/>
   <strong>{p.name} · {p.parent_pop_id?popLabels.sub:popLabels.master}</strong>
   <label>{popLabels.master} <select name="parent_pop_id" defaultValue={p.parent_pop_id??""}><option value="">No parent</option>{pops.filter((q:any)=>q.id!==p.id&&q.branch_id===p.branch_id&&!q.parent_pop_id&&q.status==="active").map((q:any)=><option key={q.id} value={q.id}>{q.name}</option>)}</select></label>
   <label>Wallet mode <select name="wallet_mode" defaultValue={p.wallet_mode}><option value="unmanaged">Unmanaged</option><option value="prepaid">Prepaid</option><option value="postpaid">Postpaid</option></select></label>
   <label>Credit limit <input type="number" min="0" step=".01" name="credit_limit" required defaultValue={amount(p.credit_limit_minor)}/></label>
   <label>Reserve floor <input type="number" min="0" step=".01" name="reserve_floor" required defaultValue={amount(p.reserve_floor_minor)}/></label>
   <button>Save policy</button>
  </Form>)}
 </details>}
 {section==="tariff-config"&&editWallet&&<details open><summary>{popLabels.pop} Package Tariff Matrix</summary>
  <Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}>
   <input type="hidden" name="intent" value="package_tariff"/><PopSelect pops={pops} t={t}/>
   <label>Package <select name="package_id" required><option value="">Select package</option>{packages.filter((p:any)=>p.is_active).map((p:any)=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   {fields(["name","admin_buy","pop_rate","customer_mrp","notes"])}
   <label>Effective from <input type="date" name="effective_from" required/></label><label>Effective to <input type="date" name="effective_to"/></label><button style={btn}>Save package tariff</button>
  </Form>
  <Table headers={[popLabels.pop,"Package","Admin Buy Rate",popLabels.pop+" Rate","Customer MRP","From","To","Actions"]} rows={rows.filter(r=>r.package_id).map(r=>({id:r.id,POP:r.pop_name,Package:packages.find((p:any)=>p.id===r.package_id)?.name||r.package_id,Buy:amount(r.admin_buy_minor),Cost:amount(r.pop_rate_minor),MRP:amount(r.customer_mrp_minor),From:r.effective_from,To:r.effective_to,Edit:<Form method="post"><input type="hidden" name="intent" value="close_package_tariff"/><input type="hidden" name="pop_id" value={r.pop_id}/><input type="hidden" name="tariff_id" value={r.id}/><input type="date" required name="effective_to" aria-label="New effective end"/><button>Close tariff</button></Form>}))}/>
 </details>}
 {section==="funding"&&walletReady&&<details open><summary>{popLabels.pop} Wallet and Reserved Balance</summary>
  <Table headers={[popLabels.pop,"Mode","Available (incl. approved credit)","Held"]} rows={wallet.map((w:any)=>({id:w.pop_id,POP:(pops as any[]).find(p=>p.id===w.pop_id)?.name,Mode:w.wallet_mode,Available:amount(w.available_minor),Held:amount(w.held_minor)}))}/>
  {editWallet&&<Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:10}}><input type="hidden" name="intent" value="wallet_funding"/><PopSelect pops={pops} t={t}/>{fields(["amount","reference","description"])}<label>Confirmed date <input type="date" name="entry_date" required/></label><button style={btn}>Record confirmed wallet funding</button></Form>}
 </details>}
 {section==="settlement"&&<details open><summary>{popLabels.pop} verified allocation ledger</summary>
  {editWallet&&<Link to="/settings/payments#pop-settlement-rules">Settlement Rules</Link>}
  <Table headers={[popLabels.pop,"Gross","Admin Cost","Company Due","Commission","Hold","Mode","Status","Actions"]}
  rows={allocations.map((a:any)=>({id:a.payment_settlement_id,POP:a.pop_name,Gross:amount(a.gross_minor),Cost:amount(a.admin_buy_minor),Due:amount(a.company_minor),Commission:amount(a.commission_minor),Hold:amount(a.released_at?0:a.hold_minor),Mode:a.mode,Status:a.status,Actions:editWallet&&(a.status==="pending"?a.mode==="manual":a.hold_minor>0&&!a.released_at)?<Form method="post"><input type="hidden" name="intent" value={a.status==="pending"?"approve_allocation":"release_allocation"}/><input type="hidden" name="pop_id" value={a.pop_id}/><input type="hidden" name="allocation_id" value={a.payment_settlement_id}/><button>{a.status==="pending"?"Approve internal allocation":"Release reserve"}</button></Form>:null}))}/>
 </details>}
 {actionData?.error&&<p role="alert">{actionData.error}</p>}
 {section==="tariff-config"&&<><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/>{fields(["name","monthly_charge","effective_from","effective_to","notes"])}<label>{t("Status")}<select name="status" style={input}><option>active</option><option>inactive</option></select></label><button style={btn}>{t("Add Tariff")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Tariff","Monthly charge","From","To","Status","Notes"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Tariff:r.name,Charge:"৳"+r.monthly_charge,From:r.effective_from,To:r.effective_to,Status:r.status,Notes:r.notes}))} t={t}/></div></>}
 {section==="package"&&<Table headers={["Package","Speed","Price","Duration","Status"]} rows={packages.map((p:any)=>({id:p.id,Package:p.name,Speed:p.speed_mbps+" Mbps",Price:"৳"+p.price,Duration:p.duration_days+" days",Status:p.is_active?"Active":"Inactive"}))} t={t}/>}
 {section==="list"&&<><Table headers={["Code","POP","Zone","Sub Zone","Box","Address","Phone","Status"]} rows={pops.map((p:any)=>({id:p.id,Code:p.pop_code,POP:p.name,Zone:p.zone_name,SubZone:p.sub_zone_name,Box:p.box_name,Address:p.address,Phone:p.phone,Status:p.status}))} t={t}/><div style={{marginTop:12}}>{pops.map((p:any)=><Form key={p.id} method="post" style={{display:"inline-flex",gap:6,margin:"4px 6px 4px 0"}}><input type="hidden" name="intent" value="status"/><input type="hidden" name="id" value={p.id}/><select name="status" defaultValue={p.status} style={{...input,width:150}}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option><option value="maintenance">{t("Maintenance")}</option></select><button style={{...btn,padding:"8px 10px"}}>Update {p.pop_code}</button></Form>)}</div></>}
 {section==="funding"&&<><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/><label>{t("Entry type")}<select name="entry_type" style={input} onChange={e=>setExpense(e.target.value==="expense")}><option value="funding">{t("Funding")}</option><option value="expense">{t("Expense")}</option></select></label>{fields(["amount","reference","entry_date","description"])}{expense&&<PublishedFields sections={extensionSections}/>}<button style={btn}>{t("Save Entry")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Type","Amount","Reference","Date","Description"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Type:r.entry_type,Amount:"৳"+r.amount,Reference:r.reference,Date:r.entry_date,Description:r.description}))} t={t}/></div></>}
 {section==="payments"&&<><p style={{fontSize:12,color:"#9a5b12"}}>শুধু payment reference register হবে। Gateway verify না হওয়া পর্যন্ত invoice paid বা customer balance পরিবর্তন হবে না।</p><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/>{fields(["gateway","transaction_ref","amount","payment_date","customer_id","invoice_id","notes"])}<button style={btn}>{t("Register Reference")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Customer","Gateway","Reference","Amount","Date","Status"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Customer:r.customer_name,Gateway:r.gateway,Reference:r.transaction_ref,Amount:"৳"+r.amount,Date:r.payment_date,Status:r.status}))} t={t}/></div></>}
 {section==="settlement"&&<><p style={{fontSize:12,color:"#9a5b12"}}>এটি settlement statement register। ব্যাংক বা gateway-তে কোনো টাকা স্থানান্তর করে না।</p><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/>{fields(["gateway","settlement_ref","gross_amount","fee_amount","net_amount","settlement_date","notes"])}<button style={btn}>{t("Save Settlement")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Gateway","Reference","Gross","Fee","Net","Date","Status"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Gateway:r.gateway,Reference:r.settlement_ref,Gross:"৳"+r.gross_amount,Fee:"৳"+r.fee_amount,Net:"৳"+r.net_amount,Date:r.settlement_date,Status:r.status}))} t={t}/></div></>}
 {section==="notice"&&<><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/>{fields(["title","starts_at","ends_at"])}<label>{t("Status")}<select name="status" style={input}><option value="draft">{t("Draft")}</option><option value="published">{t("Published")}</option></select></label><label style={{gridColumn:"1/-1"}}>{t("Message")}<textarea name="message" required maxLength={3000} style={{...input,minHeight:100}}/></label><button style={btn}>{t("Save Notice")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Title","Message","Starts","Ends","Status"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Title:r.title,Message:r.message,Starts:r.starts_at,Ends:r.ends_at,Status:r.status}))} t={t}/></div></>}
 </section>
 </div>;
}

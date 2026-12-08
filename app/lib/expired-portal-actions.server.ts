import {isSameOrigin} from "./auth.server";
import {customerGraceSql} from "./customer-grace";
import {getClientSession} from "./client-auth.server";
import {billingHeaders,dueForPortal,type BillingPortalEnv} from "./billing-portal.server";
import {portalContext,remainingBalance,manualAllowed} from "./expired-portal-view.server";
import {installationTenant} from "./installation-identity.server";
import {requestConnection} from "./customer-connection.server";
import {readPppoeBillDueNotice} from "./daily-billing-preflight";
import {calculateDiscountPaisa} from "./billing-discount";
import {ensureInvoiceAccountingSchema,invoiceAccountingSql} from "./payment-invoice-accounting.server";
const reply=(message:string,status=200)=>Response.json(status>=400?{error:message}:{message},{status,headers:billingHeaders});
const available="i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') AND "+remainingBalance+">0";
const eligibleActor="EXISTS(SELECT 1 FROM staff s WHERE s.id=? AND s.is_active=1 AND s.role IN ('admin','super_admin') AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=s.id))";

export async function submitPortalAction(env:BillingPortalEnv,request:Request){
  const session=await getClientSession(env,request);
  if(!session)return reply("Customer sign-in required",401);
  if(request.method!=="POST"||!isSameOrigin(request))return reply("Invalid request",403);
  const customer=session.customerId,db=env.DB;
  if(!await dueForPortal(env,customer))return reply("No eligible overdue account",409);
  const {audience,config,own}=await portalContext(env,customer),form=await request.formData();
  const block=config.template.blocks.find(b=>b.id===form.get("block")&&b.enabled);
  if(!block||audience.scope==="unresolved"||!["grace","voucher","package","trx"].includes(block.kind))return reply("Unavailable",404);
  if(block.kind==="trx"&&(!own||!await manualAllowed(env,audience)))return reply("Unavailable",404);
  const value=String(form.get("value")||"").trim();
  const invoice=await db.prepare("SELECT i.id,i.amount FROM invoices i WHERE i.customer_id=? AND "+available+" AND substr(i.due_date,1,10)<date('now','+6 hours') ORDER BY i.due_date,i.id LIMIT 1").bind(customer).first<{id:number;amount:number}>();
  if(!invoice)return reply("No overdue invoice",409);
  const {tenant}=audience;
  const audienceGuard=" AND coalesce((SELECT reseller_id FROM expired_portal_reseller_customers WHERE tenant_id=? AND customer_id=?),0)=? AND EXISTS(SELECT 1 FROM customers c LEFT JOIN packages p ON p.id=c.package_id JOIN erp_mikrotik_routers mr ON mr.id=coalesce(c.mikrotik_router_id,p.mikrotik_router_id,(SELECT min(d.router_id) FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!=\x27retired\x27)) AND mr.is_active=1 WHERE c.id=? AND c.archived_at IS NULL AND mr.branch_id=? AND mr.pop_id IS ? AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!=\x27retired\x27 AND d.router_id<>mr.id))";
  const revisionGuard="EXISTS(SELECT 1 FROM expired_portal_templates WHERE tenant_id=? AND scope=? AND revision=?) AND "+eligibleActor+audienceGuard+(config.scope==="tenant"?"":" AND EXISTS(SELECT 1 FROM expired_portal_templates WHERE tenant_id=? AND scope=\x27tenant\x27 AND overrides_enabled=1)");
  const revisionArgs=[tenant,config.scope,config.revision,config.grantor,tenant,customer,audience.reseller||0,customer,audience.branch,audience.pop,...(config.scope==="tenant"?[]:[tenant])];
  if(block.kind==="grace"){
    const control=await db.prepare("SELECT version FROM customer_connection_control WHERE customer_id=? AND desired_state='off' AND requested_by_staff_id IS NULL").bind(customer).first<{version:number}>();
    if(!control)return reply("Grace applies to automated billing suspensions only",409);
    const condition=revisionGuard+" AND NOT EXISTS(SELECT 1 FROM expired_portal_requests WHERE tenant_id=? AND customer_id=? AND kind='grace' AND (invoice_id=? OR state='active')) AND NOT EXISTS(SELECT 1 FROM customer_mikrotik_service_desired WHERE customer_id=? AND manual_override=1)";
    const queued=await requestConnection(db,customer,"on",null,control.version,{condition,bindings:[...revisionArgs,tenant,customer,invoice.id,customer],afterAccepted:version=>[
      db.prepare("INSERT INTO expired_portal_requests(tenant_id,customer_id,invoice_id,kind,reference,scope,state,expires_at,connection_version,grantor) SELECT ?,?,?,'grace','promise',?,'active',?,?,? WHERE changes()=1").bind(tenant,customer,invoice.id,config.scope,Date.now()+block.hours*3600000,version,config.grantor)
    ]});
    return queued.ok?reply("Temporary reconnection queued. Router confirmation is pending."):reply("The account or its grace eligibility changed",409);
  }
  if(block.kind==="voucher"){
    if(!value||value.toUpperCase()!==block.provider)return reply("Code unavailable",400);
    const cents=Math.round(invoice.amount*100),discount=calculateDiscountPaisa(cents,{type:"fixed",value:Math.round(Number(block.value)*100)},new Date().toISOString().slice(0,10));
    const net=discount.payablePaisa/100;
    const accounting=invoiceAccountingSql("invoices",await ensureInvoiceAccountingSchema(db),discount.payablePaisa);
    const [write]=await db.batch([
      db.prepare("UPDATE invoices SET amount=?,status=CASE WHEN ?=0 THEN 'paid' ELSE status END,paid_date=CASE WHEN ?=0 THEN datetime('now') ELSE paid_date END,"+accounting.assignments+" WHERE id=? AND customer_id=? AND amount=? AND status IN ('unpaid','overdue') AND archived_at IS NULL AND "+accounting.guard+" AND NOT EXISTS(SELECT 1 FROM payments WHERE invoice_id=? AND payment_status IN ('completed','pending')) AND NOT EXISTS(SELECT 1 FROM payment_checkout_attempts WHERE invoice_id=? AND status NOT IN ('failed','expired','cancelled')) AND NOT EXISTS(SELECT 1 FROM expired_portal_requests WHERE tenant_id=? AND invoice_id=? AND kind='voucher') AND "+revisionGuard).bind(net,net,net,invoice.id,customer,invoice.amount,invoice.id,invoice.id,tenant,invoice.id,...revisionArgs),
      db.prepare("INSERT INTO expired_portal_requests(tenant_id,customer_id,invoice_id,kind,reference,scope,state,amount,grantor) SELECT ?,?,?,'voucher',?,?,'applied',?,? WHERE changes()=1").bind(tenant,customer,invoice.id,block.provider,config.scope,discount.discountPaisa/100,config.grantor)
    ]);
    return write.meta.changes?reply("Discount applied to the overdue invoice"):reply("Invoice is no longer eligible",409);
  }
  if(block.kind==="trx"?!/^[A-Za-z0-9-]{3,80}$/.test(value):!value||value.length>80||/[<>\x00-\x1f]/.test(value))return reply("Invalid request details",400);
  const write=await db.prepare("INSERT OR IGNORE INTO expired_portal_requests(tenant_id,customer_id,invoice_id,kind,reference,scope) SELECT ?,?,?,?,?,? WHERE "+revisionGuard).bind(tenant,customer,invoice.id,block.kind,value,config.scope,...revisionArgs).run();
  return write.meta.changes?reply("Submitted for staff review",201):reply("Request already received or configuration changed",409);
}
export async function expirePortalPromises(env:BillingPortalEnv){
  const tenant=await installationTenant(env),db=env.DB;
  const rows=await db.prepare("SELECT id,customer_id,invoice_id,connection_version,grantor FROM expired_portal_requests WHERE tenant_id=? AND kind='grace' AND state='active' AND expires_at<=? ORDER BY expires_at LIMIT 60").bind(tenant,Date.now()).all<{id:number;customer_id:number;invoice_id:number;connection_version:number;grantor:number}>();
  for(const r of rows.results){
    const ctrl=await db.prepare("SELECT version FROM customer_connection_control WHERE customer_id=?").bind(r.customer_id).first<{version:number}>();
    const unpaid=await db.prepare("SELECT 1 FROM invoices i WHERE i.id=? AND i.customer_id=? AND "+available).bind(r.invoice_id,r.customer_id).first();
    if(ctrl?.version!==r.connection_version||!unpaid||!await readPppoeBillDueNotice(db,r.customer_id,new Date(),true)){
      await db.prepare("UPDATE expired_portal_requests SET state='closed' WHERE id=? AND tenant_id=? AND state='active'").bind(r.id,tenant).run();continue;
    }
    const condition="EXISTS(SELECT 1 FROM expired_portal_requests WHERE tenant_id=? AND id=? AND state='active') AND EXISTS(SELECT 1 FROM invoices i WHERE i.id=? AND i.customer_id=? AND "+available+") AND EXISTS(SELECT 1 FROM customers c WHERE c.id=? AND c.archived_at IS NULL AND coalesce(c.is_vip,0)=0 AND substr(c.expire_date,1,10)<date('now','+6 hours') AND coalesce("+customerGraceSql+",'')<date('now','+6 hours')) AND NOT EXISTS(SELECT 1 FROM customer_mikrotik_service_desired WHERE customer_id=? AND manual_override=1)";
    await requestConnection(db,r.customer_id,"off",null,r.connection_version,{condition,bindings:[tenant,r.id,r.invoice_id,r.customer_id,r.customer_id,r.customer_id],afterAccepted:()=>[
      db.prepare("UPDATE expired_portal_requests SET state='expired' WHERE tenant_id=? AND id=? AND changes()=1").bind(tenant,r.id)
    ]});
  }
}

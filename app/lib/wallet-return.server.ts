import {refundQuote} from "./wallet-return";
type Policy={scope:string;policy:string;destination:string;wallet_bps:number;grace_days:number;revision:number};
export async function returnWorkspace(db:D1Database,tenant:string){
 const [policies,rows,service]=await Promise.all([
 db.prepare("SELECT * FROM wallet_refund_policies WHERE tenant_id=? ORDER BY scope").bind(tenant).all<Policy>(),
 db.prepare("SELECT r.id,r.invoice_id,r.scope,r.wallet_minor,r.customer_minor,r.requested_by,a.actor_id approved_by FROM wallet_unused_returns r LEFT JOIN wallet_return_approvals a ON a.return_id=r.id WHERE r.tenant_id=? ORDER BY r.id DESC LIMIT 100").bind(tenant).all<{id:number;invoice_id:number;scope:string;wallet_minor:number;customer_minor:number;requested_by:number;approved_by:number|null}>(),
 db.prepare("SELECT * FROM wallet_service_permissions WHERE tenant_id=?").bind(tenant).all<{scope:string;direct_mode:string|null;direct_limit_minor:number;minus_create:number;minus_renew:number;may_suspend:number;revision:number}>()]);
 return {policies:policies.results,rows:rows.results,service:service.results};
}
export async function handleReturn(db:D1Database,tenant:string,actor:number,f:FormData){
 const op=String(f.get("intent")),scope=String(f.get("scope")||"direct");
 if(op==="approve-return"){
  const result=await db.prepare("INSERT INTO wallet_return_approvals(return_id,actor_id) SELECT id,? FROM wallet_unused_returns WHERE id=? AND tenant_id=? ON CONFLICT DO NOTHING").bind(actor,Number(f.get("id")),tenant).run();
  return {message:result.meta.changes?"Return posted":"No further approval posted"};
 }
 const wallet=scope==="direct"?null:await db.prepare("SELECT id FROM reseller_wallets WHERE tenant_id=? AND scope=? AND enabled=1").bind(tenant,scope).first<{id:number}>();
 if(scope!=="direct"&&!wallet)throw new Response("Active wallet required",{status:400});
 if(op==="service-terms"){
  const direct=scope==="direct",mode=direct?String(f.get("direct_mode")):null,limit=direct?String(f.get("limit")):"0",rev=Number(f.get("revision"));
  if(direct&&!["prepaid","postpaid"].includes(mode!)||!/^\d{1,9}(?:\.\d{1,2})?$/.test(limit)||!Number.isSafeInteger(rev)||rev<0)throw new Response("Invalid service terms",{status:400});
  const args=[mode,mode==="postpaid"?Math.round(Number(limit)*100):0,Number(f.has("minus_create")),Number(f.has("minus_renew")),Number(f.has("may_suspend")),actor];
  const write=rev===0?db.prepare("INSERT INTO wallet_service_permissions(direct_mode,direct_limit_minor,minus_create,minus_renew,may_suspend,updated_by,tenant_id,scope,revision) VALUES(?,?,?,?,?,?,?,?,1) ON CONFLICT DO NOTHING").bind(...args,tenant,scope):
   db.prepare("UPDATE wallet_service_permissions SET direct_mode=?,direct_limit_minor=?,minus_create=?,minus_renew=?,may_suspend=?,updated_by=?,revision=revision+1 WHERE tenant_id=? AND scope=? AND revision=?").bind(...args,tenant,scope,rev);
  const [,saved]=await db.batch([db.prepare("INSERT INTO reseller_wallet_installation(singleton,tenant_id) VALUES(1,?) ON CONFLICT DO NOTHING").bind(tenant),write]);
  return {message:saved.meta.changes?"Client service terms saved":"Settings changed. Reload before saving."};
 }
 if(op==="save-return-policy"){
  const policy=String(f.get("policy")),destination=String(f.get("destination")),grace=Number(f.get("days")),percent=Number(f.get("percent")),rev=Number(f.get("revision"));
  if(!["approval","grace","prorated","none"].includes(policy)||!["wallet","split","customer"].includes(destination)||(!wallet&&destination!=="customer")||!Number.isInteger(percent)||percent<0||percent>100||!Number.isInteger(grace)||grace<0||grace>31||!Number.isSafeInteger(rev)||rev<0)throw new Response("Invalid return terms",{status:400});
  const rate=destination==="wallet"?10000:destination==="split"?percent*100:0;
  const write=rev===0?db.prepare("INSERT INTO wallet_refund_policies(tenant_id,scope,policy,destination,wallet_bps,grace_days,updated_by,revision) VALUES(?,?,?,?,?,?,?,1) ON CONFLICT DO NOTHING").bind(tenant,scope,policy,destination,rate,grace,actor):
   db.prepare("UPDATE wallet_refund_policies SET policy=?,destination=?,wallet_bps=?,grace_days=?,updated_by=?,revision=revision+1 WHERE tenant_id=? AND scope=? AND revision=?").bind(policy,destination,rate,grace,actor,tenant,scope,rev);
  return {message:(await write.run()).meta.changes?"Return terms saved":"Terms changed; reload before saving"};
 }
 const policy=await db.prepare("SELECT * FROM wallet_refund_policies WHERE tenant_id=? AND scope=?").bind(tenant,scope).first<Policy>()??{policy:"approval",destination:"customer",wallet_bps:0,grace_days:0,revision:0};
 const id=Number(f.get("invoice")),start=String(f.get("start")),end=String(f.get("end")),stop=String(f.get("stop")),reason=String(f.get("reason")||"").trim();
 if(!Number.isSafeInteger(id)||id<=0||!reason||reason.length>500)throw new Response("Invalid invoice or reason",{status:400});
 const evidence=`SELECT i.id,i.customer_id,min(round(i.amount*100),(SELECT coalesce(sum(round(p.amount*100)),0) FROM payments p WHERE p.invoice_id=i.id AND p.customer_id=i.customer_id AND p.payment_status='completed')) source_minor
  FROM invoices i JOIN customers c ON c.id=i.customer_id LEFT JOIN packages pkg ON pkg.id=c.package_id LEFT JOIN erp_mikrotik_routers r ON r.id=coalesce(c.mikrotik_router_id,pkg.mikrotik_router_id)
  WHERE i.id=? AND i.archived_at IS NULL AND i.status='paid' AND c.status IN('inactive','left','blocked','terminated')
  AND i.billing_period=substr(?,1,7) AND ?<=date('now','+1 day') AND CASE WHEN r.pop_id IS NOT NULL THEN 'pop:'||r.pop_id WHEN r.branch_id IS NOT NULL THEN 'branch:'||r.branch_id ELSE 'direct' END=?`;
 const args=[id,start,stop,scope];
 const invoice=await db.prepare(evidence).bind(...args).first<{id:number;customer_id:number;source_minor:number}>();
 const quote=invoice&&refundQuote(policy.policy,invoice.source_minor,start,end,stop,policy.grace_days,policy.wallet_bps);
 if(!invoice||!quote)throw new Response("Check service dates, paid invoice, stopped service, wallet scope and return terms",{status:409});
 const write=db.prepare(`INSERT INTO wallet_unused_returns(tenant_id,invoice_id,customer_id,scope,wallet_id,policy,destination,start_date,end_date,stopped_on,source_minor,wallet_minor,customer_minor,requested_by,reason)
 SELECT ?,e.id,e.customer_id,?,?,?,?,?,?,?,?,?,?,?,? FROM (${evidence}) e WHERE EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE tenant_id=?) AND e.source_minor=? AND coalesce((SELECT revision FROM wallet_refund_policies WHERE tenant_id=? AND scope=?),0)=?
 ON CONFLICT(tenant_id,invoice_id) DO NOTHING`).bind(tenant,scope,wallet?.id??null,policy.policy,policy.destination,start,end,stop,invoice.source_minor,quote.wallet,quote.customer,actor,reason,...args,tenant,invoice.source_minor,tenant,scope,policy.revision);
 const identity=db.prepare("INSERT INTO reseller_wallet_installation(singleton,tenant_id) VALUES(1,?) ON CONFLICT DO NOTHING").bind(tenant);
 const statements=[identity,write];
 if(policy.policy!=="approval")statements.push(db.prepare("INSERT INTO wallet_return_approvals(return_id,actor_id) SELECT id,? FROM wallet_unused_returns WHERE tenant_id=? AND invoice_id=? AND changes()=1").bind(actor,tenant,id));
 const [,result]=await db.batch(statements);
 return {message:result.meta.changes?(policy.policy==="approval"?"Second administrator approval required":"Unused balance returned"):"No new return posted"};
}

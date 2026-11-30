import {featureEnabled,canManageFeatures} from "./enterprise-controls.server";
import {installationTenant} from "./installation-identity.server";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
import type {StaffSession} from "./auth.server";

export async function enrollReferral(env:PaymentPolicyEnv,actor:StaffSession,f:FormData){
 if(!await canManageFeatures(env,actor)||!await featureEnabled(env,"referral_cashback"))throw new Response("Referral settings unavailable",{status:403});
 const tenant=await installationTenant(env);
 const customer=String(f.get("customer_code")||"").trim(),sponsor=String(f.get("sponsor_code")||"").trim();
 const percent=String(f.get("percent")||""),cap=String(f.get("ceiling")||"");
 if(!customer||!sponsor||customer.length>100||sponsor.length>100||customer===sponsor||!/^\d{1,3}(\.\d{1,2})?$/.test(percent)||!/^\d{1,7}(\.\d{1,2})?$/.test(cap))throw new Response("Invalid referral terms",{status:400});
 const bps=Math.round(Number(percent)*100),minor=Math.round(Number(cap)*100);
 if(bps<1||bps>10000||minor<1||minor>100000000)throw new Response("Invalid reward limits",{status:400});
 const write=env.DB.prepare(`INSERT INTO tenant_referrals(tenant_id,referred_id,sponsor_id,reward_bps,ceiling_minor,created_by)
 SELECT ?,c.id,s.id,?,?,? FROM customers c JOIN customers s ON s.client_code=? AND s.archived_at IS NULL
 WHERE c.client_code=? AND c.archived_at IS NULL AND c.id<>s.id AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.customer_id=c.id AND p.payment_status='completed')
 ON CONFLICT(tenant_id,referred_id) DO NOTHING`).bind(tenant,bps,minor,actor.staffId,sponsor,customer);
 const [,r]=await env.DB.batch([env.DB.prepare("INSERT INTO reseller_wallet_installation(singleton,tenant_id) VALUES(1,?) ON CONFLICT DO NOTHING").bind(tenant),write,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,'referral.enroll','billing','customer',? WHERE changes()=1").bind(actor.staffId,customer)]);
 if(!r.meta.changes)throw new Response("Use two active customers and a new referral without previous payments",{status:409});
}

export function cashbackWrite(db:D1Database,tenant:string,paymentKey:string){
 return db.prepare(`INSERT INTO referral_credits(tenant_id,referred_id,sponsor_id,payment_id,credit_minor)
 SELECT r.tenant_id,r.referred_id,r.sponsor_id,p.id,min(r.ceiling_minor,cast(round(p.amount*100) AS INTEGER)*r.reward_bps/10000)
 FROM payments p JOIN invoices i ON i.id=p.invoice_id AND i.status='paid' JOIN tenant_referrals r ON r.referred_id=p.customer_id
 JOIN customers sponsor ON sponsor.id=r.sponsor_id AND sponsor.archived_at IS NULL
 WHERE r.tenant_id=? AND p.transaction_id=? AND p.payment_status='completed'
 AND cast(round(p.amount*100) AS INTEGER)*r.reward_bps/10000>0 ON CONFLICT(tenant_id,referred_id) DO NOTHING`).bind(tenant,paymentKey);
}

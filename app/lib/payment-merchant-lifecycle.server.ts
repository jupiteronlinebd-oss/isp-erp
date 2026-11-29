// The payment_merchant_accounts table is installation-local. The caller must
// resolve its tenant from the trusted payment policy before invoking this action.
export type MerchantLifecycleIdentity={id:number;provider:string;branch_id:number;pop_id:number|null;environment:string;status:string};
export type MerchantLifecycleResult="deleted"|"archived"|"blocked";
const unmatchedFor=(alias:string)=>`json_extract(CASE WHEN json_valid(${alias}.notes) THEN ${alias}.notes ELSE '{}' END,'$.merchant_account_id')=payment_merchant_accounts.id`;
const noPending=`NOT EXISTS(SELECT 1 FROM payment_checkout_attempts p WHERE p.merchant_account_id=payment_merchant_accounts.id AND p.status IN ('draft','initiated','pending','verified','review'))
 AND NOT EXISTS(SELECT 1 FROM unmatched_payments u WHERE ${unmatchedFor("u")} AND u.status NOT IN ('resolved','voided'))`;
const noHistory=`NOT EXISTS(SELECT 1 FROM payment_checkout_attempts p WHERE p.merchant_account_id=payment_merchant_accounts.id)
 AND NOT EXISTS(SELECT 1 FROM unmatched_payments u WHERE ${unmatchedFor("u")})
 AND NOT EXISTS(SELECT 1 FROM payment_gateway_extended_scopes x WHERE x.merchant_account_id=payment_merchant_accounts.id)
 AND NOT EXISTS(SELECT 1 FROM erp_audit_logs a WHERE a.entity_type='merchant_account' AND a.entity_id=CAST(payment_merchant_accounts.id AS TEXT) AND a.action NOT IN ('payments.merchant.created'))`;
const scope=`EXISTS(SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id
 WHERE s.id=? AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1 AND
 (s.role='super_admin' OR (s.role='admin' AND EXISTS(SELECT 1 FROM staff_branch_scopes sc
 WHERE sc.staff_id=s.id AND sc.branch_id=payment_merchant_accounts.branch_id AND
 (sc.pop_id IS NULL OR sc.pop_id=payment_merchant_accounts.pop_id)))))
 AND NOT EXISTS(SELECT 1 FROM payment_gateway_extended_scopes x
 WHERE x.merchant_account_id=payment_merchant_accounts.id AND x.tenant_id<>?)`;
const invariant=`id=? AND provider=? AND branch_id=? AND pop_id IS ? AND environment=? AND status=? AND ${scope} AND ${noPending}`;

export async function changeMerchantLifecycle(db:D1Database,tenant:string,actor:number,row:MerchantLifecycleIdentity):Promise<MerchantLifecycleResult>{
 // Live verified merchant traffic may still be in-flight. No existing webhook
 // or verified live account is disabled or deleted by this configuration panel.
 if(!tenant||row.status==="disabled"||(row.status==="verified"&&row.environment==="live"))return "blocked";
 const keys=[row.id,row.provider,row.branch_id,row.pop_id,row.environment,row.status,actor,tenant] as const;
 const previous=JSON.stringify({provider:row.provider,branch_id:row.branch_id,pop_id:row.pop_id,environment:row.environment,status:row.status});
 const audit=(action:"deleted"|"archived",status:string)=>db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
 SELECT ?,?,'payments','merchant_account',?,?,? WHERE changes()=1`)
  .bind(actor,"payments.merchant."+action,String(row.id),previous,JSON.stringify({status}));
 const steps:D1PreparedStatement[]=[];
 if(row.status==="draft")steps.push(
  db.prepare(`DELETE FROM payment_merchant_accounts WHERE ${invariant} AND status='draft' AND ${noHistory}`).bind(...keys),
  audit("deleted","deleted"));
 steps.push(
  db.prepare(`UPDATE payment_merchant_accounts SET status='disabled',updated_by=?,updated_at=datetime('now')
   WHERE ${invariant} AND (status='draft' OR (status='verified' AND environment='sandbox'))`).bind(actor,...keys),
  audit("archived","disabled"));
 const result=await db.batch(steps);
 if(row.status==="draft"&&Number(result[0].meta.changes)===1)return "deleted";
 return Number(result[row.status==="draft"?2:0].meta.changes)===1?"archived":"blocked";
}

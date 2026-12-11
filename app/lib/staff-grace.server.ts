import type {StaffSession} from "./auth.server";
import {dhakaCalendarDate,addUtcCalendarDays} from "./daily-billing-preflight";
import {validCalendarDate,type GraceAllowance} from "./customer-grace";

// An individual limit supersedes role limits. Multiple active roles use the strictest cap.
// Existing customers.grace.manage is the RBAC permission for all grant entry points.
const limitSnapshot = `(SELECT coalesce(json_group_array(json_array(subject,can_grant_grace_period,max_days,max_per_cycle,revision)),'[]')
  FROM (SELECT * FROM staff_grace_limits WHERE tenant_id=? AND
    (subject=? OR subject IN (SELECT 'role:'||r.id FROM roles r
      JOIN staff_role_assignments a ON a.role_id=r.id WHERE a.staff_id=? AND r.is_active=1)
     OR subject IN (SELECT 'role:'||r.id FROM roles r WHERE r.role_key=? AND r.is_active=1)) ORDER BY subject))`;
const cycleSql = `(SELECT coalesce((SELECT i.billing_period FROM invoices i WHERE i.customer_id=c.id
  AND i.archived_at IS NULL AND lower(coalesce(i.status,'')) NOT IN ('cancelled','canceled')
  AND length(i.billing_period)=7 AND substr(i.issue_date,1,10)<=date('now','+6 hours')
  ORDER BY i.issue_date DESC,i.id DESC LIMIT 1),strftime('%Y-%m',date('now','+6 hours',
  CASE WHEN cast(strftime('%d','now','+6 hours') AS INTEGER)<min(coalesce(nullif(c.billing_day,0),1),
    cast(strftime('%d','now','+6 hours','start of month','+1 month','-1 day') AS INTEGER))
    THEN 'start of month' ELSE '+0 days' END,
  CASE WHEN cast(strftime('%d','now','+6 hours') AS INTEGER)<min(coalesce(nullif(c.billing_day,0),1),
    cast(strftime('%d','now','+6 hours','start of month','+1 month','-1 day') AS INTEGER))
    THEN '-1 day' ELSE '+0 days' END))))`;
const countSql = `(SELECT count(*) FROM staff_grace_grants WHERE tenant_id=? AND customer_id=c.id AND cycle=? AND ends_ms IS NOT NULL)`;
type Rule = [string,number,number|null,number|null,number];
const minimum=(numbers:(number|null)[])=>numbers.some(n=>n!==null)?Math.min(...numbers.filter((n):n is number=>n!==null)):null;
function applicableLimits(snapshot:string,staffId:number){
  const rules=JSON.parse(snapshot) as Rule[];
  const individual=rules.find(r=>r[0]==="staff:"+staffId);
  return individual?[individual]:rules;
}
export async function staffGraceVisible(db:D1Database,tenant:string,actor:StaffSession){
  const row=await db.prepare("SELECT "+limitSnapshot+" rules").bind(tenant,"staff:"+actor.staffId,actor.staffId,actor.role).first<{rules:string}>();
  return !!row&&applicableLimits(row.rules,actor.staffId).every(r=>r[1]===1);
}
export async function staffGracePolicy(db:D1Database,tenant:string,actor:StaffSession,id:number,now:number){
  const args=[tenant,"staff:"+actor.staffId,actor.staffId,actor.role];
  const state=await db.prepare(`SELECT ${limitSnapshot} rules,${cycleSql} cycle FROM customers c WHERE c.id=?`).bind(...args,id).first<{rules:string;cycle:string}>();
  if(!state)throw new Response("Customer unavailable",{status:404});
  const applicable=applicableLimits(state.rules,actor.staffId);
  const enabled=applicable.every(r=>r[1]===1);
  const maxDays=minimum(applicable.map(r=>r[2])),maxCount=minimum(applicable.map(r=>r[3]));
  const countArgs=[tenant,state.cycle];
  const count=await db.prepare(`SELECT ${countSql} AS n FROM customers c WHERE c.id=?`).bind(...countArgs,id).first<{n:number}>();
  const used=Number(count?.n||0);
  const maxDate=maxDays===null?null:addUtcCalendarDays(dhakaCalendarDate(new Date(now+maxDays*86400000)),-1);
  const allowance:GraceAllowance={maxDays,maxCount,used,maxDate};
  return {enabled,allowance,cycle:state.cycle,stamp:state.rules,
    guard:`${limitSnapshot}=? AND ${cycleSql}=? AND ${countSql}=?`,
    bindings:[...args,state.rules,state.cycle,...countArgs,used]};
}
export function graceDeadline(value:unknown,now:number,allowance:GraceAllowance){
  if(value===null||value==="")return {stored:"",ends:null};
  let ends:number,stored:string;
  if(typeof value==="string"&&validCalendarDate(value)){
    ends=Date.parse(value+"T00:00:00+06:00")+86400000;
    stored=value;
  }else if(value&&typeof value==="object"&&"unit" in value&&"quantity" in value){
    const {unit,quantity}=value;
    if((unit!=="days"&&unit!=="hours")||typeof quantity!=="number"||!Number.isSafeInteger(quantity)||quantity<1)return null;
    ends=now+quantity*(unit==="days"?86400000:3600000);
    if(!Number.isFinite(ends)||ends>Date.parse("9999-12-31T00:00:00Z"))return null;
    stored=new Date(ends).toISOString();
  }else return null;
  if(ends<=now||(allowance.maxDays!==null&&ends-now>allowance.maxDays*86400000)||
     (allowance.maxCount!==null&&allowance.used>=allowance.maxCount))return null;
  return {stored,ends};
}
export function recordGrace(db:D1Database,tenant:string,id:number,actor:number,cycle:string,now:number,grant:{stored:string;ends:number|null}){
  const stmts=[db.prepare(`INSERT INTO staff_grace_grants(tenant_id,customer_id,actor_staff_id,cycle,created_ms,ends_ms,stored_value,connection_version)
    SELECT ?,?,?,?,?,?,?,coalesce((SELECT version FROM customer_connection_control WHERE customer_id=?),0) WHERE changes()=1`)
    .bind(tenant,id,actor,cycle,now,grant.ends,grant.stored,id)];
  if(grant.ends!==null)stmts.push(db.prepare(`INSERT INTO staff_grace_deadlines(tenant_id,customer_id,grant_id,ends_ms)
    SELECT tenant_id,customer_id,id,ends_ms FROM staff_grace_grants WHERE id=last_insert_rowid() AND changes()=1
    ON CONFLICT(tenant_id,customer_id) DO UPDATE SET grant_id=excluded.grant_id,ends_ms=excluded.ends_ms`));
  else stmts.push(db.prepare("DELETE FROM staff_grace_deadlines WHERE tenant_id=? AND customer_id=? AND changes()=1").bind(tenant,id));
  return stmts;
}

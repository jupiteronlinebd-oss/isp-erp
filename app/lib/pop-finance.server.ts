import {readHrmTimeZone} from "./hrm-attendance-reconcile.server";
import {hrmWorkDate} from "./hrm-punch-state";

export const popId=(value:unknown)=>{const s=String(value??"");const id=Number(s);return /^\d+$/.test(s)&&Number.isSafeInteger(id)&&id>0?id:null;};
export function popMinor(value:unknown){
 const s=String(value??"").trim();
 if(!/^\d{1,8}(?:\.\d{1,2})?$/.test(s))return null;
 const [whole,fraction=""]=s.split(".");
 return Number(whole)*100+Number(fraction.padEnd(2,"0"));
}
export function validPopDate(value:string){
 return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+"T00:00:00Z"))&&new Date(value+"T00:00:00Z").toISOString().slice(0,10)===value;
}
export async function popWorkDate(db:D1Database,now=Date.now()){return hrmWorkDate(now,await readHrmTimeZone(db));}

type TariffRow={id:number;admin_buy_minor:number;pop_rate_minor:number;customer_mrp_minor:number};
export async function activePopTariff(db:D1Database,pop:number,packageId:number,day:string){
 const rows=await db.prepare(`SELECT id,admin_buy_minor,pop_rate_minor,customer_mrp_minor FROM pop_tariffs
   WHERE pop_id=? AND package_id=? AND status='active' AND admin_buy_minor IS NOT NULL AND pop_rate_minor IS NOT NULL AND customer_mrp_minor>0
   AND (effective_from IS NULL OR effective_from<=?) AND (effective_to IS NULL OR effective_to>=?) LIMIT 2`)
   .bind(pop,packageId,day,day).all<TariffRow>();
 return rows.results?.length===1?rows.results[0]:null;
}
export function proratePopTariff(from:TariffRow,to:TariffRow,day:string){
 if(!validPopDate(day))throw new Error("Invalid effective date");
 const [y,m,d]=day.split("-").map(Number), periodDays=new Date(Date.UTC(y,m,0)).getUTCDate(),remainingDays=periodDays-d+1;
 const scale=(minor:number)=>Math.sign(minor)*Math.round(Math.abs(minor)*remainingDays/periodDays);
 const admin=scale(to.admin_buy_minor-from.admin_buy_minor);
 const company=scale(to.pop_rate_minor-from.pop_rate_minor);
 const customer=scale(to.customer_mrp_minor-from.customer_mrp_minor);
 return {periodDays,remainingDays,admin,company,customer,commission:customer-company};
}

export type PopRules={mode:"disabled"|"instant"|"scheduled"|"manual";cadence:"daily"|"weekly"|"monthly";hold_bps:number};
export async function readPopRules(db:D1Database){
 return db.prepare("SELECT mode,cadence,hold_bps FROM pop_settlement_rules WHERE id=1").first<PopRules>();
}

/** Only the canonical posted ledger and provider-verified settlement can mint an allocation.
 * A manual confirmation alone, a POP payment reference, and a checkout redirect are not proof.
 * Advance amounts, discounts, reversals, archived records and mapped ownership changes are excluded.
 */
const verifiedSource=`s.verified_at IS NOT NULL AND length(trim(s.transaction_id))>0
 AND lower(s.verification_source) LIKE 'provider-server-verify:%'
 AND (s.gateway IN ('bkash','nagad') OR lower(s.verification_source) LIKE 'provider-server-verify:paybill:%'
      OR lower(s.verification_source) LIKE 'provider-server-verify:bangla-qr:%')
 AND s.status IN ('auto_settled','manual_settled') AND py.payment_status='completed'
 AND s.pop_id IS NOT NULL AND s.branch_id IS NOT NULL AND julianday(s.approved_at) IS NOT NULL
 AND py.amount>0 AND COALESCE(py.advance_amount,0)=0 AND ROUND(py.amount*100)=ROUND(s.amount*100)
 AND c.archived_at IS NULL AND i.archived_at IS NULL AND lower(i.status) NOT IN ('cancelled','canceled','void')
 AND EXISTS (SELECT 1 FROM finance_ledger_entries l WHERE l.reference_type='payment'
  AND l.reference_id=CAST(py.id AS TEXT) AND l.entry_type='customer_payment' AND l.direction='in'
  AND ROUND(l.amount*100)=ROUND(py.amount*100))
 AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries l WHERE l.reference_type='payment'
  AND l.reference_id=CAST(py.id AS TEXT) AND l.direction='out')`;

// The enable date gates only new intake. Existing obligations keep their
// original terms and can resume after a temporary pause.
const intakeEnabled=`cfg.id=1 AND cfg.mode<>'disabled'
 AND julianday(s.approved_at)>=julianday(cfg.enabled_at)`;

export async function recordPostedPopPayment(db:D1Database,paymentId:number){
 // Bind only the internal canonical payment ID. No API accepts third-party amounts, rates or POP IDs here.
 const result=await db.prepare(`INSERT OR IGNORE INTO pop_payment_allocations(
  payment_settlement_id,pop_id,branch_id,tariff_id,gross_minor,admin_buy_minor,company_minor,commission_minor,hold_minor,mode,cadence,status,settled_at)
  WITH selected AS (
   SELECT s.id,p.id pop_id,s.branch_id,t.id tariff_id,CAST(ROUND(py.amount*100) AS INTEGER) gross,
    t.admin_buy_minor buy,t.pop_rate_minor rate,t.customer_mrp_minor mrp,cfg.mode,cfg.cadence,cfg.hold_bps
   FROM payment_settlements s
   JOIN payments py ON py.id=s.payment_id AND py.customer_id=s.customer_id AND py.invoice_id=s.invoice_id
   JOIN customers c ON c.id=py.customer_id JOIN invoices i ON i.id=py.invoice_id AND i.customer_id=c.id
   JOIN pops p ON p.id=s.pop_id AND p.branch_id=s.branch_id
   CROSS JOIN pop_settlement_rules cfg
   JOIN pop_tariffs t ON t.pop_id=p.id AND t.package_id=i.package_id AND t.status='active'
    AND t.customer_mrp_minor>0 AND t.pop_rate_minor>=t.admin_buy_minor AND t.created_at<=s.approved_at
    AND COALESCE(t.effective_from,'0000-01-01')<=substr(i.created_at,1,10)
    AND COALESCE(t.effective_to,'9999-12-31')>=substr(i.created_at,1,10)
   WHERE s.payment_id=? AND ${intakeEnabled} AND ${verifiedSource}
  ), split AS (
   SELECT *,CAST(ROUND(CAST(gross AS REAL)*buy/mrp) AS INTEGER) admin_part,
    CAST(ROUND(CAST(gross AS REAL)*rate/mrp) AS INTEGER) company_part
   FROM selected WHERE (SELECT COUNT(*) FROM selected)=1
  )
  SELECT id,pop_id,branch_id,tariff_id,gross,admin_part,company_part,gross-company_part,
   CAST(ROUND((gross-company_part)*hold_bps/10000.0) AS INTEGER),mode,cadence,
   CASE mode WHEN 'instant' THEN 'settled' ELSE 'pending' END,
   CASE mode WHEN 'instant' THEN datetime('now') ELSE NULL END FROM split`).bind(paymentId).run();
 return Number(result.meta?.changes||0)===1;
}

export function scheduledPopDue(day:string,createdDay:string,cadence:PopRules["cadence"]){
 if(!validPopDate(day)||!validPopDate(createdDay)||day<=createdDay)return false;
 if(cadence==="daily")return true;
 if(cadence==="monthly")return day.slice(0,7)>createdDay.slice(0,7);
 const monday=(value:string)=>{const d=new Date(value+"T00:00:00Z");return d.getTime()-((d.getUTCDay()+6)%7)*86400000;};
 return monday(day)>monday(createdDay);
}
// Find the real UTC start of a civil period rather than assuming a fixed
// offset. A clock shift at midnight may move the first instant of the date.
function startOfPopDay(day:string,zone:string){
 const pivot=Date.parse(day+"T00:00:00Z")/1000;
 let low=pivot-172800,high=pivot+172800;
 while(high-low>1){
  const mid=Math.floor((low+high)/2);
  if(hrmWorkDate(mid*1000,zone)<day)low=mid;else high=mid;
 }
 return new Date(high*1000).toISOString();
}
function popCadenceCutoffs(day:string,zone:string){
 const monday=new Date(day+"T00:00:00Z");
 monday.setUTCDate(monday.getUTCDate()-((monday.getUTCDay()+6)%7));
 return [day,monday.toISOString().slice(0,10),day.slice(0,7)+"-01"].map(value=>startOfPopDay(value,zone));
}
const dueCadence=`julianday(s.approved_at)<CASE pop_payment_allocations.cadence
  WHEN 'daily' THEN julianday(?) WHEN 'weekly' THEN julianday(?) WHEN 'monthly' THEN julianday(?) END`;
const postedCheck=(scheduled=false)=>`EXISTS(SELECT 1 FROM payment_settlements s
  JOIN payments py ON py.id=s.payment_id AND py.customer_id=s.customer_id AND py.invoice_id=s.invoice_id
  JOIN invoices i ON i.id=s.invoice_id AND i.customer_id=py.customer_id JOIN customers c ON c.id=py.customer_id
  CROSS JOIN pop_settlement_rules cfg
  WHERE s.id=pop_payment_allocations.payment_settlement_id AND s.pop_id=pop_payment_allocations.pop_id
  AND s.branch_id=pop_payment_allocations.branch_id AND cfg.id=1 AND cfg.mode<>'disabled'
  AND ROUND(py.amount*100)=pop_payment_allocations.gross_minor AND ${verifiedSource}
  ${scheduled?`AND ${dueCadence}`:""})`;
const stillPosted=postedCheck();
const stillPostedAndDue=postedCheck(true);
export async function runDuePopSettlements(db:D1Database,now=Date.now()){
 const settings=await readPopRules(db);
 if(!settings||settings.mode==="disabled")return {ingested:0,settled:0};
 let ingested=0,settled=0;
 // Recovery sweep for an earlier failed allocation write; bounded and excludes historical/pre-enable records.
 const candidates=(await db.prepare(`SELECT s.payment_id FROM payment_settlements s JOIN payments py ON py.id=s.payment_id
 JOIN customers c ON c.id=py.customer_id JOIN invoices i ON i.id=py.invoice_id AND i.customer_id=c.id
 CROSS JOIN pop_settlement_rules cfg
 WHERE ${intakeEnabled} AND ${verifiedSource} AND NOT EXISTS(SELECT 1 FROM pop_payment_allocations a WHERE a.payment_settlement_id=s.id)
 AND 1=(SELECT COUNT(*) FROM pop_tariffs t WHERE t.pop_id=s.pop_id AND t.package_id=i.package_id AND t.status='active'
    AND t.customer_mrp_minor>0 AND t.pop_rate_minor>=t.admin_buy_minor AND t.created_at<=s.approved_at
    AND COALESCE(t.effective_from,'0000-01-01')<=substr(i.created_at,1,10) AND COALESCE(t.effective_to,'9999-12-31')>=substr(i.created_at,1,10))
 ORDER BY s.id LIMIT 30`).all<{payment_id:number}>()).results||[];
 for(const p of candidates)if(await recordPostedPopPayment(db,p.payment_id))ingested++;
 const zone=await readHrmTimeZone(db),day=hrmWorkDate(now,zone),cutoffs=popCadenceCutoffs(day,zone);
 const instant=new Date(now).toISOString();
 const due=(await db.prepare(`SELECT pop_payment_allocations.payment_settlement_id
 FROM pop_payment_allocations JOIN payment_settlements s ON s.id=pop_payment_allocations.payment_settlement_id
 WHERE pop_payment_allocations.status='pending' AND pop_payment_allocations.mode='scheduled'
 AND pop_payment_allocations.created_at<=datetime(?) AND ${stillPostedAndDue}
 ORDER BY julianday(s.approved_at),pop_payment_allocations.payment_settlement_id LIMIT 50`)
  .bind(instant,...cutoffs).all<{payment_settlement_id:number}>()).results||[];
 if(due.length){
  const result=await db.batch(due.map(v=>db.prepare(`UPDATE pop_payment_allocations SET status='settled',settled_at=datetime(?)
   WHERE payment_settlement_id=? AND status='pending' AND mode='scheduled'
   AND created_at<=datetime(?) AND ${stillPostedAndDue}`).bind(instant,v.payment_settlement_id,instant,...cutoffs)));
  settled=result.reduce((n,r)=>n+Number(r.meta?.changes||0),0);
 }
 return {ingested,settled};
}
export async function resolvePopAllocation(db:D1Database,pop:number,id:number,actor:number,intent:"approve"|"release"){
 const query=intent==="approve"
  ? `UPDATE pop_payment_allocations SET status='settled',settled_at=datetime('now'),settled_by=? WHERE payment_settlement_id=? AND pop_id=? AND status='pending' AND mode='manual' AND ${stillPosted}
    AND EXISTS (SELECT 1 FROM payment_settlements s JOIN payments py ON py.id=s.payment_id
      WHERE s.id=pop_payment_allocations.payment_settlement_id AND s.requested_by IS NOT ?
        AND py.entry_by IS NOT ? AND py.received_by IS NOT ?)`
  : `UPDATE pop_payment_allocations SET released_at=datetime('now'),released_by=? WHERE payment_settlement_id=? AND pop_id=? AND status='settled' AND hold_minor>0 AND released_at IS NULL AND ${stillPosted}`;
 const [r]=await db.batch([db.prepare(query).bind(actor,id,pop,...(intent==="approve"?[actor,actor,actor]:[])),db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
 SELECT ?,?,'pop','posted_payment',?,? WHERE changes()=1`).bind(actor,"pop.allocation."+intent,String(id),JSON.stringify({pop_id:pop}))]);
 return Number(r.meta?.changes||0)===1;
}

export async function preparePopPackageChange(db:D1Database,c:{id:number;package_id:number|null;mikrotik_router_id:number|null},nextPackageId:number|null,newExplicitRouter:number|null,actor:number){
 if(c.package_id===nextPackageId||!c.package_id||!nextPackageId)return null;
 const owner=await db.prepare(`SELECT p.id,p.wallet_mode FROM customers current
  LEFT JOIN packages oldpkg ON oldpkg.id=current.package_id
  JOIN erp_mikrotik_routers r ON r.id=COALESCE(NULLIF(current.mikrotik_router_id,0),NULLIF(oldpkg.mikrotik_router_id,0),
   (SELECT n.router_id FROM customer_network_devices n WHERE n.customer_id=current.id AND n.router_id IS NOT NULL AND n.status<>'retired' LIMIT 1))
  JOIN pops p ON p.id=r.pop_id AND p.branch_id=r.branch_id
  WHERE current.id=? AND current.archived_at IS NULL AND r.is_active=1
  AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=current.id AND d.status<>'retired'
    AND d.router_id IS NOT NULL AND d.router_id<>r.id)`).bind(c.id).first<{id:number;wallet_mode:string}>();
 if(!owner)return null;
 const configured=owner.wallet_mode!=="unmanaged"||!!await db.prepare("SELECT 1 FROM pop_tariffs WHERE pop_id=? AND package_id IS NOT NULL LIMIT 1").bind(owner.id).first();
 if(!configured)return null;
 const newRouter=await db.prepare(`SELECT r.pop_id FROM packages pkg JOIN erp_mikrotik_routers r ON r.id=COALESCE(NULLIF(?,0),pkg.mikrotik_router_id)
  JOIN pops p ON p.id=r.pop_id AND p.branch_id=r.branch_id WHERE pkg.id=? AND pkg.is_active=1 AND r.is_active=1`)
  .bind(newExplicitRouter,nextPackageId).first<{pop_id:number}>();
 if(newRouter?.pop_id!==owner.id)throw new Error("A managed POP package change must remain in the same owning POP.");
 const day=await popWorkDate(db);
 const [from,to]=await Promise.all([activePopTariff(db,owner.id,c.package_id,day),activePopTariff(db,owner.id,nextPackageId,day)]);
 if(!from||!to)throw new Error("The old and new packages need unambiguous effective POP tariffs.");
 const prorata=proratePopTariff(from,to,day);
 return {monthlyBill:to.customer_mrp_minor/100,prorata,statement(condition:string="",bindings:Array<string|number|null>=[]){
  // Server-owned scoped predicate, same batch as the customer update.
  return db.prepare(`INSERT INTO pop_tariff_adjustments(pop_id,customer_id,from_tariff_id,to_tariff_id,effective_date,remaining_days,period_days,
   admin_delta_minor,company_delta_minor,customer_delta_minor,commission_delta_minor,created_by)
   SELECT ?,?,?,?,?,?,?,?,?,?,?,? FROM customers c WHERE c.id=? AND c.package_id IS ? AND c.mikrotik_router_id IS ?
   AND c.archived_at IS NULL ${condition}
   AND (SELECT COUNT(*) FROM pop_tariffs t WHERE t.id IN (?,?) AND t.status='active'
    AND (t.effective_from IS NULL OR t.effective_from<=?) AND (t.effective_to IS NULL OR t.effective_to>=?))=2`)
   .bind(owner.id,c.id,from.id,to.id,day,prorata.remainingDays,prorata.periodDays,prorata.admin,prorata.company,prorata.customer,prorata.commission,actor,
    c.id,c.package_id,c.mikrotik_router_id,...bindings,from.id,to.id,day,day);
 }};
}

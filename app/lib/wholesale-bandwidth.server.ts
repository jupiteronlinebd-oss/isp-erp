import { ACTIVE_BILLING_STATUS_SQL } from "./billing-status";
import { verifiedUpstreamVat } from "./billing-vat";

export const wholesaleCategories = ["IIG", "GGC", "FNA", "BDIX"] as const;
const monthPattern = /^20\d{2}-(?:0[1-9]|1[0-2])$/;
export const isWholesaleMonth = (s: string) => monthPattern.test(s);
export const wholesaleEligible = `c.archived_at IS NULL AND lower(trim(c.status))='active' AND c.monthly_bill=0 AND ${ACTIVE_BILLING_STATUS_SQL}`;
export type Agreement = { id: number; customer_id: number; buyer_kind: string; category: string; operator_name: string; distribution_point: string; mbps_milli: number; rate_paisa: number; first_month: string; last_month: string; due_day: number; stopped_after_month?: string | null };
type SaleLine = Pick<Agreement, "id" | "category" | "operator_name" | "distribution_point" | "mbps_milli" | "rate_paisa"> & { value: number };
type Run = { customer_id: number; billing_month: string; invoice_id: number; lines_json: string; amount: number; status: string; archived_at: string | null };
type Purchase = Record<string,unknown> & { id: number; report_month: string; operator_type: string; operator_name: string; bw_distribution_point: string; bandwidth_allocation: number; activation_date: string; from_date: string; to_date: string; base_amount_paisa: number | null; vat_amount_paisa: number | null; total_amount_paisa: number | null };
async function rows<T>(stmt: D1PreparedStatement) {
  const result = await stmt.all<T>();
  if (!result.success || !Array.isArray(result.results)) throw new Error("Wholesale query not verified.");
  return result.results;
}
export async function wholesaleReady(db: D1Database) {
  const r = await rows<{ name: string }>(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('wholesale_bandwidth_agreements','wholesale_bandwidth_invoice_runs','activation_invoice_coverage')"));
  return r.length === 3;
}
function daysInMonth(month: string) {
  const [y,m] = month.split("-").map(Number);
  return new Date(Date.UTC(y,m,0)).getUTCDate();
}
function scheduledDate(month: string, day: number) {
  return month + "-" + String(Math.min(day,daysInMonth(month))).padStart(2,"0");
}
function validDate(date: string) {
  return isWholesaleMonth(date.slice(0,7)) && /^\d{4}-\d{2}-(?:0[1-9]|[12]\d|3[01])$/.test(date) &&
    Number(date.slice(8)) <= daysInMonth(date.slice(0,7));
}
export function scaledDecimal(raw: unknown, digits: number, limit: number): number | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!new RegExp("^\\d{1,9}(?:\\.\\d{1," + digits + "})?$").test(s)) return null;
  const [whole,fraction=""] = s.split(".");
  const n = Number(whole)*10**digits + Number(fraction.padEnd(digits,"0"));
  return Number.isSafeInteger(n) && n>0 && n<=limit ? n : null;
}
function minorProduct(a: number,b: number,divisor: number) {
  if (![a,b,divisor].every(Number.isSafeInteger) || a<0 || b<0 || divisor<=0) return null;
  const d=BigInt(divisor), n=(BigInt(a)*BigInt(b)+d/2n)/d;
  return n>BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(n);
}
function saleLine(a: Agreement): SaleLine {
  const value=minorProduct(a.mbps_milli,a.rate_paisa,1000);
  if (value===null||value<=0) throw new Error("Agreement amount is outside supported bounds.");
  return {id:a.id,category:a.category,operator_name:a.operator_name,distribution_point:a.distribution_point,mbps_milli:a.mbps_milli,rate_paisa:a.rate_paisa,value};
}
const coverageGuard = "NOT EXISTS (SELECT 1 FROM activation_invoice_coverage cov WHERE cov.customer_id=c.id AND cov.start_date<=? AND cov.end_date>=?)";
/** Tenant D1 comes from the provisioned Worker, never from an agreement or request.
 * Canonical invoices and immutable source lines are written in one D1 transaction.
 * The customer/period index and guards prevent overlaps with legacy retail invoices. */
export async function runWholesaleMonthlyBilling(db: D1Database, asOfLocalDate: string) {
  const result = { created:0, skipped:0, blocked:0 };
  if (!validDate(asOfLocalDate)) throw new Error("Wholesale billing requires a valid tenant-local date.");
  if (!await wholesaleReady(db)) return result;
  const month=asOfLocalDate.slice(0,7), first=month+"-01", last=scheduledDate(month,31);
  const candidates=await rows<{customer_id:number;due_day:number;due_day_max:number}>(db.prepare(`
      SELECT a.customer_id,MIN(a.due_day) due_day,MAX(a.due_day) due_day_max
      FROM wholesale_bandwidth_agreements a JOIN customers c ON c.id=a.customer_id
      WHERE a.first_month<=? AND COALESCE(a.stopped_after_month,a.last_month)>=? AND ${wholesaleEligible} AND ${coverageGuard}
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id=c.id AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=?)
        AND NOT EXISTS (SELECT 1 FROM wholesale_bandwidth_invoice_runs r WHERE r.customer_id=c.id AND r.billing_month=?)
      GROUP BY a.customer_id HAVING MIN(a.due_day)<=?
      ORDER BY a.customer_id LIMIT 50`).bind(month,month,last,first,month,month,asOfLocalDate===last?31:Number(asOfLocalDate.slice(8))));
  for (const customer of candidates) {
    if (customer.due_day!==customer.due_day_max) {result.blocked++;continue;}
    const due=scheduledDate(month,customer.due_day);
    const active=await rows<Agreement>(db.prepare(`SELECT * FROM wholesale_bandwidth_agreements
      WHERE customer_id=? AND first_month<=? AND COALESCE(stopped_after_month,last_month)>=? ORDER BY id`).bind(customer.customer_id,month,month));
    if (!active.length || active.length>wholesaleCategories.length || new Set(active.map(a=>a.category)).size!==active.length) {result.blocked++;continue;}
    const lines=active.map(saleLine), sum=lines.reduce((s,l)=>s+l.value,0);
    if (!Number.isSafeInteger(sum)) {result.blocked++;continue;}
    const number="BW-"+month.replace("-","")+"-"+crypto.randomUUID();
    const notes="Wholesale bandwidth "+month+": "+lines.map(l=>l.category+" "+l.mbps_milli/1000+" Mbps").join("; ");
    const invoice=db.prepare(`
      INSERT INTO invoices (invoice_number,customer_id,amount,status,issue_date,due_date,notes,billing_period)
      SELECT ?,c.id,?,'unpaid',?,?,?,? FROM customers c WHERE c.id=? AND ${wholesaleEligible} AND ${coverageGuard}
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id=c.id AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=?)
        AND NOT EXISTS (SELECT 1 FROM wholesale_bandwidth_invoice_runs r WHERE r.customer_id=c.id AND r.billing_month=?)
        AND (SELECT count(*) FROM wholesale_bandwidth_agreements a WHERE a.customer_id=c.id AND a.first_month<=? AND COALESCE(a.stopped_after_month,a.last_month)>=?)=?
        AND (SELECT count(*) FROM wholesale_bandwidth_agreements a WHERE a.customer_id=c.id AND a.first_month<=? AND COALESCE(a.stopped_after_month,a.last_month)>=? AND a.id IN (${active.map(()=>"?").join(",")}))=?
    `).bind(number,sum/100,asOfLocalDate,due,notes,month,customer.customer_id,last,first,month,month,month,month,active.length,month,month,...active.map(a=>a.id),active.length);
    const snapshot=db.prepare(`INSERT INTO wholesale_bandwidth_invoice_runs(customer_id,billing_month,invoice_id,lines_json,scheduled_bill_date)
      SELECT i.customer_id,?,i.id,?,? FROM invoices i WHERE i.invoice_number=?`).bind(month,JSON.stringify(lines),due,number);
    const receipt=await db.batch([invoice,snapshot]);
    if (!receipt.every(r=>r.success) || receipt[0]?.meta.changes!==receipt[1]?.meta.changes) throw new Error("Wholesale invoice transaction not verified.");
    if (receipt[0]?.meta.changes===1) result.created++; else result.skipped++;
  }
  return result;
}

export type AgreementInput = Omit<Agreement,"id"|"operator_name"|"distribution_point"> & { purchaseId:number };
type Pool = Pick<Purchase,"id"|"operator_type"|"operator_name"|"bw_distribution_point">;
export async function wholesalePools(db:D1Database,month:string) {
  return rows<Pool>(db.prepare(`SELECT id,operator_type,operator_name,bw_distribution_point FROM btrc_upstream_records
    WHERE report_month=? AND upper(trim(operator_type)) IN ('IIG','GGC','FNA','BDIX')
      AND length(trim(operator_name)) BETWEEN 1 AND 200 AND length(trim(bw_distribution_point)) BETWEEN 1 AND 200
    ORDER BY operator_type,operator_name,bw_distribution_point,id LIMIT 500`).bind(month));
}
/** Terms are retained, never rewritten. The same active customer cannot have
 * overlapping terms for one category or inconsistent monthly due dates. */
export async function createWholesaleAgreement(db:D1Database,input:AgreementInput,staffId:number,scope:string,scopeArgs:number[]) {
  const row=await db.prepare(`SELECT id,operator_type,operator_name,bw_distribution_point FROM btrc_upstream_records WHERE id=?`)
    .bind(input.purchaseId).first<Pool>();
  if (!row || row.operator_type.trim().toUpperCase()!==input.category || row.operator_name.trim().length===0 ||
    row.operator_name.length>200 || row.bw_distribution_point.trim().length===0 || row.bw_distribution_point.length>200) return false;
  const synthetic={...input,id:0,operator_name:row.operator_name,distribution_point:row.bw_distribution_point};
  if ((minorProduct(synthetic.mbps_milli,synthetic.rate_paisa,1000)??0) <= 0) return false;
  const ret=await db.prepare(`INSERT INTO wholesale_bandwidth_agreements
    (customer_id,buyer_kind,category,operator_name,distribution_point,mbps_milli,rate_paisa,first_month,last_month,due_day,created_by)
    SELECT c.id,?,?,?,?,?,?,?,?,?,? FROM customers c WHERE c.id=? AND ${wholesaleEligible} ${scope}
      AND NOT EXISTS (SELECT 1 FROM activation_invoice_coverage v WHERE v.customer_id=c.id AND v.end_date>=? AND v.start_date<=?)
      AND NOT EXISTS (SELECT 1 FROM wholesale_bandwidth_agreements a WHERE a.customer_id=c.id AND a.first_month<=? AND COALESCE(a.stopped_after_month,a.last_month)>=?
       AND (a.category=? OR a.buyer_kind<>? OR a.due_day<>?))
      AND NOT EXISTS (SELECT 1 FROM wholesale_bandwidth_invoice_runs r WHERE r.customer_id=c.id AND r.billing_month BETWEEN ? AND ?)
      AND EXISTS (SELECT 1 FROM btrc_upstream_records p WHERE p.id=? AND p.operator_type=? AND p.operator_name=? AND p.bw_distribution_point=?)
  `).bind(input.buyer_kind,input.category,row.operator_name,row.bw_distribution_point,input.mbps_milli,input.rate_paisa,
    input.first_month,input.last_month,input.due_day,staffId,input.customer_id,...scopeArgs,input.first_month+"-01",scheduledDate(input.last_month,31),
    input.last_month,input.first_month,input.category,input.buyer_kind,input.due_day,input.first_month,input.last_month,row.id,row.operator_type,row.operator_name,row.bw_distribution_point).run();
  if (!ret.success) throw new Error("Agreement transaction not verified.");
  return ret.meta.changes===1;
}
const poolKey = (category:string,operator:string,point:string) => JSON.stringify([category.trim().toUpperCase(),operator,point]);
async function hasCostColumns(db:D1Database) {
  const cols=new Set((await rows<{name:string}>(db.prepare("PRAGMA table_info(btrc_upstream_records)"))).map(x=>x.name));
  return ["price_mode","vat_mode","vat_percent","base_amount_paisa","vat_amount_paisa","total_amount_paisa"].every(c=>cols.has(c));
}
function verifiedPurchaseCost(p: Purchase) {
  const evidence=verifiedUpstreamVat(p);
  return evidence===null?null:Math.round(evidence.totalPayable*100);
}
export async function readWholesaleReport(db:D1Database,month:string,customerId:number,scope:string,scopeArgs:number[],canReadCost:boolean) {
  const [term,history] = await Promise.all([
    rows<Agreement & { name:string }>(db.prepare(`SELECT a.*,c.name FROM wholesale_bandwidth_agreements a JOIN customers c ON c.id=a.customer_id
      WHERE a.first_month<=? AND COALESCE(a.stopped_after_month,a.last_month)>=? AND c.id=? AND c.archived_at IS NULL ${scope} ORDER BY a.category LIMIT 8`)
      .bind(month,month,customerId,...scopeArgs)),
    rows<Run>(db.prepare(`SELECT r.*,i.amount,i.status,i.archived_at FROM wholesale_bandwidth_invoice_runs r
      JOIN invoices i ON i.id=r.invoice_id JOIN customers c ON c.id=r.customer_id WHERE r.billing_month=? AND c.id=? AND c.archived_at IS NULL ${scope}`)
      .bind(month,customerId,...scopeArgs))
  ]);
  const run=history[0];
  const saleLines=run?JSON.parse(run.lines_json) as SaleLine[]:term.map(saleLine);
  if (!Array.isArray(saleLines) || saleLines.length>wholesaleCategories.length) throw new Error("Wholesale invoice ledger needs review.");
  const first=month+"-01",last=scheduledDate(month,31);
  const [purchases,usage] = canReadCost&&saleLines.length&&await hasCostColumns(db) ? await Promise.all([
    rows<Purchase>(db.prepare(`SELECT id,report_month,operator_type,operator_name,bw_distribution_point,bandwidth_allocation,
        activation_date,from_date,to_date,unit_price,buying_price,price_mode,vat_mode,vat_percent,base_amount_paisa,vat_amount_paisa,total_amount_paisa
      FROM btrc_upstream_records WHERE report_month=? AND (${saleLines.map(()=>"(upper(trim(operator_type))=? AND operator_name=? AND bw_distribution_point=?)").join(" OR ")})`)
      .bind(month,...saleLines.flatMap(l=>[l.category,l.operator_name,l.distribution_point]))),
    rows<{category:string;operator_name:string;distribution_point:string;mbps:number}>(db.prepare(`SELECT a.category,a.operator_name,a.distribution_point,SUM(a.mbps_milli) mbps
      FROM wholesale_bandwidth_agreements a WHERE a.first_month<=? AND COALESCE(a.stopped_after_month,a.last_month)>=?
        AND (${saleLines.map(()=>"(a.category=? AND a.operator_name=? AND a.distribution_point=?)").join(" OR ")})
      GROUP BY a.category,a.operator_name,a.distribution_point`).bind(month,month,...saleLines.flatMap(l=>[l.category,l.operator_name,l.distribution_point])))
  ]):[[],[]];
  const reserved=new Map(usage.map(r=>[poolKey(r.category,r.operator_name,r.distribution_point),r.mbps]));
  const lines=saleLines.map(s=>{
    const key=poolKey(s.category,s.operator_name,s.distribution_point);
    const matches=purchases.filter(p=>poolKey(p.operator_type,p.operator_name,p.bw_distribution_point)===key && p.from_date<=last && p.to_date>=first);
    const p=matches.length===1?matches[0]:null;
    const supply=p?Math.round(p.bandwidth_allocation*1000):0;
    const capacityVerified=Boolean(p&&Number.isSafeInteger(supply)&&supply>0&&Math.abs(supply-(p.bandwidth_allocation*1000))<0.00001&&
      (reserved.get(key)??Infinity)<=supply&&validDate(p.from_date)&&validDate(p.to_date)&&validDate(p.activation_date)&&p.from_date===first&&p.to_date===last&&p.activation_date<=first);
    const wholeCost=p&&capacityVerified?verifiedPurchaseCost(p):null;
    const allocated=wholeCost===null?null:minorProduct(wholeCost,s.mbps_milli,supply);
    return {category:s.category,mbps:s.mbps_milli/1000,revenue:s.value,allocatedCost:allocated};
  });
  const contracted=lines.reduce((n,l)=>n+l.revenue,0), invoiceValue=run ? Math.round(Number(run.amount)*100) : contracted;
  const cancelled=Boolean(run && (run.archived_at || ["cancelled","canceled","void"].includes(run.status?.toLowerCase())));
  const revenue=cancelled?0:invoiceValue;
  const cost=lines.length&&lines.every(l=>l.allocatedCost!==null)?lines.reduce((n,l)=>n+l.allocatedCost!,0):null;
  const margin=cost===null?null:revenue-cost;
  return {lines,revenue,cost,margin,marginPct:margin===null||revenue===0?null:margin/revenue*100,
    invoiceId:run?.invoice_id||null,cancelled,adjusted:Boolean(run&&!cancelled&&contracted!==invoiceValue),projected:!run};
}

/** Cancel only unissued periods. Keep signed dates and stop attribution intact. */
export async function stopWholesaleAgreement(db:D1Database, id:number, month:string, staffId:number, scope:string, scopeArgs:number[]) {
  const ret=await db.prepare(`UPDATE wholesale_bandwidth_agreements
    SET stopped_after_month=CASE WHEN EXISTS(SELECT 1 FROM wholesale_bandwidth_invoice_runs r WHERE r.customer_id=wholesale_bandwidth_agreements.customer_id AND r.billing_month=?) THEN ?
      ELSE strftime('%Y-%m',?||'-01','-1 month') END,
      stopped_by=?,stopped_at=datetime('now')
    WHERE id=? AND stopped_after_month IS NULL AND last_month>=? AND customer_id IN
      (SELECT c.id FROM customers c WHERE c.archived_at IS NULL ${scope})`)
    .bind(month,month,month,staffId,id,month,...scopeArgs).run();
  if (!ret.success) throw new Error("Agreement stop not verified.");
  return ret.meta.changes===1;
}

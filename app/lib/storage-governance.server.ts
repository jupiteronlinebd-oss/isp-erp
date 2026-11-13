/**
 * READ-ONLY governance. All historical data and buckets stay untouched.
 * Never compute an "80%" alert using guessed D1/KV/R2 limits or estimated bytes.
 * Observed quota metrics must be supplied from the Cloudflare control plane.
 */
type Db = D1Database;
export type StorageGovernanceResult = {
  status: "unknown" | "normal" | "warning";
  d1_bytes: number | null;
  d1_quota_bytes: number | null;
  d1_usage_percent: number | null;
  warn_at_percent: 80;
  archival_policy: "preserve_existing_data";
  checked_at: string;
};
const positive = (value:unknown) => {
  const n=Number(value);
  return Number.isSafeInteger(n)&&n>0?n:null;
};
export async function readStorageGovernance(db:Db):Promise<StorageGovernanceResult>{
  // These optional observations may be supplied by a separate, read-only
  // Cloudflare account-metrics collector, never derived from row counts.
  let values:Record<string,string>={};
  try{
    const r=await db.prepare("SELECT key,value FROM settings WHERE key IN ('storage_d1_observed_bytes','storage_d1_quota_bytes')").all<{key:string;value:string}>();
    values=Object.fromEntries((r.results||[]).map(v=>[v.key,v.value]));
  }catch{
    // Missing optional settings must not affect live billing or block cron.
  }
  const used=positive(values.storage_d1_observed_bytes),limit=positive(values.storage_d1_quota_bytes);
  const ratio=used!==null&&limit!==null?Math.round((used/limit)*10000)/100:null;
  return {
    status:ratio===null?"unknown":ratio>=80?"warning":"normal",
    d1_bytes:used,d1_quota_bytes:limit,d1_usage_percent:ratio,
    warn_at_percent:80,
    archival_policy:"preserve_existing_data",
    checked_at:new Date().toISOString()
  };
}
export async function runStorageGovernanceReadOnly(db:Db){
  const report=await readStorageGovernance(db);
  if(report.status==="warning")console.warn("JupiterBD D1 capacity >=80%; manual capacity action required. NO data was deleted.");
  if(report.status==="unknown")console.info("JupiterBD storage capacity unknown; supply verified Cloudflare metrics. NO data was deleted.");
  return report;
}

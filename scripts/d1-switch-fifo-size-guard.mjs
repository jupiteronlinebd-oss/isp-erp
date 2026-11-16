#!/usr/bin/env node
/**
 * Conservative CCTV FIFO soft guard for Cloudflare D1.
 * At >=400,000,000 bytes prune up to 1,000 oldest switch traffic rows.
 * NO other tables are deleted. SQLite may retain freed pages, so this is
 * a bounded best-effort traffic guard, not a database-size guarantee.
 */
import {readFileSync} from "node:fs";
const account=process.env.CLOUDFLARE_ACCOUNT_ID;
const token=process.env.CLOUDFLARE_API_TOKEN;
if(!/^[0-9a-f]{32}$/i.test(account||"")||!token)throw Error("Cloudflare D1 API credentials are required");
const cfg=JSON.parse(readFileSync(new URL("../wrangler.jsonc",import.meta.url),"utf8"));
const dbId=cfg.d1_databases?.find(x=>x.binding==="DB")?.database_id;
if(!/^[0-9a-f-]{36}$/i.test(dbId||""))throw Error("Expected DB binding with valid UUID");
const url="https://api.cloudflare.com/client/v4/accounts/"+account+"/d1/database/"+dbId;
const headers={Authorization:"Bearer "+token};
async function cf(path,method="GET",body){
 const response=await fetch(url+path,{
   method,headers:{...headers,...(body?{"Content-Type":"application/json"}:{})},
   ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(20000)
 });
 if(!response.ok)throw Error("Cloudflare D1 API returned HTTP "+response.status);
 const data=await response.json();
 if(!data.success||!data.result)throw Error("Cloudflare D1 API operation failed");
 return data.result;
}
async function query(sql,params=[]){
 const results=await cf("/query","POST",{sql,params:params.map(String)});
 const row=Array.isArray(results)?results[0]:results;
 if(!row?.success)throw Error("D1 SQL operation failed");
 return row;
}
const details=await cf("");
if(details.uuid!==dbId)throw Error("Unexpected Cloudflare database UUID; no changes");
const fileSize=details.file_size;
if(!Number.isFinite(fileSize)||fileSize<0)throw Error("D1 file_size unavailable; no changes");
console.log("Cloudflare D1 reported file_size: "+(fileSize/1_000_000).toFixed(1)+" MB");
if(fileSize<400_000_000){
 console.log("Below 400 MB soft guard. No cleanup needed.");
 process.exit(0);
}
console.warn("Above 400 MB soft guard; only old switch traffic samples may be pruned.");
const response=await query("SELECT sample_count,max_samples FROM switch_snmp_fifo_state WHERE id=1");
const row=response.results?.[0];
if(!row||!Number.isSafeInteger(row.sample_count)||!Number.isSafeInteger(row.max_samples)){
 console.warn("Switch FIFO state unavailable; no cleanup attempted");
 process.exit(0);
}
const total=row.sample_count,currentMax=row.max_samples;
const drop=Math.min(1000,Math.max(0,total-1000));
if(drop<=0){
 console.warn("Switch history cannot be safely reduced further. No other data touched.");
 process.exit(0);
}
await query(
  "DELETE FROM switch_snmp_traffic_samples WHERE rowid IN ("+
  "SELECT rowid FROM switch_snmp_traffic_samples ORDER BY source_timestamp ASC,rowid ASC LIMIT ?)",
  [drop]
);
const desiredMax=Math.max(1000,Math.min(currentMax,total-drop));
await query(
  "UPDATE switch_snmp_fifo_state SET max_samples=? WHERE id=1 AND max_samples>=?",
  [desiredMax,desiredMax]
);
const final=await query("SELECT sample_count,max_samples FROM switch_snmp_fifo_state WHERE id=1");
console.log("Oldest-first switch traffic cleanup: up to "+drop+" rows. Before "+total+
  ", after "+final.results?.[0]?.sample_count+", FIFO cap "+final.results?.[0]?.max_samples);
console.warn("SQLite may reuse pages rather than immediately shrink the D1 database file.");

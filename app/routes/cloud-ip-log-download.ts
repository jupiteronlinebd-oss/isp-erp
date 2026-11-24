import type { LoaderFunctionArgs } from "react-router";
import { logContext, readLogRows, noStore } from "../lib/cloud-ip-log.server";
import { EXPORT_LIMIT, logCsv } from "../lib/cloud-ip-log-query";
export async function loader(args:LoaderFunctionArgs){
  const ctx=await logContext(args,true);
  if(!ctx.filters.start)throw new Response("Select a bounded time range.",{status:400,headers:noStore});
  let rows;
  try{rows=await readLogRows(ctx,EXPORT_LIMIT+1,0);}catch{throw new Response("Log source unavailable",{status:503,headers:noStore});}
  if(rows.length>EXPORT_LIMIT)throw new Response("More than 1,000 records. Narrow your time range or filters; no partial export was generated.",{status:422,headers:noStore});
  try{
    const audit=await ctx.env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(ctx.session.staffId,"report.export","reports","cloud_ip_log",String(rows.length),JSON.stringify({source:ctx.filters.source,rows:rows.length,from:ctx.filters.start,to:ctx.filters.end})).run();
    if(!audit.success)throw Error("audit");
  }catch{throw new Response("Export audit unavailable",{status:503,headers:noStore});}
  return new Response(logCsv(rows),{headers:{...noStore,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-IP-Log-Report.csv"'}});
}

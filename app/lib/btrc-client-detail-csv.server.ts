import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "./auth.server";
import {headers,csvCell,readFilters,validDate,validMonth,whereFor,selectSql,baseSql,toRow} from "./btrc-client-report-data";

// This loader is mounted as a React Router resource route (no UI component) so
// browsers receive the CSV response directly instead of a rendered HTML page.
export async function downloadBtrcClientCsv({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const session=await getStaffSession(env,request,false,{throwOnError:true})
  .catch(() => { throw new Response("Session verification temporarily unavailable", {status:503,headers:{"Cache-Control":"no-store"}}); });
 if(!session)throw new Response("Unauthorized",{status:401});
 if(!hasPermission(session,"btrc.dis.view")||!hasPermission(session,"btrc.dis.export"))throw new Response("Forbidden",{status:403});
 const f=readFilters(new URL(request.url));
 if(!validDate(f.from)||!validDate(f.to)||!validMonth(f.month))throw new Response("Invalid date filter",{status:400});
 const {sql,values}=whereFor(f);
 // Bounded batches keep large reports below D1's per-query response limits.
 const lines:string[]=[headers.map(csvCell).join(",")];
 const batchSize=250,maxRows=10000;
 for(let offset=0;offset<maxRows;offset+=batchSize){
  const batch=await env.DB.prepare(selectSql+baseSql+sql+" ORDER BY c.id DESC LIMIT ? OFFSET ?").bind(...values,Math.min(batchSize,maxRows-offset),offset).all<any>();
  const records=batch.results||[];
  for(const row of records)lines.push(toRow(row).map(csvCell).join(","));
  if(records.length<batchSize)break;
 }
 return new Response("\uFEFF"+lines.join("\r\n"),{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-BTRC-Client-Detail.csv"',"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}

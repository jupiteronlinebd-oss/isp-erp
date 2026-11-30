import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import {networkBackupBoard,networkBackupAction,networkBackupDownload,networkBackupDiff,readBackupJson} from "../lib/network-config-backup.server";

function allowed(session: Awaited<ReturnType<typeof getStaffSession>>, permission: string) {
  return Boolean(session && (session.role === "admin" || session.role === "super_admin" || hasPermission(session, permission)));
}

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env as AuthEnv, request);
  if (!session) return Response.json({ success:false,error:"Authentication required" }, { status:401 });
  if (!allowed(session,"backup.view")) return Response.json({ success:false,error:"Backup permission required" }, { status:403 });
  const query=new URL(request.url).searchParams;
  if(query.get("view")==="network-diff")return networkBackupDiff(env,session,query.get("family"),query.get("before"),query.get("after"));
  if(query.get("view")==="network-download")return networkBackupDownload(env,session,query.get("id"));
  if(query.get("view")==="network")return Response.json(await networkBackupBoard(env,session),{headers:{"Cache-Control":"private, no-store"}});
  const settings = await env.DB.prepare(`
    SELECT daily_enabled,weekly_enabled,monthly_enabled,recipient_email,timezone,
      daily_hour,daily_minute,weekly_day,monthly_day,retention_daily_days,
      retention_weekly_weeks,retention_monthly_months,updated_at
    FROM erp_backup_settings WHERE id=1
  `).first();
  const {results:history} = await env.DB.prepare(`
    SELECT id,backup_type,status,size_bytes,table_count,file_count,started_at,completed_at,error_code,error_message
    FROM erp_backup_runs ORDER BY id DESC LIMIT 30
  `).all();
  return Response.json({success:true,settings,history:history||[]},{headers:{"Cache-Control":"no-store"}});
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  if (!isSameOrigin(request)) return Response.json({success:false,error:"Cross-origin request blocked"},{status:403});
  if (!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) return Response.json({success:false,error:"JSON required"},{status:415});
  const env=context.cloudflare.env as Env;
  const session=await getStaffSession(env as AuthEnv,request);
  if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
  if(!allowed(session,"backup.manage"))return Response.json({success:false,error:"Backup management permission required"},{status:403});
  let body:Record<string,unknown>;
  try { body=await readBackupJson(request); }
  catch (error) { if(error instanceof Response)return error;return Response.json({success:false,error:"Invalid JSON body"},{status:400}); }
  if(typeof body.intent==="string"&&body.intent.startsWith("network-")){
    try{return await networkBackupAction(env,session,body)}catch(error){if(error instanceof Response)return error;throw error}
  }
  if(body.intent==="request-router-export"){
    const {requestFrozenRouterExport}=await import("../../workers/lib/mikrotik-frozen-ingest");
    return requestFrozenRouterExport(env as import("../../workers/lib/mikrotik-frozen-ingest").FrozenIngestEnv,request,session,body);
  }
  // Settings-only deployment: never allow enabling an unverified backup runner.
  if (body.daily_enabled || body.weekly_enabled || body.monthly_enabled) return Response.json({success:false,error:"Automatic backups are unavailable until isolated restore certification"},{status:409});
  const bools=["daily_enabled","weekly_enabled","monthly_enabled"] as const;
  if(bools.some(k=>typeof body[k]!=="boolean"))return Response.json({success:false,error:"All three schedule switches must be supplied as true or false"},{status:400});
  const email=typeof body.recipient_email==="string"?body.recipient_email.trim().toLowerCase():"";
  if(email && (email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))return Response.json({success:false,error:"Enter a valid backup notification email"},{status:400});
  const hour=Number(body.daily_hour),minute=Number(body.daily_minute),weekday=Number(body.weekly_day),monthday=Number(body.monthly_day);
  const dailyDays=Number(body.retention_daily_days),weeklyWeeks=Number(body.retention_weekly_weeks),monthlyMonths=Number(body.retention_monthly_months);
  if(!Number.isInteger(hour)||hour<0||hour>23||!Number.isInteger(minute)||minute<0||minute>59||
     !Number.isInteger(weekday)||weekday<0||weekday>6||!Number.isInteger(monthday)||monthday<1||monthday>28||
     !Number.isInteger(dailyDays)||dailyDays<7||dailyDays>365||!Number.isInteger(weeklyWeeks)||weeklyWeeks<4||weeklyWeeks>104||
     !Number.isInteger(monthlyMonths)||monthlyMonths<6||monthlyMonths>120)
    return Response.json({success:false,error:"One or more schedule or retention values are outside the allowed range"},{status:400});
  const before=await env.DB.prepare("SELECT * FROM erp_backup_settings WHERE id=1").first();
  await env.DB.batch([
    env.DB.prepare(`UPDATE erp_backup_settings SET daily_enabled=?,weekly_enabled=?,monthly_enabled=?,recipient_email=?,timezone='Asia/Dhaka',
      daily_hour=?,daily_minute=?,weekly_day=?,monthly_day=?,retention_daily_days=?,retention_weekly_weeks=?,retention_monthly_months=?,
      updated_by=?,updated_at=datetime('now') WHERE id=1`)
      .bind(body.daily_enabled?1:0,body.weekly_enabled?1:0,body.monthly_enabled?1:0,email||null,hour,minute,weekday,monthday,dailyDays,weeklyWeeks,monthlyMonths,session.staffId),
    env.DB.prepare(`INSERT INTO erp_backup_audit(actor_staff_id,action,before_json,after_json)
      VALUES(?,'settings_updated',?,?)`).bind(session.staffId,JSON.stringify(before||{}),JSON.stringify({...body,recipient_email:email||null,timezone:"Asia/Dhaka"}))
  ]);
  return Response.json({success:true,message:"Backup schedule settings saved"},{headers:{"Cache-Control":"no-store"}});
}

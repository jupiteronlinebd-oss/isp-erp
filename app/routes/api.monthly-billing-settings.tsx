import { BILLING_SCHEDULE_REVISION_SQL } from "../lib/billing-schedule-revision";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

type ScheduleSnapshot={generation_mode:string;fixed_billing_day:number;updated_at:string;revision:string};
const snapshotSQL=`SELECT generation_mode,fixed_billing_day,updated_at,${BILLING_SCHEDULE_REVISION_SQL} AS revision FROM monthly_billing_settings WHERE id=1`;
const noStore={"Cache-Control":"no-store"};
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as Env;
 const session=await getStaffSession(env as AuthEnv,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401,headers:noStore});
 if(!hasPermission(session,"billing.create_invoice"))return Response.json({success:false,error:"Billing schedule permission required"},{status:403,headers:noStore});
 const settings=await env.DB.prepare(snapshotSQL).first<ScheduleSnapshot>();
 if(!settings)return Response.json({success:false,error:"Billing schedule settings are unavailable"},{status:503,headers:noStore});
 return Response.json({success:true,settings},{headers:noStore});
}
async function saveQuickMode(env:Env,request:Request,input:Record<string,unknown>){
 const session=await getStaffSession(env as AuthEnv,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401,headers:noStore});
 if(!hasPermission(session,"billing.create_invoice"))return Response.json({success:false,error:"Billing schedule permission required"},{status:403,headers:noStore});
 const choice=input.preset;
 const expected=input.expected as ScheduleSnapshot|null;
 if((choice!=="start_of_month"&&choice!=="date_to_date")||!expected||typeof expected.revision!=="string"||expected.revision.length>200||
  !["monthly_fixed_date","client_billing_date"].includes(expected.generation_mode)||!Number.isSafeInteger(expected.fixed_billing_day)||expected.fixed_billing_day<1||expected.fixed_billing_day>31)
  return Response.json({success:false,error:"Choose one billing period"},{status:400,headers:noStore});
 const mode=choice==="start_of_month"?"monthly_fixed_date":"client_billing_date";
 const day=choice==="start_of_month"?1:expected.fixed_billing_day;
 const [saved]=await env.DB.batch([
  env.DB.prepare(`UPDATE monthly_billing_settings SET generation_mode=?, fixed_billing_day=?,
    billing_day=CASE WHEN ?='monthly_fixed_date' THEN 1 ELSE billing_day END,updated_by=?,updated_by_name=?,updated_at=strftime('%Y-%m-%d %H:%M:%f','now')
    WHERE id=1 AND generation_mode=? AND fixed_billing_day=? AND ${BILLING_SCHEDULE_REVISION_SQL}=?`)
   .bind(mode,day,mode,session.staffId,session.name,expected.generation_mode,expected.fixed_billing_day,expected.revision),
  env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
   SELECT ?,?,?,?,?,?,? WHERE changes()=1`).bind(session.staffId,"monthly_billing_settings.updated","billing","billing_schedule","1",
    JSON.stringify({generation_mode:expected.generation_mode,fixed_billing_day:expected.fixed_billing_day}),JSON.stringify({generation_mode:mode,fixed_billing_day:day}))
 ]);
 const settings=await env.DB.prepare(snapshotSQL).first<ScheduleSnapshot>();
 if(saved?.meta?.changes!==1)return Response.json({success:false,settings,error:"Settings changed in another window. Review and save again."},{status:409,headers:noStore});
 return Response.json({success:true,settings,saved:true},{headers:noStore});
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed" }, { status: 405 });
  if (!isSameOrigin(request)) return Response.json({ success: false, error: "Invalid request origin" }, { status: 403 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, error: "JSON request body required" }, { status: 415 });
  }
  let input: unknown;
  try { input = await request.json(); }
  catch { return Response.json({ success: false, error: "Malformed JSON" }, { status: 400 }); }
  if (!input || typeof input !== "object" || Array.isArray(input)) return Response.json({ success: false, error: "Invalid settings" }, { status: 400 });

  const body = input as Record<string, unknown>;
  if(body.intent==="quick-billing-mode")return saveQuickMode(context.cloudflare.env as Env,request,body);
  const billingDay = Number(body.billing_day);
  const billingHour = Number(body.billing_hour);
  const billingMinute = Number(body.billing_minute);
  const dueDay = Number(body.due_day);
  const generationMode = body.generation_mode;
  if (![billingDay, dueDay].every(value => Number.isSafeInteger(value) && value >= 1 && value <= 31) ||
      !["monthly_fixed_date", "client_billing_date"].includes(String(generationMode)) ||
      !Number.isSafeInteger(billingHour) || billingHour < 0 || billingHour > 23 ||
      !Number.isSafeInteger(billingMinute) || billingMinute < 0 || billingMinute > 55 || billingMinute % 5 !== 0 ||
      typeof body.enabled !== "boolean" || typeof body.notify_sms !== "boolean" || typeof body.notify_email !== "boolean") {
    return Response.json({ success: false, error: "Choose a billing mode, billing and due days from 1-31, a valid hour/minute, and explicit notification options" }, { status: 400 });
  }

  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env as AuthEnv, request);
  if (!session) return Response.json({ success: false, error: "Authentication required" }, { status: 401 });
  if (!hasPermission(session, "billing.create_invoice")) return Response.json({ success: false, error: "Billing schedule permission required" }, { status: 403 });
  const expectedRevision = body.expected_revision;
  if(typeof expectedRevision!=="string"||expectedRevision.length>200)
    return Response.json({success:false,error:"Reload Billing Run before saving these settings."},{status:409,headers:noStore});
  const before = await env.DB.prepare(`
    SELECT generation_mode,fixed_billing_day,invoice_due_day,enabled,billing_hour,billing_minute,notify_sms,notify_email,
      ${BILLING_SCHEDULE_REVISION_SQL} AS revision
    FROM monthly_billing_settings WHERE id=1
  `).first();
  if (!before) return Response.json({ success: false, error: "Billing schedule settings are unavailable" }, { status: 503 });
  if(before.revision!==expectedRevision)return Response.json({success:false,error:"Billing settings changed in another window. Reload Billing Run and review your changes."},{status:409,headers:noStore});
  const {revision:_revision,...previous}=before;
  const after = {
    generation_mode: generationMode,
    fixed_billing_day: billingDay,
    invoice_due_day: dueDay,
    enabled: body.enabled,
    billing_hour: billingHour,
    billing_minute: billingMinute,
    notify_sms: body.notify_sms,
    notify_email: body.notify_email
  };
  const [savedFull] = await env.DB.batch([
    env.DB.prepare(`
    UPDATE monthly_billing_settings
    SET enabled=?,billing_day=?,billing_hour=?,billing_minute=?,due_day=?,notify_sms=?,notify_email=?,
      generation_mode=?,fixed_billing_day=?,invoice_due_day=?,updated_by=?,updated_by_name=?,updated_at=strftime('%Y-%m-%d %H:%M:%f','now')
    WHERE id=1 AND ${BILLING_SCHEDULE_REVISION_SQL}=?
  `).bind(body.enabled ? 1 : 0, Math.min(billingDay,28), billingHour, billingMinute, Math.min(dueDay,28), body.notify_sms ? 1 : 0,
      body.notify_email ? 1 : 0, generationMode, billingDay, dueDay, session.staffId, session.name, expectedRevision),
    env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
      SELECT ?,?,?,?,?,?,? WHERE changes()=1`).bind(session.staffId,"monthly_billing_settings.updated","billing","billing_schedule","1",JSON.stringify(previous),JSON.stringify(after))
  ]);
  if(savedFull?.meta?.changes!==1)return Response.json({success:false,error:"Billing settings changed in another window. Reload Billing Run and review your changes."},{status:409,headers:noStore});
  return Response.json({ success: true, message: "Automatic monthly billing settings saved" }, { headers: { "Cache-Control": "no-store" } });
}


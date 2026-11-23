import {Form,Link,useActionData,useLoaderData,useNavigation,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import {customerGraceSql,graceKey,validCalendarDate} from "../lib/customer-grace";
import {dhakaCalendarDate,addUtcCalendarDays} from "../lib/daily-billing-preflight";
import {useUiLanguage} from "../lib/use-ui-language";

async function authorized({context,request,params}:LoaderFunctionArgs|ActionFunctionArgs){
  const env=context.cloudflare.env as AuthEnv;
  const actor=await getStaffSession(env,request);
  if(!actor)throw new Response("Sign in required",{status:401});
  const mode=params.mode, id=Number(params.customerId);
  if(!Number.isSafeInteger(id)||id<1||(mode!=="expiry"&&mode!=="grace"))throw new Response("Unknown customer or date setting",{status:404});
  if(!hasPermission(actor,mode==="expiry"?"customers.expiry.extend":"customers.grace.manage"))throw new Response("Permission required",{status:403});
  const admin=actor.role==="admin"||actor.role==="super_admin";
  const scope=admin?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL, args=admin?[]:[actor.staffId];
  return {db:env.DB,actor,mode,id,scope,args};
}
export async function loader(input:LoaderFunctionArgs){
  const {db,mode,id,scope,args}=await authorized(input);
  const row=await db.prepare(`SELECT c.name,c.client_code,substr(c.expire_date,1,10) AS expiry,${customerGraceSql} AS grace
    FROM customers c WHERE c.id=? AND c.archived_at IS NULL${scope}`).bind(id,...args).first<{name:string;client_code:string;expiry:string|null;grace:string|null}>();
  if(!row)throw new Response("Customer not found",{status:404});
  const from=new URL(input.request.url).searchParams.get("from");
  return {row,mode,today:dhakaCalendarDate(new Date()),back:from==="monitoring"?"/network/online-clients":from==="billing"?"/billing/list":"/customers"};
}
export async function action(input:ActionFunctionArgs){
  if(input.request.method!=="POST"||!isSameOrigin(input.request))throw new Response("Invalid request",{status:403});
  const {db,actor,mode,id,scope,args}=await authorized(input);
  const form=await input.request.formData(), date=String(form.get("date")??""), previous=String(form.get("previous")??"");
  const today=dhakaCalendarDate(new Date());
  if((date||mode==="expiry")&&(!validCalendarDate(date)||date<today||(mode==="expiry"&&date<=previous)))
    return Response.json({error:"Choose a valid date. An extension must be later than the current expiry."},{status:400});
  const where="c.id=? AND c.archived_at IS NULL"+scope;
  const update=mode==="expiry"?db.prepare(`UPDATE customers AS c SET expire_date=?,updated_at=datetime('now')
    WHERE ${where} AND COALESCE(substr(c.expire_date,1,10),'')=?`).bind(date,id,...args,previous):
    db.prepare(`INSERT INTO settings(key,value) SELECT ?,? FROM customers c WHERE ${where} AND COALESCE(${customerGraceSql},'')=?
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')`).bind(graceKey(id),date,id,...args,previous);
  const audit=db.prepare("INSERT INTO system_logs(level,category,message,entity_type,entity_id,staff_id) SELECT 'info','billing',?,'customer',?,? WHERE changes()=1")
    .bind((mode==="expiry"?"Service expiry":"Customer grace until")+" changed from "+(previous||"—")+" to "+(date||"—"),id,actor.staffId);
  const [saved]=await db.batch([update,audit]);
  return saved.meta.changes?{error:""}:Response.json({error:"Record changed or unavailable. Reload and try again."},{status:409});
}
export default function CustomerBillingDate(){
  const {row,mode,today,back}=useLoaderData<typeof loader>(), result=useActionData<{error:string}>(), navigation=useNavigation(), {t}=useUiLanguage();
  const isExpiry=mode==="expiry",prev=(isExpiry?row.expiry:row.grace)||"";
  const min=isExpiry&&prev>=today?addUtcCalendarDays(prev,1):today;
  return <main className="subscription-settings"><Link to={back}>← {t(back==="/network/online-clients"?"Client Monitoring":back==="/customers"?"Client List":"Billing List")}</Link>
    <h1>{t(isExpiry?"Extend Date":"Customer grace period")}</h1><p>{row.name} · {row.client_code}</p>
    <p>{t("Expire Date")} · {row.expiry||"—"}　{t("Grace until")} · {row.grace||"—"}</p>
    {!isExpiry&&<p>{t("Protect this customer from automatic disconnection and suspension through the selected date. Clear the date to use the company defaults.")}</p>}
    <Form method="post" key={mode+prev}><input type="hidden" name="previous" value={prev}/>
      <label>{t(isExpiry?"New expiry date":"Grace until")}<input type="date" name="date" min={min} required={isExpiry} defaultValue={isExpiry?"":prev}/></label>
      <button type="submit" disabled={navigation.state!=="idle"}>{t("Save")}</button></Form>
    {result&&<p role="status">{t(result.error||"Saved")}</p>}</main>;
}

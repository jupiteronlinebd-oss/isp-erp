import {Form,useActionData,useLoaderData,type LoaderFunctionArgs,type ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {defaultGraceRules} from "../lib/customer-grace";
import {useUiLanguage} from "../lib/use-ui-language";

async function manager({context,request}:LoaderFunctionArgs|ActionFunctionArgs){
  const env=context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,request);
  if(!actor||!hasPermission(actor,"settings.billing_grace.manage"))throw new Response("Grace settings permission required",{status:403});
  return {db:env.DB,actor};
}
export async function loader(input:LoaderFunctionArgs){
  const {db}=await manager(input);
  const rows=await db.prepare("SELECT key,value FROM settings WHERE key IN ('auto_off_grace_days','suspend_grace_days')").all<{key:string;value:string}>();
  return {values:Object.fromEntries(rows.results.map(r=>[r.key,r.value])) as Record<string,string>};
}
export async function action(input:ActionFunctionArgs){
  if(input.request.method!=="POST"||!isSameOrigin(input.request))throw new Response("Invalid request",{status:403});
  const {db,actor}=await manager(input), form=await input.request.formData(), rule=String(form.get("rule")||""), value=String(form.get("days")??""), previous=String(form.get("previous")??"");
  if(!Object.hasOwn(defaultGraceRules,rule)||!/^\d{1,2}$/.test(value)||Number(value)>90)return Response.json({error:"Choose 0–90 days."},{status:400});
  const update=db.prepare(`INSERT INTO settings(key,value) SELECT ?,? WHERE COALESCE((SELECT value FROM settings WHERE key=?),'')=?
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')`).bind(rule,String(Number(value)),rule,previous);
  const audit=db.prepare("INSERT INTO system_logs(level,category,message,entity_type,staff_id) SELECT 'info','billing',?,'automatic_activity',? WHERE changes()=1")
    .bind(rule+" changed from "+(previous||"default")+" to "+value,actor.staffId);
  const [saved]=await db.batch([update,audit]);
  return saved.meta.changes?{error:""}:Response.json({error:"Record changed or unavailable. Reload and try again."},{status:409});
}
export default function BillingGraceSettings(){
  const {values}=useLoaderData<typeof loader>(),result=useActionData<{error:string}>(),{t}=useUiLanguage();
  return <main className="subscription-settings"><h1>{t("Default grace period")}</h1>
    {Object.entries(defaultGraceRules).map(([rule,label])=><Form method="post" key={rule+values[rule]}>
      <input type="hidden" name="rule" value={rule}/><input type="hidden" name="previous" value={values[rule]||""}/>
      <label>{t(label)} · {t("Days")}<input type="number" name="days" min={0} max={90} step={1} required defaultValue={values[rule]??7}/></label>
      <button type="submit">{t("Save")}</button></Form>)}
    {result&&<p role="status">{t(result.error||"Saved")}</p>}</main>;
}

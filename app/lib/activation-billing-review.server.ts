import { dhakaCalendarParts } from "./invoice-generation-calendar";
import { firstBill, billQuoteKey, billableCustomer, type ActivationBillChoice } from "./activation-invoice-plan";
import { activationInvoiceSchemaReady, combinedActivationSchemaReady } from "./activation-invoice-writer.server";

type ReviewEnv={DB:D1Database; ACTIVATION_BILLING_REVIEW?:string};
export async function activationReviewSettings(env:ReviewEnv,now=new Date()){
  if(env.ACTIVATION_BILLING_REVIEW!=="1")return null;
  if(!await activationInvoiceSchemaReady(env.DB))throw Error("Automatic billing review schema missing");
  const settings=await env.DB.prepare(`SELECT enabled,generation_mode, coalesce(fixed_billing_day,billing_day) AS fixedDay,
    coalesce(invoice_due_day,due_day) AS dueDay,notify_sms AS sms,notify_email AS email
    FROM monthly_billing_settings WHERE id=1`).first<{enabled:number;generation_mode:string;fixedDay:number;dueDay:number;sms:number;email:number}>();
  if(!settings?.enabled)return null;
  const {year,month,day}=dhakaCalendarParts(now);
  return {today:`${year}-${String(month).padStart(2,"0")}-${String(day).padStart(2,"0")}`,
    useClientDay:settings.generation_mode==="client_billing_date",fixedDay:settings.fixedDay,dueDay:settings.dueDay,
    allowCombined:await combinedActivationSchemaReady(env.DB)};
}
export function checkActivationBill(form:FormData,settings:NonNullable<Awaited<ReturnType<typeof activationReviewSettings>>>,
    amount:number,billingDay:number|null){
  const choice=form.get("first_bill_choice");
  if(choice!=="partial"&&choice!=="full"&&choice!=="custom"&&choice!=="partial_full")throw Error("Choose a first bill option.");
  if(choice==="partial_full"&&!settings.allowCombined)throw Error("Partial + Full is not available for this activation.");
  const end=form.get("first_bill_end");
  const day=(settings.useClientDay?billingDay:null)??settings.fixedDay;
  const plan=firstBill(settings.today,day,Math.round(amount*100),choice,typeof end==="string"?end:undefined);
  if(plan.poisha<=0)throw Error("Choose a longer billing period so the bill is at least 0.01.");
  if(form.get("first_bill_review")!==billQuoteKey(plan,settings.dueDay))throw Error("The bill preview changed. Review the dates and amount, then save again.");
  return plan;
}

export async function reviewInactiveCustomer(db:D1Database,id:number,staffId:number|null,scopeSql:string){
  const c=await db.prepare(`SELECT c.id,c.status,c.billing_status,c.package_id,c.monthly_bill,c.billing_day
    FROM customers c WHERE c.id=? AND c.archived_at IS NULL${staffId===null?"":" AND "+scopeSql}`)
    .bind(id,...(staffId===null?[]:[staffId]))
    .first<{id:number;status:string|null;billing_status:string|null;package_id:number|null;monthly_bill:number;billing_day:number|null}>();
  return c?.status==="inactive" && billableCustomer("active",c.billing_status,c.monthly_bill) ? c:null;
}
export function activateReviewOptions(settings:NonNullable<Awaited<ReturnType<typeof activationReviewSettings>>>,
    bill:number,billingDay:number|null,customEnd?:string){
  const day=(settings.useClientDay?billingDay:null)??settings.fixedDay;
  const quote=(choice:ActivationBillChoice,end?:string)=>{
    const plan=firstBill(settings.today,day,Math.round(bill*100),choice,end);
    return {...plan,choice,review:billQuoteKey(plan,settings.dueDay)};
  };
  let combined:ReturnType<typeof quote>|null=null;
  if(settings.allowCombined)try{combined=quote("partial_full");}catch{/* No billable partial days on a cycle boundary. */}
  return {partial:quote("partial"),full:quote("full"),partial_full:combined,custom:customEnd?quote("custom",customEnd):null};
}

// Distinct promotion gate: the review feature alone never removes the
// existing manual recovery path. No deployment config sets this flag.
export async function manualInvoiceCreationDisabled(env:ReviewEnv & {AUTOMATIC_BILLING_ONLY?:string}){
  return env.AUTOMATIC_BILLING_ONLY==="1" && Boolean(await activationReviewSettings(env));
}

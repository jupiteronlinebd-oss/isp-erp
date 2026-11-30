import { dhakaCalendarParts } from "./invoice-generation-calendar";
import { firstBill, billQuoteKey, billableCustomer } from "./activation-invoice-plan";
import { activationInvoiceSchemaReady, combinedActivationSchemaReady, combinedActivationCoverageKnown, latestActivationCoverage } from "./activation-invoice-writer.server";

export async function activationReviewSettings(db:D1Database,now=new Date()){
  const s=await db.prepare(`SELECT enabled,generation_mode,coalesce(fixed_billing_day,billing_day) AS fixedDay,
    coalesce(invoice_due_day,due_day) AS dueDay FROM monthly_billing_settings WHERE id=1`)
    .first<{enabled:number;generation_mode:string;fixedDay:number;dueDay:number}>();
  const {year,month,day}=dhakaCalendarParts(now);
  const ready=await activationInvoiceSchemaReady(db)&&await combinedActivationSchemaReady(db);
  return {today:`${year}-${String(month).padStart(2,"0")}-${String(day).padStart(2,"0")}`,
    useClientDay:s?.generation_mode==="client_billing_date",fixedDay:s?.fixedDay??null,dueDay:s?.dueDay??null,
    ready,enabled:Boolean(s?.enabled),allowCombined:ready};
}

export type Settings=Awaited<ReturnType<typeof activationReviewSettings>>;
export type OpeningBill={plan:ReturnType<typeof firstBill>;dueDay:number;monthlyBill:number};
type Profile={status?:unknown;billing_status?:unknown;client_type?:unknown;billing_start_month?:unknown;billing_day?:unknown;expire_date?:unknown;connection_date?:unknown};
type ValueReader={get(name:string):unknown};
export function openingBillFor(settings:Settings,form:ValueReader,profile:Profile,amount:number):OpeningBill|undefined {
  if(!billableCustomer(profile.status||"active",profile.billing_status,amount,profile.client_type))return;
  if(!settings.ready)throw Error("First bill storage is not ready. No client or invoice was saved.");
  if(!settings.enabled)throw Error("Automatic billing is paused. No billable activation was saved.");
  if(typeof profile.billing_start_month==="string"&&profile.billing_start_month>settings.today.slice(0,7))
    throw Error("Billing starts in a future month. Save with non-active billing until that month.");
  if(typeof profile.connection_date==="string"&&profile.connection_date>settings.today)
    throw Error("The connection date is in the future. Save with non-active billing until service begins.");
  const choice=form.get("first_bill_choice");
  if(choice!=="partial"&&choice!=="full"&&choice!=="custom"&&choice!=="partial_full")throw Error("Review and choose the first bill before saving.");
  const d=profile.billing_day||String(profile.expire_date??"").slice(8,10);
  const billingDay=settings.useClientDay&&d?Number(d):settings.fixedDay;
  if(!billingDay||!settings.dueDay)throw Error("Set the billing and due days before activating.");
  const end=form.get("first_bill_end");
  const plan=firstBill(settings.today,billingDay,Math.round(amount*100),choice,typeof end==="string"?end:undefined);
  if(plan.poisha<=0||form.get("first_bill_review")!==billQuoteKey(plan,settings.dueDay))
    throw Error("The bill preview changed. Check the coverage and amount, then save again.");
  return {plan,dueDay:settings.dueDay,monthlyBill:amount};
}

export async function reactivateBill(db:D1Database,id:number,settings:Settings,form:ValueReader,next:Profile,amount:number) {
  if(!settings.ready)throw Error("Billing coverage is not available. No activation was saved.");
  const prior=await latestActivationCoverage(db,id);
  if(!await combinedActivationCoverageKnown(db,id))throw Error("An older invoice has no verified service dates. Reconcile its coverage before activating.");
  if(prior&&prior.end_date>=settings.today) return {prior,opening:undefined};
  return {prior,opening:openingBillFor(settings,form,next,amount)};
}

// Older entries are inclusive Dhaka dates. Timed entries are exclusive UTC instants.
export const rawCustomerGraceSql = "(SELECT value FROM settings WHERE key='billing.customer_grace_until.' || c.id)";
export const customerGraceSql = `(SELECT CASE WHEN length(value)=10 THEN value
  WHEN julianday(value)>julianday('now') THEN date(value,'+6 hours') END
  FROM settings WHERE key='billing.customer_grace_until.' || c.id)`;
export type GraceAllowance = {maxDays:number|null;maxCount:number|null;used:number;maxDate:string|null};
export const graceKey = (id:number) => "billing.customer_grace_until."+id;
export type CustomerBillingField="expiry"|"graceUntil"|"isVip"|"remarks";
export type CustomerBillingValues={expiry?:string|null;graceUntil?:string|null;isVip?:boolean;remarks?:string};
export type CustomerBillingSettingsData={
  success:true;customer_id:number;customer:{id:number;name?:string;client_code?:string;username?:string};
  values:CustomerBillingValues;editable:Record<CustomerBillingField,boolean>;
  today:string;expiryMin:string;version:string;graceAllowance?:GraceAllowance;
};
export type CustomerBillingSettingsResult=CustomerBillingSettingsData|{success:false;error:string;customer_id?:number};
export const defaultGraceRules = {
  auto_off_grace_days:"Automatic Internet OFF",
  suspend_grace_days:"Automatic billing suspension",
} as const;
export function validCalendarDate(date:string) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
  const value=Date.parse(date+"T00:00:00Z");
  return Number.isFinite(value)&&new Date(value).toISOString().slice(0,10)===date;
}

// Store one inclusive Bangladesh calendar date per customer in the ERP settings table.
export const customerGraceSql = "(SELECT value FROM settings WHERE key='billing.customer_grace_until.' || c.id)";
export const graceKey = (id:number) => "billing.customer_grace_until."+id;
export type CustomerBillingField="expiry"|"graceUntil"|"isVip"|"remarks";
export type CustomerBillingValues={expiry?:string|null;graceUntil?:string|null;isVip?:boolean;remarks?:string};
export type CustomerBillingSettingsData={
  success:true;customer_id:number;customer:{id:number;name?:string;client_code?:string;username?:string};
  values:CustomerBillingValues;editable:Record<CustomerBillingField,boolean>;
  today:string;expiryMin:string;version:string;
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

// Labels are internal. Only the fixed public vocabulary below enters shareable reports.
export type Mode = "sandbox" | "live";
export type Check = "observations" | "connection" | "invoices" | "readiness" | "backup" | "schema" | "local" | "evidence" | "manual";
export type Target = {
  id:string; name:string; path:string; menuKey?:string; gateway?:string; checks:Check[]; cases:string[];
};
export type Outcome = "PASS" | "FAIL" | "HOLD" | "INFO";
export type Result = {outcome:Outcome; detail:string};
export type Entry = Result & {
  id:string; target:string; mode:Mode; check:Check; scenario:string;
  at:string; run:string; profile?:string;
};
export const checkNames:Record<Check,string>={
  observations:"Review recorded activity",invoices:"Check three invoices",connection:"Provider connection",readiness:"Checkout readiness",backup:"Backup preflight",
  schema:"ERP storage check",local:"Local configuration",evidence:"Transaction review",manual:"Operator observation"
};
export const paymentCases=[
  "Successful payment","Duplicate check","Insufficient balance","Incorrect OTP",
  "Cancellation","Timeout and Query","Reconciliation","Receipt","Revocation"
];
const operational=["Access","Configuration","Workflow","Failure handling","Report"];
export function gateway(id:string,name:string,checks:Check[]):Target{
  return {id,name,path:id==="bkash"?"/payments/bkash-v2":"/payments?provider="+encodeURIComponent(id),
    gateway:id,checks,cases:paymentCases};
}
export const gateways=[
  gateway("bkash","bKash Tokenized V2",["readiness","connection","invoices","evidence"]),
  gateway("nagad","Nagad",["connection","evidence"]),gateway("sslcommerz","SSLCommerz",["connection"]),
  gateway("BKASH_PAYBILL","bKash PayBill",["local"]),gateway("NAGAD_PAYBILL","Nagad PayBill",["local"]),
  gateway("rocket","Rocket",["local"]),gateway("merchant_webhook","Merchant Webhook",["local"]),
  gateway("UPAY_CHECKOUT","upay",["evidence"])
];
function moduleTarget(id:string,name:string,path:string,checks:Check[]=["schema"]):Target{
  return {id,name,path,checks,cases:operational};
}
export const modules=[
  moduleTarget("billing","Billing","/billing/list"),moduleTarget("clients","Clients","/customers"),
  moduleTarget("sms","SMS","/settings/sms-management"),moduleTarget("router","MikroTik","/network/online-clients"),
  moduleTarget("olt","OLT","/network/olt-dashboard"),moduleTarget("inventory","Inventory","/modules/inventory"),
  moduleTarget("support","Support","/support"),moduleTarget("finance","Finance","/finance/journal"),
  moduleTarget("backup","Backup","/backup-settings",["backup"]),
  moduleTarget("hrm","HRM","/modules/hrm-attendance-report",[]),
  moduleTarget("storage","Storage","/storage-governance",[]),
  moduleTarget("connectors","Network connectors","/settings/network-connectors",[])
];
export function customTarget(id:string,name:string,cases:string[],menuKey=""):Target{
  return {id,name,cases,menuKey,checks:[],path:""};
}
export const notes=["Observed as expected","Unexpected result","Pending confirmation"];

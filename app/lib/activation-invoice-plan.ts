import { effectiveBillingDay } from "./invoice-generation-calendar";
type Day = {year:number;month:number;day:number};
type Choice = "partial" | "full" | "custom";
type CoverageQuote = { start:string; end:string; days:number; recurringDay:number; poisha:number; firstChoice?:Choice };
const DAY=86400000;
const iso=(ms:number)=>new Date(ms).toISOString().slice(0,10);
function parse(value:string):number {
  if (!/^20\d{2}-\d{2}-\d{2}$|^2100-\d{2}-\d{2}$/.test(value)) throw new RangeError("Invalid billing date");
  const ms=Date.parse(value+"T00:00:00Z");
  if(!Number.isFinite(ms)||iso(ms)!==value)throw new RangeError("Invalid billing date");
  return ms;
}
const parts=(date:number):Day=>{const d=new Date(date);return {year:d.getUTCFullYear(),month:d.getUTCMonth()+1,day:d.getUTCDate()};};
function boundary(date:number,day:number,offset:number) {
  const p=parts(date);
  const month=parts(Date.UTC(p.year,p.month-1+offset,1));
  return Date.UTC(month.year,month.month-1,effectiveBillingDay(month.year,month.month,day));
}
function validateAmount(monthlyPoisha:number){
  if(!Number.isSafeInteger(monthlyPoisha)||monthlyPoisha<=0||monthlyPoisha>100000000000)throw new RangeError("Invalid monthly charge");
}
// Integer arithmetic: all possible cycle lengths divide 377580. Round only the final sum.
function charge(start:number,until:number,day:number,monthlyPoisha:number) {
  const divisor=377580n;
  let numerator=0n;
  while(start<until){
    const current=boundary(start,day,0);
    const left=current>start?boundary(start,day,-1):current;
    const right=current>start?current:boundary(start,day,1);
    const stop=Math.min(right,until);
    numerator+=BigInt((stop-start)/DAY)*(divisor/BigInt((right-left)/DAY))*BigInt(monthlyPoisha);
    start=stop;
  }
  const rounded=Number((numerator+divisor/2n)/divisor);
  if(!Number.isSafeInteger(rounded))throw new RangeError("Bill exceeds supported amount");
  return rounded;
}
export function firstBill(startDate:string,regularDay:number,monthlyPoisha:number,choice:Choice,endDate?:string):CoverageQuote {
  validateAmount(monthlyPoisha);
  const start=parse(startDate);
  const scheduled=boundary(start,regularDay,0);
  const recurringDay=choice==="full"?parts(start).day:regularDay;
  const exclusive=choice==="full"?boundary(start,recurringDay,1)
    :choice==="partial"?(scheduled>start?scheduled:boundary(start,regularDay,1))
    :choice==="custom"&&endDate?parse(endDate)+DAY:NaN;
  if(!Number.isFinite(exclusive)||exclusive<=start)throw new RangeError("End date must not precede activation");
  return {start:startDate,end:iso(exclusive-DAY),days:(exclusive-start)/DAY,recurringDay,firstChoice:choice,
    poisha:choice==="full"?monthlyPoisha:charge(start,exclusive,regularDay,monthlyPoisha)};
}
export function followingBill(lastEnd:string,recurringDay:number,monthlyPoisha:number) {
  validateAmount(monthlyPoisha);
  const start=parse(lastEnd)+DAY;
  const current=boundary(start,recurringDay,0);
  const exclusive=current>start?current:boundary(start,recurringDay,1);
  return {start:iso(start),end:iso(exclusive-DAY),days:(exclusive-start)/DAY,recurringDay,poisha:charge(start,exclusive,recurringDay,monthlyPoisha)};
}
// Not an authorization token. An exact echo proves the form displayed the
// same dates and amount the server recalculates from its trusted inputs.
export function billQuoteKey(plan:ReturnType<typeof firstBill>,dueDay:number) {
  return [plan.start,plan.end,plan.recurringDay,plan.poisha,dueDay].join("|");
}
const normalize=(s:unknown)=>String(s??"").trim().toLowerCase();
export function billableCustomer(status:unknown,billingStatus:unknown,rate:unknown) {
  return normalize(status)==="active" && normalize(billingStatus)==="active" && Math.round(Number(rate)*100)>0;
}

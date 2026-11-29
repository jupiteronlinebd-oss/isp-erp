import {readPaymentPolicy,permitsGateway,permitsFeature,permitsMerchantPortal} from "../lib/payment-tenant-policy.server";
import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import type {AuthEnv} from "../lib/auth.server";
import {decryptMerchant,type MerchantEnvelope} from "../lib/payment-merchant-vault.server";
import {resolvePaybillOutstandingInvoices,getPaymentSettlementScope} from "../lib/payment-settlement.server";
import {queryCommercialPaybill,type CommercialPaybillEnv} from "../lib/saas-paybill.server";

type QueryEnv=AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string;PAYBILL_QUERY_ORIGIN?:string;PAYBILL_QUERY_AUTH_CONTRACT?:string;PAYBILL_QUERY_ENVIRONMENT?:string};
type Merchant=MerchantEnvelope & {id:number};
const reply=(status:number,message:string,fields:Record<string,string>={})=>Response.json({
 Status:status===200?"Success":"Failed",Status_Code:String(status),Status_Msg:message,...fields
},{status,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
async function equalSecret(a:string,b:string){
 if(!a||!b||a.length>8192||b.length>8192)return false;
 const encoder=new TextEncoder();
 const [x,y]=await Promise.all([crypto.subtle.digest("SHA-256",encoder.encode(a)),crypto.subtle.digest("SHA-256",encoder.encode(b))]);
 const aa=new Uint8Array(x),bb=new Uint8Array(y);let difference=0;
 for(let i=0;i<aa.length;i++)difference|=aa[i]^bb[i];
 return difference===0;
}
export async function loader({request,context}:LoaderFunctionArgs){
 if(request.method!=="GET")return reply(405,"GET required");
 const env=context.cloudflare.env as QueryEnv,url=new URL(request.url);
 const provider=url.pathname==="/api/bkash-billquery"?"BKASH_PAYBILL":url.pathname==="/api/nagad-billquery"?"NAGAD_PAYBILL":null;
 if(!provider)return reply(404,"Unknown provider");
 const policy=await readPaymentPolicy(env);
 if(!permitsGateway(policy,provider))return reply(403,"Gateway denied by central policy");
 // The observed header names do not establish their authentication semantics.
 // This explicit opt-in is for an independently approved exact-header contract;
 // no default live activation, host inference or caller-selected environment.
 const environment=env.PAYBILL_QUERY_ENVIRONMENT;
 if(environment==="live"&&!permitsFeature(policy,"live_mode"))return reply(403,"Live mode denied");
 if(!env.PAYBILL_QUERY_ORIGIN||url.origin!==env.PAYBILL_QUERY_ORIGIN||
    url.protocol!=="https:"||env.PAYBILL_QUERY_AUTH_CONTRACT!=="exact-header-and-api-key-v1"||
    (environment!=="sandbox"&&environment!=="live")||!env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY)
  return reply(503,"PayBill query verification not configured");
 const keys=url.searchParams.getAll("apiKey"),codes=url.searchParams.getAll("clientcode");
 const authorization=request.headers.get("authorization")||"";
 if(keys.length!==1||!keys[0]||keys[0].length>8192||!authorization||authorization.length>8192)
  return reply(401,"Unauthorized");
 try{
  const db=env.DB;
  const rows=(await db.prepare("SELECT id,provider,branch_id,pop_id,environment,account_name,encrypted_credentials,encryption_iv FROM payment_merchant_accounts WHERE provider=? AND environment=? AND status='verified' AND activation_at_ms IS NOT NULL AND activation_at_ms<=? AND (expiry_at_ms IS NULL OR expiry_at_ms>?) LIMIT 101").bind(provider,environment,Date.now(),Date.now()).all<Merchant>()).results||[];
  if(rows.length>100)return reply(503,"Merchant configuration requires review");
  const matched:Merchant[]=[];
  for(const row of rows){
   const credentials=await decryptMerchant(row,env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY);
   const keyOk=await equalSecret(keys[0],credentials.apiKey||"");
   const authOk=await equalSecret(authorization,credentials.authorizationToken||"");
   if(keyOk&&authOk)matched.push(row);
  }
  if(matched.length!==1)return reply(401,"Unauthorized");
  const merchant=matched[0];
  if(codes.length!==1||!codes[0]||codes[0].length>64)return reply(400,"Valid clientcode required");
  const commercial=await queryCommercialPaybill(env as CommercialPaybillEnv,provider==="BKASH_PAYBILL"?"bkash":"nagad",merchant.id,codes[0]);
  if(commercial)return reply(commercial.status,commercial.message,commercial.fields);
  if((context as {commercialPaybillOnly?:boolean}).commercialPaybillOnly===true)return reply(403,"Dedicated commercial merchant required");
  const result=await resolvePaybillOutstandingInvoices(db,codes[0]);
  if(!result.matched)return reply(404,"Customer not available in this payment scope");
  const scope=await getPaymentSettlementScope(db,result.customerId,null);
  if(!scope.branch_id||scope.branch_id!==merchant.branch_id||
    (merchant.pop_id!==null&&scope.pop_id!==merchant.pop_id))
   return reply(404,"Customer not available in this payment scope");
  // Existing scope rows remain deny-by-default. Require an explicit customer
  // portal permission; exact POP overrides the branch default.
  const permission=await db.prepare("SELECT enabled FROM payment_gateway_scopes WHERE provider=? AND branch_id=? AND portal='customer' AND (pop_id IS NULL OR pop_id=?) ORDER BY CASE WHEN pop_id IS NULL THEN 1 ELSE 0 END LIMIT 1").bind(provider,scope.branch_id,scope.pop_id).first<{enabled:number}>();
  if(permission?.enabled!==1||!await permitsMerchantPortal(env,merchant.id,"customer_portal",scope.branch_id,scope.pop_id,null))return reply(403,"PayBill disabled for this scope");
  const customer=await db.prepare("SELECT name,client_code FROM customers WHERE id=? AND archived_at IS NULL").bind(result.customerId).first<{name:string;client_code:string}>();
  if(!customer)return reply(404,"Customer not available");
  // One invoice only: do not advertise an ambiguous allocation or cancelled debt.
  const invoice=await db.prepare("SELECT id,billing_period,due_date FROM invoices WHERE customer_id=? AND archived_at IS NULL AND status IN ('unpaid','partial','overdue') AND id IN (SELECT id FROM invoices WHERE customer_id=? AND archived_at IS NULL) ORDER BY due_date ASC,id ASC LIMIT 1").bind(result.customerId,result.customerId).first<{id:number;billing_period:string|null;due_date:string|null}>();
  const due=result.invoices.find(x=>x.invoiceId===invoice?.id);
  if(!invoice||!due||!Number.isFinite(due.outstandingAmount)||due.outstandingAmount<=0)return reply(409,"No eligible outstanding invoice");
  // Field values below are owner-requested draft semantics, not independently
  // confirmed provider enums. Partial payment remains disabled until verified.
  return reply(200,"Bill found",{ConsumerCode:customer.client_code,ConsumerName:customer.name,
   BillAmount:due.outstandingAmount.toFixed(2),BillMonth:invoice.billing_period||"",
   BillDueDate:invoice.due_date||"",PartialPayment:"No"});
 }catch{return reply(503,"PayBill query temporarily unavailable");}
}
export async function action(_args:ActionFunctionArgs){return reply(405,"GET required");}

import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import type {AuthEnv} from "../lib/auth.server";
import {verifyProviderPayment,type MerchantIdentity,type PaymentClaim} from "../lib/payment-provider-verification.server";
import {decryptMerchant,type MerchantEnvelope} from "../lib/payment-merchant-vault.server";

/** Observed legacy payload shape. Shape validation is NOT proof of payment.
 * Keep the financial ingress disabled until the merchant's independent
 * verification protocol and atomic settlement integration are implemented.
 */
const common=["dateTime","channel","debitMSISDN","creditOrganizationName","creditShortCode","transaction_id","transaction_status","transactionType","amount","currency","client_code"] as const;
const paths:Readonly<Record<string,readonly string[]>>={
 "/api/bkash-billpayment":common,
 "/api/nagad-billpayment":[...common,"transaction_reference","remarks"],
};
const reply=(status:number,message:string)=>Response.json({Status:"Failed",Status_Code:String(status),Status_Msg:message},{status,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
const maxBytes=16384;
async function boundedJson(request:Request):Promise<unknown>{
 if(!request.body)throw new Error("Missing body");
 const reader=request.body.getReader(),bytes=new Uint8Array(maxBytes);let total=0;
 try{
  while(true){const item=await reader.read();if(item.done)break;
   if(total+item.value.byteLength>maxBytes){void reader.cancel().catch(()=>{});throw new Error("Payload too large");}
   bytes.set(item.value,total);total+=item.value.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,total)));
 }finally{reader.releaseLock();}
}
export function validatePaybillPayload(input:unknown,fields:readonly string[]):boolean{
 if(!input||typeof input!=="object"||Array.isArray(input))return false;
 const row=input as Record<string,unknown>;
 if(Object.keys(row).length!==fields.length||!fields.every(key=>Object.hasOwn(row,key)&&typeof row[key]==="string"&&(row[key] as string).length<=1024))return false;
 const tx=String(row.transaction_id),amount=String(row.amount);
 if(!/^[A-Za-z0-9._/-]{4,100}$/.test(tx)||!/^[0-9]{1,8}(?:\.[0-9]{1,2})?$/.test(amount))return false;
 if(Number(amount)<=0||Number(amount)>100000000||row.currency!=="BDT")return false;
 return Boolean(String(row.client_code).trim())&&String(row.client_code).length<=64&&Boolean(String(row.creditShortCode).trim());
}
export async function loader(_args:LoaderFunctionArgs){return reply(405,"POST required");}
type PaymentEnv=AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string;PAYBILL_PAYMENT_ORIGIN?:string;PAYBILL_PAYMENT_AUTH_CONTRACT?:string;PAYBILL_PAYMENT_ENVIRONMENT?:string;PAYBILL_PAYMENT_VERIFICATION_MODE?:string};
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return reply(405,"POST required");
 const path=new URL(request.url).pathname;
 if(path==="/api/merchant-payment/webhook"){
  // Merchant/QR schema and signed verification contract have not been captured.
  // Never infer that a reference, sender number or callback body proves funds.
  return reply(503,"Merchant payment verification not configured");
 }
 const fields=paths[path];
 if(!fields)return reply(404,"Unknown payment provider");
 if(!request.headers.get("authorization"))return reply(401,"Unauthorized");
 if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return reply(415,"JSON required");
 let payload:unknown;try{payload=await boundedJson(request);}catch{return reply(400,"Invalid or oversized JSON");}
 if(!validatePaybillPayload(payload,fields))return reply(400,"Invalid payment payload");
 const env=context.cloudflare.env as PaymentEnv,url=new URL(request.url);
 const environment=env.PAYBILL_PAYMENT_ENVIRONMENT;
 // Explicit opt-in only after the provisioned merchant confirms exact header semantics.
 if(url.protocol!=="https:"||url.origin!==env.PAYBILL_PAYMENT_ORIGIN||
    env.PAYBILL_PAYMENT_AUTH_CONTRACT!=="exact-header-v1"||
    (environment!=="sandbox"&&environment!=="live")||!env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY)
  return reply(503,"Provider payment authentication not configured");
 const row=payload as Record<string,string>;
 const provider=path==="/api/bkash-billpayment"?"BKASH_PAYBILL":"NAGAD_PAYBILL";
 const authorization=request.headers.get("authorization")||"";
 if(authorization.length>8192)return reply(401,"Unauthorized");
 try{
  const merchants=(await env.DB.prepare("SELECT id,provider,branch_id,pop_id,environment,account_name,encrypted_credentials,encryption_iv FROM payment_merchant_accounts WHERE provider=? AND environment=? AND status='verified' LIMIT 101").bind(provider,environment).all<MerchantEnvelope & {id:number}>()).results||[];
  if(merchants.length>100)return reply(503,"Merchant configuration requires review");
  const mode=env.PAYBILL_PAYMENT_VERIFICATION_MODE;
  if(mode!=="callback"&&mode!=="inquiry")return reply(503,"Provider verification mode not configured");
  const claim:PaymentClaim={
   provider:provider==="BKASH_PAYBILL"?"bkash":"nagad",
   transaction_id:row.transaction_id,creditShortCode:row.creditShortCode,
   transaction_status:row.transaction_status,amount:row.amount,currency:row.currency,client_code:row.client_code
  };
  const candidates=[];
  for(const merchant of merchants){
   const secret=await decryptMerchant(merchant,env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY);
   const identity:MerchantIdentity={provider:claim.provider,merchantId:merchant.id,
    creditShortCode:secret.creditShortCode||"",authorizationToken:secret.authorizationToken||"",environment};
   // No fixture or inquiry adapter may originate from callback JSON.
   const verification=await verifyProviderPayment({claim,merchant:identity,authorization,mode});
   if(verification.kind!=="rejected"||verification.status!==401)candidates.push(verification);
  }
  if(candidates.length!==1)return reply(401,"Unauthorized");
  const verification=candidates[0];
  if(verification.kind==="rejected")return reply(verification.status,verification.reason);
  // The adapter currently has no independently trusted live inquiry implementation.
  // Neither authenticated callback claims nor sandbox evidence authorize ledger writes.
  if(verification.kind!=="live_verified")return reply(503,"Independent live transaction verification required");
  // Do not acknowledge success until the canonical atomic settlement boundary
  // supports verified provider orders and a durable reconciliation record.
  return reply(503,"Verified settlement integration not configured");
 }catch{return reply(503,"Merchant verification temporarily unavailable");}
}

/** Provider verification boundary; never imports DB or router command services.
 * Sandbox results cannot be used as live settlement evidence.
 * Captured callback fields establish shape, not authenticity of funds.
 */
export type Provider="bkash"|"nagad";
export type VerificationMode="callback"|"inquiry";
export type PaymentClaim={
 provider:Provider;transaction_id:string;creditShortCode:string;
 transaction_status:string;amount:string;currency:string;client_code:string;
};
export type MerchantIdentity={provider:Provider;merchantId:number;creditShortCode:string;authorizationToken:string;environment:"sandbox"|"live"};
export type InquiryResult={provider:Provider;merchantId:number;transaction_id:string;creditShortCode:string;amount:string;currency:string;client_code:string;transaction_status:string};
export type InquiryAdapter=(claim:Readonly<PaymentClaim>,merchant:Readonly<MerchantIdentity>)=>Promise<InquiryResult|null>;
export type VerificationResult=
 | {kind:"rejected";status:401|400|503;reason:string}
 | {kind:"sandbox_verified";transactionId:string}
 | {kind:"callback_authenticated";transactionId:string}
 | {kind:"live_verified";transactionId:string;verificationSource:"provider-server-verify:inquiry"};
const rejected=(status:401|400|503,reason:string):VerificationResult=>({kind:"rejected",status,reason});
const success=(s:string)=>s==="Completed"||s==="Success";
function minor(s:string):number|null{
 if(!/^[0-9]{1,8}(?:\.[0-9]{1,2})?$/.test(s))return null;
 const [whole,fraction=""]=s.split(".");
 const n=Number(whole)*100+Number(fraction.padEnd(2,"0"));
 return n>0&&Number.isSafeInteger(n)?n:null;
}
async function equalSecret(a:string,b:string):Promise<boolean>{
 if(!a||!b||a.length>8192||b.length>8192)return false;
 const enc=new TextEncoder();
 const [x,y]=await Promise.all([crypto.subtle.digest("SHA-256",enc.encode(a)),crypto.subtle.digest("SHA-256",enc.encode(b))]);
 const aa=new Uint8Array(x),bb=new Uint8Array(y);let diff=0;
 for(let i=0;i<aa.length;i++)diff|=aa[i]^bb[i];
 return diff===0;
}
/** Placeholder deliberately performs no network call. A future adapter must
 * be server-owned, use approved provider endpoints and validate signed or
 * authenticated provider evidence independently of the incoming callback.
 */
export const unavailableInquiryAdapter:InquiryAdapter=async()=>null;
/** Synthetic fixture only: no DB, finance ledger, or Router Agent writes. */
export function sandboxMockVerifier(claim:PaymentClaim,fixture:InquiryResult):VerificationResult{
 if(!claim.transaction_id.startsWith("TEST-")||!evidenceMatches(claim,fixture))return rejected(400,"Synthetic sandbox fixture mismatch");
 return {kind:"sandbox_verified",transactionId:claim.transaction_id};
}
function evidenceMatches(c:PaymentClaim,e:InquiryResult):boolean{
 const amount=minor(c.amount);
 return amount!==null&&amount===minor(e.amount)&&c.currency==="BDT"&&e.currency===c.currency&&
 e.provider===c.provider&&e.transaction_id===c.transaction_id&&e.creditShortCode===c.creditShortCode&&
 e.client_code===c.client_code&&success(e.transaction_status)&&success(c.transaction_status);
}
/** merchant and adapter must come from trusted server configuration, never HTTP JSON.
 * Mode A authenticates callback claims, but cannot alone prove settlement.
 * Mode B can return live evidence only through an independently implemented
 * inquiry adapter. No default network endpoint or credentials are supplied.
 */
export async function verifyProviderPayment(input:{
 claim:PaymentClaim;merchant:MerchantIdentity;authorization:string;mode:VerificationMode;
 sandboxFixture?:InquiryResult;inquiry?:InquiryAdapter;
}):Promise<VerificationResult>{
 const {claim:c,merchant:m}=input;
 if(c.provider!==m.provider||!Number.isSafeInteger(m.merchantId)||m.merchantId<=0||
 !await equalSecret(input.authorization,m.authorizationToken)||!await equalSecret(c.creditShortCode,m.creditShortCode))
 return rejected(401,"Unauthorized");
 if(!/^[A-Za-z0-9._/-]{4,100}$/.test(c.transaction_id)||!success(c.transaction_status)||
 minor(c.amount)===null||c.currency!=="BDT"||!c.client_code.trim()||c.client_code.length>64)
 return rejected(400,"Invalid payment claim");
 if(m.environment==="sandbox"){
  if(!input.sandboxFixture||input.sandboxFixture.merchantId!==m.merchantId)return rejected(503,"Sandbox fixture unavailable");
  return sandboxMockVerifier(c,input.sandboxFixture);
 }
 if(m.environment!=="live"||c.transaction_id.startsWith("TEST-"))return rejected(400,"Environment mismatch");
 if(input.mode==="callback")return {kind:"callback_authenticated",transactionId:c.transaction_id};
 if(input.mode!=="inquiry")return rejected(503,"Verification mode unavailable");
 try{
  const evidence=await (input.inquiry??unavailableInquiryAdapter)(c,m);
  if(!evidence)return rejected(503,"Provider inquiry unavailable");
  if(evidence.merchantId!==m.merchantId||!evidenceMatches(c,evidence))return rejected(401,"Provider evidence mismatch");
  return {kind:"live_verified",transactionId:c.transaction_id,verificationSource:"provider-server-verify:inquiry"};
 }catch{return rejected(503,"Provider inquiry unavailable");}
}

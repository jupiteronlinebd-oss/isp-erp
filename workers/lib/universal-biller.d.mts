export const BILLER_PROVIDERS: readonly string[];
export const BANGLA_QR_PROVIDERS: readonly string[];
export type BillerMapping={format:"json"|"xml";fields:Record<"customerCode"|"invoiceId"|"orderId"|"merchantId"|"trxId"|"amountMinor"|"currency"|"status",string>};
export function validateBillerMapping(mapping:unknown):BillerMapping;
export function buildBanglaQr(template:string,options?:{amountMinor?:number;invoiceReference?:string;dynamicAllowed?:boolean}):string;
export function readBanglaQr(payload:string):Map<string,string>;
export function crc16Ccitt(text:string):string;

export type SyntheticSslcommerzScope={tenantId:string;provider:"SSL_COMMERZ_PAYBILL";accountRef:string;environment:"sandbox";synthetic:true};
export type SyntheticSslcommerzOrder=Pick<SyntheticSslcommerzScope,"tenantId"|"provider"|"accountRef">&{customerCode:string;invoiceId:string;orderId:string;merchantId:string;trxId:string;amountMinor:number;currency:"BDT"};
export function verifyMockSslcommerzOrder(args:{scope:SyntheticSslcommerzScope;expected:SyntheticSslcommerzOrder;validationId:string;queryValidation:(scope:SyntheticSslcommerzScope,validationId:string)=>Promise<unknown>}):Promise<SyntheticSslcommerzOrder&{evidenceStatus:"synthetic-payment-verified";settlementAllowed:false}>;

export type SyntheticShurjopayScope=Omit<SyntheticSslcommerzScope,"provider">&{provider:"SHURJOPAY_PAYBILL"};
export type SyntheticShurjopayOrder=Omit<SyntheticSslcommerzOrder,"provider">&{provider:"SHURJOPAY_PAYBILL";providerOrderId:string};
export function verifyMockShurjopayOrder(args:{scope:SyntheticShurjopayScope;expected:SyntheticShurjopayOrder;providerOrderId:string;queryVerification:(scope:SyntheticShurjopayScope,providerOrderId:string)=>Promise<unknown>}):Promise<SyntheticShurjopayOrder&{evidenceStatus:"synthetic-payment-verified";settlementAllowed:false}>;

export type SyntheticStripeScope=Omit<SyntheticSslcommerzScope,"provider">&{provider:"stripe"};
export type SyntheticStripeOrder=Omit<SyntheticSslcommerzOrder,"provider">&{provider:"stripe";providerOrderId:string};
export function verifyMockStripeOrder(args:{scope:SyntheticStripeScope;expected:SyntheticStripeOrder;queryIntent:(scope:SyntheticStripeScope,merchantId:string,providerOrderId:string)=>Promise<unknown>}):Promise<SyntheticStripeOrder&{evidenceStatus:"synthetic-payment-verified";settlementAllowed:false}>;

export type SyntheticRazorpayScope=Omit<SyntheticSslcommerzScope,"provider">&{provider:"razorpay"};
export type SyntheticRazorpayOrder=Omit<SyntheticSslcommerzOrder,"provider">&{provider:"razorpay";providerOrderId:string};
export function verifyMockRazorpayOrder(args:{scope:SyntheticRazorpayScope;expected:SyntheticRazorpayOrder;queryOrderAndPayment:(scope:SyntheticRazorpayScope,merchantId:string,providerOrderId:string,trxId:string)=>Promise<unknown>}):Promise<SyntheticRazorpayOrder&{evidenceStatus:"synthetic-payment-verified";settlementAllowed:false}>;

export type SyntheticPayPalScope=Omit<SyntheticSslcommerzScope,"provider">&{provider:"paypal"};
export type SyntheticPayPalOrder=Omit<SyntheticSslcommerzOrder,"provider"|"currency">&{provider:"paypal";providerOrderId:string;currency:"USD"|"EUR"|"GBP"};
export function verifyMockPayPalCapture(args:{scope:SyntheticPayPalScope;expected:SyntheticPayPalOrder;queryOrderAndCapture:(scope:SyntheticPayPalScope,merchantId:string,providerOrderId:string,trxId:string)=>Promise<unknown>}):Promise<SyntheticPayPalOrder&{evidenceStatus:"synthetic-capture-verified";settlementAllowed:false}>;

export type SyntheticBkashCheckoutScope=Omit<SyntheticSslcommerzScope,"provider">&{provider:"bkash"};
export type SyntheticBkashCheckoutOrder=Omit<SyntheticSslcommerzOrder,"provider">&{provider:"bkash";providerOrderId:string};
export function verifyMockBkashCheckout(args:{scope:SyntheticBkashCheckoutScope;expected:SyntheticBkashCheckoutOrder;queryStatus:(scope:SyntheticBkashCheckoutScope,merchantId:string,providerOrderId:string)=>Promise<unknown>}):Promise<SyntheticBkashCheckoutOrder&{evidenceStatus:"synthetic-checkout-verified";settlementAllowed:false}>;

export type SyntheticNagadCheckoutScope=Omit<SyntheticSslcommerzScope,"provider">&{provider:"nagad"};
export type SyntheticNagadCheckoutOrder=Omit<SyntheticSslcommerzOrder,"provider">&{provider:"nagad";providerOrderId:string;providerAttemptId:string};
export function verifyMockNagadCheckout(args:{scope:SyntheticNagadCheckoutScope;expected:SyntheticNagadCheckoutOrder;queryStatus:(scope:SyntheticNagadCheckoutScope,merchantId:string,providerOrderId:string)=>Promise<unknown>}):Promise<SyntheticNagadCheckoutOrder&{evidenceStatus:"synthetic-checkout-verified";settlementAllowed:false}>;

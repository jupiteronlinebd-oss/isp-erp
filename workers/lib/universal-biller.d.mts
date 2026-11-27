export const BILLER_PROVIDERS: readonly string[];
export const BANGLA_QR_PROVIDERS: readonly string[];
export type BillerMapping={format:"json"|"xml";fields:Record<"customerCode"|"invoiceId"|"orderId"|"merchantId"|"trxId"|"amountMinor"|"currency"|"status",string>};
export function validateBillerMapping(mapping:unknown):BillerMapping;
export function buildBanglaQr(template:string,options?:{amountMinor?:number;invoiceReference?:string;dynamicAllowed?:boolean}):string;
export function readBanglaQr(payload:string):Map<string,string>;
export function crc16Ccitt(text:string):string;

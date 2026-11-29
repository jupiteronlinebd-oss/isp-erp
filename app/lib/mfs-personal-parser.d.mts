export type MfsProvider="bkash_personal"|"bkash_merchant_sms"|"nagad_personal"|"nagad_merchant_sms"|"rocket_personal"|"upay_personal";
export const MFS_PROVIDERS:ReadonlyArray<MfsProvider>;
export function normalizeMfsMobile(value:unknown):string|null;
export function officialMfsSender(provider:unknown,sender:unknown):boolean;
export type MfsReceipt={amountMinor:number;trxId:string;senderMobile:string|null;reference:string;invalidReference:boolean};
export function parseMfsReceipt(raw:unknown):MfsReceipt|null;

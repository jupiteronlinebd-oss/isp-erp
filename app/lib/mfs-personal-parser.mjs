// Conservative receipt-only parser. These are synthetic format contracts, not
// verified official provider templates. A parsed message is never proof of funds.
export const MFS_PROVIDERS=Object.freeze(["bkash_personal","bkash_merchant_sms","nagad_personal","nagad_merchant_sms","rocket_personal","upay_personal"]);
const OFFICIAL=Object.freeze({bkash_personal:"bkash",bkash_merchant_sms:"bkash",nagad_personal:"nagad",nagad_merchant_sms:"nagad",rocket_personal:"16216",upay_personal:"upay"});
export function normalizeMfsMobile(value){
 if(typeof value!=="string")return null;
 const compact=value.replace(/[০-৯]/g,x=>String("০১২৩৪৫৬৭৮৯".indexOf(x))).trim().replace(/[\s-]/g,"").replace(/^\+88(?=01)/,"").replace(/^88(?=01)/,"");
 return /^01[3-9]\d{8}$/.test(compact)?compact:null;
}
export function officialMfsSender(provider,sender){
 return typeof provider==="string"&&Object.hasOwn(OFFICIAL,provider)&&typeof sender==="string"&&sender.trim().toLowerCase()===OFFICIAL[provider];
}
export function parseMfsReceipt(raw){
 if(typeof raw!=="string"||raw.length<10||raw.length>2048)return null;
 const s=raw.replace(/[০-৯]/g,x=>String("০১২৩৪৫৬৭৮৯".indexOf(x))).normalize("NFKC");
 // Outgoing/debit/OTP/balance-only/reversal/refund and mixed-direction messages
 // never enter the financial evidence queue.
 if(/(?:\b(?:OTP|PIN|password|debited|sent|reversal|reversed|refund|failed|unsuccessful|withdrawn|cash\s*out|paid\s+to)\b|ওটিপি|পিন|পাঠিয়েছেন|পাঠিয়েছেন|ফেরত|ব্যর্থ)/iu.test(s))return null;
 if(!/(?:\b(?:received|credited|payment\s+received|cash\s*in\s+(?:received|successful))\b|পেয়েছেন|পেয়েছেন|পেয়েছে|পেয়েছে|জমা\s+হয়েছে|জমা\s+হয়েছে|গ্রহণ\s+করেছেন)/iu.test(s))return null;
 // Require a transaction-specific amount: an arbitrary balance amount
 // elsewhere in the message is not evidence of the credited amount.
 const after=s.match(/(?:\b(?:received|credited|payment\s+received)\b\s*(?:(?:BDT|Tk|Taka)\.?\s*|৳\s*)?)(\d+(?:,\d{3})*(?:\.\d{1,2})?)(?![\d.,])/iu)?.[1]?.replace(/,/g,"");
 const before=s.match(/(?:\b(?:BDT|Tk|Taka)\.?\s*|৳\s*)(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:টাকা\s*)?(?:পেয়েছেন|পেয়েছেন|পেয়েছে|পেয়েছে|জমা\s+হয়েছে|জমা\s+হয়েছে|গ্রহণ\s+করেছেন)/u)?.[1]?.replace(/,/g,"");
 const labeled=s.match(/(?:\bAmount\b|পরিমাণ)\s*[:=]\s*(?:(?:BDT|Tk|Taka)\.?\s*|৳\s*)?(\d+(?:,\d{3})*(?:\.\d{1,2})?)(?![\d.,])/iu)?.[1]?.replace(/,/g,"");
 const candidates=[after,before,labeled].filter(Boolean);
 const amount=candidates[0];
 if(!amount||candidates.some(v=>Number(v)!==Number(amount))||!/^\d{1,8}(?:\.\d{1,2})?$/.test(amount))return null;
 const [whole,fraction=""]=amount.split(".");
 const amountMinor=Number(whole)*100+Number(fraction.padEnd(2,"0"));
 if(!Number.isSafeInteger(amountMinor)||amountMinor<1||amountMinor>10000000000)return null;
 // A different explicitly labeled transaction amount is ambiguous. Do not
 // confuse balances with the receipt amount.
 const amountLabels=[...s.matchAll(/(?:\bAmount\b|পরিমাণ)\s*[:=]?\s*(?:(?:BDT|Tk|Taka)\.?\s*|৳\s*)?(\d+(?:,\d{3})*(?:\.\d{1,2})?)(?![\d.,])/giu)];
 if(amountLabels.some(m=>Number(m[1].replace(/,/g,""))!==amountMinor/100))return null;
 const trx=[...s.matchAll(/(?:\b(?:Trx\s*ID|Txn\s*ID|Transaction\s*ID)\b|ট্রানজেকশন\s*আইডি|ট্রান্সেকশন\s*আইডি)\s*[:=]?\s*([A-Za-z0-9][A-Za-z0-9._/-]{3,79})(?=$|[\s,;])/giu)].map(m=>m[1].toUpperCase());
 if(!trx.length||new Set(trx).size!==1)return null;
 const refs=[...s.matchAll(/(?:\b(?:Reference|Ref)\b|রেফারেন্স)\s*[:=]\s*([^;\r\n]*?)(?=\s+(?:Trx\s*ID|Txn\s*ID|Transaction\s*ID|Balance|Date|Time|Amount)\b|[;\r\n]|$)/giu)].map(m=>m[1].trim());
 const marker=/(?:\b(?:Reference|Ref)\b|রেফারেন্স)/iu.test(s);
 // Marker but malformed value must not be treated as absent. Only an
 // explicitly empty value or truly absent reference permits phone fallback.
 if(marker&&!refs.length)return {amountMinor,trxId:trx[0],senderMobile:null,reference:"",invalidReference:true};
 const reference=refs[0]??"";
 const invalidReference=new Set(refs).size>1||reference.length>64||(reference!==""&&!/^[A-Za-z0-9+][A-Za-z0-9._/+ -]{0,63}$/.test(reference));
 const phones=[...s.matchAll(/(?:\b(?:from|sender|payer)\b|প্রেরক|থেকে)\s*[:=]?\s*(\+?8801[3-9]\d{8}|01[3-9]\d{8})(?!\d)/giu)].map(m=>normalizeMfsMobile(m[1])).filter(Boolean);
 // Bengali commonly places "থেকে" after the number.
 for(const m of s.matchAll(/(\+?8801[3-9]\d{8}|01[3-9]\d{8})\s*থেকে/gu)){const mobile=normalizeMfsMobile(m[1]);if(mobile)phones.push(mobile);}
 return {amountMinor,trxId:trx[0],senderMobile:new Set(phones).size===1?phones[0]:null,reference,invalidReference};
}

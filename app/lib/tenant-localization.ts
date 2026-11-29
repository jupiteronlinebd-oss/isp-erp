// Pure helpers. Every deployment-specific setting must be supplied by a verified
// tenant profile. Formatting is not a change to stored ledger currency or values.
export type TenantLocalization = {
 country_code:string;phone_dial_code:string;address_region_label:string;kyc_id_label:string;
 default_locale:string;number_grouping:"south_asian"|"international";timezone:string;
 date_format:"DD/MM/YYYY"|"MM/DD/YYYY"|"YYYY-MM-DD";time_format:"12h"|"24h";
 week_start_day:"saturday"|"sunday"|"monday";currency_code:string;currency_symbol:string;
 currency_position:"before"|"after";currency_decimals:0|2;fiscal_year_start_month:number;
};
export const localizationKeys = ["country_code","phone_dial_code","address_region_label","kyc_id_label","default_locale","number_grouping","timezone","date_format","time_format","week_start_day","currency_code","currency_symbol","currency_position","currency_decimals","fiscal_year_start_month"] as const satisfies readonly (keyof TenantLocalization)[];
function invalid():never{throw new Error("Invalid tenant localization profile");}
function clean(value:unknown,max:number):string{
 if(typeof value!=="string"||!value.trim()||value.length>max||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value))invalid();
 return value.trim();
}
export function validateTenantLocalization(raw:unknown):TenantLocalization{
 if(!raw||typeof raw!=="object"||Array.isArray(raw))invalid();
 const o=raw as Record<string,unknown>;
 if(Object.keys(o).length!==localizationKeys.length||localizationKeys.some(k=>!Object.hasOwn(o,k)))invalid();
 const country=clean(o.country_code,2),dial=clean(o.phone_dial_code,5),locale=clean(o.default_locale,35),zone=clean(o.timezone,100),currency=clean(o.currency_code,3);
 if(!/^[A-Z]{2}$/.test(country)||!/^\+[1-9]\d{0,3}$/.test(dial)||!/^[A-Z]{3}$/.test(currency))invalid();
 // Runtime CLDR support, not an embedded country-to-currency policy.
 try{
  if(Intl.getCanonicalLocales(locale).length!==1||!Intl.NumberFormat.supportedLocalesOf([locale]).length)invalid();
  if(!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)*$/.test(zone))invalid();
  new Intl.DateTimeFormat(locale,{timeZone:zone}).format(0);
  if(!Intl.supportedValuesOf("currency").includes(currency))invalid();
 }catch{invalid();}
 if(o.number_grouping!=="south_asian"&&o.number_grouping!=="international")invalid();
 if(o.date_format!=="DD/MM/YYYY"&&o.date_format!=="MM/DD/YYYY"&&o.date_format!=="YYYY-MM-DD")invalid();
 if(o.time_format!=="12h"&&o.time_format!=="24h")invalid();
 if(o.week_start_day!=="saturday"&&o.week_start_day!=="sunday"&&o.week_start_day!=="monday")invalid();
 if(o.currency_position!=="before"&&o.currency_position!=="after")invalid();
 if(o.currency_decimals!==0&&o.currency_decimals!==2)invalid();
 if(typeof o.fiscal_year_start_month!=="number"||!Number.isInteger(o.fiscal_year_start_month)||o.fiscal_year_start_month<1||o.fiscal_year_start_month>12)invalid();
 return {country_code:country,phone_dial_code:dial,address_region_label:clean(o.address_region_label,80),kyc_id_label:clean(o.kyc_id_label,80),default_locale:Intl.getCanonicalLocales(locale)[0],number_grouping:o.number_grouping,timezone:zone,date_format:o.date_format,time_format:o.time_format,week_start_day:o.week_start_day,currency_code:currency,currency_symbol:clean(o.currency_symbol,12),currency_position:o.currency_position,currency_decimals:o.currency_decimals,fiscal_year_start_month:o.fiscal_year_start_month};
}
export function formatTenantDateTime(value:Date|number,profile:TenantLocalization):string{
 const date=value instanceof Date?value:new Date(value);
 if(!Number.isFinite(date.getTime()))throw new Error("Invalid timestamp");
 const fmt=new Intl.DateTimeFormat(profile.default_locale,{timeZone:profile.timezone,calendar:"gregory",numberingSystem:"latn",year:"numeric",month:"2-digit",day:"2-digit"});
 const p=Object.fromEntries(fmt.formatToParts(date).map(x=>[x.type,x.value]));
 const day=p.day,month=p.month,year=p.year;
 const d=profile.date_format==="YYYY-MM-DD"?[year,month,day].join("-"):profile.date_format==="MM/DD/YYYY"?[month,day,year].join("/"):[day,month,year].join("/");
 const time=new Intl.DateTimeFormat(profile.default_locale,{timeZone:profile.timezone,hour:"2-digit",minute:"2-digit",hourCycle:profile.time_format==="24h"?"h23":"h12"}).format(date);
 return d+" "+time;
}
export function formatTenantMoney(amount:number,profile:TenantLocalization):string{
 if(!Number.isFinite(amount)||Math.abs(amount)>Number.MAX_SAFE_INTEGER/(10**profile.currency_decimals))throw new Error("Invalid display amount");
 const formatter=new Intl.NumberFormat(profile.default_locale,{useGrouping:false,minimumFractionDigits:profile.currency_decimals,maximumFractionDigits:profile.currency_decimals});
 const parts=formatter.formatToParts(Math.abs(amount));
 const digits=Array.from(parts.filter(p=>p.type==="integer").map(p=>p.value).join(""));
 const sep=new Intl.NumberFormat(profile.default_locale,{useGrouping:true}).formatToParts(123456789).find(p=>p.type==="group")?.value??",";
 const chunks:string[]=[];
 let width=3;
 while(digits.length){chunks.unshift(digits.splice(Math.max(0,digits.length-width),width).join(""));width=profile.number_grouping==="south_asian"?2:3;}
 const number=chunks.join(sep)+parts.filter(p=>p.type==="decimal"||p.type==="fraction").map(p=>p.value).join("");
 const sign=amount<0?(formatter.formatToParts(-1).find(p=>p.type==="minusSign")?.value??"-"):"";
 return sign+(profile.currency_position==="before"?profile.currency_symbol+" "+number:number+" "+profile.currency_symbol);
}
// Accept E.164 or explicit national significant digits, not ambiguous local trunk
// prefixes. No guessing a country's numbering plan or rewriting stored numbers.
export function formatTenantPhone(value:string,profile:TenantLocalization):string{
 if(typeof value!=="string"||value.length>64||!/^[+0-9 ()-]+$/.test(value))throw new Error("Invalid phone");
 const compact=value.replace(/[ ()-]/g,"");
 const full=compact.startsWith("+")?compact:profile.phone_dial_code+compact;
 if((!compact.startsWith("+")&&!/^[1-9]\d*$/.test(compact))||!/^\+[1-9]\d{6,14}$/.test(full))throw new Error("Use international format or national significant digits");
 return full;
}

// Tenant default preference only. Billing arithmetic and invoice snapshots
// belong to the canonical billing-vat engine (PR #891), not this profile.
export type TenantTaxDraft={enabled:boolean;label:string;rateBps:number;registrationNo:string;inclusive:boolean};
export type TenantTaxChange={enabled:false}|{enabled:true;label:string;rateBps:number;registrationNo:string;inclusive:boolean};
const clean=(value:unknown,max:number,required=false)=>{
 if(typeof value!=="string"||value.length>max||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value)||required&&!value.trim())throw Error("Invalid tax field");
 return value.trim();
};
export function validateTenantTaxChange(input:unknown):TenantTaxChange{
 if(!input||typeof input!=="object"||Array.isArray(input))throw Error("Invalid tax draft");
 const v=input as Record<string,unknown>;
 if(v.enabled===false&&Object.keys(v).length===1)return {enabled:false};
 const keys=["enabled","label","rate","registrationNo","inclusive"];
 if(v.enabled!==true||typeof v.inclusive!=="boolean"||Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k))||
    typeof v.rate!=="string"||!/^(?:0|[1-9]\d{0,2})(?:\.\d{1,2})?$/.test(v.rate))throw Error("Invalid tax draft");
 const [whole,decimal=""]=v.rate.split("."),rateBps=Number(whole)*100+Number(decimal.padEnd(2,"0"));
 if(rateBps>10000)throw Error("Invalid tax rate");
 return {enabled:true,label:clean(v.label,40,true),rateBps,registrationNo:clean(v.registrationNo,120),inclusive:v.inclusive};
}
export function storedTaxDraft(row:Record<string,unknown>):TenantTaxDraft{
 if((row.tax_enabled!==0&&row.tax_enabled!==1)||(row.tax_inclusive!==0&&row.tax_inclusive!==1)||
    typeof row.tax_rate_bps!=="number"||!Number.isInteger(row.tax_rate_bps)||row.tax_rate_bps<0||row.tax_rate_bps>10000)throw Error("Invalid stored tax draft");
 return {enabled:row.tax_enabled===1,label:clean(row.tax_label,40,row.tax_enabled===1),rateBps:row.tax_rate_bps,registrationNo:clean(row.tax_registration_no,120),inclusive:row.tax_inclusive===1};
}

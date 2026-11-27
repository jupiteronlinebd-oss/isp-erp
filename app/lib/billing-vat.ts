/** Money calculation only; no automatic invoice or payment mutations.
 * The caller supplies the configured tax rate, not an asserted statutory rate.
 * Integer poisha and basis points make the rounded components sum exactly.
 */
export type VatMode="included"|"excluded";
function scaled(value:unknown,max:number){
 if(typeof value!=="number"&&typeof value!=="string")throw Error("INVALID_DECIMAL");
 const text=String(value);
 if(!/^(?:0|[1-9]\d{0,10})(?:\.\d{1,2})?$/.test(text))throw Error("INVALID_DECIMAL");
 const [whole,frac=""]=text.split(".");
 const out=Number(whole)*100+Number(frac.padEnd(2,"0"));
 if(!Number.isSafeInteger(out)||out>max)throw Error("INVALID_DECIMAL");
 return out;
}
const money=(poisha:bigint)=>Number(poisha)/100;
const divRound=(num:bigint,den:bigint)=>(num*2n+den)/(2n*den);
export function computePackageVat(packagePrice:number|string,isVatEnabled:boolean,vatCalcType:VatMode,vatPercent:number|string){
 if(typeof isVatEnabled!=="boolean"||!["included","excluded"].includes(vatCalcType))throw Error("INVALID_VAT_MODE");
 const price=BigInt(scaled(packagePrice,100000000000)),rate=BigInt(scaled(vatPercent,10000));
 let base=price,vat=0n;
 if(isVatEnabled&&rate>0n){
  if(vatCalcType==="included"){base=divRound(price*10000n,10000n+rate);vat=price-base;}
  else vat=divRound(price*rate,10000n);
 }
 return {publicPrice:money(price),baseAmount:money(base),vatAmount:money(vat),totalPayable:money(base+vat)};
}
export function verifiedInvoiceVat(row:Record<string,unknown>){
 try{
  if(typeof row.vat_snapshot_at!=="string"||!Number.isFinite(Date.parse(row.vat_snapshot_at)))return null;
  if(!["off","included","excluded"].includes(String(row.vat_calc_type)))return null;
  const base=scaled(row.base_amount,100000000000),vat=scaled(row.vat_amount,100000000000),gross=scaled(row.amount,200000000000),rate=scaled(row.vat_percent,10000);
  if(base+vat!==gross)return null;
  if(row.vat_calc_type==="off"&&(rate!==0||vat!==0))return null;
  const expected=computePackageVat(row.vat_calc_type==="included"?gross/100:base/100,row.vat_calc_type!=="off",row.vat_calc_type==="included"?"included":"excluded",rate/100);
  if(expected.baseAmount!==base/100||expected.vatAmount!==vat/100||expected.totalPayable!==gross/100)return null;
  return {baseAmount:base/100,vatAmount:vat/100,totalPayable:gross/100};
 }catch{return null;}
}

// Shared selection and purchase calculations. Authorization, configured defaults
// and immutable invoice/upstream snapshots remain the server caller's duty.
export type VatSelection="auto"|"manual";
export type VatSettings={mode:"disabled"|VatMode;rate:number|string};
export function resolveVat(selection:VatSelection,defaults:VatSettings,override?:VatSettings){
 if(selection!=="auto"&&selection!=="manual")throw Error("INVALID_VAT_SELECTION");
 const selected=selection==="auto"?defaults:override;
 if(!selected||!["disabled","included","excluded"].includes(selected.mode))throw Error("INVALID_VAT_MODE");
 return {mode:selected.mode,rate:scaled(selected.rate,10000)/100};
}
export function calculateVat(amount:number|string,settings:VatSettings){
 const {mode,rate}=resolveVat("auto",settings);
 const r=computePackageVat(amount,mode!=="disabled",mode==="included"?"included":"excluded",rate);
 return {public_package_price:r.publicPrice,base_amount:r.baseAmount,vat_amount:r.vatAmount,total_amount:r.totalPayable};
}
export function calculatePurchase(selection:VatSelection,bandwidth:number|string,unitPrice:number|string,manualAmount:number|string|undefined,settings:VatSettings){
 if(selection!=="auto"&&selection!=="manual")throw Error("INVALID_PURCHASE_SELECTION");
 // Existing Upstream form accepts two decimal places for Mbps and unit price.
 const bw=BigInt(scaled(bandwidth,100000000000)),unit=BigInt(scaled(unitPrice,100000000000));
 const price=selection==="auto"?divRound(bw*unit,100n):BigInt(scaled(manualAmount,100000000000));
 if(price>100000000000n)throw Error("INVALID_DECIMAL");
 return calculateVat(money(price),settings);
}

// Project an immutable upstream purchase only when the saved components match
// the original inputs and canonical integer-poisha calculation. Legacy CSV
// imports (NULL evidence) and inconsistent snapshots are never guessed.
export function verifiedUpstreamVat(row:Record<string,unknown>){
 try{
  const mode=row.vat_mode,selection=row.price_mode;
  if(mode!=="disabled"&&mode!=="included"&&mode!=="excluded")return null;
  if(selection!=="auto"&&selection!=="manual")return null;
  const rate=scaled(row.vat_percent,10000)/100;
  if(mode==="disabled"&&rate!==0)return null;
  const bandwidth=scaled(row.bandwidth_allocation,100000000000)/100;
  const unitPrice=scaled(row.unit_price,100000000000)/100;
  const buyingPrice=scaled(row.buying_price,100000000000)/100;
  const settings:VatSettings={mode,rate};
  const purchase=calculatePurchase(selection,bandwidth,unitPrice,selection==="manual"?buyingPrice:undefined,settings);
  if(purchase.public_package_price!==buyingPrice)return null;
  const expected=[purchase.base_amount,purchase.vat_amount,purchase.total_amount].map(v=>Math.round(v*100));
  if(!["base_amount_paisa","vat_amount_paisa","total_amount_paisa"].every((k,i)=>typeof row[k]==="number"&&Number.isSafeInteger(row[k])&&row[k]===expected[i]))return null;
  const unit=calculateVat(unitPrice,settings);
  return {baseUnitPrice:unit.base_amount,totalUnitPrice:unit.total_amount,baseAmount:purchase.base_amount,totalPayable:purchase.total_amount};
 }catch{return null;}
}

export function refundQuote(policy:string,source:number,start:string,end:string,stop:string,grace:number,bps:number){
 const day=(text:string)=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(text))return NaN;const t=Date.parse(text+"T00:00:00Z");return Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===text?t/86400000:NaN;};
 const length=day(end)-day(start)+1,elapsed=day(stop)-day(start);
 if(!Number.isSafeInteger(source)||source<=0||!Number.isSafeInteger(length)||length<1||length>31||!Number.isSafeInteger(elapsed)||elapsed<0||elapsed>=length||!Number.isSafeInteger(bps)||bps<0||bps>10000)return null;
 if(policy==="none"||(policy==="grace"&&elapsed>=grace))return null;
 const total=policy==="grace"?source:Math.floor(source*(length-elapsed)/length);
 const wallet=Math.floor(total*bps/10000);
 return total?{total,wallet,customer:total-wallet}:null;
}

import {data,useLoaderData,type HeadersFunction,type LoaderFunctionArgs,type MetaFunction} from "react-router";
import {publicGuestHeaders,readPublicGuestHotspot} from "../lib/public-guest-hotspot.server";
import "../styles/public-bill-lookup.css";

export const headers:HeadersFunction=()=>publicGuestHeaders;
export const meta:MetaFunction=()=>[{title:"Guest Wi‑Fi প্যাকেজ"}];
export async function loader({context,request,params}:LoaderFunctionArgs){
 try{
  const view=await readPublicGuestHotspot(context.cloudflare.env as Env,request,params.tenantSlug??"");
  if(view)return data(view,{headers:publicGuestHeaders});
 }catch{throw new Response("প্যাকেজ এখন দেখা যাচ্ছে না।",{status:503,headers:publicGuestHeaders});}
 throw new Response("প্যাকেজ পেজ পাওয়া যায়নি।",{status:404,headers:publicGuestHeaders});
}
function duration(n:number){
 if(n>=1440&&n%1440===0)return n/1440+" দিন";
 if(n>=60&&n%60===0)return n/60+" ঘণ্টা";
 return n+" মিনিট";
}
const money=new Intl.NumberFormat("bn-BD",{style:"currency",currency:"BDT"});
export default function PublicGuestHotspot(){
 const view=useLoaderData<typeof loader>();
 return <main className="bill-lookup" lang="bn">
  <header className="bill-lookup__brand">
   {view.logoPath&&<img src={view.logoPath} alt="" width={56} height={56}/>}
   <h1>{view.companyName}</h1>
  </header>
  <section className="bill-lookup__panel" aria-labelledby="guest-hotspot-heading">
   <h2 id="guest-hotspot-heading">Guest Wi‑Fi প্যাকেজ</h2>
   <p role="status">এই পেজে এখন শুধু প্যাকেজ দেখা যায়। অনলাইন কেনাকাটা ও নতুন সংযোগ চালু নেই।</p>
   {view.offers.length?<ul className="bill-lookup__details">{view.offers.map(offer=><li key={offer.id}>
    <strong>{offer.packageName}</strong><br/>
    <span>{duration(offer.durationMinutes)} · {offer.dataLimitBytes===null?"ডাটা সীমা নেই":(offer.dataLimitBytes/1048576).toLocaleString("bn-BD")+" MiB"}</span><br/>
    <span>{money.format(offer.priceMinor/100)}</span>
   </li>)}</ul>:<p>এখন কোনো Guest প্যাকেজ প্রকাশ করা হয়নি।</p>}
   {view.supportPhone&&<a href={"tel:"+view.supportPhone}>হেল্পলাইন: {view.supportPhone}</a>}
  </section>
 </main>;
}

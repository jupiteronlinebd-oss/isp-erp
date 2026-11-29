import { Link, useRouteLoaderData } from "react-router";
import type { loader as rootLoader } from "../root";

/** Public informational landing. Never identify a subscriber from a shared
 * CGNAT address, disclose a mobile number, or assume a payment succeeded. */
export default function ExpiryInformationPage() {
  const data=useRouteLoaderData<typeof rootLoader>("root");
  const brand=data?.brand?.companyName?.trim()||"Internet Service";
  return <main style={{minHeight:"100vh",background:"var(--navy,#12344a)",padding:"32px 14px",display:"grid",placeItems:"center",fontFamily:"system-ui,sans-serif"}}>
    <section style={{width:"100%",maxWidth:620,background:"var(--surface,#fff)",color:"inherit",borderRadius:18,padding:"30px 22px",textAlign:"center"}}>
      <div style={{fontWeight:800,color:"var(--blue,#0088cc)",fontSize:22}}>{brand}</div>
      <h1 style={{fontSize:28,margin:"16px 0 12px"}}>Bill Due / বিলের মেয়াদ শেষ হয়েছে?</h1>
      <p style={{lineHeight:1.8}}>সংযোগের মেয়াদ শেষ হয়ে থাকলে নিরাপদ Customer Portal-এ লগইন করে বিলের তথ্য ও অনুমোদিত পেমেন্ট পদ্ধতি দেখুন। এই পেজ কোনো নির্দিষ্ট গ্রাহকের বকেয়া বা পেমেন্ট নিশ্চিত করে না।</p>
      <Link to="/client#billing-payment" style={{display:"inline-block",marginTop:16,background:"#0088cc",color:"#fff",padding:"14px 24px",borderRadius:10,textDecoration:"none",fontWeight:700}}>বিল ও পেমেন্ট পদ্ধতি দেখুন</Link>
      <p style={{fontSize:13,marginTop:24}}>পেমেন্ট যাচাইয়ের পরেই সংযোগের অবস্থা নিশ্চিত করুন। প্রয়োজনে পরিচিত সাপোর্ট চ্যানেলে যোগাযোগ করুন।</p>
    </section>
  </main>;
}

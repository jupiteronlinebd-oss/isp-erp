import { Link } from "react-router";

/**
 * Public, informational expiry landing page only.
 * No unauthenticated customer lookup, forced redirect, payment confirmation,
 * router mutation or PPPoE reconnect is performed here.
 */
export default function ExpiryInformationPage() {
  return <main style={{minHeight:"100vh",background:"linear-gradient(135deg,#071d40,#0b59a3)",padding:"40px 16px",display:"grid",placeItems:"center",fontFamily:"system-ui,sans-serif"}}>
    <section style={{width:"100%",maxWidth:620,background:"#fff",borderRadius:22,padding:"36px 28px",boxShadow:"0 20px 55px #001a3980",textAlign:"center"}}>
      <div style={{fontWeight:800,color:"#0b4e93",fontSize:24}}>JupiterBD</div>
      <p style={{color:"#60758b",marginTop:4}}>Internet Service</p>
      <div aria-hidden="true" style={{fontSize:52,margin:"20px 0 6px"}}>⚠️</div>
      <h1 style={{fontSize:28,color:"#172e4b",margin:"8px 0 12px"}}>ইন্টারনেট বিলের মেয়াদ শেষ হয়েছে?</h1>
      <p style={{color:"#4b6076",lineHeight:1.8}}>আপনার সংযোগের মেয়াদ শেষ হয়ে থাকলে নিরাপদ Customer Portal-এ লগইন করে বিল ও সংযোগের অবস্থা দেখুন। পেমেন্ট নিশ্চিত না হওয়া পর্যন্ত সংযোগ পুনরায় চালু হয়েছে বলে ধরে নেবেন না।</p>
      <Link to="/client/login" style={{display:"inline-block",marginTop:16,background:"#086bc3",color:"#fff",padding:"14px 24px",borderRadius:12,textDecoration:"none",fontWeight:700}}>Customer Portal খুলুন</Link>
      <p style={{fontSize:13,color:"#60758b",marginTop:24}}>সহায়তার জন্য আপনার পরিচিত JupiterBD Support Channel ব্যবহার করুন।</p>
    </section>
  </main>;
}

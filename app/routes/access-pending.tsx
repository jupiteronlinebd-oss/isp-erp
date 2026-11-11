import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";

export async function loader({request,context}:LoaderFunctionArgs){
 const session=await getStaffSession(context.cloudflare.env as AuthEnv,request);
 if(!session)throw redirect("/login");
 if(session.role==="admin"||session.role==="super_admin")throw redirect("/");
 return {name:session.name};
}
export default function AccessPending(){
 return <main style={{maxWidth:600,margin:"12vh auto",padding:28,fontFamily:"system-ui,sans-serif"}}>
  <h1>Access not assigned / অ্যাক্সেস নির্ধারিত হয়নি</h1>
  <p>Your login is active, but your administrator has not assigned a dashboard or POP permission.</p>
  <p>আপনার অ্যাকাউন্ট চালু আছে, কিন্তু Dashboard বা POP ব্যবহারের অনুমতি এখনো দেওয়া হয়নি। অনুমতির জন্য Admin-এর সঙ্গে যোগাযোগ করুন।</p>
 </main>;
}

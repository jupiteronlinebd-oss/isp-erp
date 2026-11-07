import { Form, redirect, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { type AuthEnv } from "../lib/auth.server";
import { getClientSession } from "../lib/client-auth.server";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const session=await getClientSession(context.cloudflare.env as AuthEnv,request);
  if(!session) throw redirect("/client/login");
  return {customer:{name:session.name,customerCode:session.clientCode}};
}
export default function ClientPortalPage() {
  const {customer}=useLoaderData<typeof loader>();
  return <main style={{maxWidth:900,margin:"40px auto",padding:20,color:"#243448"}}>
    <header style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"center",flexWrap:"wrap"}}>
      <div><h1 style={{fontSize:24,margin:0}}>Customer Portal</h1><p style={{color:"#64748b"}}>Welcome, {customer.name}</p></div>
      <Form method="post" action="/api/client/logout"><button style={{padding:"9px 14px",border:0,borderRadius:6,background:"#21465e",color:"#fff"}}>Logout</button></Form>
    </header>
    <section style={{marginTop:24,padding:20,border:"1px solid #e2e8f0",borderRadius:10}}>
      <h2 style={{fontSize:16,marginTop:0}}>Account</h2>
      <p>Customer Code: <strong>{customer.customerCode}</strong></p>
      <p style={{fontSize:13,color:"#64748b"}}>Your account is authenticated. Personal documents, including NID, will remain unavailable until the dedicated privacy and encrypted-document release passes security verification.</p>
    </section>
  </main>;
}

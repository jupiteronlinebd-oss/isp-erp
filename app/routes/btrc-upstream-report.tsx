import type { LoaderFunctionArgs } from "react-router";
import { getAdminSession, hasPermission, type AuthEnv } from "../lib/auth.server";

const fields = [
  ["operator_type", "Operator Type"],
  ["operator_name", "Operator Name"],
  ["bandwidth_allocation", "Bandwidth Allocation"],
  ["unit_price", "Unit Price"],
  ["bw_distribution_point", "Bandwidth Distribution Point"],
  ["activation_date", "Activation Date"],
  ["from_date", "From Date"],
  ["to_date", "To Date"],
  ["buying_price", "Buying Price"],
] as const;

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const session = await getAdminSession(env, request);
  if (!session) throw new Response("Unauthorized", { status: 401 });
  if (!hasPermission(session, "btrc.dis.view")) throw new Response("Forbidden", { status: 403 });
  return { fields };
}

export default function BtrcUpstreamReport() {
  return <main style={{display:"grid",gap:16,color:"#173448"}}>
    <header><small>JupiterBD ERP / BTRC</small><h1 style={{margin:"5px 0",fontSize:24}}>BTRC Monthly DIS – Upstream Report</h1><p style={{margin:0,color:"#687d8b"}}>IIG / upstream bandwidth purchase information for monthly BTRC reporting.</p></header>
    <section style={{background:"#fff",border:"1px solid #dce6ed",borderRadius:12,padding:16}}>
      <h2 style={{fontSize:16,margin:"0 0 8px"}}>Upstream report data structure</h2>
      <p style={{fontSize:13,color:"#687d8b",margin:"0 0 14px"}}>The uploaded sample workbook defines these report columns. No sample rows are inserted as live or official data.</p>
      <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:520}}><thead><tr style={{background:"#24465d",color:"#fff"}}><th style={{padding:10,textAlign:"left"}}>Field</th><th style={{padding:10,textAlign:"left"}}>Report Column</th></tr></thead><tbody>{fields.map(([key,label])=><tr key={key}><td style={{padding:10,borderBottom:"1px solid #e8eef2",fontFamily:"monospace",fontSize:12}}>{key}</td><td style={{padding:10,borderBottom:"1px solid #e8eef2",fontSize:13}}>{label}</td></tr>)}</tbody></table></div>
      <div style={{marginTop:14,padding:12,borderRadius:8,background:"#fff8e8",color:"#805b12",fontSize:13}}>Report structure is registered. Live upstream records and month-wise generation/import are not connected yet; the sample workbook is a format reference only.</div>
    </section>
  </main>;
}

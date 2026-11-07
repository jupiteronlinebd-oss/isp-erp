import { useFetcher, useLoaderData, useParams } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { encryptRouterPassword, testRouterApi, validateRouterHost } from "../lib/mikrotik.server";
import { isSameOrigin } from "../lib/auth.server";

type RouterRow = { id: number; name: string; host: string; port: number; username: string; protocol_version: string; timeout_seconds: number; routeros_version: string | null; board_name: string | null; last_test_at: string | null; last_test_status: string; last_test_message: string | null; is_active: number };

export async function loader({ context, params }: LoaderFunctionArgs) {
  if (params.module !== "mikrotik") return { routers: [] as RouterRow[] };
  const db = (context.cloudflare.env as Env).DB;
  const result = await db.prepare("SELECT id,name,host,port,username,protocol_version,timeout_seconds,routeros_version,board_name,last_test_at,last_test_status,last_test_message,is_active FROM erp_mikrotik_routers ORDER BY name").all<RouterRow>();
  return { routers: result.results || [] };
}

export async function action({ context, params, request }: ActionFunctionArgs) {
  if (params.module !== "mikrotik" || request.method !== "POST") return Response.json({ success: false, error: "Unsupported operation." }, { status: 404 });
  if (!isSameOrigin(request)) return Response.json({ success: false, error: "Invalid request origin." }, { status: 403 });
  const form = await request.formData();
  const op = String(form.get("op") || "");
  const db = (context.cloudflare.env as Env).DB;
  const env = context.cloudflare.env as Env & { NID_ENCRYPTION_KEY?: string };
  if (op === "delete") {
    const id = Number(form.get("id"));
    if (!Number.isSafeInteger(id) || id < 1) return Response.json({ success: false, error: "Invalid router." }, { status: 400 });
    await db.prepare("DELETE FROM erp_mikrotik_routers WHERE id=?").bind(id).run();
    return Response.json({ success: true, message: "Router removed." });
  }
  if (op !== "save-test") return Response.json({ success: false, error: "Unsupported operation." }, { status: 400 });
  const name = String(form.get("name") || "").trim().slice(0, 80);
  const hostInput = String(form.get("host") || "").trim();
  const username = String(form.get("username") || "").trim().slice(0, 128);
  const password = String(form.get("password") || "");
  const port = Number(form.get("port") || 8729);
  const timeoutSeconds = Math.min(30, Math.max(5, Number(form.get("timeoutSeconds") || 10)));
  if (!name || !username || !password || !Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(timeoutSeconds)) {
    return Response.json({ success: false, error: "Server name, public IP/DNS, API username/password, valid port, and timeout are required." }, { status: 400 });
  }
  let host = "";
  try { host = validateRouterHost(hostInput); }
  catch (error) { return Response.json({ success: false, error: error instanceof Error ? error.message : "Invalid router address." }, { status: 400 }); }
  try {
    const test = await testRouterApi({ host, port, username, password, timeoutSeconds });
    const ciphertext = await encryptRouterPassword(password, env.NID_ENCRYPTION_KEY);
    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO erp_mikrotik_routers (name,host,port,username,password_ciphertext,protocol_version,timeout_seconds,routeros_version,board_name,last_test_at,last_test_status,last_test_message,updated_at) VALUES (?,?,?,?,?,'v3',?,?,?,?, 'connected', ?, ?) ON CONFLICT(host,port) DO UPDATE SET name=excluded.name,username=excluded.username,password_ciphertext=excluded.password_ciphertext,protocol_version=excluded.protocol_version,timeout_seconds=excluded.timeout_seconds,routeros_version=excluded.routeros_version,board_name=excluded.board_name,last_test_at=excluded.last_test_at,last_test_status='connected',last_test_message=excluded.last_test_message,updated_at=excluded.updated_at"
    ).bind(name,host,port,username,ciphertext,timeoutSeconds,test.version,test.boardName,now,test.version,now).run();
    return Response.json({ success: true, message: "Connected and saved. RouterOS " + test.version + " (" + test.boardName + ")." });
  } catch (error) {
    return Response.json({ success: false, error: error instanceof Error ? error.message : "Router API connection failed." }, { status: 400 });
  }
}

const modules:Record<string,{title:string;description:string;status:string}>={
 invoices:{title:"Invoices",description:"Customer invoice listing, generation and due tracking.",status:"Billing module not yet enabled"},
 payments:{title:"Payments",description:"Payment records, gateway verification and reconciliation.",status:"Payment confirmation remains disabled until gateway verification is implemented"},
 packages:{title:"Packages",description:"Internet packages, speed profiles and pricing.",status:"Package management page is planned"},
 mikrotik:{title:"MikroTik Routers",description:"RouterOS API connection, PPPoE clients, and usage accounting.",status:"Configure a public API-SSL endpoint to begin."},
 olts:{title:"OLT Management",description:"ZTE, Huawei, VSOL and other OLT inventory and PON management.",status:"OLT inventory page is planned"},
 onus:{title:"ONU / Splitters",description:"ONU assignment, splitter ports and optical signal information.",status:"Use Network Diagram for existing PON/customer mappings"},
 bandwidth:{title:"Bandwidth",description:"Per-customer usage, sessions and traffic reports.",status:"Live collection is not connected"},
 radius:{title:"RADIUS / PPPoE",description:"RADIUS accounting and session records.",status:"Use MikroTik User Manager on a compatible router; no separate database required"},
 tickets:{title:"Support Tickets",description:"Customer complaints, assignment and resolution.",status:"Support management page is planned"},
 sms:{title:"SMS & Alerts",description:"Bulk SMS, device alerts and payment reminders.",status:"Sending is disabled until provider and spending controls are configured"},
 "ai-kormi":{title:"AI Kormi",description:"Bengali voice support and automated customer assistance.",status:"Integration is not connected"},
 staff:{title:"Staff & HRM",description:"Staff, attendance, leave and payroll.",status:"HRM page is planned"},
 inventory:{title:"Inventory",description:"OLT, ONU, router, cable and stock management.",status:"Inventory page is planned"},
 reports:{title:"Reports",description:"Operational, billing, network and usage reports.",status:"Reports page is planned"},
 settings:{title:"Settings",description:"Company, system and integration settings.",status:"Settings controls are not yet implemented"},
 backup:{title:"Backup & Audit",description:"Backup verification, audit trail and retention controls.",status:"Backup workflow needs configuration"},
 configuration:{title:"Configuration",description:"ISP company, service and operational configuration.",status:"Configuration controls are not yet implemented"},
 vas:{title:"VAS",description:"Value-added services and optional customer services.",status:"VAS module is planned"},
 billing:{title:"Billing",description:"Customer billing cycles, invoices and due tracking.",status:"Billing workflows are not yet enabled"},
 "hr-payroll":{title:"HR & Payroll",description:"Employee records, attendance and payroll.",status:"HR and payroll workflows are planned"},
 leave:{title:"Leave Management",description:"Staff leave requests, approvals and balances.",status:"Leave workflow is planned"},
 pop:{title:"POP",description:"Point of Presence locations and equipment mapping.",status:"POP inventory workflow is planned"},
 events:{title:"Events & Holidays",description:"Company events and holiday calendar.",status:"Calendar workflow is planned"},
 tasks:{title:"Task Management",description:"Assign and track operational tasks.",status:"Task workflow is planned"},
 "bandwidth-buy":{title:"Bandwidth Buy",description:"Upstream bandwidth purchase and provider records.",status:"Upstream purchasing workflow is planned"},
 "bandwidth-sale":{title:"Bandwidth Sale",description:"Bandwidth allocation and sales tracking.",status:"Bandwidth sales workflow is planned"},
 purchase:{title:"Purchase",description:"Purchase orders and supplier records.",status:"Purchase workflow is planned"},
 assets:{title:"Assets",description:"Company assets and assignment tracking.",status:"Asset register is planned"},
 "sales-service":{title:"Sales & Service",description:"Sales pipeline and service orders.",status:"Sales and service workflow is planned"},
 income:{title:"Income",description:"Income entries and collection records.",status:"Income workflow is planned"},
 expense:{title:"Expense",description:"Operating expenses and approvals.",status:"Expense workflow is planned"},
 "daily-account":{title:"Daily Account",description:"Daily account transactions and summaries.",status:"Daily account workflow is planned"},
 accounting:{title:"Accounting",description:"Ledger, chart of accounts and financial reconciliation.",status:"Accounting workflow is planned"},
 affiliation:{title:"Affiliation",description:"Referral and partner affiliation records.",status:"Affiliation workflow is planned"},
 tutorials:{title:"Tutorials",description:"Guides for using JupiterBD ISP ERP.",status:"Tutorial content is planned"},
 release:{title:"Release Notes",description:"Application version and release history.",status:"Release history is planned"},
};

function MikroTikPage({ routers }: { routers: RouterRow[] }) {
  const fetcher = useFetcher<typeof action>();
  const pending = fetcher.state !== "idle";
  const result = fetcher.data as { success?: boolean; message?: string; error?: string } | undefined;
  const input: React.CSSProperties = { width:"100%",height:42,border:"1px solid #d8e0e8",borderRadius:8,padding:"0 11px",fontSize:14 };
  const label: React.CSSProperties = { display:"grid",gap:6,fontSize:13,fontWeight:600,color:"#34465a" };
  const button: React.CSSProperties = { border:0,borderRadius:8,padding:"11px 16px",background:"#1e415c",color:"#fff",fontSize:14,fontWeight:700,cursor:"pointer" };
  return <div style={{maxWidth:1050,display:"grid",gap:16}}>
    <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:20}}>
      <div style={{fontSize:12,color:"#718096"}}>MikroTik Server / RouterOS API</div>
      <h1 style={{fontSize:24,margin:"7px 0 6px",color:"#18364d"}}>MikroTik Server</h1>
      <p style={{fontSize:14,color:"#64748b",margin:"0 0 16px"}}>RouterOS API v3 over TLS (API-SSL). Credentials are encrypted before storage. Only a read-only system-resource check runs when you save.</p>
      <fetcher.Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:12,alignItems:"end"}}>
        <input type="hidden" name="op" value="save-test"/>
        <label style={label}>Server name<input style={input} name="name" placeholder="e.g. Main POP" required maxLength={80}/></label>
        <label style={label}>Public IP / DNS<input style={input} name="host" placeholder="router.example.com" required maxLength={253}/></label>
        <label style={label}>API-SSL port<input style={input} name="port" type="number" defaultValue={8729} min={1} max={65535} required/></label>
        <label style={label}>API username<input style={input} name="username" autoComplete="username" required maxLength={128}/></label>
        <label style={label}>API password<input style={input} name="password" type="password" autoComplete="new-password" required maxLength={256}/></label>
        <label style={label}>Timeout (seconds)<input style={input} name="timeoutSeconds" type="number" defaultValue={10} min={5} max={30} required/></label>
        <div style={{gridColumn:"1/-1",display:"flex",alignItems:"center",gap:12,flexWrap:"wrap"}}>
          <button style={button} type="submit" disabled={pending}>{pending?"Testing…":"Test & Save Router"}</button>
          <span style={{fontSize:13,color:result?.success?"#087443":result?.error?"#a33b35":"#68778a"}}>{result?.success?result.message:result?.error||"Saving runs a read-only /system/resource/print check first."}</span>
        </div>
      </fetcher.Form>
    </section>
    <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:20}}>
      <h2 style={{fontSize:18,margin:"0 0 6px",color:"#18364d"}}>Saved Routers</h2>
      <p style={{fontSize:13,color:"#64748b",margin:"0 0 12px"}}>RouterOS API-SSL must be reachable from ERP through a public address with a trusted TLS certificate. Private LAN addresses are blocked.</p>
      {routers.length===0?<div style={{padding:16,background:"#f6f8fc",borderRadius:8,color:"#64748b",fontSize:14}}>No routers connected yet.</div>:<div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}><thead><tr>{["Server","API endpoint","RouterOS","Last test","Action"].map(x=><th key={x} style={{textAlign:"left",padding:10,background:"#24465d",color:"#fff"}}>{x}</th>)}</tr></thead><tbody>{routers.map(router=><tr key={router.id}>
        <td style={{padding:10,borderBottom:"1px solid #e9edf1"}}><strong>{router.name}</strong><div style={{fontSize:11,color:"#6b7786"}}>User: {router.username}</div></td>
        <td style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{router.host}:{router.port}<div style={{fontSize:11,color:"#6b7786"}}>API {router.protocol_version} · timeout {router.timeout_seconds}s</div></td>
        <td style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{router.routeros_version||"—"}<div style={{fontSize:11,color:"#6b7786"}}>{router.board_name||""}</div></td>
        <td style={{padding:10,borderBottom:"1px solid #e9edf1",color:router.last_test_status==="connected"?"#087443":"#9a6700"}}>{router.last_test_status==="connected"?"Connected":router.last_test_status}<div style={{fontSize:11,color:"#6b7786"}}>{router.last_test_at||""}</div></td>
        <td style={{padding:10,borderBottom:"1px solid #e9edf1"}}><fetcher.Form method="post" onSubmit={event=>{if(!window.confirm("Remove this router from ERP? Router settings on the device will not be changed."))event.preventDefault();}}><input type="hidden" name="op" value="delete"/><input type="hidden" name="id" value={router.id}/><button type="submit" style={{...button,background:"#b42318",padding:"7px 10px"}} disabled={pending}>Remove</button></fetcher.Form></td>
      </tr>)}</tbody></table></div>}
    </section>
    <section style={{background:"#eff8ff",border:"1px solid #bae6fd",borderRadius:12,padding:18}}>
      <h2 style={{fontSize:17,margin:"0 0 5px",color:"#164e63"}}>RADIUS usage accounting</h2>
      <p style={{fontSize:13,lineHeight:1.55,color:"#36546a",margin:0}}>No separate RADIUS server/database is needed if this router supports MikroTik User Manager. The planned setup keeps PPPoE authentication in the router's local secrets and uses RADIUS for accounting only. User Manager package/model support will be checked before enabling it.</p>
    </section>
  </div>;
}

export default function ModulePlaceholder() {
  const { module = "" } = useParams();
  const data = useLoaderData<typeof loader>();
  if (module === "mikrotik") return <MikroTikPage routers={(data as {routers:RouterRow[]}).routers || []}/>;
  const item = modules[module] || { title:"Module",description:"ERP module",status:"Not configured" };
  return <div style={{background:"#fff",border:"1px solid #e5eaf2",borderRadius:14,padding:24,maxWidth:760}}><div style={{fontSize:12,color:"#718096"}}>JupiterBD ERP / Module</div><h1 style={{fontSize:25,margin:"8px 0"}}>{item.title}</h1><p style={{color:"#64748b"}}>{item.description}</p><div style={{padding:14,background:"#f6f8fc",borderRadius:10,color:"#475569",fontSize:13}}>{item.status}</div><p style={{fontSize:12,color:"#8792a6"}}>এই মেনুটি Navigation-এ রাখা হয়েছে; সংশ্লিষ্ট কার্যকরী পেজ ও API আলাদাভাবে audit ও implement না করা পর্যন্ত কোনো পরিবর্তন বা live action চালু করা হচ্ছে না।</p></div>;
}

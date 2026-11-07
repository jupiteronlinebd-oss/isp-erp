import { useFetcher, useLoaderData, useParams } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { isSameOrigin } from "../lib/auth.server";
import { connect } from "cloudflare:sockets";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function masterKeyBytes(secret?: string): Uint8Array {
  if (!secret || !/^[0-9a-f]{64}$/i.test(secret)) {
    throw new Error("NID_ENCRYPTION_KEY must be configured as 64 hexadecimal characters.");
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(secret.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function credentialKey(secret?: string, usages: KeyUsage[] = ["encrypt", "decrypt"]): Promise<CryptoKey> {
  const root = await crypto.subtle.importKey("raw", masterKeyBytes(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode("jupiterbd:erp:key-derivation:v1"), info: encoder.encode("mikrotik-api-credential:v1") },
    root,
    { name: "AES-GCM", length: 256 },
    false,
    usages
  );
}

function toHex(value: Uint8Array): string {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function fromHex(value: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error("Invalid encrypted router credential.");
  const result = new Uint8Array(value.length / 2);
  for (let i = 0; i < result.length; i++) result[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return result;
}

export async function encryptRouterPassword(value: string, secret?: string): Promise<string> {
  if (!value || value.length > 256) throw new Error("Router password is required.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await credentialKey(secret, ["encrypt"]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode("jupiterbd:mikrotik-api-credential:v1") },
    key,
    encoder.encode(value)
  ));
  return "v1." + toHex(iv) + "." + toHex(ciphertext);
}

async function decryptRouterPassword(value: string, secret?: string): Promise<string> {
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("Unsupported router credential format.");
  const iv = fromHex(parts[1]);
  if (iv.length !== 12) throw new Error("Invalid router credential IV.");
  const key = await credentialKey(secret, ["decrypt"]);
  const clear = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode("jupiterbd:mikrotik-api-credential:v1") },
    key,
    fromHex(parts[2])
  );
  return decoder.decode(clear);
}

function isPublicHost(host: string): boolean {
  const value = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (!value || value === "localhost" || value.endsWith(".localhost") || value.endsWith(".local") || value.includes(":")) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    const octets = value.split(".").map(Number);
    if (octets.some((octet) => octet < 0 || octet > 255)) return false;
    const [a, b, c] = octets;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || b === 0 && c === 0)) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 198 && (b === 18 || b === 19 || b === 51) || a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  return /^[a-z0-9.-]+$/.test(value) && value.includes(".") && !value.startsWith(".") && !value.endsWith(".");
}

export function validateRouterHost(value: string): string {
  const host = value.trim().toLowerCase();
  if (!isPublicHost(host)) throw new Error("Enter the router's public IP address or DNS name; private/LAN addresses are not reachable from ERP.");
  return host;
}

function encodeLength(length: number): Uint8Array {
  if (length < 0x80) return Uint8Array.of(length);
  if (length < 0x4000) return Uint8Array.of((length >> 8) | 0x80, length & 0xff);
  if (length < 0x200000) return Uint8Array.of((length >> 16) | 0xc0, (length >> 8) & 0xff, length & 0xff);
  if (length < 0x10000000) return Uint8Array.of((length >> 24) | 0xe0, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff);
  return Uint8Array.of(0xf0, (length >>> 24) & 0xff, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff);
}

function encodeSentence(words: string[]): Uint8Array {
  const parts: Uint8Array[] = [];
  let size = 1;
  for (const word of words) {
    const body = encoder.encode(word);
    const length = encodeLength(body.length);
    parts.push(length, body);
    size += length.length + body.length;
  }
  parts.push(Uint8Array.of(0));
  const sentence = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { sentence.set(part, offset); offset += part.length; }
  return sentence;
}

class SentenceReader {
  private buffer = new Uint8Array(0);
  private offset = 0;
  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}
  private async byte(): Promise<number> {
    while (this.offset >= this.buffer.length) {
      const next = await this.reader.read();
      if (next.done) throw new Error("Router closed the API connection.");
      this.buffer = next.value;
      this.offset = 0;
    }
    return this.buffer[this.offset++];
  }
  private async exact(size: number): Promise<Uint8Array> {
    const result = new Uint8Array(size);
    let written = 0;
    while (written < size) {
      if (this.offset >= this.buffer.length) {
        const next = await this.reader.read();
        if (next.done) throw new Error("Router closed the API connection.");
        this.buffer = next.value;
        this.offset = 0;
      }
      const amount = Math.min(size - written, this.buffer.length - this.offset);
      result.set(this.buffer.subarray(this.offset, this.offset + amount), written);
      this.offset += amount;
      written += amount;
    }
    return result;
  }
  async sentence(): Promise<string[]> {
    const words: string[] = [];
    while (true) {
      const first = await this.byte();
      let length = first;
      if (first === 0) return words;
      if ((first & 0x80) === 0) continue;
      if ((first & 0xc0) === 0x80) length = ((first & 0x3f) << 8) | await this.byte();
      else if ((first & 0xe0) === 0xc0) length = ((first & 0x1f) << 16) | (await this.byte()) << 8 | await this.byte();
      else if ((first & 0xf0) === 0xe0) length = ((first & 0x0f) << 24) | (await this.byte()) << 16 | (await this.byte()) << 8 | await this.byte();
      else if (first === 0xf0) length = (await this.byte()) * 0x1000000 + (await this.byte()) * 0x10000 + (await this.byte()) * 0x100 + await this.byte();
      else throw new Error("Router sent an unsupported API frame.");
      if (length === 0) return words;
      words.push(decoder.decode(await this.exact(length)));
    }
  }
}

function attributes(words: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const word of words) {
    if (!word.startsWith("=")) continue;
    const split = word.indexOf("=", 1);
    if (split > 1) result[word.slice(1, split)] = word.slice(split + 1);
  }
  return result;
}

async function command(writer: WritableStreamDefaultWriter<Uint8Array>, reader: SentenceReader, words: string[]): Promise<Record<string, string>[]> {
  await writer.write(encodeSentence(words));
  const rows: Record<string, string>[] = [];
  while (true) {
    const reply = await reader.sentence();
    if (reply[0] === "!re") rows.push(attributes(reply.slice(1)));
    else if (reply[0] === "!trap" || reply[0] === "!fatal") throw new Error(attributes(reply.slice(1)).message || "Router API rejected the request.");
    else if (reply[0] === "!done") return rows;
  }
}

export async function testRouterApi(input: {
  host: string;
  port: number;
  username: string;
  password: string;
  timeoutSeconds: number;
}): Promise<{ version: string; boardName: string }> {
  const host = validateRouterHost(input.host);
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw new Error("Router API port must be 1–65535.");
  if (!input.username.trim() || input.username.length > 128) throw new Error("Router API username is required.");
  const timeout = Math.min(30, Math.max(5, Math.floor(input.timeoutSeconds || 10)));
  const socket = connect({ hostname: host, port: input.port }, { secureTransport: "on", allowHalfOpen: false });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout * 1000);
  try {
    const work = async () => {
      const reader = new SentenceReader(socket.readable.getReader());
      const writer = socket.writable.getWriter();
      const login = await command(writer, reader, ["/login", "=name=" + input.username.trim(), "=password=" + input.password]);
      void login;
      const rows = await command(writer, reader, ["/system/resource/print"]);
      const resource = rows[0] || {};
      if (!resource.version) throw new Error("Connected, but RouterOS version was not returned.");
      return { version: resource.version, boardName: resource["board-name"] || "MikroTik" };
    };
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("Connection timed out. Check public API-SSL port and firewall.")), { once: true }))
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/certificate|tls|handshake/i.test(message)) throw new Error("TLS certificate check failed. Configure API-SSL with a trusted certificate.");
    if (/password|login|not permitted|permission/i.test(message)) throw new Error("Router API login failed. Check username and password.");
    if (/timed out|abort/i.test(message)) throw new Error("Connection timed out. Check public API-SSL port and firewall.");
    if (/disallowed address|cannot connect|proxy request/i.test(message)) throw new Error("Router address is unreachable from ERP. Use the router's public API-SSL address.");
    throw new Error("Router API connection failed. Check public IP/DNS, API-SSL port, TLS certificate, and API user permissions.");
  } finally {
    clearTimeout(timer);
    try { socket.close(); } catch {}
  }
}

export async function verifySavedRouter(input: {
  host: string; port: number; username: string; passwordCiphertext: string; timeoutSeconds: number; encryptionKey?: string;
}): Promise<{ version: string; boardName: string }> {
  const password = await decryptRouterPassword(input.passwordCiphertext, input.encryptionKey);
  return testRouterApi({ host: input.host, port: input.port, username: input.username, password, timeoutSeconds: input.timeoutSeconds });
}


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

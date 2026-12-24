import {getStaffSession,isSameOrigin,hasPermission,type AuthEnv} from "./auth.server";
import {platformSettingsOwner,tenantSettingsAdmin} from "./master-settings-access.server";
import {settingsTabAccess} from "./payment-settings-access.server";
import {paymentPortalTenant,permitsGateway,permitsFeature,readPaymentPolicy} from "./payment-tenant-policy.server";
import {listGlobalProfiles,checkGlobalProfile} from "./payment-global-profile.server";
import {authorizeExport} from "./export-guard.server";
import {customTarget,modules,gateways,notes,checkNames,type Target,type Result,type Entry,type Mode,type Check} from "./test-center";

const headers={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"};
export const testHeaders=headers;
function fail(message:string,status=400):never{
  throw new Response(message,{status,headers});
}
const planPrefix=(tenant:string)=>"uat:center:plan:v1:"+tenant+":";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const text=(v:unknown)=>typeof v==="string"?v.trim():"";
function label(v:unknown){
  const s=text(v);
  if(!s||s.length>72||!/^[-\p{L}\p{M}\p{N} ().,+_\/]+$/u.test(s)||/\p{N}{6}|[A-Za-z0-9_-]{28}/u.test(s))
    fail("Use a short title without credentials, identifiers or personal data.");
  return s;
}
export async function showCenterLink(env:AuthEnv,request:Request){
  const actor=await getStaffSession(env,request);
  return !!actor&&await tenantSettingsAdmin(env,actor);
}
export async function centerAccess(env:AuthEnv,request:Request){
  const staff=await getStaffSession(env,request);
  if(!staff)fail("Staff login required",401);
  const tenant=paymentPortalTenant(env);
  if(!tenant||!await tenantSettingsAdmin(env,staff))fail("Global administrator required",403);
  const [access,policy,platform]=await Promise.all([settingsTabAccess(env,staff),readPaymentPolicy(env),platformSettingsOwner(env,staff)]);
  const targets=modules.filter(m=>(platform||!["storage","backup","connectors"].includes(m.id))&&
    (m.id!=="sms"||tenant==="owner_standalone"&&hasPermission(staff,"roles.manage")))
    .map(m=>platform&&["router","olt","sms"].includes(m.id)?{...m,checks:[...m.checks,"observations" as const]}:m);
  const allowed=access.mfs?gateways.filter(g=>permitsGateway(policy,g.id)):[];
  const prefix=planPrefix(tenant);
  const saved=await env.DB.prepare("SELECT value FROM settings WHERE substr(key,1,?)=? ORDER BY updated_at DESC").bind(prefix.length,prefix).all<{value:string}>();
  const custom:Target[]=[];
  for(const row of saved.results){
    try{
      const p=JSON.parse(row.value);
      if(uuid.test(p.id)&&Array.isArray(p.cases)&&p.cases.length>0&&p.cases.length<=24)
        custom.push(customTarget(p.id,label(p.name),p.cases.map(label),text(p.menuKey)));
    }catch{/* Never interpret a custom record as a provider, path or executable handler. */}
  }
  return {staff,tenant,targets:[...allowed,...targets,...custom],canLive:permitsFeature(policy,"live_mode"),auto:permitsFeature(policy,"auto_settlement_renewal")};
}
type Context=Awaited<ReturnType<typeof centerAccess>>;
function permitted(c:Context,id:string,mode:Mode){
  const target=c.targets.find(t=>t.id===id);
  if(!target||(target.gateway&&mode==="live"&&!c.canLive))fail("Module or environment unavailable",403);
  return target;
}
export async function profiles(env:AuthEnv,c:Context){
  if(!c.targets.some(t=>t.gateway))return [];
  return (await listGlobalProfiles(env,c.tenant)).filter(p=>c.targets.some(t=>t.gateway===p.provider)&&
    (p.environment==="sandbox"||p.environment==="live"&&c.canLive))
    .map(p=>({id:p.id,name:p.accountName,provider:p.provider,mode:p.environment}));
}
const tableChecks:Record<string,string[]>={
  billing:["invoices","payments","payment_settlements"],clients:["customers","packages"],
  sms:["sms_logs","invoice_notification_queue"],router:["erp_mikrotik_routers","customer_connection_state"],
  olt:["network_devices","olt_pon_ports","olt_connector_samples"],inventory:["inventory_items","jos_inventory_branch_stock"],
  support:["tickets","customer_ticket_messages"],finance:["finance_accounts","finance_ledger_entries"]
};
const hold=(detail:string):Result=>({outcome:"HOLD",detail});
const info=(detail:string):Result=>({outcome:"INFO",detail});
const pass=(detail:string):Result=>({outcome:"PASS",detail});
const failed=(detail:string):Result=>({outcome:"FAIL",detail});
async function readiness(env:AuthEnv,c:Context,mode:Mode){
  const {activeMode,configuredProfiles,pendingOrders}=await import("./bkash-v2-vault.server");
  const {readLiveUat}=await import("./bkash-v2-live-uat.server");
  const tenant=c.tenant, issues:string[]=[];
  const active=await activeMode(env,tenant);
  const configured=(await configuredProfiles(env,tenant))[mode].configured;
  if(!configured)issues.push("Profile missing");
  if(active!==mode)issues.push("Selected mode is not active");
  if(await pendingOrders(env,tenant)){
    const counts=await env.DB.prepare("SELECT environment,status,COUNT(*) AS n FROM bkash_v2_transactions WHERE tenant_id=? AND status IN ('creating','create_unknown','initiated','executing','query_pending','cancel_review','mismatch','verified') GROUP BY environment,status").bind(tenant).all<{environment:string;status:string;n:number}>();
    issues.push("Review pending orders or refunds",...counts.results.filter(r=>["sandbox","live"].includes(r.environment)).map(r=>r.environment+" "+r.status+" "+r.n));
  }
  const gate=await env.DB.prepare("SELECT m.enabled AS master,s.enabled AS enabled,s.auto_settle AS auto FROM bkash_v2_mode_control m JOIN bkash_v2_settings s ON s.tenant_id=m.tenant_id AND s.environment=m.environment WHERE m.tenant_id=? AND m.environment=?").bind(tenant,mode).first<{master:number;enabled:number;auto:number}>();
  if(!gate?.master||!gate.enabled)issues.push("Gateway off");
  if(mode==="live"){
    if(!gate?.auto||!c.auto)issues.push("Auto settlement unavailable");
    if(!await readLiveUat(env,tenant))issues.push("No active UAT approval");
    const account=await env.DB.prepare(`SELECT 1 FROM bkash_v2_settings s JOIN payment_merchant_accounts a ON a.id=s.merchant_account_id
      WHERE s.tenant_id=? AND s.environment='live' AND a.provider='BKASH_TOKENIZED_CHECKOUT' AND a.environment='live'
      AND a.status='verified' AND a.activation_at_ms<=? AND (a.expiry_at_ms IS NULL OR a.expiry_at_ms>?)
      AND EXISTS(SELECT 1 FROM payment_gateway_scopes g WHERE g.provider=a.provider AND g.branch_id=a.branch_id
      AND (g.pop_id IS NULL OR g.pop_id=a.pop_id) AND g.portal='customer' AND g.enabled=1)`).bind(tenant,Date.now(),Date.now()).first();
    if(!account)issues.push("Check selected verified branch merchant and customer scope");
  }
  return issues.length?hold(issues.join(" · ")):info("Basic settings present. Verify the actual customer scope and provider separately.");
}
async function review(env:AuthEnv,c:Context,mode:Mode,order:string):Promise<Result>{
  if(!/^[-a-zA-Z0-9_.:/]{1,128}$/.test(order))fail("Merchant invoice number required");
  const row=await env.DB.prepare(`SELECT t.status,t.amount_minor,
    (SELECT COUNT(*) FROM payment_settlements s JOIN payments p ON p.id=s.payment_id
       WHERE s.transaction_id=t.trx_id AND s.invoice_id=t.invoice_id AND s.customer_id=t.customer_id
       AND p.invoice_id=t.invoice_id AND p.customer_id=t.customer_id AND s.gateway='bkash' AND s.currency='BDT'
       AND (SELECT COUNT(*) FROM payments q WHERE q.reference=t.trx_id AND q.payment_status='completed')=1
       AND (SELECT COUNT(*) FROM payment_settlements z WHERE z.transaction_id=t.trx_id)=1
       AND EXISTS(SELECT 1 FROM payment_checkout_attempts a WHERE a.internal_order_id=t.merchant_invoice_number AND a.merchant_account_id=t.merchant_account_id
         AND a.provider_transaction_id=t.trx_id AND a.invoice_id=t.invoice_id AND a.customer_id=t.customer_id AND a.status='settled' AND a.environment='live')
       AND s.verification_source='provider-server-verify:bkash-v2' AND s.status='auto_settled'
       AND p.payment_status='completed' AND p.approved_at IS NOT NULL AND p.reference=t.trx_id
       AND ROUND(p.amount*100)=t.amount_minor AND ROUND(s.amount*100)=t.amount_minor
       AND EXISTS(SELECT 1 FROM invoices i WHERE i.id=t.invoice_id AND i.customer_id=t.customer_id AND i.status='paid')
       AND (SELECT COUNT(*) FROM finance_ledger_entries l WHERE l.reference_type='payment'
       AND l.reference_id=CAST(p.id AS TEXT) AND l.direction='in' AND ROUND(l.amount*100)=t.amount_minor)=1) AS posted
    FROM bkash_v2_transactions t WHERE tenant_id=? AND environment=? AND merchant_invoice_number=?`)
    .bind(c.tenant,mode,order).first<{status:string;posted:number}>();
  if(!row)return hold("No matching order in this environment");
  if(row.status!=="settled")return hold("Settlement not confirmed. Review the original order. Do not pay again.");
  if(mode==="sandbox")return info("Sandbox order settled. No proof of live posting.");
  return row.posted===1?pass("One matching settlement, paid invoice, ledger credit and approved payment. Inspect the receipt separately."):hold("Settlement and ledger evidence incomplete. Review before retrying.");
}
// The browser never supplies a URL, provider headers, test result from a remote adapter or credentials.
function internal(request:Request,path:string,body:object){
  const h=new Headers(request.headers);
  h.delete("content-length");h.delete("content-encoding");h.set("content-type","application/json");
  return new Request(new URL(path,request.url),{method:"POST",headers:h,body:JSON.stringify(body)});
}
async function execute(env:AuthEnv,request:Request,c:Context,target:Target,mode:Mode,check:Check,profile:string,order:string):Promise<Result>{
  if(check==="observations"){
    // Only the installation owner can see these aggregate checks. Never return device or recipient fields.
    const sql=target.id==="olt"?
      "SELECT MAX(datetime(last_success_at)) AS seen FROM olt_connector_configs WHERE connection_status='online'":
      target.id==="router"?"SELECT MAX(datetime(last_checked_at)) AS seen FROM customer_connection_state":
      "SELECT datetime(created_at) AS seen FROM system_logs WHERE category='sms-probe' ORDER BY id DESC LIMIT 1";
    const row=await env.DB.prepare(sql).first<{seen:string|null}>();
    const seen=row?.seen;
    if(!seen||!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(seen))return hold("No usable activity timestamp on record");
    const what=target.id==="olt"?"Last recorded online sample":target.id==="router"?"Last client status check":"Last SMS probe attempt";
    return info(what+" (UTC) "+seen+". Historical observation only.");
  }
  if(check==="schema"){
    const names=tableChecks[target.id];
    if(!names)return hold("No schema check configured");
    const result=await env.DB.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN (SELECT value FROM json_each(?))").bind(JSON.stringify(names)).all<{name:string}>();
    const missing=names.filter(name=>!result.results.some(r=>r.name===name));
    return missing.length?hold("Missing ERP tables: "+missing.join(", ")):pass("Required tables present. No device, delivery or transaction tested.");
  }
  if(check==="backup"){
    const mod=await import("../routes/api.backup-preflight");
    const response=await mod.loader({request:new Request(new URL("/api/backup-preflight",request.url),{headers:{cookie:request.headers.get("cookie")??""}}),context:{cloudflare:{env}},params:{}} as unknown as Parameters<typeof mod.loader>[0]);
    const data=await response.json() as {ready?:boolean;backup_started?:boolean};
    return response.ok&&data.ready===true&&data.backup_started===false?pass("Backup prerequisites present. No backup or restore performed."):hold("Review backup prerequisites in Backup Settings");
  }
  if(check==="evidence"&&mode==="sandbox"&&(target.id==="nagad"||target.id==="UPAY_CHECKOUT")){
    const isNagad=target.id==="nagad";
    if(isNagad?!/^NG[A-Z0-9]{18}$/.test(order):!/^\d{24}$/.test(order))return hold("Check the Sandbox order number");
    const key=(isNagad?"payments:nagad-sandbox:v1:":"payments:upay:v1:")+c.tenant+":run:"+order;
    const row=await env.DB.prepare("SELECT json_extract(value,'$.status') AS status FROM settings WHERE key=? AND json_valid(value) AND json_extract(value,'$.id')=?").bind(key,order).first<{status:string}>();
    return row&&(row.status==="verified"||!isNagad&&row.status==="settled")?
      pass("Existing Sandbox verification on file. No live payment confirmed."):hold("No verified Sandbox order found. Check module history.");
  }
  if(target.id==="bkash"){
    if(check==="readiness")return readiness(env,c,mode);
    if(check==="evidence")return review(env,c,mode,order);
    const {handleBkashV2Request}=await import("./bkash-v2.server");
    const res=await handleBkashV2Request(env,internal(request,"/api/payments/bkash-v2/connection",{environment:mode}));
    const body=await res.json() as {success?:boolean;source?:string;environment?:string;error?:string;externalCode?:string};
    if(res.ok&&body.success&&body.environment===mode){
      if(body.source==="provider")return pass("New provider token response verified. No payment.");
      return info("Existing token available. No new provider check.");
    }
    if(body.error==="TOKEN_REJECTED")return failed("Provider rejected the token request"+(/^\d{1,8}$/.test(body.externalCode??"")?" ("+body.externalCode+")":""));
    if(body.error==="TOKEN_BUSY_OR_RATE_LIMIT")return hold("Token rate limit or operation in progress. Wait before retrying.");
    return hold("Connection unconfirmed. Review profile, endpoint and provider response in bKash V2.");
  }
  if(check==="local"&&mode==="sandbox"){
    const {uniformSandboxAction}=await import("./payment-uniform-sandbox.server");
    const res=await uniformSandboxAction(env,internal(request,"/api/payments/provider-profile/uniform-start",{provider:target.id,environment:mode,global_id:profile}),"uniform-start");
    const body=await res.json() as {report?:{kind?:string;configured?:boolean;externalApiCalled?:boolean}};
    return res.ok&&body.report?.kind==="local_synthetic_readiness"&&body.report.externalApiCalled===false&&body.report.configured===true?
      info("Local configuration present. Provider delivery unverified."):hold("Local readiness incomplete. Review provider settings.");
  }
  if(check==="connection"&&(target.id==="nagad"||target.id==="sslcommerz")){
    const result=await checkGlobalProfile(env,c.tenant,profile,target.id,mode,c.staff.staffId,request.headers.get("CF-Connecting-IP")??"");
    return result.connection?.status==="connected"?pass(target.id==="nagad"?"Signed Initialize verified. No payment.":"Authenticated transaction lookup acknowledged. No payment."):hold("Connection not verified. Review the selected profile and provider log.");
  }
  return hold("Use the module's own test controls");
}

const reportAction="uat.result.v1";
const scope=(c:Context,id:string,mode:Mode)=>[c.tenant,id,mode].join(":");
export async function history(env:AuthEnv,c:Context,id:string,mode:Mode,before=0){
  permitted(c,id,mode);
  const rows=await env.DB.prepare(`SELECT id,after_json FROM erp_audit_logs
    WHERE action=? AND entity_type='test_center' AND entity_id=? AND id<? ORDER BY id DESC LIMIT 51`)
    .bind(reportAction,scope(c,id,mode),before||Number.MAX_SAFE_INTEGER).all<{id:number;after_json:string}>();
  const entries:Entry[]=[];
  for(const row of rows.results.slice(0,50)){
    const item=JSON.parse(row.after_json) as Entry;
    if(item.target===id&&item.mode===mode&&uuid.test(item.id)&&Object.hasOwn(checkNames,item.check))entries.push(item);
  }
  return {entries,before:rows.results.length>50?rows.results[49].id:0};
}
async function audit(env:AuthEnv,c:Context,key:string,action:string,record:object){
  const saved=await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,'test_center',?,?)")
    .bind(c.staff.staffId,action,"settings",key,JSON.stringify(record)).run();
  if(saved.meta.changes!==1)fail("History update not confirmed",503);
}
export type Reply={message?:string;created?:string;report?:string;entry?:Entry};
export async function changeCenter(env:AuthEnv,request:Request):Promise<Reply>{
  if(request.method!=="POST"||!isSameOrigin(request))fail("Same origin POST required",403);
  if(!request.headers.get("content-type")?.startsWith("application/json")||!request.body)fail("JSON required");
  const reader=request.body.getReader(),dec=new TextDecoder("utf-8",{fatal:true});
  let raw="",size=0;
  try{
    for(;;){
      const {value,done}=await reader.read();if(done)break;
      if((size+=value.length)>12288){await reader.cancel();fail("Request too large",413);}
      raw+=dec.decode(value,{stream:true});
    }
    raw+=dec.decode();
  }finally{reader.releaseLock();}
  const input=JSON.parse(raw) as Record<string,unknown>;
  if(!input||typeof input!=="object"||Array.isArray(input))fail("Invalid input");
  const c=await centerAccess(env,request);
  if(input.op==="plan"){
    const name=label(input.name),menuKey=text(input.menuKey);
    if(menuKey&&!/^[-a-zA-Z0-9._:]{1,120}$/.test(menuKey))fail("Select a valid menu");
    const cases=Array.isArray(input.cases)?input.cases.map(label):[];
    if(!cases.length||cases.length>24||new Set(cases).size!==cases.length)fail("Use 1–24 distinct case names");
    const id=crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))").bind(planPrefix(c.tenant)+id,JSON.stringify({id,name,cases,menuKey})),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'uat.plan.created','settings','test_center',?,?)").bind(c.staff.staffId,c.tenant,JSON.stringify({id,count:cases.length}))
    ]);
    return {created:id};
  }
  const mode=input.mode;
  if(mode!=="sandbox"&&mode!=="live")fail("Select environment");
  const target=permitted(c,text(input.target),mode);
  const key=scope(c,target.id,mode);
  if(!target.gateway&&mode!=="sandbox")fail("Invalid module context");
  if(input.op==="preview"){
    const fingerprint=await authorizeExport(env,c.staff,"uat.test-center");
    if(!fingerprint)fail("Export unavailable",403);
    if(!Array.isArray(input.ids)||!input.ids.length||input.ids.length>50)fail("Choose up to 50 results");
    const ids=new Set(input.ids.map(text));
    const cursor=Number(input.before);
    if(!Number.isSafeInteger(cursor)||cursor<0)fail("Invalid history cursor");
    const page=await history(env,c,target.id,mode,cursor);
    const rows=page.entries.filter(e=>ids.has(e.id)).reverse();
    if(!rows.length||rows.length!==ids.size)fail("History changed. Refresh and select again.",409);
    const custom=uuid.test(target.id);
    const name=custom?"Custom checklist":target.name;
    const count=(result:string)=>rows.filter(e=>e.outcome===result).length;
    const report=["ERP | UAT report",name+" · "+(target.gateway?mode.toUpperCase():"ERP"),
      ["PASS","FAIL","HOLD","INFO"].map(k=>k+" "+count(k)).join("   /   "),
      "Prepared "+new Date().toISOString(),"Selected observations only. No release or settlement authorization.",
      "Manual = operator observation. INFO = limited evidence. HOLD = review required.","",
      ...rows.map(e=>{
        const which=e.check==="manual"?(custom?"Case "+(target.cases.indexOf(e.scenario)+1):e.scenario):checkNames[e.check];
        return [e.at+"  /  "+e.run.slice(0,8),e.outcome+" · "+(e.check==="manual"?"Manual · ":"")+which,e.detail,""].join("\n");
      }),"Report reference "+fingerprint].join("\n");
    await audit(env,c,key,"uat.preview.v1",{ids:[...ids]});
    return {report};
  }
  if(input.op!=="run"||!uuid.test(text(input.run)))fail("Start a session");
  const check=text(input.check) as Check;
  const scenario=check==="manual"?text(input.scenario):"";
  const run=text(input.run);
  let result:Result;
  let profile="";
  if(check==="manual"){
    if(!target.cases.includes(scenario)||!["PASS","HOLD","FAIL"].includes(text(input.outcome)))fail("Choose a valid case and outcome");
    const outcome=text(input.outcome) as "PASS"|"FAIL"|"HOLD";
    const detail=text(input.note);
    if(!notes.includes(detail)||outcome==="PASS"&&detail!==notes[0]||outcome==="FAIL"&&detail!==notes[1]||outcome==="HOLD"&&!notes.slice(2).includes(detail))fail("Select a matching observation");
    result={outcome,detail};
  }else{
    if(!target.checks.includes(check)||check==="local"&&mode!=="sandbox")fail("This check is unavailable for the selected mode");

    if(check==="connection"&&input.confirm!==true)fail("Confirm the provider connection check");
    if((check==="connection"&&target.id!=="bkash")||(check==="local"&&input.profile)){
      profile=text(input.profile);
      if(!profile||!(await profiles(env,c)).some(p=>p.id===profile&&p.provider===target.id&&p.mode===mode))fail("Select a saved profile");
    }
    const order=text(input.order);
    if(check==="invoices"&&mode!=="live")fail("Use the Production context for UAT eligibility");
    if(check==="evidence"&&target.id!=="bkash"&&mode!=="sandbox")fail("Sandbox evidence only");
    if(check==="evidence"&&mode==="live"&&!hasPermission(c.staff,"payments.view"))fail("Payment view permission required",403);
    if(check==="evidence"&&!/^[-a-zA-Z0-9_.:/]{1,128}$/.test(order))fail("Enter a merchant invoice number");
    let lease="";
    if(check==="connection"){
      lease=crypto.randomUUID();
      const lock="uat:center:connection:"+key;
      const claim=await env.DB.prepare(`INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))
        ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
        WHERE settings.value='' OR datetime(settings.updated_at)<=datetime('now','-90 seconds')`).bind(lock,lease).run();
      if(!claim.meta.changes)fail("Connection in progress. Check history first.",429);
    }
    try{
      await audit(env,c,key,"uat.start.v1",{run,check});
      if(check==="invoices"){
        const {prepareLiveUat}=await import("./bkash-v2-live-uat.server");
        const ids=text(input.invoices).split(",").map(s=>/^[1-9][0-9]*$/.test(s.trim())?Number(s.trim()):0);
        const match=await prepareLiveUat(env,c.tenant,text(input.customerCode),ids);
        result=match?pass("Three eligible invoices with two equal balances and one larger. No access granted."):
          hold("Verify the exact test code, distinct IDs, balances and pending payments. Nothing approved.");
      }else result=await execute(env,request,c,target,mode,check,profile,order);
    }
    catch(err){if(err instanceof Response)throw err;result=hold("Check did not return usable evidence. Inspect the module before retrying.");}
    finally{
      if(lease)await env.DB.prepare("UPDATE settings SET value='' WHERE key=? AND value=?").bind("uat:center:connection:"+key,lease).run().catch(()=>{});
    }
  }
  const entry:Entry={...result,id:crypto.randomUUID(),at:new Date().toISOString(),target:target.id,mode,run,check,scenario,...(profile?{profile}:{})};
  await audit(env,c,key,reportAction,entry);
  return {entry};
}

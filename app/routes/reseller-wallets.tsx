import {Form,useActionData,useLoaderData} from "react-router";
import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {installationTenant} from "../lib/installation-identity.server";
async function access(env:AuthEnv,request:Request){
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor)throw new Response("Staff required",{status:401});
 if(!["admin","super_admin"].includes(actor.role)||!hasPermission(actor,"payments.settlement.settings")||await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first())throw new Response("Installation settlement administrator required",{status:403});
 return {tenant:await installationTenant(env),actor};
}
type Wallet={id:number;scope:string;enabled:number;mode:string;rate_bps:number;credit_limit_minor:number;balance:number;revision:number};
type Entry={scope:string;ref:string;kind:string;delta_minor:number;gross_minor:number;tenant_minor:number;noted_at:string};
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,{tenant}=await access(env,request);
 const [wallets,entries,pops,resellers]=await Promise.all([
 env.DB.prepare("SELECT w.*,coalesce(sum(e.delta_minor),0) balance FROM reseller_wallets w LEFT JOIN reseller_wallet_entries e ON w.id=e.wallet_id WHERE tenant_id=? GROUP BY w.id ORDER BY scope").bind(tenant).all<Wallet>(),
 env.DB.prepare("SELECT w.scope,e.ref,e.kind,e.delta_minor,e.gross_minor,e.tenant_minor,e.noted_at FROM reseller_wallet_entries e JOIN reseller_wallets w ON w.id=e.wallet_id WHERE w.tenant_id=? AND w.enabled=1 ORDER BY e.id DESC LIMIT 100").bind(tenant).all<Entry>(),
 env.DB.prepare("SELECT 'pop:'||id AS scope,name FROM pops WHERE status='active' ORDER BY name").all<{scope:string;name:string}>(),
 env.DB.prepare("SELECT 'reseller:'||id AS scope,name FROM bw_resellers WHERE status='active' ORDER BY name").all<{scope:string;name:string}>()]);
 return {wallets:wallets.results,entries:entries.results,choices:[...pops.results,...resellers.results]};
}
function amount(v:FormDataEntryValue|null){
 const value=String(v??"").trim();
 if(!/^\d{1,9}(?:\.\d{1,2})?$/.test(value))throw new Response("Invalid amount",{status:400});
 const [units,fraction=""]=value.split(".");return Number(units)*100+Number(fraction.padEnd(2,"0"));
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,{tenant,actor}=await access(env,request);
 if(!isSameOrigin(request)||request.method!=="POST")throw new Response("Invalid request",{status:403});
 const f=await request.formData(),scope=String(f.get("scope")||""),intent=String(f.get("intent")||"save");
 const match=/^(pop|reseller):([1-9]\d*)$/.exec(scope);if(!match)throw new Response("Invalid owner",{status:400});
 const wallet=await env.DB.prepare("SELECT * FROM reseller_wallets WHERE tenant_id=? AND scope=?").bind(tenant,scope).first<Wallet>();
 if(intent==="entry"){
  if(!wallet?.enabled)throw new Response("Wallet unavailable",{status:409});
  const ref=String(f.get("ref")||"").trim(),kind=String(f.get("kind")),sum=amount(f.get("amount"));
  if(!/^[\w./-]{1,72}$/.test(ref)||!["funding","charge"].includes(kind)||sum===0)throw new Response("Invalid transaction",{status:400});
  const delta=kind==="charge"?-sum:sum;
  try{await env.DB.prepare("INSERT OR IGNORE INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,actor_id) SELECT id,?,?,?,? FROM reseller_wallets WHERE id=? AND tenant_id=? AND enabled=1").bind("operator:"+ref,kind,delta,actor.staffId,wallet.id,tenant).run()}catch(e){if(String(e).includes("wallet credit limit"))return {message:"Credit limit exceeded"};throw e}
  const prev=await env.DB.prepare("SELECT delta_minor,kind FROM reseller_wallet_entries WHERE wallet_id=? AND ref=?").bind(wallet.id,"operator:"+ref).first<{delta_minor:number;kind:string}>();
  return {message:prev?.delta_minor===delta&&prev.kind===kind?"Entry recorded":"Transaction reference or wallet state changed"};
 }
 const mode=String(f.get("mode")),rate=amount(f.get("rate")),limit=mode==="postpaid"?amount(f.get("limit")):0,enabled=f.get("enabled")==="on"?1:0,rev=Number(f.get("revision")||0);
 if(!["prepaid","postpaid"].includes(mode)||rate>10000||!Number.isSafeInteger(rev)||rev<0)throw new Response("Invalid wallet terms",{status:400});
 const owner=await env.DB.prepare(match[1]==="pop"?"SELECT id FROM pops WHERE id=? AND status='active'":"SELECT id FROM bw_resellers WHERE id=? AND status='active'").bind(Number(match[2])).first();
 if(!owner&&enabled)throw new Response("Inactive owner",{status:400});
 const save=rev?env.DB.prepare("UPDATE reseller_wallets SET mode=?,rate_bps=?,credit_limit_minor=?,enabled=?,revision=revision+1 WHERE tenant_id=? AND scope=? AND revision=? AND (SELECT coalesce(sum(delta_minor),0) FROM reseller_wallet_entries WHERE wallet_id=reseller_wallets.id)>=?").bind(mode,rate,limit,enabled,tenant,scope,rev,-limit):env.DB.prepare("INSERT OR IGNORE INTO reseller_wallets(tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled) SELECT tenant_id,?,?,?,?,? FROM reseller_wallet_installation WHERE tenant_id=?").bind(scope,mode,rate,limit,enabled,tenant);
 const [,result]=await env.DB.batch([env.DB.prepare("INSERT OR IGNORE INTO reseller_wallet_installation(singleton,tenant_id) VALUES(1,?)").bind(tenant),save]);
 return {message:result.meta.changes?"Wallet terms saved":"Wallet changed or credit limit is below outstanding debt"};
}
import {useState} from "react";
import "../components/expired-portal.css";
const money=(v:number)=>(v/100).toFixed(2);
function Terms({w,choices}:{w?:Wallet;choices:{scope:string;name:string}[]}){
 const [mode,setMode]=useState(w?.mode||"prepaid");
 return <Form method="post" className="expired-grid">{w?<input type="hidden" name="scope" value={w.scope}/>:<label>POP / reseller<select name="scope" required>{choices.map(c=><option key={c.scope} value={c.scope}>{c.name} · {c.scope}</option>)}</select></label>}<input type="hidden" name="revision" value={w?.revision||0}/><label>Billing mode<select name="mode" value={mode} onChange={e=>setMode(e.target.value)}><option>prepaid</option><option>postpaid</option></select></label><label>Commission (%)<input type="number" name="rate" min="0" max="100" step=".01" defaultValue={(w?.rate_bps||0)/100} required/></label>{mode==="postpaid"&&<label>Credit limit (BDT)<input type="number" name="limit" min="0" step=".01" defaultValue={money(w?.credit_limit_minor||0)} required/></label>}<label><input type="checkbox" name="enabled" defaultChecked={!!w?.enabled}/> Enable wallet and commission</label><button>Save terms</button></Form>;
}
export default function Wallets(){
 const {wallets,entries,choices}=useLoaderData<typeof loader>(),result=useActionData<typeof action>();
 return <main className="support-workspace"><h1>POP &amp; reseller wallets</h1>{result&&<p role="status">{result.message}</p>}
 <details><summary>Add wallet</summary><Terms choices={choices.filter(c=>!wallets.some(w=>w.scope===c.scope))}/></details>
 {wallets.map(w=><section className="expired-editor" key={w.id}><h2>{choices.find(c=>c.scope===w.scope)?.name||w.scope}</h2><details><summary>Wallet terms</summary><Terms w={w} choices={choices} key={w.revision}/></details>
 {!!w.enabled&&<><p>Balance · BDT {money(w.balance)}</p><Form method="post" className="expired-grid"><input type="hidden" name="scope" value={w.scope}/><input type="hidden" name="intent" value="entry"/><label>Transaction<select name="kind"><option value="funding">Funding</option><option value="charge">Charge</option></select></label><label>Amount (BDT)<input name="amount" type="number" min=".01" step=".01" required/></label><label>Unique reference<input name="ref" required/></label><button>Record entry</button></Form>
 <table><caption>Recent entries (BDT)</caption><thead><tr>{["Date","Reference","Movement","Wallet","Gross collected","ISP share"].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{entries.filter(e=>e.scope===w.scope).map(e=><tr key={e.ref}><td>{e.noted_at}</td><td>{e.ref}</td><td>{e.kind}</td><td>{money(e.delta_minor)}</td><td>{money(e.gross_minor)}</td><td>{money(e.tenant_minor)}</td></tr>)}</tbody></table></>}</section>)}</main>;
}

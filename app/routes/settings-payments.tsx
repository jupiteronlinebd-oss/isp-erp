import { useUiLanguage } from "../lib/use-ui-language";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {Form,Link,useActionData,useLoaderData} from "react-router";
import {useState} from "react";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {SETTLEMENT_GATEWAYS,SETTLEMENT_GATEWAY_LABELS,type SettlementGateway,type SettlementMode} from "../lib/payment-settlement.constants";

const labels=SETTLEMENT_GATEWAY_LABELS;
const PAYBILL_PROVIDERS=["BKASH_PAYBILL","SSL_COMMERZ_PAYBILL","NAGAD_PAYBILL","ROCKET_PAYBILL","FOSTER_PAYMENT_PAYBILL","WALLETMIX_PAYBILL","BKASH_VFCP","SHURJOPAY_WEBHOOK","OTT_HUB"] as const;
const PROVIDERS=[...SETTLEMENT_GATEWAYS,...PAYBILL_PROVIDERS];
const response=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return response({success:false,error:"Staff login required"},401);
 if(!hasPermission(s,"payments.settlement.view")&&!hasPermission(s,"payments.settlement.settings"))
  return response({success:false,error:"Settlement settings permission required"},403);
 const modes=(await env.DB.prepare(
  "SELECT gateway,settlement_mode,updated_at FROM payment_gateway_settlement_modes ORDER BY gateway"
 ).all<{gateway:string;settlement_mode:string;updated_at:string}>()).results||[];
 const [branches,pops,scopes]=await Promise.all([env.DB.prepare("SELECT id,name,branch_code FROM branches WHERE status='active' ORDER BY name").all<{id:number;name:string;branch_code:string}>(),env.DB.prepare("SELECT id,name,branch_id FROM pops WHERE status='active' AND branch_id IS NOT NULL ORDER BY name").all<{id:number;name:string;branch_id:number}>(),env.DB.prepare("SELECT provider,branch_id,pop_id,portal,enabled FROM payment_gateway_scopes ORDER BY branch_id,pop_id").all<{provider:string;branch_id:number;pop_id:number|null;portal:string;enabled:number}>()]);
 return response({success:true,modes,branches:branches.results||[],pops:pops.results||[],scopes:scopes.results||[],
  canEdit:hasPermission(s,"payments.settlement.settings")&&(s.role==="admin"||s.role==="super_admin"),
  note:"Auto applies only after server-to-server merchant verification; it never trusts a redirect or customer-entered TrxID."});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return response({success:false,error:"POST required"},405);
 if(!isSameOrigin(request))return response({success:false,error:"Same origin required"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return response({success:false,error:"Login required"},401);
 if(!hasPermission(s,"payments.settlement.settings")||!["admin","super_admin"].includes(s.role))
  return response({success:false,error:"Admin settlement settings permission required"},403);
 const form=await request.formData();
 const intent=String(form.get("intent")||"settlement");
 if(intent==="scope"){
  const provider=String(form.get("provider")||"");const branch=Number(form.get("branch_id"));const rawPop=String(form.get("pop_id")||"");const pop=rawPop?Number(rawPop):null;
  const portal=String(form.get("portal")||"");const enabled=String(form.get("enabled"))==="1"?1:0;
  if(!PROVIDERS.includes(provider as SettlementGateway)||!Number.isSafeInteger(branch)||branch<=0||(pop!==null&&(!Number.isSafeInteger(pop)||pop<=0))||!["customer","pop","reseller","admin"].includes(portal))return response({success:false,error:"Invalid provider or Branch/POP selection"},400);
  if(!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return response({success:false,error:"Active Branch required"},400);
  if(pop!==null&&!await env.DB.prepare("SELECT id FROM pops WHERE id=? AND branch_id=? AND status='active'").bind(pop,branch).first())return response({success:false,error:"POP does not belong to selected Branch"},400);
  const existing=await env.DB.prepare("SELECT id,enabled FROM payment_gateway_scopes WHERE provider=? AND branch_id=? AND pop_id IS ? AND portal=?").bind(provider,branch,pop,portal).first<{id:number;enabled:number}>();
  if(existing?.enabled===enabled)return response({success:true,message:"No change"});
  const statement=existing?env.DB.prepare("UPDATE payment_gateway_scopes SET enabled=?,updated_by=?,updated_at=datetime('now') WHERE id=?").bind(enabled,s.staffId,existing.id):env.DB.prepare("INSERT INTO payment_gateway_scopes(provider,branch_id,pop_id,portal,enabled,updated_by) VALUES(?,?,?,?,?,?)").bind(provider,branch,pop,portal,enabled,s.staffId);
  await env.DB.batch([statement,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(? ,'payments.gateway.scope_changed','payments','gateway_scope',?,?,?)").bind(s.staffId,provider,JSON.stringify(existing||{}),JSON.stringify({provider,branch_id:branch,pop_id:pop,portal,enabled}))]);
  return response({success:true,message:"Branch/POP gateway visibility preference saved (not live payment activation)"});
 }
 const gateway=String(form.get("gateway")||"") as SettlementGateway;
 const mode=String(form.get("settlement_mode")||"") as SettlementMode;
 if(!SETTLEMENT_GATEWAYS.includes(gateway)||!["auto","manual"].includes(mode))
  return response({success:false,error:"Invalid gateway/mode"},400);
 const old=await env.DB.prepare("SELECT settlement_mode FROM payment_gateway_settlement_modes WHERE gateway=?")
  .bind(gateway).first<{settlement_mode:string}>();
 if(old?.settlement_mode===mode)return response({success:true,message:"No change"});
 await env.DB.batch([
  env.DB.prepare("INSERT INTO payment_gateway_settlement_modes(gateway,settlement_mode,updated_by) VALUES(?,?,?) "+
    "ON CONFLICT(gateway) DO UPDATE SET settlement_mode=excluded.settlement_mode,updated_by=excluded.updated_by,updated_at=datetime('now')")
   .bind(gateway,mode,s.staffId),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'payments.settlement.mode_changed','payments','gateway',?,?,?)")
   .bind(s.staffId,gateway,JSON.stringify({mode:old?.settlement_mode||"manual"}),JSON.stringify({mode}))
 ]);
 return response({success:true,message:labels[gateway]+" set to "+(mode==="auto"?"Auto Settlement":"Manual Settlement")});
}
export default function PaymentSettings(){
  const { t } = useUiLanguage();
 const [activeTab,setActiveTab]=useState<"gateways"|"paybill"|"webhooks">("gateways");
 const [selectedPaybill,setSelectedPaybill]=useState("NAGAD_PAYBILL");
 const paybillProviders=PAYBILL_PROVIDERS;
 const [scopeBranch,setScopeBranch]=useState("");
 const data=useLoaderData<typeof loader>() as {success:boolean;branches:Array<{id:number;name:string;branch_code:string}>;pops:Array<{id:number;name:string;branch_id:number}>;scopes:Array<{provider:string;branch_id:number;pop_id:number|null;portal:string;enabled:number}>;modes:Array<{gateway:string;settlement_mode:string;updated_at:string}>;canEdit:boolean;error?:string;note:string};
 const actionData=useActionData<typeof action>() as {success?:boolean;message?:string;error?:string}|undefined;
 if(!data.success)return <p role="alert">{data.error}</p>;
 return <main style={{maxWidth:1050,margin:"0 auto",color:"#192a3d"}}>
  <header style={{marginBottom:18}}>
   <p style={{fontSize:12,color:"#64748b"}}>{t("Settings / Payment Gateways")}</p>
   <h1 style={{fontSize:25,margin:"6px 0"}}>{t("Payment Gateways")}</h1>
   <p style={{fontSize:13,color:"#64748b"}}>{data.note}</p>
   <Link to="/billing/payment-settlements" style={{color:"#0c7666",fontWeight:700}}>{t("View Payment Settlements")}</Link>
  </header>
  {actionData?.message&&<p role="status" style={{color:"#166534"}}>{actionData.message}</p>}
  {actionData?.error&&<p role="alert" style={{color:"#b42318"}}>{actionData.error}</p>}
  <nav aria-label="Payment gateway settings" style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:16}}>{([{id:"gateways",label:"Gateway Settings"},{id:"paybill",label:"PayBill"},{id:"webhooks",label:"Webhook & API"}] as const).map(tab=><button key={tab.id} type="button" onClick={()=>setActiveTab(tab.id)} aria-pressed={activeTab===tab.id} style={{border:"1px solid #cbd5e1",borderRadius:8,padding:"10px 14px",background:activeTab===tab.id?"#1e3a5f":"#fff",color:activeTab===tab.id?"#fff":"#1e293b",fontWeight:700}}>{tab.label}</button>)}</nav>
  {activeTab==="paybill"&&<section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><h2 style={{marginTop:0}}>PayBill Provider Settings</h2><label htmlFor="paybill-provider" style={{display:"block",fontWeight:700,marginBottom:8}}>Select PayBill Provider</label><select id="paybill-provider" value={selectedPaybill} onChange={e=>setSelectedPaybill(e.target.value)} style={{width:"100%",maxWidth:480,padding:12,border:"1px solid #cbd5e1",borderRadius:8}}>{paybillProviders.map(provider=><option key={provider} value={provider}>{provider}</option>)}</select><h3>{selectedPaybill}</h3><p>Merchant configuration, customer-code matching, POP/customer portal availability and provider verification will be configurable here after official merchant onboarding and secure server-side adapter validation.</p><p role="status" style={{color:"#92400e"}}>Not connected: no live credentials are read or written here. Existing PayBill/webhook flows remain unchanged.</p></section>}
  {activeTab==="webhooks"&&<section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><h2 style={{marginTop:0}}>Webhook & REST API</h2><p>Existing webhook URLs and secrets are preserved. New provider endpoints, signatures, callback verification and sandbox/live credentials must be verified with official merchant documentation before activation.</p><p style={{color:"#92400e"}}>Live gateway configuration is locked until provider verification is complete.</p></section>}
  {activeTab==="gateways"&&<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(280px,1fr))",gap:12}}>
   {SETTLEMENT_GATEWAYS.map(gateway=>{
    const row=data.modes.find(x=>x.gateway===gateway);
    return <section key={gateway} style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:17}}>
     <h2 style={{fontSize:17,margin:"0 0 12px"}}>{labels[gateway]}</h2>
     <Form method="post" style={{display:"grid",gap:9}}>
      <input type="hidden" name="gateway" value={gateway}/>
      <label style={{fontSize:12,fontWeight:700}}>{t("Settlement Mode")}
       <select name="settlement_mode" key={row?.settlement_mode||"manual"} defaultValue={row?.settlement_mode==="auto"?"auto":"manual"}
        disabled={!data.canEdit} style={{display:"block",width:"100%",padding:10,marginTop:5,border:"1px solid #cbd5e1",borderRadius:8}}>
        <option value="manual">{t("Manual Settlement")}</option><option value="auto">{t("Auto Settlement")}</option>
       </select>
      </label>
      <button type="submit" disabled={!data.canEdit} style={{background:"#1e3a5f",color:"#fff",padding:10,border:0,borderRadius:8,opacity:data.canEdit?1:.4}}>{t("Save Mode")}</button>
     </Form>
     <small style={{color:"#64748b"}}>{t("Default: Manual. No existing webhook URL or merchant secret is modified.")}</small>
    </section>;
   })}
  </div>}
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,marginTop:16}}><h2>Branch / POP Gateway Selection</h2><p style={{fontSize:13,color:"#64748b"}}>Configure provider visibility by Branch, POP and portal. This does not enable payment processing or change merchant credentials.</p><Form method="post" style={{display:"grid",gap:10,maxWidth:560}}><input type="hidden" name="intent" value="scope"/><label>Provider<select name="provider" required style={{display:"block",width:"100%",padding:10}}>{PROVIDERS.map(p=><option key={p} value={p}>{p}</option>)}</select></label><label>Branch<select name="branch_id" required value={scopeBranch} onChange={e=>setScopeBranch(e.target.value)} style={{display:"block",width:"100%",padding:10}}><option value="">Select Branch</option>{data.branches.map(b=><option key={b.id} value={b.id}>{b.branch_code} — {b.name}</option>)}</select></label><label>POP<select name="pop_id" style={{display:"block",width:"100%",padding:10}} key={scopeBranch}><option value="">Whole Branch (all POPs)</option>{data.pops.filter(p=>String(p.branch_id)===scopeBranch).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>Portal<select name="portal" style={{display:"block",width:"100%",padding:10}}><option value="customer">Customer Portal</option><option value="pop">POP Portal</option><option value="reseller">Reseller Portal</option><option value="admin">Admin Portal</option></select></label><label>Visibility<select name="enabled" style={{display:"block",width:"100%",padding:10}}><option value="0">Disabled</option><option value="1">Enabled (visibility preference only)</option></select></label><button type="submit" disabled={!data.canEdit||!scopeBranch} style={{padding:12,background:"#1e3a5f",color:"#fff",border:0,borderRadius:8,opacity:data.canEdit?1:.5}}>Save Branch / POP Selection</button></Form><h3>Saved Selections</h3><div style={{overflowX:"auto"}}><table style={{width:"100%",fontSize:12}}><thead><tr>{["Provider","Branch","POP","Portal","Visibility"].map(x=><th key={x} style={{textAlign:"left",padding:7}}>{x}</th>)}</tr></thead><tbody>{data.scopes.map((x,i)=><tr key={i}><td>{x.provider}</td><td>{data.branches.find(b=>b.id===x.branch_id)?.name||x.branch_id}</td><td>{data.pops.find(p=>p.id===x.pop_id)?.name||"Whole Branch"}</td><td>{x.portal}</td><td>{x.enabled?"Enabled":"Disabled"}</td></tr>)}</tbody></table></div></section>
  <p style={{fontSize:12,color:"#854d0e",marginTop:15}}>Security: Setting Auto does not enable a gateway. bKash/Nagad/Rocket/SSLCommerz need a verified merchant callback adapter before a payment may be auto-settled. Manual cash receipts still require independent approval; no automatic PPPoE ON command is issued.</p>
 </main>;
}

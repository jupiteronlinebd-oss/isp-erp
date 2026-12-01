import {Form,useLoaderData,useActionData} from "react-router";
import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {useState} from "react";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {readMobileProfile,normalizeMobile,mobileMenus,type MobileProfile} from "../lib/mobile-presentation.server";
async function editor(env:AuthEnv,request:Request){
 const user=await getStaffSession(env,request,false,{throwOnError:true});
 if(!user||!["admin","super_admin"].includes(user.role)||!hasPermission(user,"ui.brand.assets")||await env.DB.prepare("SELECT staff_id FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT staff_id FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(user.staffId,user.staffId).first())throw new Response("Installation branding administrator required",{status:user?403:401});return user;
}
export async function loader({context,request}:LoaderFunctionArgs){
 await editor(context.cloudflare.env,request);
 const {profile,revision}=await readMobileProfile(context.cloudflare.env);return {profile,revision,menus:mobileMenus};
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env,actor=await editor(env,request);
 if(!isSameOrigin(request)||request.method!=="POST")throw new Response("Invalid request",{status:403});
 const f=await request.formData(),raw=String(f.get("profile")||"");if(raw.length>16000)throw new Response("Profile too large",{status:413});
 let decoded;try{decoded=JSON.parse(raw)}catch{throw new Response("Invalid form",{status:400})}
 const p=normalizeMobile(decoded),{tenant}=await readMobileProfile(env),revision=String(f.get("revision")||"");
 for(const [key,purpose] of [["logo","logo"],["splash","banner"]] as const){
  if(p[key].startsWith("/ui-assets/")&&!await env.DB.prepare("SELECT 1 FROM erp_ui_assets WHERE asset_id=? AND purpose=?").bind(p[key].slice("/ui-assets/".length),purpose).first())throw new Response("Unknown branding asset",{status:400});
 }
 const json=JSON.stringify(p),setting="mobile.presentation."+tenant;
 const change=revision?env.DB.prepare("UPDATE settings SET value=? WHERE key=? AND value=?").bind(json,setting,revision):env.DB.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(setting,json);
 const [write]=await env.DB.batch([change,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'mobile.presentation.publish','settings','tenant',?,? WHERE changes()=1").bind(actor.staffId,tenant,json)]);
 return {message:write.meta.changes?"Mobile settings published":"Settings changed. Reload before publishing."};
}
const labels={name:"Application name",logo:"Logo URL",splash:"Splash image URL",primary:"Primary color",secondary:"Secondary color",minimum:"Minimum supported version",release:"Release version",android:"Android update link",ios:"iOS update link (optional for Android-only releases)"};
function Editor({data}:{data:ReturnType<typeof useLoaderData<typeof loader>>}){
 const [p,set]=useState<MobileProfile>(data.profile),[error,setError]=useState(""),[pending,setPending]=useState(false);const result=useActionData<typeof action>();
 async function upload(key:"logo"|"splash",file?:File){
  if(!file)return;setPending(true);setError("");try{const f=new FormData();f.set("file",file);f.set("purpose",key==="logo"?"logo":"banner");const r=await fetch("/api/ui-settings/assets",{method:"POST",body:f});if(!r.ok)throw Error("Upload failed");const data=await r.json() as {asset:string};set(v=>({...v,[key]:"/ui-assets/"+data.asset}))}catch(e){setError(String(e))}finally{setPending(false)}
 }
 return <Form method="post" className="expired-editor"><input type="hidden" name="profile" value={JSON.stringify(p)}/><input type="hidden" name="revision" value={data.revision}/><fieldset><legend>Android and iOS branding</legend><p>Published menus and colors refresh when the app opens or returns to the foreground. To update the installed icon and system splash, publish a release version, logo and splash PNG, then prepare and sign a tenant build.</p><div className="expired-grid">{(Object.keys(labels) as (keyof typeof labels)[]).map(key=><label key={key}>{labels[key]}<input value={p[key]} onChange={e=>set({...p,[key]:e.target.value})}/>{(key==="logo"||key==="splash")&&<input aria-label={"Upload "+key} accept="image/png,image/jpeg,image/webp" type="file" onChange={e=>void upload(key,e.target.files?.[0])}/>}</label>)}</div></fieldset>
 <fieldset><legend>Visible mobile menus</legend>{data.menus.map(m=><label key={m.key}><input type="checkbox" checked={!p.hidden.includes(m.key)} onChange={e=>set({...p,hidden:e.target.checked?p.hidden.filter(k=>k!==m.key):[...p.hidden,m.key]})}/>{m.label}</label>)}</fieldset>
 <section className="expired-card" style={{borderColor:/^#[a-f0-9]{6}$/i.test(p.primary)?p.primary:undefined,color:/^#[a-f0-9]{6}$/i.test(p.secondary)?p.secondary:undefined}}><h2>Preview</h2>{p.logo&&/^(https:\/\/|\/ui-assets\/)/.test(p.logo)&&<img src={p.logo} width="64" alt=""/>}<strong>{p.name}</strong>{data.menus.filter(m=>!p.hidden.includes(m.key)).map(m=><span key={m.key}>{m.label}</span>)}</section>
 {error&&<p role="alert">{error}</p>}<button disabled={pending}>Publish mobile settings</button>{result&&<p role="status">{result.message}</p>}</Form>;
}
import "../components/expired-portal.css";
export default function MobileSettings(){const data=useLoaderData<typeof loader>();return <main className="support-workspace"><h1>Mobile app settings</h1><Editor data={data} key={data.revision}/></main>}

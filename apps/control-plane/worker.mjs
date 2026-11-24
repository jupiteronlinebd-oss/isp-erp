// Standalone control-plane Worker. Never bind the ERP DB/CACHE or deploy via the ERP workflow.
const SLUG=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const EMAIL=/^[^\s@]+@[^\s@]+$/;
const HEADERS={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"};
const reply=(body,status=200,headers={})=>new Response(body,{status,headers:{...HEADERS,"Content-Type":"text/plain; charset=utf-8",...headers}});
const json=(body,status=200)=>reply(JSON.stringify(body),status,{"Content-Type":"application/json; charset=utf-8"});
function hostname(value){
 if(typeof value!=="string"||value.length>253||!value.includes(".")||!/[a-z]/.test(value.split(".").at(-1))||!value.split(".").every(s=>SLUG.test(s)))return false;
 try{return new URL("https://"+value).hostname===value}catch{return false}
}
function controlOrigin(value){
 try{const url=new URL(value);return url.protocol==="https:"&&url.origin===value&&!url.port&&hostname(url.hostname)?url.origin:null}catch{return null}
}
async function masterIdentity(env,ctx){
 // Trust the platform-injected Access context only, never HTTP identity headers
 // or tenant staff/session cookies. Require the exact dedicated Access audience.
 const aud=env.MASTER_ACCESS_AUD;
 const access=ctx?.access;
 if(typeof aud!=="string"||!aud||!access||!(access.aud===aud||(Array.isArray(access.aud)&&access.aud.includes(aud))))return null;
 const allowed=typeof env.MASTER_EMAIL_ALLOWLIST==="string"?env.MASTER_EMAIL_ALLOWLIST.split(",").map(s=>s.trim().toLowerCase()).filter(s=>EMAIL.test(s)&&s.length<=200):[];
 if(!allowed.length||typeof access.getIdentity!=="function")return null;
 try{
  const identity=await access.getIdentity(),email=typeof identity?.email==="string"?identity.email.trim().toLowerCase():"";
  return allowed.includes(email)?email:null;
 }catch{return null}
}
const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
async function listTenants(db,after){
 const data=await db.prepare("SELECT t.tenant_id,t.display_name,t.state,t.created_at,l.term,l.starts_at_ms,l.expires_at_ms,(SELECT count(*) FROM saas_domains d WHERE d.tenant_id=t.tenant_id AND d.verified_at_ms IS NOT NULL) verified_domains,(SELECT count(*) FROM saas_domains d WHERE d.tenant_id=t.tenant_id) domains,(SELECT count(*) FROM saas_module_grants g WHERE g.tenant_id=t.tenant_id AND g.enabled=1) enabled_modules FROM saas_tenants t LEFT JOIN saas_licenses l ON l.tenant_id=t.tenant_id WHERE t.tenant_id>? ORDER BY t.tenant_id LIMIT 101").bind(after).all();
 if(!Array.isArray(data?.results))throw Error("Registry query failed");
 return {tenants:data.results.slice(0,100),next:data.results.length>100?data.results[99].tenant_id:null};
}
function page(result){
 const rows=result.tenants.map(t=>"<tr><td>"+esc(t.tenant_id)+"</td><td>"+esc(t.display_name)+"</td><td>"+esc(t.state)+"</td><td>"+esc(t.term||"Not assigned")+"</td><td>"+esc(t.expires_at_ms===null&&t.term==="lifetime"?"Lifetime":Number.isSafeInteger(t.expires_at_ms)&&t.expires_at_ms<=8640000000000000?new Date(t.expires_at_ms).toISOString().slice(0,10):"—")+"</td><td>"+esc(t.verified_domains)+" / "+esc(t.domains)+"</td><td>"+esc(t.enabled_modules)+"</td></tr>").join("");
 const next=result.next?'<a href="/?after='+encodeURIComponent(result.next)+'">Next page</a>':"";
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ISP Platform · Master Admin</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}body{margin:0}header{background:#153660;color:white;padding:20px}main{max-width:1100px;margin:auto;padding:20px}section{border:1px solid #8791a2;border-radius:12px;padding:16px;margin-bottom:20px}form{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;align-items:end}label{display:grid;gap:6px}input,button{font:inherit;padding:10px;border:1px solid #8791a2;border-radius:6px;background:Canvas;color:CanvasText}button{background:#2357a1;color:white}table{border-collapse:collapse;width:100%;text-align:left}th,td{padding:9px;border-bottom:1px solid #8791a2;white-space:nowrap}.table{overflow:auto}small{display:block;margin-top:8px}a{display:inline-block;padding:8px}h1,h2{margin:0 0 10px}</style></head><body><header><h1>ISP Platform · Master Admin</h1>Isolated tenant registry</header><main><section><h2>New ISP — pending setup</h2><form method="post" action="/tenants"><label>ISP ID<input name="tenant_id" required maxlength="63" pattern="[a-z0-9]+(?:-[a-z0-9]+)*"></label><label>Company name<input name="display_name" required maxlength="120"></label><label>ERP domain (unverified)<input name="hostname" required maxlength="253" placeholder="erp.example.com"></label><button type="submit">Create pending ISP</button></form><small>Does not allocate resources, enable modules or activate service. Domain and storage ownership require independent verification.</small></section><section><h2>ISP registry</h2><div class="table"><table><thead><tr><th>ISP ID</th><th>Company</th><th>State</th><th>License</th><th>Expiry (UTC)</th><th>Verified domains</th><th>Enabled modules</th></tr></thead><tbody>'+ (rows||'<tr><td colspan="7">No registered ISPs.</td></tr>')+'</tbody></table></div>'+next+'</section></main></body></html>';
}
async function readSmallForm(request){
 const contentType=(request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase();
 if(contentType!=="application/x-www-form-urlencoded"||!request.body)throw Error("Form required");
 const reader=request.body.getReader();let total=0;const chunks=[];
 try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>4096){await reader.cancel();throw Error("Form too large")}chunks.push(value)}}finally{reader.releaseLock()}
 const data=new Uint8Array(total);let offset=0;for(const c of chunks){data.set(c,offset);offset+=c.byteLength}
 const form=new URLSearchParams(new TextDecoder("utf-8",{fatal:true}).decode(data));
 const fields=["tenant_id","display_name","hostname"];
 if([...form.keys()].length!==fields.length||fields.some(k=>form.getAll(k).length!==1))throw Error("Invalid fields");
 const tenantId=form.get("tenant_id"),name=form.get("display_name")?.trim(),host=form.get("hostname");
 if(!SLUG.test(tenantId)||!name||name.length>120||/[\u0000-\u001f\u007f]/.test(name)||!hostname(host))throw Error("Invalid values");
 return {tenantId,name,host};
}
export default {
 async fetch(request,env,ctx){
  const origin=controlOrigin(env.MASTER_ORIGIN);
  if(!origin||new URL(request.url).origin!==origin)return reply("Forbidden",403);
  const actor=await masterIdentity(env,ctx);
  if(!actor)return reply("Forbidden",403);
  const db=env.CONTROL_DB;
  if(!db||typeof db.prepare!=="function")return reply("Registry unavailable",503);
  const url=new URL(request.url);
  if(request.method==="GET"&&(url.pathname==="/"||url.pathname==="/api/tenants")){
   const after=url.searchParams.get("after")||"";
   if(url.searchParams.getAll("after").length>1||(after&&!SLUG.test(after)))return reply("Invalid page cursor",400);
   try{const result=await listTenants(db,after);return url.pathname==="/api/tenants"?json(result):reply(page(result),200,{"Content-Type":"text/html; charset=utf-8"})}catch{return reply("Registry unavailable",503)}
  }
  if(url.pathname==="/tenants"&&request.method==="POST"){
   if(request.headers.get("Origin")!==origin)return reply("Forbidden",403);
   let fields;try{fields=await readSmallForm(request)}catch{return reply("Invalid tenant setup form",400)}
   const {tenantId,name,host}=fields;
   if(host===new URL(origin).hostname)return reply("Control-plane hostname reserved",409);
   // Registry only: no provider credentials, resource allocation, active license,
   // entitlements, customer data or application routing are affected.
   try{
    await db.batch([
     db.prepare("INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES(?,?,'pending')").bind(tenantId,name),
     db.prepare("INSERT INTO saas_domains(hostname,tenant_id,verified_at_ms) VALUES(?,?,NULL)").bind(host,tenantId),
     db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES(?,?,'tenant.create_pending',?)").bind("access-email:"+actor,tenantId,crypto.randomUUID())
    ]);
    return reply("Pending ISP created",303,{Location:"/"});
   }catch{
    try{const collision=await db.prepare("SELECT 1 AS conflict FROM saas_tenants WHERE tenant_id=? UNION ALL SELECT 1 FROM saas_domains WHERE hostname=? LIMIT 1").bind(tenantId,host).first();if(collision)return reply("ISP ID or hostname already registered",409)}catch{}
    return reply("Registry write unavailable; no activation performed",503);
   }
  }
  if(["/","/api/tenants","/tenants"].includes(url.pathname))return reply("Method not allowed",405);
  return reply("Not found",404);
 }
};

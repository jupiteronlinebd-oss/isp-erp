import {summarizeConfiguredModules,readPendingRegistryConfiguration,pendingActivationReadiness} from "./entitlements.mjs";
import {readReleaseCatalogState,refreshReleaseCatalog,releaseCatalogPage,readReleasePolicy,saveReleasePolicy,readFeaturePreview,saveFeaturePreviewReview,featurePreviewPage,readStageProviderStatus,readReleaseAttemptHistory} from "./releases.mjs";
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
 const rows=result.tenants.map(t=>"<tr><td>"+esc(t.tenant_id)+"</td><td>"+esc(t.display_name)+"</td><td>"+esc(t.state)+"</td><td>"+esc(t.term||"Not assigned")+"</td><td>"+esc(t.expires_at_ms===null&&t.term==="lifetime"?"Lifetime":Number.isSafeInteger(t.expires_at_ms)&&t.expires_at_ms<=8640000000000000?new Date(t.expires_at_ms).toISOString().slice(0,10):"—")+"</td><td>"+esc(t.verified_domains)+" / "+esc(t.domains)+"</td><td>"+esc(t.enabled_modules)+"</td><td>"+(t.state==="pending"?'<a href="/tenants/configure?tenant_id='+encodeURIComponent(t.tenant_id)+'">Configure</a>':"—")+"</td></tr>").join("");
 const next=result.next?'<a href="/?after='+encodeURIComponent(result.next)+'">Next page</a>':"";
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ISP Platform · Master Admin</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}body{margin:0}header{background:#153660;color:white;padding:20px}main{max-width:1100px;margin:auto;padding:20px}section{border:1px solid #8791a2;border-radius:12px;padding:16px;margin-bottom:20px}form{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;align-items:end}label{display:grid;gap:6px}input,button{font:inherit;padding:10px;border:1px solid #8791a2;border-radius:6px;background:Canvas;color:CanvasText}button{background:#2357a1;color:white}table{border-collapse:collapse;width:100%;text-align:left}th,td{padding:9px;border-bottom:1px solid #8791a2;white-space:nowrap}.table{overflow:auto}small{display:block;margin-top:8px}a{display:inline-block;padding:8px}h1,h2{margin:0 0 10px}</style></head><body><header><h1>ISP Platform · Master Admin</h1>Isolated tenant registry</header><main><a href="/system-update">System Update &amp; Recovery</a><a href="/demos">Demo setup</a><section><h2>New ISP — pending setup</h2><form method="post" action="/tenants"><label>ISP ID<input name="tenant_id" required maxlength="63" pattern="[a-z0-9]+(?:-[a-z0-9]+)*"></label><label>Company name<input name="display_name" required maxlength="120"></label><label>ERP domain (unverified)<input name="hostname" required maxlength="253" placeholder="erp.example.com"></label><button type="submit">Create pending ISP</button></form><small>Does not allocate resources, enable modules or activate service. Domain and storage ownership require independent verification.</small></section><section><h2>ISP registry</h2><div class="table"><table><thead><tr><th>ISP ID</th><th>Company</th><th>State</th><th>License</th><th>Expiry (UTC)</th><th>Verified domains</th><th>Enabled modules</th><th>Setup</th></tr></thead><tbody>'+ (rows||'<tr><td colspan="8">No registered ISPs.</td></tr>')+'</tbody></table></div>'+next+'</section></main></body></html>';
}
async function readBoundedForm(request,maxBytes=4096){
 const contentType=(request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase();
 if(contentType!=="application/x-www-form-urlencoded"||!request.body)throw Error("Form required");
 const reader=request.body.getReader();let total=0;const chunks=[];
 try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>maxBytes){await reader.cancel();throw Error("Form too large")}chunks.push(value)}}finally{reader.releaseLock()}
 const data=new Uint8Array(total);let offset=0;for(const c of chunks){data.set(c,offset);offset+=c.byteLength}
 return new URLSearchParams(new TextDecoder("utf-8",{fatal:true}).decode(data));
}
async function readSmallForm(request){
 const form=await readBoundedForm(request);
 const fields=["tenant_id","display_name","hostname"];
 if([...form.keys()].length!==fields.length||fields.some(k=>form.getAll(k).length!==1))throw Error("Invalid fields");
 const tenantId=form.get("tenant_id"),name=form.get("display_name")?.trim(),host=form.get("hostname");
 if(!SLUG.test(tenantId)||!name||name.length>120||/[\u0000-\u001f\u007f]/.test(name)||!hostname(host))throw Error("Invalid values");
 return {tenantId,name,host};
}

const TERMS=["trial","monthly","yearly","lifetime","custom"];
const LIMIT_KEYS=["clients","staff","routers","olts","switches"];
const dateMs=value=>{
 if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
 const ms=Date.parse(value+"T00:00:00.000Z");
 return Number.isSafeInteger(ms)&&ms>=0&&new Date(ms).toISOString().slice(0,10)===value?ms:null;
};
const isoDate=ms=>Number.isSafeInteger(ms)&&ms>=0&&ms<=253402214400000?new Date(ms).toISOString().slice(0,10):"";
async function pendingConfig(db,id){return readPendingRegistryConfiguration(db,id)}
function configPage(c){
 const summary=summarizeConfiguredModules(c);
 const readiness=pendingActivationReadiness(c).map(r=>'<li>'+esc(r.label)+': <strong>'+(r.ok?'Ready':'Pending')+'</strong></li>').join('');
 const license=c.license, options=TERMS.map(t=>'<option value="'+t+'"'+((license?.term||"trial")===t?" selected":"")+'>'+t+'</option>').join("");
 const modules=c.keys.map(k=>'<label>'+esc(k.replaceAll("_"," "))+'<select name="module.'+esc(k)+'"><option value="0"'+(c.grants[k]===1?"":" selected")+'>OFF</option><option value="1"'+(c.grants[k]===1?" selected":"")+'>ON</option></select></label>').join("");
 const limits=LIMIT_KEYS.map(k=>'<label>'+esc(k)+' limit<input name="limit.'+k+'" maxlength="16" required value="'+esc(c.limits[k]===null?"unlimited":c.limits[k]??0)+'"></label>').join("");
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pending ISP settings</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}body{margin:0}main{max-width:1100px;margin:auto;padding:20px}h1{font-size:24px}section{border:1px solid #8791a2;border-radius:12px;padding:16px;margin:14px 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}label{display:grid;gap:6px}input,select,button{font:inherit;padding:10px;border:1px solid #8791a2;border-radius:6px;background:Canvas;color:CanvasText}button{background:#2357a1;color:white}a{display:inline-block;padding:8px}</style></head><body><main><a href="/">Back to ISP registry</a><h1>Pending settings · '+esc(c.tenant.display_name)+'</h1><p>ISP ID: '+esc(c.tenant.tenant_id)+' · Revision '+esc(c.revision)+'</p><p>Draft configuration only. Saving does not activate service, assign resources, change customer data, or initiate payments.</p><p>Configured modules: '+esc(summary.configured)+' / '+esc(summary.total)+' · Eligible under license/state policy: '+esc(summary.eligible)+' (not live service enforcement)</p><section><h2>Activation prerequisites</h2><ul>'+readiness+'</ul><p>Registry readiness is not live verification. Activation remains unavailable.</p></section><form method="post" action="/tenants/configure"><input type="hidden" name="tenant_id" value="'+esc(c.tenant.tenant_id)+'"><input type="hidden" name="revision" value="'+esc(c.revision)+'"><section><h2>License</h2><div class="grid"><label>Term<select name="term">'+options+'</select></label><label>Starts (UTC)<input type="date" name="starts" required value="'+isoDate(license?.starts_at_ms??Date.now())+'"></label><label>Expiry (exclusive UTC)<input type="date" name="expires" value="'+isoDate(license?.expires_at_ms)+'"></label></div><p>Lifetime requires a blank expiry. Other terms require an expiry after the start date. Dates are explicit; no automatic renewal.</p></section><section><h2>Module access</h2><div class="grid">'+modules+'</div></section><section><h2>Usage limits</h2><p>Enter a whole number (0 disables new usage) or unlimited.</p><div class="grid">'+limits+'</div></section><button type="submit">Save pending configuration</button></form></main></body></html>';
}
function validatePendingForm(form,c){
 const fields=["tenant_id","revision","term","starts","expires",...c.keys.map(k=>"module."+k),...LIMIT_KEYS.map(k=>"limit."+k)];
 if([...form.keys()].length!==fields.length||fields.some(k=>form.getAll(k).length!==1))return null;
 const rawRevision=form.get("revision"),revision=Number(rawRevision),term=form.get("term"),starts=dateMs(form.get("starts")),rawExpiry=form.get("expires"),expires=rawExpiry===""?null:dateMs(rawExpiry);
 if(!/^(0|[1-9]\d{0,15})$/.test(rawRevision)||!Number.isSafeInteger(revision)||revision>=Number.MAX_SAFE_INTEGER||
  !TERMS.includes(term)||starts===null||(term==="lifetime"?rawExpiry!=="":expires===null||expires<=starts))return null;
 const grants={},limits={};
 for(const k of c.keys){const v=form.get("module."+k);if(v!=="0"&&v!=="1")return null;grants[k]=Number(v)}
 for(const k of LIMIT_KEYS){const v=form.get("limit."+k);if(v==="unlimited"){limits[k]=null;continue}if(!/^(0|[1-9]\d{0,15})$/.test(v)||!Number.isSafeInteger(Number(v)))return null;limits[k]=Number(v)}
 return {revision,term,starts,expires,grants,limits};
}
async function savePendingConfig(db,id,actor,c){
 // The first statement deliberately violates NOT NULL if pending state/revision
 // has changed, aborting the entire transactional D1 batch before any writes.
 const statements=[
  db.prepare("INSERT INTO saas_pending_config_revisions(tenant_id,revision,actor_subject,snapshot_json) VALUES((SELECT tenant_id FROM saas_tenants WHERE tenant_id=? AND state='pending' AND (SELECT COALESCE(MAX(revision),0) FROM saas_pending_config_revisions WHERE tenant_id=?)=? AND (SELECT count(*) FROM saas_module_catalog)=? AND NOT EXISTS(SELECT 1 FROM saas_module_catalog WHERE module_key NOT IN (SELECT value FROM json_each(?)))),?,?,?)").bind(id,id,c.revision,Object.keys(c.grants).length,JSON.stringify(Object.keys(c.grants)),c.revision+1,"access-email:"+actor,JSON.stringify(c)),
  db.prepare("INSERT INTO saas_licenses(tenant_id,term,starts_at_ms,expires_at_ms) VALUES(?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET term=excluded.term,starts_at_ms=excluded.starts_at_ms,expires_at_ms=excluded.expires_at_ms").bind(id,c.term,c.starts,c.expires),
  ...Object.entries(c.grants).map(([k,v])=>db.prepare("INSERT INTO saas_module_grants(tenant_id,module_key,enabled) VALUES(?,?,?) ON CONFLICT(tenant_id,module_key) DO UPDATE SET enabled=excluded.enabled").bind(id,k,v)),
  ...Object.entries(c.limits).map(([k,v])=>db.prepare("INSERT INTO saas_limits(tenant_id,resource_key,max_count) VALUES(?,?,?) ON CONFLICT(tenant_id,resource_key) DO UPDATE SET max_count=excluded.max_count").bind(id,k,v)),
  db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES(?,?,'tenant.configure_pending',?)").bind("access-email:"+actor,id,crypto.randomUUID())
 ];
 await db.batch(statements);
}

// M1: protected configuration only. Runtime routing remains disabled until
// independent demo host, sandbox storage and null-effect adapters are verified.
const DEMO_ID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function demoState(row,now){
 if(!row||typeof row.demo_id!=="string"||!DEMO_ID.test(row.demo_id)||!Number.isSafeInteger(row.revision)||row.revision<1||
 !Number.isSafeInteger(row.expires_at_ms)||row.expires_at_ms<=0||row.expires_at_ms>253402300799999||!Number.isSafeInteger(now)||now<0||
 !["generate","extend","revoke"].includes(row.action))return "invalid";
 return row.action==="revoke"?"revoked":now>=row.expires_at_ms?"expired":"configured";
}
function validateDemoForm(form,now){
 const action=form.get("action");
 if(!["generate","extend","revoke"].includes(action)||!Number.isSafeInteger(now)||now<0)return null;
 const fields=action==="generate"?["action","expires_at"]:action==="extend"?["action","demo_id","revision","expires_at"]:["action","demo_id","revision"];
 if([...form.keys()].length!==fields.length||fields.some(k=>form.getAll(k).length!==1))return null;
 let expires=null;
 if(action!=="revoke"){
  const raw=form.get("expires_at");
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/.test(raw))return null;
  expires=Date.parse(raw);
  if(!Number.isSafeInteger(expires)||new Date(expires).toISOString().slice(0,16)+"Z"!==raw||expires<=now||expires-now>90*86400000)return null;
 }
 if(action==="generate")return {action,expires};
 const id=form.get("demo_id"),rawRevision=form.get("revision"),revision=Number(rawRevision);
 if(!DEMO_ID.test(id)||!/^[1-9]\d{0,15}$/.test(rawRevision)||!Number.isSafeInteger(revision)||revision>=Number.MAX_SAFE_INTEGER)return null;
 return {action,id,revision,expires};
}
async function saveDemoRevision(db,form,actor,now){
 const c=validateDemoForm(form,now);
 if(!c)return 400;
 if(c.action==="generate"){
  await db.prepare("INSERT INTO saas_demo_revisions(demo_id,revision,action,expires_at_ms,recorded_at_ms,actor_subject) VALUES(?,1,'generate',?,?,?)").bind(crypto.randomUUID(),c.expires,now,"access-email:"+actor).run();
  return 303;
 }
 const p=await db.prepare("SELECT demo_id,revision,action,expires_at_ms FROM saas_demo_revisions WHERE demo_id=? ORDER BY revision DESC LIMIT 1").bind(c.id).first();
 if(demoState(p,now)!=="configured"||p.revision!==c.revision||(c.action==="extend"&&c.expires<=p.expires_at_ms))return 409;
 // SQL trigger checks current revision and expiry atomically at insertion.
 await db.prepare("INSERT INTO saas_demo_revisions(demo_id,revision,action,expires_at_ms,recorded_at_ms,actor_subject) VALUES(?,?,?,?,?,?)").bind(c.id,c.revision+1,c.action,c.expires??p.expires_at_ms,now,"access-email:"+actor).run();
 return 303;
}
function demoPage(rows,now,next){
 const expiry='<label>Expiry UTC (YYYY-MM-DDTHH:MMZ) <input name="expires_at" required maxlength="17"></label>';
 const list=rows.map(r=>{
  const state=demoState(r,now),fields='<input type="hidden" name="demo_id" value="'+esc(r.demo_id)+'"><input type="hidden" name="revision" value="'+esc(r.revision)+'">';
  return '<li>'+esc(r.demo_id)+' · '+esc(state)+' · '+esc(state==="invalid"?"Invalid expiry":new Date(r.expires_at_ms).toISOString())+
   (state==="configured"?'<form method="post" action="/demos">'+fields+'<input type="hidden" name="action" value="extend">'+expiry+'<button>Extend</button></form><form method="post" action="/demos">'+fields+'<button name="action" value="revoke">Revoke</button></form>':'')+'</li>';
 }).join("");
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Demo setup</title><main><a href="/">Back to registry</a><h1>Demo setup</h1><p>Configuration only. Public sandbox is not activated. Maximum expiry horizon: 90 days.</p><form method="post" action="/demos"><input type="hidden" name="action" value="generate">'+expiry+'<button>Generate demo record</button></form><ul>'+list+'</ul>'+(next?'<a href="/demos?after='+encodeURIComponent(next)+'">Next page</a>':'')+'</main></html>';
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
  if(url.pathname==="/tenants/configure"&&request.method==="GET"){
   const id=url.searchParams.get("tenant_id");
   if(!id||!SLUG.test(id)||url.searchParams.getAll("tenant_id").length!==1)return reply("Invalid ISP ID",400);
   try{const c=await pendingConfig(db,id);return c?reply(configPage(c),200,{"Content-Type":"text/html; charset=utf-8"}):reply("Pending ISP not found",404)}catch{return reply("Configuration unavailable",503)}
  }
  if(url.pathname==="/tenants/configure"&&request.method==="POST"){
   if(request.headers.get("Origin")!==origin)return reply("Forbidden",403);
   let form;try{form=await readBoundedForm(request,16384)}catch{return reply("Invalid configuration form",400)}
   const id=form.get("tenant_id");
   if(!id||!SLUG.test(id))return reply("Invalid ISP ID",400);
   let current;try{current=await pendingConfig(db,id)}catch{return reply("Configuration unavailable",503)}
   if(!current)return reply("Only pending ISP settings can be changed",409);
   const c=validatePendingForm(form,current);
   if(!c)return reply("Invalid license, module or limit values",400);
   if(c.revision!==current.revision)return reply("Configuration changed. Reload before editing.",409);
   try{await savePendingConfig(db,id,actor,c);return reply("Pending configuration saved",303,{Location:"/tenants/configure?tenant_id="+encodeURIComponent(id)})}
   catch{try{const latest=await pendingConfig(db,id);if(!latest||latest.revision!==c.revision)return reply("Configuration changed. Reload before editing.",409)}catch{}return reply("Configuration unavailable; no settings saved",503)}
  }

  if(url.pathname==="/demos"&&request.method==="GET"){
   const after=url.searchParams.get("after")||"";
   if([...url.searchParams.keys()].some(k=>k!=="after")||url.searchParams.getAll("after").length>1||(after&&!DEMO_ID.test(after)))return reply("Invalid demo cursor",400);
   try{
    const {results}=await db.prepare("SELECT d.demo_id,d.revision,d.action,d.expires_at_ms FROM saas_demo_revisions d WHERE d.demo_id>? AND d.revision=(SELECT MAX(n.revision) FROM saas_demo_revisions n WHERE n.demo_id=d.demo_id) ORDER BY d.demo_id LIMIT 101").bind(after).all();
    return reply(demoPage(results.slice(0,100),Date.now(),results.length>100?results[99].demo_id:null),200,{"Content-Type":"text/html; charset=utf-8"});
   }catch{return reply("Demo registry unavailable",503)}
  }
  if(url.pathname==="/demos"&&request.method==="POST"){
   if(request.headers.get("Origin")!==origin)return reply("Forbidden",403);
   let form;try{form=await readBoundedForm(request,512)}catch{return reply("Invalid demo form",400)}
   try{
    const status=await saveDemoRevision(db,form,actor,Date.now());
    return status===303?reply("Demo record saved; runtime not activated",303,{Location:"/demos"}):reply("Demo change refused",status);
   }catch{return reply("Demo write unavailable or concurrent change; reload",503)}
  }

  // The independent Access-authenticated Master Admin is the recovery surface.
  // Do not expose deployment actions before the real provider adapter is verified.
  if(url.pathname==="/system-update"&&request.method==="GET"){
   try{
    const state=await readReleaseCatalogState(db);
    const policy=await readReleasePolicy(db);
    const [provider,history]=await Promise.all([readStageProviderStatus(env),readReleaseAttemptHistory(db)]);
    return reply(releaseCatalogPage(state,!!env.RELEASE_CATALOG&&!!env.RELEASE_CATALOG_PUBLIC_JWK,esc,policy,Math.floor(Date.now()/1000),provider,history),200,{"Content-Type":"text/html; charset=utf-8"});
   }catch{return reply("Release registry unavailable",503)}
  }
  if(url.pathname==="/system-update/catalog"&&request.method==="POST"){
   if(request.headers.get("Origin")!==origin)return reply("Forbidden",403);
   let form;try{form=await readBoundedForm(request,128)}catch{return reply("Invalid refresh request",400)}
   if([...form.keys()].length!==1||form.get("action")!=="refresh")return reply("Invalid refresh request",400);
   const result=await refreshReleaseCatalog(env,"access-email:"+actor);
   return result.ok?reply("Catalog verified; no deployment performed",303,{Location:"/system-update"}):reply("Catalog refresh refused: "+result.reason,result.status);
  }

  if(url.pathname==="/system-update/policy"&&request.method==="POST"){
   if(request.headers.get("Origin")!==origin)return reply("Forbidden",403);
   let form;try{form=await readBoundedForm(request,512)}catch{return reply("Invalid release policy",400)}
   const result=await saveReleasePolicy(db,form,"access-email:"+actor);
   return result.ok?reply("Policy saved; deployment not activated",303,{Location:"/system-update"}):reply("Policy refused: "+result.reason,result.status);
  }

  if(url.pathname==="/system-update/preview"&&request.method==="GET"){
   const version=url.searchParams.get("version");
   if([...url.searchParams.keys()].length!==1||url.searchParams.getAll("version").length!==1)return reply("Invalid preview selection",400);
   const state=await readFeaturePreview(env,version);
   return state.ok?reply(featurePreviewPage(state,esc),200,{"Content-Type":"text/html; charset=utf-8"}):reply("Preview unavailable: "+state.reason,state.status);
  }
  if(url.pathname==="/system-update/preview"&&request.method==="POST"){
   if(request.headers.get("Origin")!==origin)return reply("Forbidden",403);
   let form;try{form=await readBoundedForm(request,1024)}catch{return reply("Invalid preview review",400)}
   const result=await saveFeaturePreviewReview(env,form,"access-email:"+actor);
   return result.ok?reply("Preview decision saved; no deployment performed",303,{Location:"/system-update/preview?version="+encodeURIComponent(form.get("version"))}):reply("Preview review refused: "+result.reason,result.status);
  }
  if(["/demos","/","/api/tenants","/tenants","/tenants/configure","/system-update","/system-update/catalog","/system-update/policy","/system-update/preview"].includes(url.pathname))return reply("Method not allowed",405);
  return reply("Not found",404);
 }
};

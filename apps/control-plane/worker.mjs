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
 const rows=result.tenants.map(t=>"<tr><td>"+esc(t.tenant_id)+"</td><td>"+esc(t.display_name)+"</td><td>"+esc(t.state)+"</td><td>"+esc(t.term||"Not assigned")+"</td><td>"+esc(t.expires_at_ms===null&&t.term==="lifetime"?"Lifetime":Number.isSafeInteger(t.expires_at_ms)&&t.expires_at_ms<=8640000000000000?new Date(t.expires_at_ms).toISOString().slice(0,10):"—")+"</td><td>"+esc(t.verified_domains)+" / "+esc(t.domains)+"</td><td>"+esc(t.enabled_modules)+"</td><td>"+(t.state==="pending"?'<a href="/tenants/configure?tenant_id='+encodeURIComponent(t.tenant_id)+'">Configure</a>':"—")+' <a href="/tenants/payment-permissions?tenant_id='+encodeURIComponent(t.tenant_id)+'">Payments</a></td></tr>').join("");
 const next=result.next?'<a href="/?after='+encodeURIComponent(result.next)+'">Next page</a>':"";
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ISP Platform · Master Admin</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}body{margin:0}header{background:#153660;color:white;padding:20px}main{max-width:1100px;margin:auto;padding:20px}section{border:1px solid #8791a2;border-radius:12px;padding:16px;margin-bottom:20px}form{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;align-items:end}label{display:grid;gap:6px}input,button{font:inherit;padding:10px;border:1px solid #8791a2;border-radius:6px;background:Canvas;color:CanvasText}button{background:#2357a1;color:white}table{border-collapse:collapse;width:100%;text-align:left}th,td{padding:9px;border-bottom:1px solid #8791a2;white-space:nowrap}.table{overflow:auto}small{display:block;margin-top:8px}a{display:inline-block;padding:8px}h1,h2{margin:0 0 10px}</style></head><body><header><h1>ISP Platform · Master Admin</h1>Isolated tenant registry · <a href="/saas">Platform branding &amp; service catalog</a></header><main><section><h2>New ISP — pending setup</h2><form method="post" action="/tenants"><label>ISP ID<input name="tenant_id" required maxlength="63" pattern="[a-z0-9]+(?:-[a-z0-9]+)*"></label><label>Company name<input name="display_name" required maxlength="120"></label><label>ERP domain (unverified)<input name="hostname" required maxlength="253" placeholder="erp.example.com"></label><button type="submit">Create pending ISP</button></form><small>Does not allocate resources, enable modules or activate service. Domain and storage ownership require independent verification.</small></section><section><h2>ISP registry</h2><div class="table"><table><thead><tr><th>ISP ID</th><th>Company</th><th>State</th><th>License</th><th>Expiry (UTC)</th><th>Verified domains</th><th>Enabled modules</th><th>Setup</th></tr></thead><tbody>'+ (rows||'<tr><td colspan="8">No registered ISPs.</td></tr>')+'</tbody></table></div>'+next+'</section></main></body></html>';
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
async function pendingConfig(db,id){
 const tenant=await db.prepare("SELECT tenant_id,display_name,state FROM saas_tenants WHERE tenant_id=?").bind(id).first();
 if(!tenant||tenant.state!=="pending")return null;
 const [catalog,grants,limits,license,revision]=await Promise.all([
  db.prepare("SELECT module_key FROM saas_module_catalog ORDER BY module_key LIMIT 101").all(),
  db.prepare("SELECT module_key,enabled FROM saas_module_grants WHERE tenant_id=?").bind(id).all(),
  db.prepare("SELECT resource_key,max_count FROM saas_limits WHERE tenant_id=?").bind(id).all(),
  db.prepare("SELECT term,starts_at_ms,expires_at_ms FROM saas_licenses WHERE tenant_id=?").bind(id).first(),
  db.prepare("SELECT COALESCE(MAX(revision),0) AS revision FROM saas_pending_config_revisions WHERE tenant_id=?").bind(id).first()
 ]);
 const keys=catalog.results.map(r=>r.module_key);
 if(!keys.length||keys.length>100||keys.some(k=>typeof k!=="string"||!/^[a-z][a-z0-9_]{0,63}$/.test(k)))throw Error("Invalid catalog");
 return {tenant,keys,grants:Object.fromEntries(grants.results.map(r=>[r.module_key,r.enabled])),limits:Object.fromEntries(limits.results.map(r=>[r.resource_key,r.max_count])),license,revision:revision.revision};
}
function configPage(c){
 const license=c.license, options=TERMS.map(t=>'<option value="'+t+'"'+((license?.term||"trial")===t?" selected":"")+'>'+t+'</option>').join("");
 const modules=c.keys.map(k=>'<label>'+esc(k.replaceAll("_"," "))+'<select name="module.'+esc(k)+'"><option value="0"'+(c.grants[k]===1?"":" selected")+'>OFF</option><option value="1"'+(c.grants[k]===1?" selected":"")+'>ON</option></select></label>').join("");
 const limits=LIMIT_KEYS.map(k=>'<label>'+esc(k)+' limit<input name="limit.'+k+'" maxlength="16" required value="'+esc(c.limits[k]===null?"unlimited":c.limits[k]??0)+'"></label>').join("");
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pending ISP settings</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}body{margin:0}main{max-width:1100px;margin:auto;padding:20px}h1{font-size:24px}section{border:1px solid #8791a2;border-radius:12px;padding:16px;margin:14px 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}label{display:grid;gap:6px}input,select,button{font:inherit;padding:10px;border:1px solid #8791a2;border-radius:6px;background:Canvas;color:CanvasText}button{background:#2357a1;color:white}a{display:inline-block;padding:8px}</style></head><body><main><a href="/">Back to ISP registry</a><h1>Pending settings · '+esc(c.tenant.display_name)+'</h1><p>ISP ID: '+esc(c.tenant.tenant_id)+' · Revision '+esc(c.revision)+'</p><p>Draft configuration only. Saving does not activate service, assign resources, change customer data, or initiate payments.</p><form method="post" action="/tenants/configure"><input type="hidden" name="tenant_id" value="'+esc(c.tenant.tenant_id)+'"><input type="hidden" name="revision" value="'+esc(c.revision)+'"><section><h2>License</h2><div class="grid"><label>Term<select name="term">'+options+'</select></label><label>Starts (UTC)<input type="date" name="starts" required value="'+isoDate(license?.starts_at_ms??Date.now())+'"></label><label>Expiry (exclusive UTC)<input type="date" name="expires" value="'+isoDate(license?.expires_at_ms)+'"></label></div><p>Lifetime requires a blank expiry. Other terms require an expiry after the start date. Dates are explicit; no automatic renewal.</p></section><section><h2>Module access</h2><div class="grid">'+modules+'</div></section><section><h2>Usage limits</h2><p>Enter a whole number (0 disables new usage) or unlimited.</p><div class="grid">'+limits+'</div></section><button type="submit">Save pending configuration</button></form></main></body></html>';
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
  db.prepare("INSERT INTO saas_pending_config_revisions(tenant_id,revision,actor_subject,snapshot_json) VALUES((SELECT tenant_id FROM saas_tenants WHERE tenant_id=? AND state='pending' AND (SELECT COALESCE(MAX(revision),0) FROM saas_pending_config_revisions WHERE tenant_id=?)=?),?,?,?)").bind(id,id,c.revision,c.revision+1,"access-email:"+actor,JSON.stringify(c)),
  db.prepare("INSERT INTO saas_licenses(tenant_id,term,starts_at_ms,expires_at_ms) VALUES(?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET term=excluded.term,starts_at_ms=excluded.starts_at_ms,expires_at_ms=excluded.expires_at_ms").bind(id,c.term,c.starts,c.expires),
  ...Object.entries(c.grants).map(([k,v])=>db.prepare("INSERT INTO saas_module_grants(tenant_id,module_key,enabled) VALUES(?,?,?) ON CONFLICT(tenant_id,module_key) DO UPDATE SET enabled=excluded.enabled").bind(id,k,v)),
  ...Object.entries(c.limits).map(([k,v])=>db.prepare("INSERT INTO saas_limits(tenant_id,resource_key,max_count) VALUES(?,?,?) ON CONFLICT(tenant_id,resource_key) DO UPDATE SET max_count=excluded.max_count").bind(id,k,v)),
  db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES(?,?,'tenant.configure_pending',?)").bind("access-email:"+actor,id,crypto.randomUUID())
 ];
 await db.batch(statements);
}

// Payment entitlements share the existing tenant registry and immutable audit log.
const PAYMENT_GATEWAY_KEYS=["bkash","bkash_paybill","nagad","nagad_paybill","upay","sslcommerz","rocket","merchant_webhook"];
const PAYMENT_FEATURE_KEYS=["configure_credentials","live_mode","auto_settlement_renewal","paybill_webhook","manual_approval"];
const paymentGrantKeys=[...PAYMENT_GATEWAY_KEYS.map(k=>"gateway."+k),...PAYMENT_FEATURE_KEYS.map(k=>"feature."+k)];
async function paymentConfig(db,id){
 const tenant=await db.prepare("SELECT tenant_id,display_name,state FROM saas_tenants WHERE tenant_id=?").bind(id).first();
 if(!tenant)return null;
 const rows=await db.prepare("SELECT grant_key,enabled FROM saas_payment_grants WHERE tenant_id=?").bind(id).all();
 return {tenant,grants:Object.fromEntries(rows.results.map(r=>[r.grant_key,r.enabled]))};
}
function paymentPage(c){
 const controls=paymentGrantKeys.map(k=>'<label style="display:block;padding:8px"><input type="checkbox" name="'+esc(k)+'" value="1"'+(c.grants[k]===1?' checked':'')+'> '+esc(k.replaceAll("_"," "))+'</label>').join("");
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ISP payment permissions</title><main style="max-width:800px;margin:auto;padding:20px;font:16px system-ui"><a href="/">ISP registry</a><h1>Payment permissions · '+esc(c.tenant.display_name)+'</h1><p>Central policy only; does not activate merchant accounts or send payments.</p><form method="post" action="/tenants/payment-permissions"><input type="hidden" name="tenant_id" value="'+esc(c.tenant.tenant_id)+'">'+controls+'<button>Save permissions</button></form></main></html>';
}

 // The catalog issuer is configured independently of the caller and must
 // already exist in the canonical registry. Never infer it from Host or input.
async function catalogTenant(db,env){
 const id=env.PLATFORM_CATALOG_TENANT_ID;
 if(typeof id!=="string"||!SLUG.test(id))return null;
 return (await db.prepare("SELECT tenant_id FROM saas_tenants WHERE tenant_id=?").bind(id).first())?.tenant_id||null;
}
const boundedText=(form,key,max,required=false)=>{
 if(form.getAll(key).length!==1)throw Error("Invalid field");
 const value=form.get(key).trim();
 if(value.length>max||(required&&!value)||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))throw Error("Invalid text");
 return value;
};
function integerField(form,key,max=Number.MAX_SAFE_INTEGER){
 const value=boundedText(form,key,16,true);
 if(!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value))||Number(value)>max)throw Error("Invalid number");
 return Number(value);
}
function catalogId(form,key){const value=boundedText(form,key,63,true);if(!SLUG.test(value))throw Error("Invalid ID");return value;}
function flag(form,key){const values=form.getAll(key);if(values.length>1||(values.length===1&&values[0]!=="1"))throw Error("Invalid flag");return values.length===1?1:0;}
function draftAsset(form,key,origin){
 const value=boundedText(form,key,2048);
 if(!value)return "";
 if(/[\\\s\u0000-\u001f]/.test(value))throw Error("Invalid asset");
 const u=new URL(value,origin);
 if(u.protocol!=="https:"||u.username||u.password||u.hash||!hostname(u.hostname))throw Error("Invalid asset");
 if(value.startsWith("/")&&!value.startsWith("//")&&u.origin===origin)return value;
 if(!value.startsWith("https://")||u.port)throw Error("Invalid asset");
 return u.href; // Stored as draft only: never fetched or rendered here.
}
async function currentBrand(db,tenant){
 return await db.prepare("SELECT revision,platform_name,light_logo,dark_logo,favicon,primary_color,secondary_color,primary_domain,wildcard_suffix FROM platform_branding_settings WHERE tenant_id=? ORDER BY revision DESC LIMIT 1").bind(tenant).first();
}
async function catalogView(db,tenant,url){
 const after=url.searchParams.get("after")||"";
 const selected=url.searchParams.get("service")||"";
 const planAfter=url.searchParams.get("plan_after")||"";
 if(url.searchParams.getAll("after").length>1||url.searchParams.getAll("service").length>1||url.searchParams.getAll("plan_after").length>1||[after,selected,planAfter].some(x=>x&&!SLUG.test(x)))throw Error("Invalid cursor");
 const [brand,services,modules]=await Promise.all([
  currentBrand(db,tenant),
  db.prepare("SELECT * FROM saas_services WHERE tenant_id=? AND service_id>? ORDER BY service_id LIMIT 51").bind(tenant,after).all(),
  db.prepare("SELECT module_key FROM saas_module_catalog ORDER BY module_key").all()
 ]);
 const service=selected?await db.prepare("SELECT * FROM saas_services WHERE tenant_id=? AND service_id=?").bind(tenant,selected).first():null;
 const plans=service?await db.prepare("SELECT * FROM saas_service_plans WHERE tenant_id=? AND service_id=? AND plan_id>? ORDER BY plan_id LIMIT 51").bind(tenant,selected,planAfter).all():{results:[]};
 return {brand,services:services.results.slice(0,50),next:services.results.length>50?services.results[49].service_id:null,modules:modules.results,service,plans:plans.results.slice(0,50),planNext:plans.results.length>50?plans.results[49].plan_id:null};
}
function saasAdminPage(data){
 const {brand,services,service,plans,modules}=data;
 const field=(label,key,value="",type="text",extra="")=>'<label>'+esc(label)+'<input type="'+type+'" name="'+key+'" value="'+esc(value??"")+'" '+extra+'></label>';
 const hidden=(key,value)=>'<input type="hidden" name="'+key+'" value="'+esc(value)+'">';
 const check=(label,key,checked,value="1")=>'<label class="check"><input type="checkbox" name="'+key+'" value="'+esc(value)+'" '+(checked?"checked":"")+'>'+esc(label)+'</label>';
 const revision=v=>hidden("revision",v?.revision||0);
 const features=v=>{let selected=[];try{selected=JSON.parse(v?.feature_keys_json||"[]")}catch{}return '<fieldset><legend>Canonical module feature flags</legend>'+modules.map(m=>check(m.module_key,"feature",selected.includes(m.module_key),m.module_key)).join("")+'</fieldset>'};
 const serviceForm=v=>'<form method="post" action="/saas">'+hidden("intent","service")+revision(v)+(v?hidden("service_id",v.service_id):field("Service ID","service_id","","text","required maxlength=63"))+field("English name","name_en",v?.name_en,"text","required maxlength=120")+field("বাংলা নাম","name_bn",v?.name_bn,"text","required maxlength=120")+field("Icon key","icon",v?.icon,"text","maxlength=80")+field("English description","description_en",v?.description_en,"text","maxlength=2000")+field("বাংলা বিবরণ","description_bn",v?.description_bn,"text","maxlength=2000")+features(v)+check("Published in catalog","enabled",v?.enabled===1)+'<button>Save service</button></form>';
 const planForm=v=>'<form method="post" action="/saas">'+hidden("intent","plan")+revision(v)+hidden("service_id",service.service_id)+(v?hidden("plan_id",v.plan_id):field("Plan ID","plan_id","","text","required maxlength=63"))+field("English name","name_en",v?.name_en,"text","required maxlength=120")+field("বাংলা নাম","name_bn",v?.name_bn,"text","required maxlength=120")+'<label>Billing cycle<select name="billing_cycle"><option value="monthly">Monthly</option><option value="yearly" '+(v?.billing_cycle==="yearly"?"selected":"")+'>Yearly</option></select></label>'+field("Currency code","currency",v?.currency,"text","required maxlength=3")+field("Price in minor units","price_minor",v?.price_minor,"number","required min=0 step=1")+field("Client limit (blank = unlimited)","client_limit",v?.client_limit,"number","min=0 step=1")+field("Trial days","trial_days",v?.trial_days??0,"number","required min=0 max=366 step=1")+check("Published plan","enabled",v?.enabled===1)+'<button>Save plan</button></form>';
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Platform administration</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}*{box-sizing:border-box}body{margin:0;background:Canvas;color:CanvasText}header,main{max-width:1160px;margin:auto;padding:16px}header{display:flex;gap:12px;align-items:center;flex-wrap:wrap}h1,h2,h3{margin:0 0 12px}section,details{border:1px solid GrayText;border-radius:12px;padding:16px;margin-bottom:16px}form{display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr));gap:12px;align-items:end}label{display:grid;gap:5px;font-weight:600}input,select,button{font:inherit;color:CanvasText;background:Canvas;border:1px solid GrayText;padding:10px;border-radius:6px;min-width:0;width:100%}button{font-weight:700;cursor:pointer;background:Highlight;color:HighlightText}.check{display:flex;align-items:center;gap:8px}.check input{width:auto}fieldset{border:1px solid GrayText;border-radius:6px;grid-column:1/-1;display:flex;flex-wrap:wrap;gap:12px}nav{display:flex;flex-wrap:wrap;gap:12px}a{color:LinkText}small{display:block;margin:8px 0}summary{cursor:pointer;font-weight:700}</style></head><body><header><a href="/">Registry</a><h1>Platform Branding &amp; Service Catalog</h1></header><main><section><h2>Platform branding &amp; domain control</h2><p>Draft revision only. DNS, TLS, Access audience and merchant callbacks are not changed.</p><form method="post" action="/saas">'+hidden("intent","branding")+revision(brand)+field("Platform name","platform_name",brand?.platform_name,"text","required maxlength=120")+field("Light logo URL or asset path","light_logo",brand?.light_logo)+field("Dark logo URL or asset path","dark_logo",brand?.dark_logo)+field("Favicon URL or asset path","favicon",brand?.favicon)+field("Primary color (#RRGGBB)","primary_color",brand?.primary_color,"text","required maxlength=7")+field("Secondary color (#RRGGBB)","secondary_color",brand?.secondary_color,"text","required maxlength=7")+field("Primary domain","primary_domain",brand?.primary_domain,"text","required maxlength=253")+field("Wildcard client suffix","wildcard_suffix",brand?"*."+brand.wildcard_suffix:"","text","required maxlength=253")+'<button>Save branding draft</button></form><small>Revision '+esc(brand?.revision||0)+' · Unverified hostnames cannot receive sessions or payment callbacks.</small></section><section><h2>Service catalog</h2><details><summary>Add service</summary>'+serviceForm(null)+'</details><nav>'+services.map(v=>'<a href="/saas?service='+encodeURIComponent(v.service_id)+'">'+esc(v.name_en)+' · '+(v.enabled?"Published":"Disabled")+'</a>').join("")+(data.next?'<a href="/saas?after='+encodeURIComponent(data.next)+'">Next services</a>':"")+'</nav></section>'+(service?'<section><h2>'+esc(service.name_en)+'</h2>'+serviceForm(service)+'</section><section><h2>Plan &amp; pricing manager</h2><details><summary>Add plan</summary>'+planForm(null)+'</details>'+plans.map(v=>'<details><summary>'+esc(v.name_en)+' · '+esc(v.billing_cycle)+' · '+esc(v.price_minor)+' '+esc(v.currency)+' (minor units)</summary>'+planForm(v)+'</details>').join("")+(data.planNext?'<a href="/saas?service='+encodeURIComponent(service.service_id)+'&amp;plan_after='+encodeURIComponent(data.planNext)+'">Next plans</a>':"")+'</section>':"")+'<p>Commercial catalog records do not activate tenant licenses or payment settlement. Disable entries instead of deleting subscribed history.</p></main></body></html>';
}
async function saveSaasAdmin(db,tenant,actor,form,origin){
 const intent=boundedText(form,"intent",20,true);
 const revision=integerField(form,"revision");
 const audit=action=>db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES(?,?,?,?)").bind("access-email:"+actor,tenant,action,crypto.randomUUID());
 let statement,location="/saas";
 if(intent==="branding"){
  const current=await currentBrand(db,tenant);
  if(revision!==(current?.revision||0))return reply("Branding changed; reload.",409);
  const name=boundedText(form,"platform_name",120,true);
  const primary=boundedText(form,"primary_domain",253,true).toLowerCase();
  const suffix=boundedText(form,"wildcard_suffix",253,true).toLowerCase().replace(/^\*\./,"");
  const colors=[boundedText(form,"primary_color",7,true),boundedText(form,"secondary_color",7,true)];
  if(!hostname(primary)||!hostname(suffix)||suffix.length>251||colors.some(c=>!/^#[0-9a-f]{6}$/i.test(c)))throw Error("Invalid branding");
  statement=db.prepare("INSERT INTO platform_branding_settings(tenant_id,revision,platform_name,light_logo,dark_logo,favicon,primary_color,secondary_color,primary_domain,wildcard_suffix,actor_subject) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(tenant,revision+1,name,draftAsset(form,"light_logo",origin),draftAsset(form,"dark_logo",origin),draftAsset(form,"favicon",origin),...colors,primary,suffix,"access-email:"+actor);
 }else if(intent==="service"){
  const id=catalogId(form,"service_id");
  location+="?service="+encodeURIComponent(id);
  const features=form.getAll("feature");
  if(features.length>100||new Set(features).size!==features.length||features.some(k=>typeof k!=="string"||k.length>100))throw Error("Invalid features");
  const modules=await db.prepare("SELECT module_key FROM saas_module_catalog").all();
  if(features.some(k=>!modules.results.some(m=>m.module_key===k)))throw Error("Unknown feature");
  const values=[boundedText(form,"name_en",120,true),boundedText(form,"name_bn",120,true),boundedText(form,"icon",80),boundedText(form,"description_en",2000),boundedText(form,"description_bn",2000),JSON.stringify(features),flag(form,"enabled")];
  statement=revision===0?db.prepare("INSERT INTO saas_services(tenant_id,service_id,name_en,name_bn,icon,description_en,description_bn,feature_keys_json,enabled) VALUES(?,?,?,?,?,?,?,?,?)").bind(tenant,id,...values):db.prepare("UPDATE saas_services SET name_en=?,name_bn=?,icon=?,description_en=?,description_bn=?,feature_keys_json=?,enabled=?,revision=revision+1 WHERE tenant_id=? AND service_id=? AND revision=?").bind(...values,tenant,id,revision);
 }else if(intent==="plan"){
  const service=catalogId(form,"service_id"),id=catalogId(form,"plan_id");
  location+="?service="+encodeURIComponent(service);
  const cycle=boundedText(form,"billing_cycle",10,true),currency=boundedText(form,"currency",3,true).toUpperCase();
  if(!["monthly","yearly"].includes(cycle)||!/^[A-Z]{3}$/.test(currency))throw Error("Invalid plan");
  const limit=boundedText(form,"client_limit",16);
  const values=[boundedText(form,"name_en",120,true),boundedText(form,"name_bn",120,true),cycle,currency,integerField(form,"price_minor"),limit===""?null:integerField(form,"client_limit"),integerField(form,"trial_days",366),flag(form,"enabled")];
  statement=revision===0?db.prepare("INSERT INTO saas_service_plans(tenant_id,service_id,plan_id,name_en,name_bn,billing_cycle,currency,price_minor,client_limit,trial_days,enabled) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(tenant,service,id,...values):db.prepare("UPDATE saas_service_plans SET name_en=?,name_bn=?,billing_cycle=?,currency=?,price_minor=?,client_limit=?,trial_days=?,enabled=?,revision=revision+1 WHERE tenant_id=? AND service_id=? AND plan_id=? AND revision=?").bind(...values,tenant,service,id,revision);
 }else throw Error("Unknown action");
 // Audit the attempt in the same atomic D1 batch. A stale update changes no
 // catalog row; the audit event deliberately does not claim it succeeded.
 try{
  const results=await db.batch([statement,audit("saas."+intent+".save_attempt")]);
  if(Number(results[0]?.meta?.changes)!==1)return reply("Record changed; reload.",409);
  return reply("Saved",303,{Location:location});
 }catch{return reply("Record conflict or storage unavailable; no activation performed.",409)}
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
  if(url.pathname==="/saas"){
   if(!["GET","POST"].includes(request.method))return reply("Method not allowed",405);
   if(request.method==="POST"&&request.headers.get("Origin")!==origin)return reply("Forbidden",403);
   let tenant;try{tenant=await catalogTenant(db,env)}catch{return reply("Catalog unavailable",503)}
   if(!tenant)return reply("Catalog unavailable: configure the verified platform issuer first",503);
   if(request.method==="GET"){
    try{return reply(saasAdminPage(await catalogView(db,tenant,url)),200,{"Content-Type":"text/html; charset=utf-8"})}catch{return reply("Catalog unavailable or invalid cursor",503)}
   }
   try{return await saveSaasAdmin(db,tenant,actor,await readBoundedForm(request,32768),origin)}catch{return reply("Invalid or unavailable catalog settings",400)}
  }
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
  if(url.pathname==="/tenants/payment-permissions"&&request.method==="GET"){
   const id=url.searchParams.get("tenant_id");
   if(!id||!SLUG.test(id)||url.searchParams.getAll("tenant_id").length!==1)return reply("Invalid ISP ID",400);
   try{const c=await paymentConfig(db,id);return c?reply(paymentPage(c),200,{"Content-Type":"text/html; charset=utf-8"}):reply("ISP not found",404)}catch{return reply("Payment policy unavailable",503)}
  }
  if(url.pathname==="/tenants/payment-permissions"&&request.method==="POST"){
   if(request.headers.get("Origin")!==origin)return reply("Forbidden",403);
   let form;try{form=await readBoundedForm(request,16384)}catch{return reply("Invalid payment permissions",400)}
   const id=form.get("tenant_id");
   if(typeof id!=="string"||!SLUG.test(id)||form.getAll("tenant_id").length!==1||[...form.keys()].some(k=>k!=="tenant_id"&&(!paymentGrantKeys.includes(k)||form.getAll(k).length!==1||form.get(k)!=="1")))return reply("Invalid payment permissions",400);
   try{
    if(!await paymentConfig(db,id))return reply("ISP not found",404);
    await db.batch([...paymentGrantKeys.map(k=>db.prepare("INSERT INTO saas_payment_grants(tenant_id,grant_key,enabled) VALUES(?,?,?) ON CONFLICT(tenant_id,grant_key) DO UPDATE SET enabled=excluded.enabled").bind(id,k,form.get(k)==="1"?1:0)),db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES(?,?,'tenant.payment_permissions',?)").bind("access-email:"+actor,id,crypto.randomUUID())]);
    return reply("Payment policy saved",303,{Location:"/tenants/payment-permissions?tenant_id="+encodeURIComponent(id)});
   }catch{return reply("Payment policy unavailable",503)}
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
  if(["/","/api/tenants","/tenants","/tenants/configure"].includes(url.pathname))return reply("Method not allowed",405);
  return reply("Not found",404);
 }
};

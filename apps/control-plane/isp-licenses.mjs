import {acceptHeartbeat} from "./heartbeat.mjs";
const encode=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const hash=async v=>encode(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v)));
export async function signPackage(claims,pkcs8){
 const key=await crypto.subtle.importKey('pkcs8',Uint8Array.from(atob(pkcs8),x=>x.charCodeAt(0)),'Ed25519',false,['sign']);
 const body=JSON.stringify(claims),bytes=new TextEncoder().encode(body);
 const signature=await crypto.subtle.sign('Ed25519',key,new TextEncoder().encode('ERP-LICENSE-V1\n'+body));
 return encode(bytes)+'.'+encode(signature);
}
async function issue(db,id,env){
 const now=Date.now(),[ten,domains,modules,limits,renew]=await db.batch([
 db.prepare("SELECT t.display_name,l.term,l.starts_at_ms,l.expires_at_ms,p.pop_limit,p.auto_renew,p.revision FROM saas_tenants t JOIN saas_licenses l ON l.tenant_id=t.tenant_id JOIN saas_isp_license_terms p ON p.tenant_id=t.tenant_id WHERE t.tenant_id=? AND t.state='active'").bind(id),
 db.prepare("SELECT hostname FROM saas_domains WHERE tenant_id=? AND verified_at_ms IS NOT NULL ORDER BY hostname LIMIT 33").bind(id),
 db.prepare("SELECT module_key FROM saas_module_grants WHERE tenant_id=? AND enabled=1 ORDER BY module_key").bind(id),
 db.prepare("SELECT resource_key,max_count FROM saas_limits WHERE tenant_id=? AND resource_key IN('clients','routers')").bind(id),
 db.prepare("SELECT MAX(r.valid_until_ms) until_ms FROM saas_isp_license_terms p JOIN saas_invoices i ON i.tenant_id=p.tenant_id AND i.subscription_id=p.subscription_id JOIN saas_payment_receipts r ON r.tenant_id=i.tenant_id AND r.invoice_id=i.invoice_id AND r.issuer_tenant_id=p.issuer_tenant_id WHERE p.tenant_id=? AND p.auto_renew=1 AND r.paid_at_ms<=? AND r.evidence_kind IN ('live_verified','callback_authenticated')").bind(id,now)]);
 const t=ten.results[0],d=domains.results.map(x=>x.hostname),mods=modules.results.map(x=>x.module_key),caps=Object.fromEntries(limits.results.map(x=>[x.resource_key,x.max_count]));
 if(!t||t.starts_at_ms>now||!d.length||d.length>32||!mods.length||!Object.hasOwn(caps,'clients')||!Object.hasOwn(caps,'routers'))throw Error('Active tenant, verified domains, grants and explicit limits required');
 const end=t.term==='lifetime'?'lifetime':Math.max(t.expires_at_ms||0,t.auto_renew?(renew.results[0]?.until_ms||0):0);
 if(end!=='lifetime'&&end<=now)throw Error('License expired');
 const claims={version:1,license_id:crypto.randomUUID(),tenant_id:id,client_name:t.display_name,allowed_domains:d,allowed_modules:mods,expires_at:end==='lifetime'?end:new Date(end).toISOString(),issued_at_ms:now,limits:{clients:caps.clients,routers:caps.routers,pops:t.pop_limit}};
 return signPackage(claims,env.SAAS_LICENSE_ED25519_PKCS8);
}
export async function ispLicensing(request,env,actor,origin,reply){
 const db=env.CONTROL_DB,url=new URL(request.url),sync=url.pathname==='/saas/license-sync';
 if(!env.SAAS_LICENSE_ED25519_PKCS8)return reply('Unavailable',404);
 if(request.method==='POST'&&request.headers.get('Origin')!==origin&&!sync)return reply('Forbidden',403);
 const form=request.method==='POST'&&!sync?await request.formData():null;
 const id=String(form?.get('tenant_id')||url.searchParams.get('tenant_id')||'');
 if(!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(id))return reply('Invalid tenant',400);
 if(sync){
  const token=request.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if(request.method!=='GET'||!token)return reply('Forbidden',403);
  if(!await db.prepare("SELECT 1 FROM saas_isp_license_terms WHERE tenant_id=? AND sync_token_digest=?").bind(id,await hash(token)).first())return reply('Forbidden',403);
  const guard=await db.prepare('SELECT public_key,blocked FROM saas_installation_guard WHERE tenant_id=?').bind(id).first();
  if(guard?.blocked||(guard?.public_key&&!await acceptHeartbeat(request,db,id,guard,Date.now())))return reply('Installation rejected',403);
  return reply(await issue(db,id,env),200);
 }
 if(!actor)return reply('Forbidden',403);
 if(request.method==='POST'){
  const intent=form.get('intent');
  if(intent==='issue')return reply(await issue(db,id,env),200,{'Content-Disposition':'attachment; filename="installation.license"'});
  if(intent==='rotate'){
   const secret=encode(crypto.getRandomValues(new Uint8Array(32)));
   const r=await db.prepare("UPDATE saas_isp_license_terms SET sync_token_digest=?,updated_by=? WHERE tenant_id=?").bind(await hash(secret),actor,id).run();
   return r.meta.changes?reply(secret,200,{'Content-Disposition':'attachment; filename="tenant-sync-token.txt"'}):reply('Save terms first',409);
  }
  const pop=Number(form.get('pops')),auto=form.get('renew')==='on'?1:0,sub=String(form.get('subscription')||'').trim(),issuer=String(form.get('issuer')||'').trim(),rev=Number(form.get('revision')||0);
  if(intent!=='save'||!form.get('pops')||!Number.isSafeInteger(pop)||pop<0||pop>10000000||!Number.isSafeInteger(rev)||rev<0)return reply('Invalid package terms',400);
  if(auto&&!await db.prepare("SELECT 1 FROM saas_subscriptions WHERE tenant_id=? AND subscription_id=? AND catalog_tenant_id=?").bind(id,sub,issuer).first())return reply('Verified subscription mapping required',400);
  const change=crypto.randomUUID(),quota={};
  for(const k of ['clients','routers']){const raw=String(form.get(k)||'');if(raw!=='unlimited'&&!/^\d{1,8}$/.test(raw))return reply('Explicit client and router limits required',400);quota[k]=raw==='unlimited'?null:Number(raw)}
  const write=rev?db.prepare("UPDATE saas_isp_license_terms SET pop_limit=?,auto_renew=?,subscription_id=?,issuer_tenant_id=?,revision=revision+1,updated_by=?,change_id=? WHERE tenant_id=? AND revision=?").bind(pop,auto,sub,issuer,actor,change,id,rev):db.prepare("INSERT OR IGNORE INTO saas_isp_license_terms(tenant_id,pop_limit,auto_renew,subscription_id,issuer_tenant_id,updated_by,change_id) SELECT tenant_id,?,?,?,?,?,? FROM saas_tenants WHERE tenant_id=?").bind(pop,auto,sub,issuer,actor,change,id);
  const [r]=await db.batch([write,...Object.entries(quota).map(([k,v])=>db.prepare("INSERT INTO saas_limits(tenant_id,resource_key,max_count) SELECT tenant_id,?,? FROM saas_isp_license_terms WHERE tenant_id=? AND change_id=? ON CONFLICT(tenant_id,resource_key) DO UPDATE SET max_count=excluded.max_count").bind(k,v,id,change))]);return r.meta.changes?reply('Saved',303,{Location:'/saas/license-terms?tenant_id='+id}):reply('Reload the current terms',409);
 }
 if(request.method!=='GET')return reply('Method unavailable',405);
 const t=await db.prepare('SELECT * FROM saas_isp_license_terms WHERE tenant_id=?').bind(id).first();
 const caps=Object.fromEntries((await db.prepare("SELECT resource_key,max_count FROM saas_limits WHERE tenant_id=? AND resource_key IN('clients','routers')").bind(id).all()).results.map(r=>[r.resource_key,r.max_count??'unlimited']));
 const capFields=['clients','routers'].map(k=>'<label>'+k+' limit <input name="'+k+'" value="'+escape(caps[k])+'" placeholder="Number or unlimited" required></label>').join(' ');
 const editRenew=!!t?.auto_renew||url.searchParams.get('renewal')==='edit';
 const hidden='<input type="hidden" name="tenant_id" value="'+escape(id)+'">';
 return reply('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ISP licensing</title><main><h1>License package · '+escape(id)+'</h1><form method="post">'+hidden+capFields+'<input type="hidden" name="revision" value="'+Number(t?.revision||0)+'"><label>POP limit <input type="number" min="0" name="pops" required value="'+escape(t?.pop_limit)+'"></label>'+(editRenew?'<p><label><input type="checkbox" name="renew" checked '+''+'> Renew from verified subscription payments</label></p><label>Subscription ID <input name="subscription" value="'+escape(t?.subscription_id)+'"></label> <label>Billing issuer <input name="issuer" value="'+escape(t?.issuer_tenant_id)+'"></label>':'<p><a href="?tenant_id='+id+'&amp;renewal=edit">Configure payment-based renewal</a></p>')+'<button name="intent" value="save">Save</button></form>'+(t?'<form method="post">'+hidden+'<button name="intent" value="issue">Download signed license</button><button name="intent" value="rotate">Rotate installation sync credential</button></form>':'')+'</main></html>',200,{'Content-Type':'text/html; charset=utf-8'});
}

import type {AuthEnv} from "./auth.server";
export type SessionKind="staff"|"client";
// Configure SESSION_GRACE_HMAC_KEY as an independent 32-byte hex Worker secret
// for each installation. Rotation immediately invalidates outstanding receipts.
const lifetime=300;
const cookieName=(kind:SessionKind)=>"__Host-erp_"+kind+"_continuity";
export function clearContinuity(kind:SessionKind){
  return cookieName(kind)+"=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0";
}
function install(env:AuthEnv){
  if(env.PAYMENT_POLICY_MODE==="owner_standalone"&&!env.PAYMENT_POLICY_TENANT_ID&&!env.PAYMENT_POLICY_DB)return "owner_standalone";
  return env.PAYMENT_POLICY_MODE==="central_managed"&&env.PAYMENT_POLICY_DB&&env.PAYMENT_POLICY_DB!==env.DB&&env.PAYMENT_POLICY_TENANT_ID||null;
}
async function context(env:AuthEnv,request:Request,kind:SessionKind,token:string|null,issued:number){
  const secret=env.SESSION_GRACE_HMAC_KEY,tenant=install(env),url=new URL(request.url);
  if(!tenant||request.headers.has("Authorization")||url.protocol!=="https:"||!token||!/^[\da-f]{64}$/i.test(token)||!secret||!/^[\da-f]{64}$/i.test(secret))return null;
  const bytes=Uint8Array.from(secret.match(/../g)!,part=>parseInt(part,16));
  const key=await crypto.subtle.importKey("raw",bytes,{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
  const data=new TextEncoder().encode(JSON.stringify(["erp-continuity-v1",tenant,url.origin,kind,env.STAFF_SESSION_D1_MODE||"kv",token,issued]));
  return {key,data};
}
// This cookie proves recent interactive verification. It carries no tenant data,
// actor ID, roles or permissions, and cannot authorize a business handler.
export async function issueContinuity(env:AuthEnv,request:Request,kind:SessionKind,token:string|null,headers:Headers){
  const issued=Math.floor(Date.now()/1000),ctx=await context(env,request,kind,token,issued);
  if(!ctx)return;
  const sig=await crypto.subtle.sign("HMAC",ctx.key,ctx.data);
  const hex=Array.from(new Uint8Array(sig),b=>b.toString(16).padStart(2,"0")).join("");
  headers.append("Set-Cookie",cookieName(kind)+"="+issued+"."+hex+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+lifetime);
}
export async function hasContinuity(env:AuthEnv,request:Request,kind:SessionKind,token:string|null){
  const name=cookieName(kind)+"=",entries=(request.headers.get("Cookie")||"").split(";").map(s=>s.trim()).filter(s=>s.startsWith(name));
  if(entries.length!==1)return false;
  const parts=/^(\d{10})\.([a-f0-9]{64})$/.exec(entries[0].slice(name.length));if(!parts)return false;
  const issued=Number(parts[1]),age=Math.floor(Date.now()/1000)-issued;if(age<0||age>=lifetime)return false;
  const ctx=await context(env,request,kind,token,issued);if(!ctx)return false;
  const sig=Uint8Array.from(parts[2].match(/../g)!,p=>parseInt(p,16));
  return crypto.subtle.verify("HMAC",ctx.key,sig,ctx.data);
}
export function continuityNavigation(request:Request,page:string){
  if(!["GET","HEAD"].includes(request.method)||page.startsWith("/api/"))return null;
  const url=new URL(request.url);
  if(url.pathname!==page){
    url.pathname=page;url.searchParams.delete("_routes");
    return new Response(null,{status:204,headers:{"X-Remix-Redirect":url.href,"X-Remix-Status":"302","X-Remix-Reload-Document":"true"}});
  }
  const html='<!doctype html><html lang="bn"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="5"><title>সেশন সংযুক্ত হচ্ছে</title><main><h1>সেশন সংযুক্ত হচ্ছে</h1><p>আপনার সেশন ধরে রাখা হয়েছে। সংযোগ ফিরলে এই পেজ নিজে থেকেই খুলবে।</p></main></html>';
  return new Response(request.method==="HEAD"?null:html,{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'","X-Session-State":"grace"}});
}

import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission} from "../lib/auth.server";
import {published,requireUi,type UiEnv} from "../lib/ui-settings.server";
function format(b:Uint8Array){
 const starts=(...n:number[])=>n.every((v,i)=>b[i]===v);
 if(starts(137,80,78,71,13,10,26,10))return "image/png";
 if(starts(255,216,255))return "image/jpeg";
 if(starts(82,73,70,70)&&String.fromCharCode(...b.slice(8,12))==="WEBP")return "image/webp";
 if(starts(0,0,1,0))return "image/x-icon";
 return null;
}
export async function action({request,context}:ActionFunctionArgs){
 const env=context.cloudflare.env as UiEnv,actor=await requireUi(env,request,"ui.brand.assets");
 if(Number(request.headers.get("content-length")||0)>3*1024*1024)throw new Response("Image too large",{status:413});
 const f=await request.formData(),file=f.get("file"),purpose=String(f.get("purpose"));
 if(!(file instanceof File)||!["logo","banner","favicon","signature"].includes(purpose)||file.size<12||file.size>2*1024*1024)throw new Response("Choose an image under 2 MB",{status:400});
 const bytes=new Uint8Array(await file.arrayBuffer()),mime=format(bytes);
 if(!mime||mime==="image/x-icon"&&purpose!=="favicon")throw new Response("Unsupported image",{status:415});
 const asset="a"+crypto.randomUUID(),key="erp-brand/"+purpose+"/"+asset;
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
 await env.BRAND_ASSETS.put(key,bytes,{httpMetadata:{contentType:mime}});
 try{await env.DB.prepare("INSERT INTO erp_ui_assets(asset_id,purpose,object_key,mime,bytes,sha256,uploaded_by) VALUES(?,?,?,?,?,?,?)")
   .bind(asset,purpose,key,mime,bytes.length,hash,actor.staffId).run();}
 catch(e){await env.BRAND_ASSETS.delete(key);throw e;}
 return Response.json({asset},{status:201});
}
export async function loader({context,params,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as UiEnv,id=params.asset||"";
 if(!/^a[a-f0-9-]{36}$/.test(id))throw new Response("Not found",{status:404});
 const {config}=await published(env.DB,env.CACHE);
 let allowed=[config.branding.loginLogoMode==="uploaded"?config.branding.loginLogoAsset:null,config.branding.logoAsset,config.branding.faviconAsset,config.branding.bannerAsset].includes(id);
 if(!allowed){
 const actor=await getStaffSession(env,request);
 allowed=!!actor&&(hasPermission(actor,"ui.brand.assets")||config.documents.some(d=>d.showSignature&&d.signatureAsset===id&&hasPermission(actor,d.kind==="invoice"?"billing.view":"payments.view")));
 const token=new URL(request.url).searchParams.get("invoice");
 if(!allowed&&token&&/^[0-9a-f]{64}$/i.test(token)&&config.documents.some(d=>d.kind==="invoice"&&d.showSignature&&d.signatureAsset===id)){
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))),b=>b.toString(16).padStart(2,"0")).join("");
 allowed=!!await env.DB.prepare("SELECT 1 FROM invoices WHERE archived_at IS NULL AND access_token_hash=? AND access_expires_at>CURRENT_TIMESTAMP").bind(hash).first();
 }}
 if(!allowed)throw new Response("Not found",{status:404});
 const meta=await env.DB.prepare("SELECT object_key,mime FROM erp_ui_assets WHERE asset_id=?").bind(id).first<{object_key:string;mime:string}>();
 const object=meta&&await env.BRAND_ASSETS.get(meta.object_key);
 if(!object||!meta)throw new Response("Not found",{status:404});
 return new Response(object.body,{headers:{"Content-Type":meta.mime,"X-Content-Type-Options":"nosniff","Cache-Control":"private,no-store"}});
}

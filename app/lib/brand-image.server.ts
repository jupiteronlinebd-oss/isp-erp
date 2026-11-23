import type {UiEnv} from "./ui-settings.server";
function format(b:Uint8Array){
 const starts=(...n:number[])=>n.every((v,i)=>b[i]===v);
 if(starts(137,80,78,71,13,10,26,10))return "image/png";
 if(starts(255,216,255))return "image/jpeg";
 if(starts(82,73,70,70)&&String.fromCharCode(...b.slice(8,12))==="WEBP")return "image/webp";
 if(starts(0,0,1,0))return "image/x-icon";
 return null;
}
export async function saveBrandImage(env:UiEnv,file:FormDataEntryValue|null,purpose:string,staffId:number){
 if(!(file instanceof File)||!["logo","banner","favicon","signature"].includes(purpose)||file.size<12||file.size>2*1024*1024)throw new Response("Choose an image under 2 MB",{status:400});
 const bytes=new Uint8Array(await file.arrayBuffer()),mime=format(bytes);
 if(!mime||mime==="image/x-icon"&&purpose!=="favicon")throw new Response("Unsupported image",{status:415});
 const asset="a"+crypto.randomUUID(),key="erp-brand/"+purpose+"/"+asset;
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
 await env.BRAND_ASSETS.put(key,bytes,{httpMetadata:{contentType:mime}});
 try{await env.DB.prepare("INSERT INTO erp_ui_assets(asset_id,purpose,object_key,mime,bytes,sha256,uploaded_by) VALUES(?,?,?,?,?,?,?)")
   .bind(asset,purpose,key,mime,bytes.length,hash,staffId).run();}
 catch(e){await env.BRAND_ASSETS.delete(key);throw e;}
 return asset;
}

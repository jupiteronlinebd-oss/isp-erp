import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
type Env=PaymentPolicyEnv & {BRAND_ASSETS?:R2Bucket};
const ids=["bkash","BKASH_PAYBILL","nagad","NAGAD_PAYBILL","UPAY_CHECKOUT","sslcommerz","rocket","merchant_webhook"];
const max=2*1024*1024;
function prefix(env:Env){
 if(env.PAYMENT_POLICY_MODE==="owner_standalone"&&!env.PAYMENT_POLICY_TENANT_ID&&!env.PAYMENT_POLICY_DB)return "payment-logos/owner/";
 if(env.PAYMENT_POLICY_MODE==="central_managed"&&/^[a-z0-9-]{1,63}$/.test(env.PAYMENT_POLICY_TENANT_ID||"")&&env.PAYMENT_POLICY_DB)return "payment-logos/tenant/"+env.PAYMENT_POLICY_TENANT_ID+"/";
 throw Error("Installation identity unavailable");
}
const key=(p:string)=>"payments.logo.v1."+p;
type Meta={objectKey:string;mime:string;id:string};
async function meta(env:Env,p:string):Promise<Meta|null>{
 if(!ids.includes(p))return null;
 const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key(p)).first<{value:string}>();
 if(!row)return null;
 const m=JSON.parse(row.value) as Meta;
 return /^[a-f0-9-]{36}$/.test(m.id)&&m.objectKey===prefix(env)+p+"/"+m.id&&["image/png","image/jpeg","image/webp","image/svg+xml"].includes(m.mime)?m:null;
}
// Reject rather than repair unsupported SVG. Only geometric elements and
// numeric geometry, literal colors and simple path commands are accepted.
export function safeLogoSvg(raw:string){
 const source=raw.trim();
 if(source.length>max||/[&]|<!|<\?|\burl\s*\(/i.test(source))throw Error("Unsupported SVG");
 const tags=source.match(/<[^<>]+>/g)||[];
 if(!tags.length||tags.join("").replace(/\s/g,"")!==source.replace(/\s/g,""))throw Error("SVG text unsupported");
 const stack:string[]=[];let output="",root=false;
 for(const tag of tags){
  const close=/^<\/(svg|g|path|rect|circle|ellipse|line|polyline|polygon)\s*>$/.exec(tag);
  if(close){if(stack.pop()!==close[1])throw Error("Invalid SVG nesting");output+="</"+close[1]+">";continue;}
  const m=/^<(svg|g|path|rect|circle|ellipse|line|polyline|polygon)(\s[^<>]*?)?\s*(\/?)>$/.exec(tag);
  if(!m||(!stack.length&&(root||m[1]!=="svg"))||(stack.length&&m[1]==="svg"))throw Error("Unsupported SVG element");
  if(!stack.length)root=true;
  const attrs=m[2]||"";const re=/\s+([A-Za-z][A-Za-z0-9-]*)\s*=\s*"([^"]*)"/g;
  let pos=0,a:RegExpExecArray|null;const seen=new Set<string>();let clean="";
  while((a=re.exec(attrs))){if(attrs.slice(pos,a.index).trim()||seen.has(a[1]))throw Error("Invalid SVG attribute");pos=re.lastIndex;seen.add(a[1]);
   const [_,name,v]=a;
   const numeric=/^(?:[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?[ ,]*)+$/;
   const ok=name==="xmlns"?m[1]==="svg"&&v==="http://www.w3.org/2000/svg":name==="fill"||name==="stroke"?/^(?:none|#[0-9a-fA-F]{3,8})$/.test(v):name==="d"?/^[MmZzLlHhVvCcSsQqTtAa0-9eE+.,\s-]+$/.test(v):name==="stroke-linecap"?/^(round|butt|square)$/.test(v):name==="stroke-linejoin"?/^(round|bevel|miter)$/.test(v):["viewBox","width","height","x","y","x1","x2","y1","y2","cx","cy","r","rx","ry","points","stroke-width","opacity","fill-opacity","stroke-opacity"].includes(name)&&numeric.test(v);
   if(!ok||v.length>200000)throw Error("Unsupported SVG attribute");clean+=" "+name+'="'+v+'"';
  }
  if(attrs.slice(pos).trim())throw Error("Invalid SVG attributes");
  if(m[1]==="svg"&&!seen.has("xmlns"))clean+=' xmlns="http://www.w3.org/2000/svg"';
  output+="<"+m[1]+clean+(m[3]?"/>":">");if(!m[3])stack.push(m[1]);if(stack.length>32)throw Error("SVG nesting limit");
 }
 if(stack.length||!root)throw Error("Invalid SVG");return output;
}
export async function logoSources(env:Env,providers:string[]){
 const result:Record<string,string>={};
 if(!env.BRAND_ASSETS)return result;
 for(const p of ids.filter(p=>providers.includes(p))){try{const m=await meta(env,p);if(!m)continue;const obj=await env.BRAND_ASSETS.get(m.objectKey);if(!obj||obj.size>max)continue;
 const bytes=new Uint8Array(await obj.arrayBuffer());let bin="";for(let i=0;i<bytes.length;i+=8192)bin+=String.fromCharCode(...bytes.subarray(i,i+8192));
 result[p]="data:"+m.mime+";base64,"+btoa(bin);
 }catch{/* optional branding fails closed */}}
 return result;
}
export async function changePaymentLogo(env:Env,p:string,file:FormDataEntryValue|null,remove:boolean,staffId:number){
 if(!ids.includes(p)||!env.BRAND_ASSETS)throw Error("Logo storage unavailable");
 const bucket=env.BRAND_ASSETS,old=await meta(env,p);
 let next:Meta|null=null;
 if(!remove){
  if(!(file instanceof File)||file.size<12||file.size>max)throw Error("Choose an image up to 2 MB");
  let bytes=new Uint8Array(await file.arrayBuffer());const starts=(...n:number[])=>n.every((v,i)=>bytes[i]===v);
  let mime=starts(137,80,78,71,13,10,26,10)?"image/png":starts(255,216,255)?"image/jpeg":starts(82,73,70,70)&&String.fromCharCode(...bytes.slice(8,12))==="WEBP"?"image/webp":"";
  if(!mime){const safe=safeLogoSvg(new TextDecoder("utf-8",{fatal:true}).decode(bytes));bytes=new TextEncoder().encode(safe);mime="image/svg+xml";}
  const id=crypto.randomUUID();next={id,mime,objectKey:prefix(env)+p+"/"+id};await bucket.put(next.objectKey,bytes,{httpMetadata:{contentType:mime}});
 }
 // Tenant DB is isolated. Compare-and-swap prevents concurrent edits from
 // deleting another request's newly selected object.
 try{
  const write=old?env.DB.prepare("UPDATE settings SET value=? WHERE key=? AND value=?").bind(next?JSON.stringify(next):"",key(p),JSON.stringify(old)):env.DB.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(key(p),next?JSON.stringify(next):"");
  // Removal deletes the mapping, not a shared brand asset.
  const mutation=remove?env.DB.prepare("DELETE FROM settings WHERE key=? AND value=?").bind(key(p),old?JSON.stringify(old):""):write;
  if(remove&&!old)return;
  const r=await env.DB.batch([mutation,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,'payments','gateway_logo',?,? WHERE changes()=1").bind(staffId,remove?"payments.logo.remove":old?"payments.logo.replace":"payments.logo.upload",p,JSON.stringify({custom:!remove}))]);
  if(r[0]?.meta?.changes!==1)throw Error("Logo changed; reload and retry");
 }catch(e){if(next)await bucket.delete(next.objectKey).catch(()=>{});throw e;}
 if(old)await bucket.delete(old.objectKey);
}

const decode=value=>Uint8Array.from(atob(value.replaceAll("-","+").replaceAll("_","/")),s=>s.charCodeAt(0));

export async function acceptHeartbeat(request,db,id,guard,now){
 const time=request.headers.get("X-ERP-Signed-At"),origin=request.headers.get("X-ERP-Installation"),sig=request.headers.get("X-ERP-Signature");
 if(!time||!/^\d{13}$/.test(time)||Math.abs(now-Number(time))>300000||!sig||!/^[A-Za-z0-9_-]{86}$/.test(sig)||!origin||origin.length>300)return false;
 try{
  const url=new URL(origin);
  if(url.protocol!=="https:"||url.port||url.origin!==origin)return false;
  const key=await crypto.subtle.importKey("raw",decode(guard.public_key),"Ed25519",false,["verify"]);
  if(!await crypto.subtle.verify("Ed25519",key,decode(sig),new TextEncoder().encode(["ERP-HEARTBEAT-V1",id,origin,time].join("\n"))))return false;
  const r=await db.prepare("UPDATE saas_installation_guard SET last_signed_ms=? WHERE tenant_id=? AND public_key=? AND blocked=0 AND last_signed_ms<? AND EXISTS(SELECT 1 FROM saas_domains WHERE tenant_id=? AND hostname=? AND verified_at_ms IS NOT NULL)").bind(Number(time),id,guard.public_key,Number(time),id,url.hostname).run();
  return r.meta.changes===1;
 }catch{return false;}
}

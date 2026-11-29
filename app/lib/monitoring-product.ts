export type MonitoringEnvironment={
  ISP_PRODUCT_MODE?:string;
  ERP_INSTALL_ORIGIN?:string;
  PAYMENT_POLICY_MODE?:string;
  PAYMENT_POLICY_TENANT_ID?:string;
  PAYMENT_POLICY_DB?:D1Database;
  DB?:D1Database;
};
export function monitoringOnly(env:MonitoringEnvironment){
  return env.ISP_PRODUCT_MODE==="monitoring";
}
export async function monitoringInstallation(env:MonitoringEnvironment){
  if(!env.DB||!env.PAYMENT_POLICY_DB||env.PAYMENT_POLICY_DB===env.DB||env.PAYMENT_POLICY_MODE!=="central_managed"||!env.PAYMENT_POLICY_TENANT_ID)return false;
  try{
    const {results}=await env.DB.prepare("SELECT tenant_id FROM tenant_installation_state WHERE completed_at_ms>0 LIMIT 2").all<{tenant_id:string}>();
    return results.length===1&&results[0].tenant_id===env.PAYMENT_POLICY_TENANT_ID;
  }catch{return false}
}
export async function monitoringGate(env:MonitoringEnvironment,request:Request,page:string):Promise<Response|null> {
  const url=new URL(request.url),method=request.method,read=method==="GET"||method==="HEAD";
  if(!monitoringOnly(env))return null;
  if(url.protocol!=="https:"||url.origin!==env.ERP_INSTALL_ORIGIN)return new Response("Monitoring origin unavailable",{status:404});
  if(page==="/"&&read){
    if(url.pathname.endsWith(".data"))return new Response(null,{status:204,headers:{"X-Remix-Redirect":"/network/nms","X-Remix-Status":"302","X-Remix-Reload-Document":"true"}});
    return Response.redirect(new URL("/network/nms",url),302);
  }
  const docs=["/login","/install","/forgot-password","/network/nms"];
  const writes=["/api/portal/login","/api/logout","/api/bootstrap-admin","/api/password-reset/request","/api/password-reset/complete","/api/session-heartbeat","/api/session-location","/api/nms/ingest"];
  if((read&&page==="/install"||method==="POST"&&url.pathname==="/api/bootstrap-admin")&&env.DB&&env.PAYMENT_POLICY_DB&&env.DB!==env.PAYMENT_POLICY_DB&&env.PAYMENT_POLICY_MODE==="central_managed"&&env.PAYMENT_POLICY_TENANT_ID)return null;
  const allowed=(read&&(docs.includes(page)||page==="/__manifest"||/^\/ui-assets\/a[a-f0-9-]{36}$/.test(url.pathname)))||
    (method==="POST"&&writes.includes(url.pathname))||((read||method==="POST")&&["/api/nms","/api/nms/agent-config"].includes(url.pathname));
  if(!allowed)return new Response("Not found",{status:404,headers:{"Cache-Control":"private, no-store"}});
  return await monitoringInstallation(env)?null:new Response("Monitoring installation unavailable",{status:503,headers:{"Cache-Control":"no-store"}});
}

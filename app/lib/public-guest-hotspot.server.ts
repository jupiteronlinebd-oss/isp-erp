import {resolvePublicBillTenant,type PublicBillEnv} from "./public-bill-lookup.server";

export const publicGuestHeaders={
 "Cache-Control":"private, no-store",
 "Referrer-Policy":"no-referrer",
 "X-Robots-Tag":"noindex, nofollow",
};
type Package={id:number;packageName:string;durationMinutes:number;dataLimitBytes:number|null;priceMinor:number};
export async function readPublicGuestHotspot(env:PublicBillEnv,request:Request,slug:string){
 const tenant=await resolvePublicBillTenant(env,request,slug);
 if(!tenant)return null;
 const rows=await env.DB.prepare(`SELECT g.id,g.package_name packageName,g.duration_minutes durationMinutes,g.data_limit_bytes dataLimitBytes,g.price_minor priceMinor
  FROM hotspot_guest_offers g
  JOIN nms_connection_tenant t ON t.singleton=1 AND t.tenant_id=g.tenant_id
  JOIN public_bill_portal_settings cfg ON cfg.tenant_id=g.tenant_id AND cfg.tenant_slug=? AND cfg.revision=? AND cfg.enabled=1
  JOIN erp_mikrotik_routers r ON r.id=g.router_id AND r.is_active=1
  JOIN hotspot_router_policies h ON h.tenant_id=g.tenant_id AND h.router_id=r.id AND h.allow_local_hotspot=1
  WHERE g.tenant_id=? AND g.enabled=1 ORDER BY g.duration_minutes,g.price_minor,g.id LIMIT 50`)
  .bind(tenant.slug,tenant.revision,tenant.tenantId).all<Package>();
 return {tenantSlug:tenant.slug,companyName:tenant.companyName,logoPath:tenant.logoPath,supportPhone:tenant.supportPhone,
  offers:rows.results??[],checkoutEnabled:false as const};
}

export async function servePublicGuestPackages(request:Request,env:PublicBillEnv,slug:string){
 if(!["GET","HEAD"].includes(request.method))return Response.json({status:"method_not_allowed"},{status:405,headers:{...publicGuestHeaders,Allow:"GET, HEAD"}});
 try{
  const view=await readPublicGuestHotspot(env,request,slug);
  const status=view?200:404;
  return request.method==="HEAD"?new Response(null,{status,headers:publicGuestHeaders}):
   Response.json(view??{status:"not_available"},{status,headers:publicGuestHeaders});
 }catch{return request.method==="HEAD"?new Response(null,{status:503,headers:publicGuestHeaders}):
  Response.json({status:"unavailable"},{status:503,headers:publicGuestHeaders});}
}

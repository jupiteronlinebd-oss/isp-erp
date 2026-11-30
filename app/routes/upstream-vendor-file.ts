import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { getVendorAsset } from "../lib/upstream-vendor-directory.server";

export async function loader({request,params,context}:LoaderFunctionArgs){
  const env=(context as {cloudflare:{env:AuthEnv & { CUSTOMER_DOCUMENTS?:R2Bucket; BRAND_ASSETS?:R2Bucket }}}).cloudflare.env;
  const session=await getStaffSession(env,request);
  if(!session || !["admin","super_admin"].includes(session.role) || !hasPermission(session,"btrc.upstream.view"))
    return new Response("Not found",{status:404,headers:{"Cache-Control":"no-store"}});
  return getVendorAsset(env,params.vendorId??"",params.kind??"");
}

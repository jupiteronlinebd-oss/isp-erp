import type { LoaderFunctionArgs } from "react-router";
import { type AuthEnv } from "../lib/auth.server";
import { getClientSession } from "../lib/client-auth.server";

const photoHeaders={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"};

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv & {CUSTOMER_DOCUMENTS?:R2Bucket};
  const session=await getClientSession(env,request);
  if(new URL(request.url).searchParams.get("view")==="profile-photo"){
    if(!session)return new Response(null,{status:401,headers:photoHeaders});
    const owner=await env.DB.prepare("SELECT customer_photo_key FROM customers WHERE id=?").bind(session.customerId).first<{customer_photo_key:string|null}>();
    const object=owner?.customer_photo_key&&await env.CUSTOMER_DOCUMENTS?.get(owner.customer_photo_key);
    const mime=object?object.httpMetadata?.contentType:null;
    if(!object||!mime||!["image/jpeg","image/png","image/webp"].includes(mime))return new Response(null,{status:404,headers:photoHeaders});
    return new Response(object.body,{headers:{...photoHeaders,"Content-Type":mime}});
  }
  if (!session) return Response.json({ success: false, error: "Client login required" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  return Response.json({ success: true, customer: { name: session.name, customerCode: session.clientCode } }, { headers: { "Cache-Control": "no-store" } });
}

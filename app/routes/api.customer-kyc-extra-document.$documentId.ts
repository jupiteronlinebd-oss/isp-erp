import type { LoaderFunctionArgs } from "react-router";
import type { AuthEnv } from "../lib/auth.server";
import { servePrivateKycScan } from "../lib/customer-documents.server";

export function loader({context,params,request}:LoaderFunctionArgs){
  const env=context.cloudflare.env as Env & AuthEnv & {CUSTOMER_DOCUMENTS?:R2Bucket};
  return servePrivateKycScan(env,request,params.documentId,"extended");
}

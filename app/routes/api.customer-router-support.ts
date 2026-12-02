import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { customerRouterSupportGet, customerRouterSupportPost, type CustomerRouterSupportEnv } from "../lib/customer-router-support.server";

export function loader({request,context}:LoaderFunctionArgs) {
  return customerRouterSupportGet(context.cloudflare.env as CustomerRouterSupportEnv,request);
}
export function action({request,context}:ActionFunctionArgs) {
  return customerRouterSupportPost(context.cloudflare.env as CustomerRouterSupportEnv,request);
}

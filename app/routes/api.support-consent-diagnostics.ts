import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {handleSupportDiagnostics,type SupportConsentEnv} from "../lib/tenant-support-consent.server";
export function loader({request,context}:LoaderFunctionArgs){return handleSupportDiagnostics(context.cloudflare.env as SupportConsentEnv,request);}
export function action({request,context}:ActionFunctionArgs){return handleSupportDiagnostics(context.cloudflare.env as SupportConsentEnv,request);}

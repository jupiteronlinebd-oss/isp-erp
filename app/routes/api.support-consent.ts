import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {handleSupportConsent,type SupportConsentEnv} from "../lib/tenant-support-consent.server";
export function loader({request,context}:LoaderFunctionArgs){return handleSupportConsent(context.cloudflare.env as SupportConsentEnv,request);}
export function action({request,context}:ActionFunctionArgs){return handleSupportConsent(context.cloudflare.env as SupportConsentEnv,request);}

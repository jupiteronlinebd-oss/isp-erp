import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {loadMfsManagement,manageMfs,type MfsEnv} from "../lib/mfs-personal-evidence.server";
export function loader({request,context}:LoaderFunctionArgs){return loadMfsManagement(context.cloudflare.env as MfsEnv,request);}
export function action({request,context}:ActionFunctionArgs){return manageMfs(context.cloudflare.env as MfsEnv,request);}

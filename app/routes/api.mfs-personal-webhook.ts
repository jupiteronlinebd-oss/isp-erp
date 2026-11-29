import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {ingestMfsPersonal,type MfsEnv} from "../lib/mfs-personal-evidence.server";
export function loader(_args:LoaderFunctionArgs){return Response.json({success:false,error:"POST required"},{status:405,headers:{"Cache-Control":"no-store"}});}
export function action({request,context}:ActionFunctionArgs){return ingestMfsPersonal(request,context.cloudflare.env as MfsEnv);}

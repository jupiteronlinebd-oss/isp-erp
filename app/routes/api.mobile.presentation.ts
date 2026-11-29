import type {LoaderFunctionArgs} from "react-router";
import {readMobileProfile} from "../lib/mobile-presentation.server";
export async function loader({context}:LoaderFunctionArgs){
 const {profile}=await readMobileProfile(context.cloudflare.env);
 return Response.json(profile,{headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}

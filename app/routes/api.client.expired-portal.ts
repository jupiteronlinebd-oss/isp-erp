import type {ActionFunctionArgs} from "react-router";
import {submitPortalAction} from "../lib/expired-portal-actions.server";
export function action({request,context}:ActionFunctionArgs){return submitPortalAction(context.cloudflare.env,request)}
